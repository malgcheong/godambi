//! 팀을 바꾸는 일: 구성원 추가·수정·삭제·순서, 그리고 일 넘기기.
//!
//! 화면이나 `nh` 명령이 보낸 요청을 서버가 여기로 넘긴다. 실패하면 사유를 돌려주고,
//! 서버가 그 사유를 요청한 쪽에만 알린다.

use crate::{
    config::MemberConfig,
    member::{self, Cmd, Shared},
    roster,
};
use anyhow::{Context as _, Result, bail};
use nh_proto::{MemberEdit, ServerMsg};
use std::{path::PathBuf, sync::Arc, time::Duration};

/// 끝나지 않은 넘긴 일이 이보다 많으면 더 받지 않는다. 서로 넘기기만 하며 맴도는 것을 막는다.
const MAX_OPEN_TASKS: i64 = 20;

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 구성원 작업을 띄워 명령 통로를 등록한다. 구성원은 이미 `Shared::members` 에 있어야 한다.
pub fn start_actor(shared: &Arc<Shared>, cfg: MemberConfig) {
    let id = cfg.id.clone();
    let route = member::spawn(cfg, shared.clone());
    lock(&shared.routes).insert(id, route);
}

/// 구성원을 만들거나 고친다.
pub fn save_member(shared: &Arc<Shared>, conn_id: u64, edit: MemberEdit) -> Result<()> {
    let data_dir = &shared.data_dir;
    let existing = roster::load(data_dir, &[])?.into_iter().find(|m| m.id == edit.id);
    let cfg = MemberConfig {
        id: edit.id.trim().to_owned(),
        name: edit.name.trim().to_owned(),
        role: edit.role.trim().to_owned(),
        cwd: PathBuf::from(edit.cwd.trim()),
        engine: edit.engine.or(existing.as_ref().map(|m| m.engine)).unwrap_or_default(),
        model: edit.model.map(|m| m.trim().to_owned()).filter(|m| !m.is_empty()),
        // 화면에서 고칠 수 없는 값은 그대로 둔다.
        inherit_mcp: existing.as_ref().is_some_and(|m| m.inherit_mcp),
        chrome: existing.as_ref().is_some_and(|m| m.chrome),
        approval: edit.approval,
        also_read: {
            let mut keys = edit.also_read.or(existing.as_ref().map(|m| m.also_read.clone())).unwrap_or_default();
            keys.retain(|k| crate::drawer::valid_key(k));
            keys.sort();
            keys.dedup();
            keys
        },
        look: edit.look,
        bubbles: edit.bubbles.into_iter().filter(|(_, text)| !text.trim().is_empty()).collect(),
    };
    cfg.validate()?;
    cfg.check_cwd(data_dir)?;
    if cfg.model.as_deref().is_some_and(|m| m.len() > 100 || m.starts_with('-')) {
        bail!("모델 이름이 올바르지 않아요");
    }

    let is_member = lock(&shared.members).iter().any(|m| m.id == cfg.id);
    roster::save(data_dir, &cfg)?;
    // 사용자가 이름·범위를 직접 고쳤으면, 그 뒤로는 자동으로 이름을 바꾸지 않는다(router::rename_session).
    if existing.as_ref().is_some_and(|old| old.name != cfg.name || old.role != cfg.role) {
        std::fs::write(roster::member_dir(data_dir, &cfg.id).join(crate::router::NAME_PINNED_FILE), "")?;
    }
    let persona_changed = match &edit.persona {
        Some(text) if *text != roster::read_persona(data_dir, &cfg.id) => {
            roster::write_persona(data_dir, &cfg.id, text)?;
            true
        }
        Some(_) => false,
        // 새 구성원인데 성격 글을 주지 않았으면 기본 글을 써 준다.
        None if !roster::persona_path(data_dir, &cfg.id).exists() => {
            roster::write_persona(data_dir, &cfg.id, &roster::default_persona(&cfg))?;
            true
        }
        None => false,
    };

    if is_member {
        // 작업 폴더, 모델, 승인 방식, 성격 글은 프로세스를 다시 띄워야 반영된다.
        let respawn = persona_changed
            || existing.as_ref().is_none_or(|old| {
                old.cwd != cfg.cwd || old.also_read != cfg.also_read || old.model != cfg.model || old.approval != cfg.approval || old.name != cfg.name || old.role != cfg.role
            });
        if let Some(route) = shared.route(&cfg.id) {
            let _ = route.send(Cmd::Reconfigure { cfg: cfg.clone(), respawn });
        }
    } else {
        let state = shared.store.load_member_state(&cfg.id).unwrap_or_default();
        lock(&shared.members).push(member::initial_member(&cfg, state));
        start_actor(shared, cfg.clone());
        save_current_order(shared)?;
        shared.broadcast(shared.hello());
    }
    shared.send_to(
        conn_id,
        ServerMsg::MemberProfile { member_id: cfg.id.clone(), persona: roster::read_persona(data_dir, &cfg.id) },
    );
    Ok(())
}

/// 구성원을 없앤다. 폴더와 대화 기록은 지우지 않는다.
pub fn remove_member(shared: &Arc<Shared>, member_id: &str) -> Result<()> {
    {
        let mut members = lock(&shared.members);
        let Some(position) = members.iter().position(|m| m.id == member_id) else {
            bail!("`{member_id}` 세션을 찾을 수 없어요");
        };
        if members.len() == 1 {
            bail!("마지막 세션은 삭제할 수 없어요");
        }
        members.remove(position);
    }
    // 통로를 떨어뜨리면 그 구성원의 작업이 끝나고 프로세스도 죽는다.
    lock(&shared.routes).remove(member_id);
    // 열린 세션을 닫아 둔다. 닫지 않으면 같은 id 가 다시 생길 때 옛 세션을 이어받는다.
    if let Err(e) = shared.store.end_session(member_id, "구성원 삭제") {
        tracing::warn!(member = %member_id, "지운 구성원의 세션을 닫지 못했어요: {e:#}");
    }
    roster::remove(&shared.data_dir, member_id)?;
    save_current_order(shared)?;
    shared.broadcast(shared.hello());
    Ok(())
}

/// 치웠던 구성원을 명부의 `position` 자리(넘치면 맨 끝)에 다시 넣고 작업을 띄운다(합치기 되돌리기).
/// 폴더는 이미 `members/<id>` 로 돌아와 있어야 한다.
pub fn restore_member(shared: &Arc<Shared>, cfg: MemberConfig, position: usize) -> Result<()> {
    {
        let mut members = lock(&shared.members);
        if members.iter().any(|m| m.id == cfg.id) {
            bail!("`{}` 세션이 이미 있어요", cfg.id);
        }
        let state = shared.store.load_member_state(&cfg.id).unwrap_or_default();
        let at = position.min(members.len());
        members.insert(at, member::initial_member(&cfg, state));
    }
    start_actor(shared, cfg);
    save_current_order(shared)?;
    shared.broadcast(shared.hello());
    Ok(())
}

/// 구성원 순서를 바꾼다.
pub fn reorder_members(shared: &Arc<Shared>, ids: &[String]) -> Result<()> {
    {
        let mut members = lock(&shared.members);
        let current: Vec<String> = members.iter().map(|m| m.id.clone()).collect();
        roster::check_order(&current, ids)?;
        members.sort_by_key(|m| ids.iter().position(|id| id == &m.id));
    }
    save_current_order(shared)?;
    shared.broadcast(shared.hello());
    Ok(())
}

fn save_current_order(shared: &Shared) -> Result<()> {
    let ids: Vec<String> = lock(&shared.members).iter().map(|m| m.id.clone()).collect();
    roster::save_order(&shared.data_dir, &ids)
}

/// 일을 넘긴다. 맡긴 사람과 맡은 사람의 대화에 기록을 남기고, 맡은 사람의 턴을 시작시킨다.
pub async fn assign(
    shared: &Arc<Shared>,
    conn_id: u64,
    from: Option<String>,
    to: String,
    text: String,
    repo: Option<String>,
) -> Result<()> {
    let text = text.trim().to_owned();
    if text.is_empty() {
        bail!("넘길 일의 내용이 비어 있어요");
    }
    let Some(target) = shared.route(&to) else { bail!("`{to}` 세션을 찾을 수 없어요. `dambi team`으로 id를 확인하세요") };
    let from_name = match &from {
        None => "사용자".to_owned(),
        Some(id) if *id == to => bail!("자기 자신에게는 넘길 수 없어요"),
        Some(id) => shared.member_name(id).with_context(|| format!("넘기는 쪽 `{id}` 세션을 찾을 수 없어요"))?,
    };
    if shared.store.open_task_count()? >= MAX_OPEN_TASKS {
        bail!("끝나지 않은 넘긴 일이 {MAX_OPEN_TASKS}개예요. 더 넘기지 말고 지금 있는 일의 결과를 기다리세요");
    }

    // 넘기는 사람이 지금 하던 업무가 있으면 그 아래에 단다.
    let parent = from.as_deref().and_then(|id| shared.current_task(id));
    let task_id = shared.store.create_task(from.as_deref(), &to, &text, "handoff", parent)?;
    let mut card = text;
    let mut worktree = None;
    if let Some(repo) = repo.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        let base = lock(&shared.members).iter().find(|m| m.id == to).map(|m| PathBuf::from(&m.cwd));
        let base = base.context("맡을 사람의 작업 폴더를 알 수 없어요")?;
        match make_worktree(&PathBuf::from(repo), &base, task_id).await {
            Ok((path, branch)) => {
                let path = path.display().to_string();
                shared.store.set_task_worktree(task_id, &path)?;
                card.push_str(&format!(
                    "\n\n작업 폴더: {path}\n\
                     이 일만을 위해 새로 만든 worktree 다(브랜치 `{branch}`, 원본 저장소 {repo}).\n\
                     - 이 폴더 안에서만 고치고 커밋한다. 원본 저장소의 폴더에서는 브랜치를 바꾸거나 파일을 고치지 않는다.\n\
                     - 원격에 올리거나(push) 다른 브랜치에 합치는 것은 카드에 그렇게 적혀 있을 때만 한다.\n\
                     - 이 폴더를 지우지 않는다. 한 일은 커밋해 둔다. 오래 안 쓰고 커밋 안 한 변경이 없으면 데몬이 폴더를 치운다(브랜치는 남는다)."
                ));
                worktree = Some(path);
            }
            Err(e) => {
                shared.store.finish_task(task_id, "failed", &format!("worktree를 만들지 못했어요: {e:#}"))?;
                shared.task_changed(task_id);
                return Err(e.context("worktree를 만들지 못해서 일을 넘기지 않았어요"));
            }
        }
    }

    if let Some(from_id) = &from
        && let Some(route) = shared.route(from_id)
    {
        let _ = route.send(Cmd::NoteHandoff { task_id, to: to.clone(), text: card.clone() });
    }
    shared.task_changed(task_id);
    let _ = target.send(Cmd::Assigned { task_id, from, from_name, text: card });
    shared.send_to(conn_id, ServerMsg::Assigned { task_id, to, worktree });
    Ok(())
}

/// `<작업 폴더>/worktrees/task-<번호>` 에 새 브랜치 `nh/task-<번호>` 로 worktree 를 만든다.
///
/// 오래 안 쓴 것은 `tidy` 가 지운다(바로가기를 먼저 끊고, 커밋 안 한 변경이 있으면 두고, 브랜치는 남긴다).
async fn make_worktree(repo: &std::path::Path, base: &std::path::Path, task_id: i64) -> Result<(PathBuf, String)> {
    if !repo.is_dir() {
        bail!("저장소 폴더가 없어요: {}", repo.display());
    }
    let folder = base.join("worktrees");
    std::fs::create_dir_all(&folder)?;
    let path = folder.join(format!("task-{task_id}"));
    if path.exists() {
        bail!("이미 있는 폴더예요: {}", path.display());
    }
    let branch = format!("godambi/task-{task_id}");
    let mut command = tokio::process::Command::new("git");
    command.arg("-C").arg(repo).args(["worktree", "add", "-b", &branch]).arg(&path).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(Duration::from_secs(120), command.output())
        .await
        .context("git worktree add가 2분 안에 끝나지 않았어요")?
        .context("git을 실행하지 못했어요")?;
    if !output.status.success() {
        bail!("git worktree add 실패: {}", String::from_utf8_lossy(&output.stderr).trim());
    }
    Ok((path, branch))
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn git(dir: &std::path::Path, args: &[&str]) {
        let status = tokio::process::Command::new("git").arg("-C").arg(dir).args(args).output().await.unwrap();
        assert!(status.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&status.stderr));
    }

    #[tokio::test]
    async fn 업무마다_새_worktree_를_만든다() {
        let root = std::env::temp_dir().join(format!("nh-worktree-test-{}", uuid::Uuid::new_v4()));
        let repo = root.join("repo");
        let base = root.join("work");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&base).unwrap();
        git(&repo, &["init", "-q"]).await;
        std::fs::write(repo.join("a.txt"), "하나").unwrap();
        git(&repo, &["add", "."]).await;
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "첫 커밋"]).await;

        let (path, branch) = make_worktree(&repo, &base, 7).await.unwrap();
        assert_eq!(branch, "godambi/task-7");
        assert_eq!(path, base.join("worktrees").join("task-7"));
        assert_eq!(std::fs::read_to_string(path.join("a.txt")).unwrap(), "하나");
        // 같은 번호로 다시 만들 수 없고, 저장소가 아니면 이유를 말한다.
        assert!(make_worktree(&repo, &base, 7).await.unwrap_err().to_string().contains("이미 있는"));
        assert!(make_worktree(&base, &base, 8).await.unwrap_err().to_string().contains("git worktree add 실패"));
        assert!(make_worktree(&root.join("없음"), &base, 9).await.unwrap_err().to_string().contains("저장소 폴더가 없어요"));

        // 원본 저장소의 브랜치는 그대로다.
        let head = tokio::process::Command::new("git").arg("-C").arg(&repo).args(["status", "--porcelain"]).output().await.unwrap();
        assert!(head.stdout.is_empty());
        std::fs::remove_dir_all(&root).ok();
    }
}
