//! 화면이 붙는 WebSocket 서버. 127.0.0.1 에만 연다. 같은 포트로 웹 화면의 정적 파일도 내준다.

use crate::{
    memory,
    manuals,
    member::{Cmd, Envelope, Shared},
    reports, roster, schedule, team, web,
};
use futures_util::{SinkExt, StreamExt};
use nh_proto::{ClientMsg, ServerMsg};
use std::sync::{
    Arc,
    atomic::{AtomicU64, Ordering},
};
use tokio::{
    net::{TcpListener, TcpStream},
    sync::broadcast,
};
use tokio_tungstenite::tungstenite::{
    Message,
    handshake::server::{ErrorResponse, Request, Response},
    http::StatusCode,
};

/// 한 번에 돌려줄 기록의 상한.
const MAX_HISTORY: u32 = 2000;

pub async fn serve(listener: TcpListener, shared: Arc<Shared>) {
    let next_id = AtomicU64::new(1);
    loop {
        let (stream, peer) = match listener.accept().await {
            Ok(accepted) => accepted,
            Err(e) => {
                tracing::warn!("접속 수락 실패: {e}");
                continue;
            }
        };
        let conn_id = next_id.fetch_add(1, Ordering::Relaxed);
        let shared = shared.clone();
        tokio::spawn(async move {
            if web::sniff(&stream).await == web::Kind::Http {
                if let Err(e) = web::serve_http(stream, &shared.web).await {
                    tracing::debug!(conn_id, "웹 요청 처리 실패: {e}");
                }
                return;
            }
            tracing::debug!(conn_id, %peer, "화면 접속");
            if let Err(e) = connection(stream, conn_id, shared).await {
                tracing::debug!(conn_id, "접속 종료: {e}");
            }
        });
    }
}

/// 허용하지 않은 출처의 브라우저 접속은 거절한다. 규칙은 [`web::WebConfig::origin_allowed`].
fn check_origin(config: &web::WebConfig, request: &Request, response: Response) -> Result<Response, ErrorResponse> {
    let origin = request.headers().get("origin").map(|value| value.to_str().unwrap_or(""));
    if !config.origin_allowed(origin) {
        let mut refused = ErrorResponse::new(Some("이 웹페이지에서는 접속할 수 없어요".into()));
        *refused.status_mut() = StatusCode::FORBIDDEN;
        return Err(refused);
    }
    Ok(response)
}

async fn connection(
    stream: TcpStream,
    conn_id: u64,
    shared: Arc<Shared>,
) -> Result<(), tokio_tungstenite::tungstenite::Error> {
    let ws = tokio_tungstenite::accept_hdr_async(stream, |request: &Request, response: Response| {
        check_origin(&shared.web, request, response)
    })
    .await?;
    let (mut sink, mut source) = ws.split();

    // 구독을 먼저 걸고 목록을 찍는다. 그 사이의 변화는 중복으로 올 수 있지만 빠지지는 않는다.
    let mut bus = shared.bus.subscribe();
    sink.send(text(&shared.hello())).await?;
    // 새 판 상태는 묻지 않아도 알려 준다(옛 데몬에 묻는 명령을 보내면 오류가 되니 화면은 묻지 않는다).
    sink.send(text(&ServerMsg::Update { info: crate::update::info() })).await?;

    loop {
        tokio::select! {
            envelope = bus.recv() => match envelope {
                Ok(Envelope { to, msg }) => {
                    if to.is_none_or(|id| id == conn_id) {
                        sink.send(text(&msg)).await?;
                    }
                }
                // 화면이 너무 느려 사건을 놓쳤다. 끊으면 화면이 다시 붙어 기록부터 새로 받는다.
                Err(broadcast::error::RecvError::Lagged(missed)) => {
                    tracing::warn!(conn_id, missed, "화면이 사건을 놓쳐 접속을 끊어요");
                    break;
                }
                Err(broadcast::error::RecvError::Closed) => break,
            },
            frame = source.next() => match frame {
                Some(Ok(Message::Text(body))) => {
                    if let Err(error) = dispatch(body.as_str(), conn_id, &shared).await {
                        sink.send(text(&ServerMsg::Error { message: error })).await?;
                    }
                }
                Some(Ok(Message::Close(_))) | None => break,
                // 핑·퐁은 라이브러리가 처리한다. 바이너리 프레임은 쓰지 않는다.
                Some(Ok(_)) => {}
                Some(Err(e)) => return Err(e),
            },
        }
    }
    let _ = sink.close().await;
    Ok(())
}

fn text(msg: &ServerMsg) -> Message {
    // 계약의 타입은 모두 직렬화할 수 있다.
    Message::Text(serde_json::to_string(msg).expect("ServerMsg 직렬화").into())
}

/// 업무 화면에 보내는 최근 업무의 수.
const MAX_TASKS: u32 = 300;

/// 구성원들이 읽는 기억 폴더 목록. Claude 설정 폴더를 못 찾으면 비어 있다.
fn memory_folders(shared: &Shared) -> Vec<nh_proto::MemoryFolder> {
    memory::claude_home().map(|home| memory::list(&home, &memory::readers(&shared.members()), &crate::drawer::load(&shared.data_dir))).unwrap_or_default()
}

/// 매뉴얼이 바뀌었다: 모든 화면에 새 목록을 보내고, 구성원들이 다음 턴에 새 목록을 읽게 한다.
pub(crate) fn manuals_changed(shared: &Shared) {
    shared.broadcast(ServerMsg::Manuals { manuals: manuals::list(&shared.data_dir) });
    let routes: Vec<_> = shared.routes.lock().unwrap_or_else(|p| p.into_inner()).values().cloned().collect();
    for route in routes {
        let _ = route.send(Cmd::RefreshPrompt);
    }
}

/// 휴지통에 보이는 기간.
const TRASH_DAYS: i64 = 30;

/// 리포트를 프로젝트로 묶는 데 쓰는 것: 서랍들과, 지금 있는 세션이 일하는 서랍.
fn report_shelf(shared: &Shared) -> reports::Shelf {
    let drawers = crate::drawer::load(&shared.data_dir).drawers;
    let writers = shared
        .members()
        .into_iter()
        .filter_map(|m| {
            let drawer = drawers.iter().find(|d| crate::drawer::same_dir(std::path::Path::new(&m.cwd), &d.cwd))?;
            Some((m.name, drawer.key.clone()))
        })
        .collect();
    reports::Shelf { projects: drawers.iter().map(|d| (d.key.clone(), d.name.clone())).collect(), writers }
}

/// 기억 정리 제안을 계산할 지금 상태.
fn tidy_scene(shared: &Shared) -> crate::memory_tidy::Scene {
    let mut report_topics: Vec<String> = reports::list_with(&shared.reports_dir, &report_shelf(shared)).into_iter().filter_map(|r| r.project).collect();
    report_topics.sort();
    report_topics.dedup();
    crate::memory_tidy::Scene {
        data_dir: shared.data_dir.clone(),
        base: shared.session_cwd.clone(),
        drawers: crate::drawer::load(&shared.data_dir),
        sessions: shared.members().into_iter().map(|m| (m.cwd, m.also_read)).collect(),
        report_topics,
        folders: memory_folders(shared),
    }
}

/// 리포트 목록과 프로젝트 목록.
fn reports_msg(shared: &Shared) -> ServerMsg {
    let shelf = report_shelf(shared);
    let drawers = crate::drawer::load(&shared.data_dir).drawers;
    let cwd_of = |key: &str| drawers.iter().find(|d| d.key == key).map(|d| d.cwd.display().to_string().replace('\\', "/")).unwrap_or_default();
    ServerMsg::Reports {
        dir: shared.reports_dir.display().to_string(),
        reports: reports::list_with(&shared.reports_dir, &shelf),
        projects: shelf.projects.into_iter().map(|(key, name)| nh_proto::ReportProject { cwd: cwd_of(&key), key, name }).collect(),
    }
}

fn trash_since() -> i64 {
    crate::store::now_ms() - TRASH_DAYS * 86_400_000
}

/// 휴지통이 바뀌었다: 모든 화면에 새 목록을 보낸다.
fn broadcast_trash(shared: &Shared) {
    match shared.store.deleted_tasks(trash_since()) {
        Ok(tasks) => shared.broadcast(ServerMsg::DeletedTasks { tasks }),
        Err(e) => tracing::error!("휴지통을 읽지 못했어요: {e:#}"),
    }
}

/// 구성원 작업에 명령을 넘긴다.
fn to_member(shared: &Shared, member_id: &str, cmd: Cmd) -> Result<(), String> {
    let route = shared.route(member_id).ok_or_else(|| format!("`{member_id}` 세션을 찾을 수 없어요"))?;
    route.send(cmd).map_err(|_| format!("`{member_id}` 세션이 응답하지 않아요"))
}

/// 화면이나 `nh` 명령이 보낸 요청을 처리한다. 처리하지 못하면 사유를 돌려준다.
async fn dispatch(body: &str, conn_id: u64, shared: &Arc<Shared>) -> Result<(), String> {
    let msg: ClientMsg = serde_json::from_str(body).map_err(|e| format!("알 수 없는 명령이에요: {e}"))?;
    let explain = |e: anyhow::Error| format!("{e:#}");
    // 사용자가 무언가 시킨 직후에는 새 판으로 스스로 다시 켜지 않는다(update.rs).
    if matches!(
        msg,
        ClientMsg::SendMessage { .. } | ClientMsg::Route { .. } | ClientMsg::ResolvePermission { .. } | ClientMsg::Assign { .. }
    ) {
        crate::update::touch();
    }
    match msg {
        ClientMsg::GetHistory { member_id, limit } => {
            to_member(shared, &member_id, Cmd::History { conn_id, limit: limit.min(MAX_HISTORY) })
        }
        ClientMsg::SendMessage { member_id, text, new_task } => {
            if text.trim().is_empty() {
                return Err("빈 메시지는 보낼 수 없어요".into());
            }
            to_member(shared, &member_id, Cmd::Send { text, new_task })
        }
        ClientMsg::Interrupt { member_id } => to_member(shared, &member_id, Cmd::Interrupt),
        ClientMsg::MarkSeen { member_id } => to_member(shared, &member_id, Cmd::Seen),
        ClientMsg::CancelQueued { member_id, text } => to_member(shared, &member_id, Cmd::CancelQueued { text }),
        ClientMsg::SetModel { member_id, model } => {
            let model = model.map(|m| m.trim().to_owned());
            if model.as_deref().is_some_and(|m| m.is_empty() || m.len() > 100 || m.starts_with('-')) {
                return Err("모델 이름이 올바르지 않아요".into());
            }
            to_member(shared, &member_id, Cmd::SetModel(model))
        }
        ClientMsg::ResolvePermission { member_id, request_id, decision } => {
            to_member(shared, &member_id, Cmd::Resolve { request_id, decision })
        }
        ClientMsg::GetMemberProfile { member_id } => {
            if shared.route(&member_id).is_none() {
                return Err(format!("`{member_id}` 세션을 찾을 수 없어요"));
            }
            let persona = roster::read_persona(&shared.data_dir, &member_id);
            shared.send_to(conn_id, ServerMsg::MemberProfile { member_id, persona });
            Ok(())
        }
        ClientMsg::SaveMember { member } => team::save_member(shared, conn_id, member).map_err(explain),
        ClientMsg::RemoveMember { member_id } => team::remove_member(shared, &member_id).map_err(explain),
        ClientMsg::ReorderMembers { ids } => team::reorder_members(shared, &ids).map_err(explain),
        ClientMsg::Assign { from, to, text, repo } => {
            team::assign(shared, conn_id, from, to, text, repo).await.map_err(explain)
        }
        ClientMsg::ListSkills => {
            let cwds: Vec<_> = shared.members().iter().map(|m| m.cwd.clone()).collect();
            let (skills, warnings) = crate::skills::list(&cwds);
            shared.send_to(conn_id, ServerMsg::Skills { skills: skills.clone(), warnings: warnings.clone() });
            // 쓰임은 세션 기록을 읽어야 해서 오래 걸릴 수 있다. 목록을 먼저 보내고, 센 뒤 한 번 더 보낸다.
            let shared = shared.clone();
            tokio::task::spawn_blocking(move || {
                let mut skills = skills;
                crate::skill_usage::attach(&shared.data_dir, &mut skills, crate::store::now_ms());
                shared.send_to(conn_id, ServerMsg::Skills { skills, warnings });
            });
            Ok(())
        }
        ClientMsg::GetSkill { id } => {
            let cwds: Vec<_> = shared.members().iter().map(|m| m.cwd.clone()).collect();
            let text = crate::skills::read(&cwds, &id).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Skill { id, text });
            Ok(())
        }
        ClientMsg::ListManuals => {
            shared.send_to(conn_id, ServerMsg::Manuals { manuals: manuals::list(&shared.data_dir) });
            Ok(())
        }
        ClientMsg::GetManual { file } => {
            let (name, description, owner, body) = manuals::read(&shared.data_dir, &file).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Manual { file, name, description, owner, body });
            Ok(())
        }
        ClientMsg::SaveManual { manual } => {
            let file = manuals::save(&shared.data_dir, &manual).map_err(explain)?;
            manuals_changed(shared);
            let (name, description, owner, body) = manuals::read(&shared.data_dir, &file).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Manual { file, name, description, owner, body });
            Ok(())
        }
        ClientMsg::RemoveManual { file } => {
            manuals::remove(&shared.data_dir, &file).map_err(explain)?;
            manuals_changed(shared);
            Ok(())
        }
        ClientMsg::ListWikis => {
            shared.send_to(conn_id, ServerMsg::Wikis { wikis: crate::wiki::list(&shared.data_dir) });
            Ok(())
        }
        ClientMsg::GetWiki { drawer, file } => {
            let text = crate::wiki::read(&shared.data_dir, &drawer, &file).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Wiki { drawer, file, text });
            Ok(())
        }
        ClientMsg::ListMemories => {
            shared.send_to(conn_id, ServerMsg::Memories { folders: memory_folders(shared) });
            Ok(())
        }
        ClientMsg::GetMemory { folder, file } => {
            let home = memory::claude_home().ok_or_else(|| "Claude 설정 폴더를 찾지 못했어요".to_owned())?;
            let text = memory::read(&home, &memory::readers(&shared.members()), &crate::drawer::load(&shared.data_dir), &folder, &file).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Memory { folder, file, text });
            Ok(())
        }
        ClientMsg::RemoveMemory { folder, file } => {
            let home = memory::claude_home().ok_or_else(|| "Claude 설정 폴더를 찾지 못했어요".to_owned())?;
            memory::remove(&home, &shared.data_dir, &memory::readers(&shared.members()), &crate::drawer::load(&shared.data_dir), &folder, &file).map_err(explain)?;
            shared.broadcast(ServerMsg::Memories { folders: memory_folders(shared) });
            Ok(())
        }
        ClientMsg::ListTidy => {
            let scene = tidy_scene(shared);
            let dup_prompt = crate::memory_tidy::dup_prompt(&scene.folders);
            let move_prompt = crate::memory_tidy::move_prompt(&scene.folders);
            let scanning = dup_prompt.is_some() || move_prompt.is_some();
            shared.send_to(conn_id, ServerMsg::Tidy { items: crate::memory_tidy::items(&scene, &Default::default()), scanning, last: crate::memory_tidy::last(&shared.data_dir) });
            if scanning {
                let shared = shared.clone();
                tokio::spawn(async move {
                    // 겹친 기억과 다른 주제에 맞는 기억은 모델이 찾는다. 실패한 쪽은 비워 두고 나머지 제안만 둔다.
                    let dups = async {
                        let prompt = dup_prompt?;
                        crate::oneshot::ask(&shared, crate::router::MODEL, &prompt).await.and_then(|a| crate::memory_tidy::parse_dups(&a, &scene.folders)).map_err(|e| tracing::warn!("겹친 기억을 찾지 못했어요: {e:#}")).ok()
                    };
                    let moves = async {
                        let prompt = move_prompt?;
                        crate::oneshot::ask(&shared, crate::router::MODEL, &prompt).await.and_then(|a| crate::memory_tidy::parse_moves(&a, &scene.folders)).map_err(|e| tracing::warn!("다른 주제에 맞는 기억을 찾지 못했어요: {e:#}")).ok()
                    };
                    let (dups, moves) = tokio::join!(dups, moves);
                    let found = crate::memory_tidy::Found { dups: dups.unwrap_or_default(), moves: moves.unwrap_or_default() };
                    crate::memory_tidy::remember(found.clone());
                    shared.send_to(conn_id, ServerMsg::Tidy { items: crate::memory_tidy::items(&tidy_scene(&shared), &found), scanning: false, last: crate::memory_tidy::last(&shared.data_dir) });
                });
            }
            Ok(())
        }
        ClientMsg::ApplyTidy { ids } => {
            if ids.is_empty() || ids.len() > 500 {
                return Err("적용할 것을 골라 주세요".into());
            }
            let home = memory::claude_home().ok_or_else(|| "Claude 설정 폴더를 찾지 못했어요".to_owned())?;
            let scene = tidy_scene(shared);
            let found = crate::memory_tidy::remembered();
            let readers = memory::readers(&shared.members());
            let (done, failed) = crate::memory_tidy::apply(
                &scene,
                &found,
                &ids,
                (crate::store::now_ms() / 1000) as u64,
                |folder, file| memory::remove(&home, &shared.data_dir, &readers, &scene.drawers, folder, file),
                |from, file, to| memory::relocate(&home, &readers, &scene.drawers, from, file, to),
            );
            tracing::info!(done, failed = failed.len(), "기억 정리를 적용했어요");
            shared.broadcast(ServerMsg::Memories { folders: memory_folders(shared) });
            shared.broadcast(reports_msg(shared));
            shared.send_to(conn_id, ServerMsg::TidyApplied { done, failed });
            shared.send_to(conn_id, ServerMsg::Tidy { items: crate::memory_tidy::items(&tidy_scene(shared), &found), scanning: false, last: crate::memory_tidy::last(&shared.data_dir) });
            Ok(())
        }
        ClientMsg::UndoTidy { stamp } => {
            let home = memory::claude_home().ok_or_else(|| "Claude 설정 폴더를 찾지 못했어요".to_owned())?;
            let readers = memory::readers(&shared.members());
            // 주제가 방금 목록에 돌아왔을 수 있으니 그때그때 다시 읽는다.
            let (done, failed) = crate::memory_tidy::undo(
                &shared.data_dir,
                stamp,
                |folder, file| memory::restore(&home, &shared.data_dir, &readers, &crate::drawer::load(&shared.data_dir), folder, file),
                |from, file, to| memory::relocate(&home, &readers, &crate::drawer::load(&shared.data_dir), from, file, to),
            );
            tracing::info!(stamp, done, failed = failed.len(), "기억 정리를 되돌렸어요");
            shared.broadcast(ServerMsg::Memories { folders: memory_folders(shared) });
            shared.broadcast(reports_msg(shared));
            shared.send_to(conn_id, ServerMsg::TidyUndone { done, failed });
            shared.send_to(conn_id, ServerMsg::Tidy { items: crate::memory_tidy::items(&tidy_scene(shared), &crate::memory_tidy::remembered()), scanning: false, last: crate::memory_tidy::last(&shared.data_dir) });
            Ok(())
        }
        ClientMsg::ListReports => {
            shared.send_to(conn_id, reports_msg(shared));
            Ok(())
        }
        ClientMsg::MarkReports { files, read, decided, living, temp } => {
            if read.is_some() || decided.is_some() {
                reports::mark(&shared.reports_dir, &files, read, decided).map_err(explain)?;
            }
            if let Some(living) = living {
                reports::set_living(&shared.reports_dir, &files, living).map_err(explain)?;
            }
            if let Some(temp) = temp {
                reports::set_temp(&shared.reports_dir, &files, temp).map_err(explain)?;
            }
            // 임시 보고서는 정할 것을 닫으면 쓸모가 다했으니 지운 것으로 옮긴다.
            if decided == Some(true) {
                let moved = reports::tidy_decided(&shared.reports_dir, &files);
                if !moved.is_empty() {
                    tracing::info!(?moved, "정한 임시 보고서를 지운 것으로 옮겼어요");
                }
            }
            shared.broadcast(reports_msg(shared));
            Ok(())
        }
        ClientMsg::FileReports { files, project, topic } => {
            reports::file(&shared.reports_dir, &report_shelf(shared), &files, project.as_deref(), topic.as_deref()).map_err(explain)?;
            shared.broadcast(reports_msg(shared));
            Ok(())
        }
        ClientMsg::GetReport { file } => {
            let text = reports::read(&shared.reports_dir, &file).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Report { file, text });
            Ok(())
        }
        ClientMsg::ListFiles { root, path, deep } => {
            let entries = if deep {
                crate::files::list_deep(&shared.data_dir, &shared.reports_dir, &root, &path)
            } else {
                crate::files::list(&shared.data_dir, &shared.reports_dir, &root, &path)
            }
            .map_err(explain)?;
            let roots = crate::files::root_infos(&shared.data_dir, &shared.reports_dir);
            shared.send_to(conn_id, ServerMsg::Files { roots, root, path, entries });
            Ok(())
        }
        ClientMsg::TrashFiles { root, paths } => {
            if paths.is_empty() || paths.len() > crate::files::MAX_TRASH {
                return Err(format!("한 번에 1~{}개까지 옮길 수 있어요", crate::files::MAX_TRASH));
            }
            let (mut moved, mut failed) = (0u32, Vec::new());
            for path in &paths {
                match crate::files::trash(&shared.data_dir, &shared.reports_dir, &root, path) {
                    Ok(to) => {
                        moved += 1;
                        tracing::info!(root, path, to = %to.display(), "지운 것으로 옮겼어요");
                    }
                    Err(e) => failed.push(format!("{path}: {e:#}")),
                }
            }
            if root == "reports" {
                shared.broadcast(reports_msg(shared));
            }
            shared.broadcast(ServerMsg::FilesTrashed { root, moved, failed });
            Ok(())
        }
        ClientMsg::GetFile { root, path } => {
            let text = crate::files::read(&shared.data_dir, &shared.reports_dir, &root, &path).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::FileText { root, path, text });
            Ok(())
        }
        ClientMsg::DeleteTask { task_id } => {
            let ids = shared.store.delete_task(task_id).map_err(explain)?;
            shared.broadcast(ServerMsg::TasksRemoved { ids });
            broadcast_trash(shared);
            Ok(())
        }
        ClientMsg::DetachTask { task_id } => {
            shared.store.set_follows(task_id, None).map_err(explain)?;
            shared.task_changed(task_id);
            Ok(())
        }
        ClientMsg::ListDeletedTasks => {
            let tasks = shared.store.deleted_tasks(trash_since()).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::DeletedTasks { tasks });
            Ok(())
        }
        ClientMsg::RestoreTask { task_id } => {
            for id in shared.store.restore_task(task_id).map_err(explain)? {
                shared.task_changed(id);
            }
            broadcast_trash(shared);
            Ok(())
        }
        ClientMsg::GetUsage { days } => {
            let days = shared.store.usage_days(days).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Usage { days });
            Ok(())
        }
        ClientMsg::ListEngines => {
            // 도구마다 짧은 명령을 몇 개 돌리므로 받는 일을 막지 않게 따로 돌린다.
            let shared = shared.clone();
            tokio::spawn(async move {
                let engines = crate::connect::probe(&shared).await;
                shared.send_to(conn_id, ServerMsg::Engines { engines });
                for job in crate::connect_job::snapshot() {
                    shared.send_to(conn_id, ServerMsg::EngineJob { job });
                }
            });
            Ok(())
        }
        ClientMsg::ListDirs { path } => {
            shared.send_to(conn_id, crate::dirs::list(path.as_deref()));
            Ok(())
        }
        ClientMsg::ListEngineModels { engine, refresh } => {
            let shared = shared.clone();
            tokio::spawn(async move {
                let (models, default_model, problem) = match engine {
                    nh_proto::Engine::Claude => (shared.models.clone(), Some(crate::router::SESSION_MODEL.to_owned()), None),
                    nh_proto::Engine::Codex => match crate::connect::codex_models(refresh).await {
                        Ok((models, default)) => (models, default, None),
                        Err(e) => {
                            tracing::warn!("Codex 모델 목록: {e:#}");
                            (Vec::new(), None, Some(format!("{e:#}")))
                        }
                    },
                };
                shared.send_to(conn_id, ServerMsg::EngineModels { engine, models, default_model, problem });
            });
            Ok(())
        }
        ClientMsg::EngineAction { engine, action } => crate::connect_job::act(shared, &engine, action).map_err(explain),
        ClientMsg::EngineLoginCode { engine, code } => crate::connect_job::send_code(&engine, &code).map_err(explain),
        ClientMsg::ListClaudeAccounts => {
            shared.send_to(conn_id, crate::accounts::msg(shared));
            // 이 컴퓨터 로그인의 메일을 아직 물어본 적이 없으면 물어본다. 받으면 계정 목록이 다시 간다.
            if !crate::accounts::local_email_asked() {
                tokio::spawn(crate::connect::refresh_local_email(shared.clone()));
            }
            for job in crate::connect_job::snapshot().into_iter().filter(|j| j.engine == crate::accounts::JOB_ID) {
                shared.send_to(conn_id, ServerMsg::EngineJob { job });
            }
            Ok(())
        }
        ClientMsg::AddClaudeAccount { name, email } => crate::accounts::add(shared, &name, email.as_deref()).map_err(explain),
        ClientMsg::SetClaudeAccountEmail { id, email } => crate::accounts::set_email(shared, &id, email.as_deref()).map_err(explain),
        ClientMsg::UseClaudeAccount { id } => crate::accounts::use_account(shared, id).map_err(explain),
        ClientMsg::RemoveClaudeAccount { id } => crate::accounts::remove(shared, &id).map_err(explain),
        ClientMsg::GetRemote => {
            // tailscale 명령을 몇 개 돌리므로 받는 일을 막지 않게 따로 돌린다.
            let shared = shared.clone();
            tokio::spawn(async move {
                let info = crate::remote::probe(&shared).await;
                shared.send_to(conn_id, ServerMsg::Remote { info });
                for job in crate::connect_job::snapshot().into_iter().filter(|j| j.engine == crate::remote::JOB_ID) {
                    shared.send_to(conn_id, ServerMsg::EngineJob { job });
                }
            });
            Ok(())
        }
        ClientMsg::RemoteAction { action } => {
            // 실패하면 그 화면에만 까닭을 보낸다(켜는 데 몇 초 걸리므로 따로 돌린다).
            let shared = shared.clone();
            tokio::spawn(async move {
                if let Err(e) = crate::remote::act(&shared, action).await {
                    tracing::warn!("원격 접속: {e:#}");
                    shared.send_to(conn_id, ServerMsg::Error { message: format!("{e:#}") });
                }
            });
            Ok(())
        }
        ClientMsg::RegisterPushDevice { name, ticket } => {
            let id = crate::push::register(&shared.data_dir, &name, &ticket).map_err(explain)?;
            tracing::info!(device = %id, "알림 받을 기기를 등록했어요");
            shared.send_to(conn_id, ServerMsg::PushRegistered { id });
            shared.broadcast(crate::push::snapshot(shared));
            Ok(())
        }
        ClientMsg::RemovePushDevice { id } => {
            if crate::push::remove(&shared.data_dir, &id).map_err(explain)? {
                tracing::info!(device = %id, "알림 받을 기기를 지웠어요");
            }
            shared.broadcast(crate::push::snapshot(shared));
            Ok(())
        }
        ClientMsg::ListPushDevices => {
            shared.send_to(conn_id, crate::push::snapshot(shared));
            Ok(())
        }
        ClientMsg::TestPushDevice { id } => {
            let shared = shared.clone();
            tokio::spawn(async move {
                if let Err(e) = crate::push::test(&shared, &id).await {
                    shared.send_to(conn_id, ServerMsg::Error { message: format!("{e:#}") });
                }
            });
            Ok(())
        }
        ClientMsg::GetSettings => {
            shared.send_to(conn_id, ServerMsg::Settings { settings: shared.settings() });
            Ok(())
        }
        ClientMsg::OpenDiskAccessSettings => crate::privacy::open_disk_access_settings().map_err(explain),
        ClientMsg::RequestPermission { what } => {
            // 폴더 허용 창은 사람이 답할 때까지 읽기가 멈춘다. 연결을 붙잡지 않게 따로 돌리고, 끝나면 새 상태를 모두에게 알린다.
            let shared = shared.clone();
            tokio::task::spawn_blocking(move || {
                if let Err(e) = crate::privacy::request(&shared.data_dir, what) {
                    shared.send_to(conn_id, ServerMsg::Error { message: format!("{e:#}") });
                }
                shared.broadcast(ServerMsg::Settings { settings: shared.settings() });
            });
            Ok(())
        }
        ClientMsg::SetSessionApproval { approval } => {
            // 파일에 먼저 적고, 적은 뒤에만 지금 값을 바꾼다(다시 띄워도 같은 값이 되게).
            crate::config::set_session_approval(&shared.data_dir, approval).map_err(explain)?;
            *shared.session_approval.lock().unwrap_or_else(|p| p.into_inner()) = approval;
            tracing::info!("새 세션 승인 방식: {approval:?}");
            shared.broadcast(ServerMsg::Settings { settings: shared.settings() });
            Ok(())
        }
        ClientMsg::SetSessionModel { engine, model } => {
            let model = model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty());
            if model.as_deref().is_some_and(|m| m.len() > 100 || m.starts_with('-')) {
                return Err("모델 이름이 올바르지 않아요".into());
            }
            crate::config::set_session_model(&shared.data_dir, engine, model.as_deref()).map_err(explain)?;
            *shared.session_model.lock().unwrap_or_else(|p| p.into_inner()) = (engine, model.clone());
            tracing::info!("새 세션 모델: {engine:?} {model:?}");
            shared.broadcast(ServerMsg::Settings { settings: shared.settings() });
            Ok(())
        }
        ClientMsg::GetUpdate => {
            shared.send_to(conn_id, ServerMsg::Update { info: crate::update::info() });
            Ok(())
        }
        ClientMsg::UpdateAction { action } => crate::update::act(shared, action).map_err(explain),
        ClientMsg::SetAutoUpdate { on } => {
            crate::update::set_auto(shared, on);
            Ok(())
        }
        ClientMsg::ListSchedules => {
            let schedules = schedule::listing(shared).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Schedules { schedules });
            Ok(())
        }
        ClientMsg::SaveSchedule { mut schedule } => {
            schedule::validate(&mut schedule, shared).map_err(explain)?;
            shared.store.save_schedule(&schedule).map_err(explain)?;
            schedule::broadcast(shared);
            Ok(())
        }
        ClientMsg::RemoveSchedule { id } => {
            shared.store.remove_schedule(id).map_err(explain)?;
            schedule::broadcast(shared);
            Ok(())
        }
        ClientMsg::RunSchedule { id } => {
            let found = shared.store.schedules().map_err(explain)?.into_iter().find(|(s, _)| s.id == id);
            let (found, _) = found.ok_or_else(|| format!("예약 #{id}번을 찾을 수 없어요"))?;
            schedule::send(shared, &found).map_err(explain)
        }
        ClientMsg::DeleteReport { file } => {
            let to = reports::trash(&shared.reports_dir, &file).map_err(explain)?;
            tracing::info!(file, to = %to.display(), "리포트를 지운 것으로 옮겼어요");
            shared.broadcast(reports_msg(shared));
            Ok(())
        }
        ClientMsg::OpenReportsFolder { file } => {
            reports::open_in_explorer(&shared.reports_dir, file.as_deref()).map_err(explain)
        }
        ClientMsg::Route { text, target, model } => {
            if let Some(m) = &model
                && (m.model.trim().is_empty() || m.model.len() > 100 || m.model.starts_with('-'))
            {
                return Err("모델 이름이 올바르지 않아요".into());
            }
            crate::router::route(shared, conn_id, text, target, model).await.map_err(explain)
        }
        ClientMsg::Fork { member_id } => {
            let id = crate::router::fork_session(shared, &member_id).map_err(explain)?;
            let name = shared.member_name(&id).unwrap_or_else(|| id.clone());
            shared.broadcast(ServerMsg::Forked { from: member_id, member_id: id, name });
            Ok(())
        }
        ClientMsg::Merge { from, into, confirm: false } => {
            let plan = crate::fold::merge_plan(shared, &from, &into).await.map_err(explain)?;
            let requests = u32::try_from(plan.requests).unwrap_or(u32::MAX);
            let msg = ServerMsg::MergePlan { from, into, same_topic: plan.same_topic, requests, blocked: plan.blocked };
            shared.send_to(conn_id, msg);
            Ok(())
        }
        ClientMsg::Merge { from, into, confirm: true } => {
            let name = shared.member_name(&from).unwrap_or_else(|| from.clone());
            let undo_until_ms = crate::fold::merge(shared, &from, &into).await.map_err(explain)?;
            tracing::info!(%from, %into, "세션을 직접 합쳤어요");
            shared.broadcast(ServerMsg::Merged { from, into, name, undo_until_ms });
            // 「되돌릴 수 있음」 이 실린 목록을 다시 보낸다(합칠 때 보낸 인사는 기록을 남기기 전 것일 수 있다).
            shared.broadcast(shared.hello());
            Ok(())
        }
        ClientMsg::Unmerge { from } => {
            let (into, name) = crate::fold::unmerge(shared, &from).map_err(explain)?;
            tracing::info!(%from, %into, "합치기를 되돌렸어요");
            shared.broadcast(ServerMsg::Unmerged { from, into, name });
            Ok(())
        }
        ClientMsg::UploadFile { name, data } => {
            let stamp = shared.store.local_stamp().map_err(explain)?;
            let (path, size) = crate::inbox::save(&shared.data_dir, &stamp, &name, &data).map_err(explain)?;
            tracing::info!(path = %path.display(), size, "받은 파일을 저장했어요");
            let path = path.display().to_string().replace('\\', "/");
            shared.send_to(conn_id, ServerMsg::FileSaved { name, path, size });
            Ok(())
        }
        ClientMsg::SaveRoom { layout } => {
            crate::room::save(&shared.data_dir, layout.as_deref()).map_err(explain)?;
            tracing::info!(reset = layout.is_none(), "방 배치를 저장했어요");
            shared.broadcast(ServerMsg::RoomSaved);
            Ok(())
        }
        ClientMsg::ListTasks => {
            let tasks = shared.store.recent_tasks(MAX_TASKS).map_err(explain)?;
            shared.send_to(conn_id, ServerMsg::Tasks { tasks });
            Ok(())
        }
    }
}
