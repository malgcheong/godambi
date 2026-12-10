//! 분류기: 「시키기」 칸에 쓴 말을 맞는 세션으로 보낸다. 맞는 세션이 없으면 새로 만든다.
//!
//! 분류기는 일을 계획하거나 나누지 않는다. 세션 목록(이름, 한 줄 설명, 최근 일)을 보고
//! 「어느 세션 / 새 세션」만 고른다. 정말 갈리면(그럴듯한 세션이 둘 이상이거나, 이어서인지 새 일인지 반반이면)
//! 보내지 않고 후보를 화면에 돌려 사용자에게 묻는다(사용자 결정 11-19: 잘못 만든 새 세션이 쌓이는 것보다 한 번 묻는 게 낫다).
//! 세션은 그 주제의 전문가로 혼자 끝까지 일하고, 나눠서 할 일은 스스로 서브에이전트로 돌린다.

use crate::{
    config::MemberConfig,
    member::{self, Cmd, Shared},
    oneshot, roster,
};
use anyhow::{Result, bail};
use nh_proto::{Engine, Look, MemberStatus, RouteChoice, ServerMsg};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

/// 분류에 쓰는 모델(사용자 결정 11-19: 정확도가 우선이라 Opus).
pub(crate) const MODEL: &str = "claude-opus-5-5";
/// 새 세션의 기본 모델.
pub const SESSION_MODEL: &str = "claude-opus-5-5";
/// 세션마다 보여 주는 최근 업무 수.
const RECENT_PER_SESSION: usize = 4;
/// 한 주제(원래 세션 + 갈래)의 최대 세션 수. 사용자가 직접 복제하면 원본 말고 셋까지.
const MAX_FAMILY: usize = 4;
/// 바쁜 세션을 저절로 복제할 때의 한도. 모르는 사이에 넷이 돌지 않게 직접 복제보다 하나 적다.
const AUTO_FAMILY: usize = 3;
/// 갈래 세션의 표시 파일: 어느 세션에서 갈라졌는지(맨 처음 세션 id).
pub(crate) const FORK_OF_FILE: &str = "FORK_OF";
/// 갈라질 때 원래 세션이 하고 있던 일(「이름\n일」). 갈래의 대화 기록 끝에 그 일이 끝나지 않은 채 남아 있다.
pub(crate) const FORK_BUSY_FILE: &str = "FORK_BUSY";
/// 되물을 때 보여 주는 후보 세션 수(「새 세션」 은 화면이 늘 덧붙인다).
const MAX_CHOICES: usize = 3;

/// 세션 색(유령 몸 색). 번호 순서대로 돌려 쓴다.
const PALETTE: [&str; 10] =
    ["#7aa7ff", "#ff8fab", "#7fd1a8", "#ffc46b", "#b39bff", "#5fd0d8", "#ff9f6b", "#a8d672", "#f28fd0", "#9fb4c7"];

#[derive(Debug, Deserialize, PartialEq)]
struct Decision {
    /// 기존 세션 id, "new", 또는 "ask"(정하지 못해 사용자에게 묻는다).
    session: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    /// new·ask 일 때 새 세션을 띄울 서랍 열쇠(있는 서랍이거나 새로 지은 열쇠).
    #[serde(default)]
    drawer: String,
    /// new·ask 일 때 새 세션이 자기 주제 말고 같이 쓸 주제들(있는 서랍 열쇠만).
    #[serde(default)]
    also: Vec<String>,
    /// "ask" 일 때의 후보 세션들(그럴듯한 순서).
    #[serde(default)]
    choices: Vec<RawChoice>,
}

#[derive(Debug, Deserialize, PartialEq)]
struct RawChoice {
    session: String,
    #[serde(default)]
    why: String,
}

/// 「묻기」 답의 후보를 정리한다: 실제로 있는 세션만(`name_of` 가 이름을 주는 것), 같은 세션은 한 번, 최대 [`MAX_CHOICES`] 개.
fn ask_choices(d: &Decision, name_of: impl Fn(&str) -> Option<String>) -> Vec<RouteChoice> {
    let mut out: Vec<RouteChoice> = Vec::new();
    for raw in &d.choices {
        let id = raw.session.trim();
        if out.len() >= MAX_CHOICES || out.iter().any(|c| c.member_id == id) {
            continue;
        }
        if let Some(name) = name_of(id) {
            out.push(RouteChoice { member_id: id.to_owned(), name, why: clip(raw.why.trim(), 60) });
        }
    }
    out
}

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// 말 하나를 보낸다. `target` 이 없으면 분류기가 고르고, "new" 면 새 세션, 그 밖에는 그 세션 id.
pub async fn route(shared: &Arc<Shared>, conn_id: u64, text: String, target: Option<String>, model: Option<nh_proto::RouteModel>) -> Result<()> {
    let text = text.trim().to_owned();
    let model = model.map(|m| nh_proto::RouteModel { engine: m.engine, model: m.model.trim().to_owned() });
    // 사람이 고른 도구·모델로 새 세션을 만들 때 넘긴다. 없으면 「설정」 의 새 세션 도구·모델.
    let chosen_engine = model.as_ref().map(|m| (m.engine, Some(m.model.clone())));
    if text.is_empty() {
        bail!("빈 메시지는 보낼 수 없어요");
    }
    let (member_id, created, how) = match target.as_deref().map(str::trim) {
        Some(id) if !id.is_empty() && id != "new" => {
            if shared.route(id).is_none() {
                bail!("`{id}` 세션을 찾을 수 없어요");
            }
            (id.to_owned(), false, "직접 선택".to_owned())
        }
        forced => {
            let force_new = forced == Some("new");
            let decision = decide(shared, &text, force_new).await;
            // 정하지 못했으면 아무 데도 보내지 않고 보낸 화면에 후보를 돌려준다. 고른 답은 target 을 붙여 다시 온다.
            if let Ok(d) = &decision
                && !force_new
                && d.session == "ask"
            {
                let choices = ask_choices(d, |id| shared.route(id).and_then(|_| shared.member_name(id)));
                if !choices.is_empty() {
                    tracing::info!(n = choices.len(), "분류기가 정하지 못해 사용자에게 물어요");
                    shared.send_to(conn_id, ServerMsg::RouteAsk { text, choices });
                    return Ok(());
                }
                // 후보가 하나도 남지 않았으면(없는 id 만 댔으면) 새 주제로 본다.
            }
            match decision {
                Ok(d) if !force_new && d.session != "new" && shared.route(&d.session).is_some() => {
                    // 세션에서 하는 일이 이름과 달라졌으면 분류기가 새 이름을 함께 준다.
                    let mut how = match rename_session(shared, &d.session, &d.name, &d.description) {
                        Ok(Some(old)) => format!("자동 선택 · 이름 바꿈({old} → {})", d.name),
                        Ok(None) => "자동 선택".to_owned(),
                        Err(e) => {
                            tracing::warn!(session = %d.session, "세션 이름 바꾸기 실패: {e:#}");
                            "자동 선택".to_owned()
                        }
                    };
                    // 그 세션이 일하는 중이면 줄 세우지 않는다: 쉬는 갈래로, 없으면 갈래를 새로 친다.
                    let (id, created, why) = spread(shared, &d.session);
                    if let Some(why) = why {
                        how = format!("{how} · {why}");
                    }
                    (id, created, how)
                }
                Ok(d) => {
                    let name = if d.name.is_empty() { fallback_name(&text) } else { d.name.clone() };
                    let picked = pick_drawer(shared, &d, &name);
                    let all = crate::drawer::load(&shared.data_dir);
                    let own = picked.as_ref().map(|p| p.key.as_str()).unwrap_or_default();
                    let also = also_keys(&d.also, own, |k| all.drawers.iter().any(|x| x.key == k));
                    let mut how = if force_new { "새 세션으로".to_owned() } else { "자동 선택 · 새 주제".to_owned() };
                    if !also.is_empty() {
                        // 주제를 여럿 골랐으면 무엇을 골랐는지 알린다(자기 주제 먼저).
                        let name_of = |k: &str| all.drawers.iter().find(|x| x.key == k).map(|x| x.name.clone()).unwrap_or_else(|| k.to_owned());
                        let names: Vec<String> = std::iter::once(own).filter(|k| !k.is_empty()).chain(also.iter().map(String::as_str)).map(name_of).collect();
                        how = format!("{how} · 주제 {}", names.join(" + "));
                    }
                    let id = create_session_in(shared, &name, &d.description, picked.map(|p| p.cwd), also, chosen_engine.clone())?;
                    (id, true, how)
                }
                Err(e) => {
                    // 분류기가 실패하면 새 세션으로 보낸다(일이 사라지는 것보다 낫다).
                    tracing::warn!("분류 실패, 새 세션으로 보내요: {e:#}");
                    let name = fallback_name(&text);
                    let id = create_session_in(shared, &name, "", None, Vec::new(), chosen_engine.clone())?;
                    (id, true, "자동 선택 실패 · 새 세션".to_owned())
                }
            }
        }
    };
    let name = shared.member_name(&member_id).unwrap_or_else(|| member_id.clone());
    let Some(target) = shared.route(&member_id) else { bail!("`{member_id}` 세션을 찾을 수 없어요") };
    let mut how = how;
    if let Some(m) = &model {
        let engine = shared.members().into_iter().find(|x| x.id == member_id).map(|x| x.engine);
        how = match chosen_model_step(engine, m, created) {
            ModelStep::Keep => format!("{how} · 모델 직접 선택({})", m.model),
            ModelStep::Set => {
                // 같은 줄(mpsc)로 가서 모델을 바꾼 뒤 이 말을 받는다. 바꾼 모델은 그 세션에 남는다.
                let _ = target.send(Cmd::SetModel(Some(m.model.clone())));
                format!("{how} · 모델 직접 선택({})", m.model)
            }
            ModelStep::OtherEngine => format!("{how} · 선택한 모델은 다른 제공업체라 세션 모델 그대로"),
        };
    }
    let _ = target.send(Cmd::Send { text: text.clone(), new_task: false });
    // 글은 자르지 않고 그대로 준다: 화면의 「다른 세션으로」 가 이 글을 다시 보낸다.
    shared.broadcast(ServerMsg::Routed { member_id, name, created, how, text });
    Ok(())
}

/// 「시키기」 에서 사람이 모델을 골랐을 때 보낼 세션에 할 일.
#[derive(Debug, PartialEq, Eq)]
enum ModelStep {
    /// 새로 만들면서 이미 그 모델로 만들었다.
    Keep,
    /// 이미 있던 세션(갈래 포함)을 그 모델로 바꾼다.
    Set,
    /// 세션의 도구가 달라 모델을 바꿀 수 없다(도구를 바꾸면 대화를 이어 갈 수 없다).
    OtherEngine,
}

fn chosen_model_step(session_engine: Option<Engine>, chosen: &nh_proto::RouteModel, created: bool) -> ModelStep {
    match session_engine {
        Some(engine) if engine != chosen.engine => ModelStep::OtherEngine,
        _ if created => ModelStep::Keep,
        _ => ModelStep::Set,
    }
}

/// 분류기에게 묻는다.
async fn decide(shared: &Arc<Shared>, text: &str, force_new: bool) -> Result<Decision> {
    let sessions: Vec<(String, String, String)> =
        lock(&shared.members).iter().map(|m| (m.id.clone(), m.name.clone(), m.role.clone())).collect();
    if sessions.is_empty() || force_new {
        return name_only(shared, text).await;
    }
    let recent = shared.store.recent_tasks(200)?;
    let roots: BTreeMap<String, String> = sessions.iter().map(|(id, ..)| (id.clone(), root_of(shared, id))).collect();
    let list = session_list(&sessions, &roots, &recent, crate::store::now_ms());
    let prompt = format!(
        "너는 업무 분류기다. 사용자가 보낸 말을 아래 세션 중 어디로 보낼지만 정한다. 일을 하거나 계획하지 않는다.\n\
         - 같은 프로젝트·같은 일의 연장(이어서, 그거, 아까 그 문제, 같은 화면·같은 기능)이면 그 세션.\n\
         - 「추천대로 가」「응 해줘」「그거 커밋해」 처럼 앞 대화를 받는 짧은 말은, 그 말이 가리킬 만한 세션 중 \
           가장 최근에 말을 주고받은 세션(「마지막 지시」 가 가장 가까운 쪽)으로 보낸다.\n\
         - 다른 프로젝트이거나 따로 할 수 있는 새 일이면 \"new\".\n\
         - 정말 갈리면 \"ask\": 그럴듯한 세션이 둘 이상이거나, 한 세션의 연장인지 새 일인지 반반일 때다. \
           choices 에 후보 세션 id 를 그럴듯한 순서로 최대 {MAX_CHOICES}개, 각각 why(왜 후보인지 한 줄, 40자 안)와 함께 적는다. \
           사용자는 이 후보와 「새 세션」 중에서 고른다. 어느 쪽인지 꽤 확신하면 묻지 말고 정한다 — 묻기는 정말 갈릴 때만.\n\
         - new 나 ask 면 name 과 description(이 세션이 맡을 범위 한 줄)을 짓는다. {NAMING}\n\
         - new 나 ask 면 drawer 도 정한다. {DRAWER_RULE}\n\
         - {ALSO_RULE}\n\
         - 기존 세션이면 name·description 은 보통 빈 문자열로 둔다. 다만 그 세션의 최근 일과 이번 말을 합쳐 볼 때 \
           지금 이름·설명이 하는 일을 더는 설명하지 못하면(주제가 옮겨 갔거나 넓어졌으면) 새 name·description 을 쓴다. \
           같은 뜻으로 말만 바꾸는 개명은 하지 않는다.\n\
         JSON 하나만 출력한다. 설명·코드 블록 없이:\n\
         {{\"session\":\"<세션 id, new, ask 중 하나>\",\"name\":\"...\",\"description\":\"...\",\"drawer\":\"...\",\"also\":[\"<서랍 열쇠>\"],\"choices\":[{{\"session\":\"<세션 id>\",\"why\":\"...\"}}]}}\n\
         choices 는 ask 일 때만 채우고, 아니면 빈 배열로 둔다.\n\n\
         ## 세션\n{list}\n## 서랍\n{drawers}\n## 사용자가 보낸 말\n{msg}\n",
        drawers = drawer_list(shared),
        msg = clip(text, 1500)
    );
    parse_decision(&oneshot::ask(shared, MODEL, &prompt).await?)
}

/// 분류기에게 보여 줄 세션 목록.
///
/// 갈래는 맨 처음 세션과 이름·설명이 같아서 따로 보여 주면 분류기가 「그럴듯한 세션이 둘」 이라며 묻게 된다.
/// 그래서 맨 처음 세션만 보이고, 갈래가 받은 일도 그 세션의 최근 일로 합친다.
/// 고른 뒤 바쁜 세션을 피해 갈래로 나누는 것은 [`spread`] 가 한다.
fn session_list(
    sessions: &[(String, String, String)],
    roots: &BTreeMap<String, String>,
    recent: &[nh_proto::TaskInfo],
    now_ms: i64,
) -> String {
    let root = |id: &str| roots.get(id).cloned().unwrap_or_else(|| id.to_owned());
    let mut list = String::new();
    for (id, name, role) in sessions.iter().filter(|(id, ..)| root(id) == *id) {
        // recent 는 최근 것부터 온다.
        let mine: Vec<&nh_proto::TaskInfo> =
            recent.iter().filter(|t| t.origin == "user" && root(&t.to) == *id).collect();
        let last = mine.first().map(|t| format!(" (마지막 지시 {})", ago(now_ms - t.created_ms))).unwrap_or_default();
        list.push_str(&format!("- {id} 「{name}」: {role}{last}\n"));
        for t in mine.iter().take(RECENT_PER_SESSION) {
            list.push_str(&format!("    · 최근: {}\n", first_line(&t.text, 70)));
        }
    }
    list
}

fn ago(ms: i64) -> String {
    let minutes = ms.max(0) / 60_000;
    match minutes {
        0 => "방금".to_owned(),
        1..=59 => format!("{minutes}분 전"),
        60..=1439 => format!("{}시간 전", minutes / 60),
        _ => format!("{}일 전", minutes / 1440),
    }
}

/// 새 세션 이름 짓는 법. 이름은 이번 질문 하나가 아니라 앞으로 이 세션에 모일 일의 묶음이라,
/// 다음에 같은 프로젝트 일이 왔을 때 분류기가 이름만 보고도 여기로 보낼 수 있어야 한다.
const NAMING: &str = "name 은 이번 질문 하나가 아니라 앞으로 이 세션에 모일 일을 묶는 프로젝트·영역 이름이다(한국어 2~14자, \
     예: \"블로그 서버\", \"옵시디언 볼트\", \"엑셀 QA\"). \"~확인\", \"~방법\" 처럼 이번 질문만 가리키는 이름은 짓지 않는다.";

/// 서랍 고르는 법. 같은 주제를 나중에 다시 꺼냈을 때 같은 서랍을 골라야 그때 쌓인 기억을 이어 쓴다.
const DRAWER_RULE: &str = "drawer 는 새 세션을 띄울 서랍 열쇠다. 서랍은 주제마다 오래 남는 작업 폴더이고, 그 주제의 기억이 서랍에 쌓인다. \
     아래 서랍 중 이 일과 같은 주제의 서랍이 있으면 그 열쇠를 쓴다(세션이 없는 서랍도 고를 수 있다 — 지운 세션의 기억이 거기 남아 있다). \
     맞는 서랍이 없으면 새 열쇠를 짓는다(영문 소문자·숫자·-, 2~24자, 주제를 가리키는 말, 예: \"dating\", \"blog-server\").";

/// 주제를 여럿 고르는 법. 새 세션은 자기 주제(drawer) 하나에서 일하고, 여기 고른 주제의 기억도 같이 읽고 쓴다.
const ALSO_RULE: &str = "이 일이 주제 하나로 끝나지 않고 다른 서랍의 기억도 있어야 할 수 있으면 also 에 그 서랍 열쇠를 적는다\
     (아래 서랍에 있는 열쇠만, drawer 와 다른 것, 최대 3개. 예: 개발 주제의 화면에 식단 기록을 넣는 일이면 식단 기록이 쌓인 서랍). \
     그 서랍의 설명이나 기억 제목이 이 일과 실제로 닿을 때만 적고, 주제 하나로 충분하면 빈 배열로 둔다.";
/// 새 세션에 한 번에 붙이는 주제 수 상한(자기 주제 빼고).
const MAX_ALSO: usize = 3;

/// 분류기가 댄 「같이 쓸 주제」 를 정리한다: 실제로 있는 서랍만, 자기 주제는 빼고, 같은 것은 한 번, 최대 [`MAX_ALSO`] 개.
fn also_keys(raw: &[String], own: &str, exists: impl Fn(&str) -> bool) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in raw {
        let key = crate::drawer::clean_key(key);
        if out.len() >= MAX_ALSO || key == own || out.contains(&key) || !exists(&key) {
            continue;
        }
        out.push(key);
    }
    out
}

/// 분류기에게 보여 줄 서랍 목록: 열쇠, 이름, 설명, 붙어 일하는 세션, 쌓인 기억 제목 몇 개.
fn drawer_list(shared: &Arc<Shared>) -> String {
    let all = crate::drawer::load(&shared.data_dir);
    if all.drawers.is_empty() {
        return "- (아직 없다)\n".to_owned();
    }
    let members = shared.members();
    let home = crate::memory::claude_home();
    let mut list = String::new();
    for d in &all.drawers {
        let on: Vec<String> = members
            .iter()
            .filter(|m| crate::drawer::same_dir(Path::new(&m.cwd), &d.cwd))
            .map(|m| format!("{} 「{}」", m.id, m.name))
            .collect();
        let on = if on.is_empty() { "없음".to_owned() } else { on.join(", ") };
        let titles = home.as_deref().map(|h| crate::memory::titles(h, &d.cwd.to_string_lossy(), 6)).unwrap_or_default();
        let titles = if titles.is_empty() { String::new() } else { format!(" · 기억: {}", titles.join(", ")) };
        list.push_str(&format!("- {} 「{}」: {} · 세션: {on}{titles}\n", d.key, d.name, clip(&d.description, 80)));
    }
    list
}

/// 새 세션을 띄울 서랍. 분류기가 고른 서랍이 없으면 새로 만든다. 만들지 못하면 None(기본 작업 폴더).
fn pick_drawer(shared: &Arc<Shared>, d: &Decision, name: &str) -> Option<crate::drawer::Drawer> {
    let mut key = crate::drawer::clean_key(&d.drawer);
    if !crate::drawer::valid_key(&key) {
        key = format!("topic-{}", crate::store::now_ms() / 1000);
    }
    match crate::drawer::ensure(&shared.data_dir, &shared.session_cwd, &key, name, &d.description) {
        Ok(drawer) => Some(drawer),
        Err(e) => {
            tracing::warn!(%key, "서랍을 정하지 못해 기본 작업 폴더에서 띄워요: {e:#}");
            None
        }
    }
}

/// 새 세션의 이름과 설명만 짓는다.
async fn name_only(shared: &Arc<Shared>, text: &str) -> Result<Decision> {
    let prompt = format!(
        "아래 말로 시작하는 새 업무 세션의 name 과 description(이 세션이 맡을 범위 한 줄)을 짓는다. {NAMING}\n\
         drawer 도 정한다. {DRAWER_RULE}\n\
         {ALSO_RULE}\n\
         JSON 하나만 출력한다: {{\"session\":\"new\",\"name\":\"...\",\"description\":\"...\",\"drawer\":\"...\",\"also\":[\"<서랍 열쇠>\"]}}\n\n\
         ## 서랍\n{}\n## 말\n{}\n",
        drawer_list(shared),
        clip(text, 1500)
    );
    let mut d = parse_decision(&oneshot::ask(shared, MODEL, &prompt).await?)?;
    d.session = "new".into();
    Ok(d)
}

fn parse_decision(answer: &str) -> Result<Decision> {
    let start = answer.find('{').ok_or_else(|| anyhow::anyhow!("JSON 이 없어요"))?;
    let end = answer.rfind('}').ok_or_else(|| anyhow::anyhow!("JSON 이 끝나지 않았어요"))?;
    if end < start {
        bail!("JSON 이 올바르지 않아요");
    }
    let mut d: Decision = serde_json::from_str(&answer[start..=end])?;
    d.session = d.session.trim().to_owned();
    d.name = clip(d.name.trim(), 24);
    d.description = clip(d.description.trim(), 120);
    Ok(d)
}

fn fallback_name(text: &str) -> String {
    clip(&first_line(text, 14), 14)
}

/// 사용자가 화면에서 이름·범위를 직접 고친 세션에 남기는 표시. 있으면 이름을 자동으로 바꾸지 않는다.
pub(crate) const NAME_PINNED_FILE: &str = "NAME_PINNED";
/// 자동으로 붙이는 이름·범위의 글자 수 상한.
const AUTO_NAME_CHARS: usize = 20;
const AUTO_ROLE_CHARS: usize = 80;

/// 세션 이름·설명을 바꾼다(분류기가 새 이름을 줬거나, 세션이 답 끝에 새 이름을 적은 경우). 바뀌었으면 옛 이름을 돌려준다.
/// 사용자가 직접 이름을 고친 세션([`NAME_PINNED_FILE`])은 바꾸지 않는다.
/// 돌고 있는 프로세스는 다시 띄우지 않는다. 지침 파일만 고쳐 두면 다음에 깰 때부터 새 이름으로 읽는다.
pub(crate) fn rename_session(shared: &Arc<Shared>, id: &str, name: &str, description: &str) -> Result<Option<String>> {
    let name = clip(name.trim(), AUTO_NAME_CHARS);
    let description = clip(description.trim(), AUTO_ROLE_CHARS);
    if name.is_empty() || roster::member_dir(&shared.data_dir, id).join(NAME_PINNED_FILE).exists() {
        return Ok(None);
    }
    let Some(mut cfg) = roster::load(&shared.data_dir, &[])?.into_iter().find(|m| m.id == id) else { return Ok(None) };
    if cfg.name == name {
        return Ok(None);
    }
    let before = cfg.clone();
    let old = std::mem::replace(&mut cfg.name, name.clone());
    if !description.is_empty() {
        cfg.role = description.clone();
    }
    cfg.validate()?;
    roster::save(&shared.data_dir, &cfg)?;
    // 지침 앞머리(이름·범위)만 새로 쓰고 뒤에 붙은 글(갈래 지침 등)은 그대로 둔다. 사람이 고친 지침이면 건드리지 않는다.
    let user = shared.user_name.as_deref();
    let persona = roster::read_persona(&shared.data_dir, id);
    if let Some(rest) = persona.strip_prefix(&session_persona(&before, user)) {
        roster::write_persona(&shared.data_dir, id, &format!("{}{rest}", session_persona(&cfg, user)))?;
    }
    // 「어디로 갔는지」 알림이 바로 새 이름을 쓰게 목록도 먼저 고친다(배우는 곧 같은 값으로 다시 맞춘다).
    if let Some(slot) = lock(&shared.members).iter_mut().find(|m| m.id == id) {
        slot.name = cfg.name.clone();
        slot.role = cfg.role.clone();
    }
    if let Some(route) = shared.route(id) {
        let _ = route.send(Cmd::Reconfigure { cfg, respawn: false });
    }
    tracing::info!(%id, %old, new = %name, "세션 이름을 바꿨어요");
    Ok(Some(old))
}

/// 세션이 일하는 중인가(턴, 승인 대기, 뒤에서 도는 작업).
fn busy(shared: &Shared, id: &str) -> bool {
    lock(&shared.members).iter().find(|m| m.id == id).is_some_and(|m| {
        matches!(
            m.status,
            MemberStatus::Starting
                | MemberStatus::Thinking
                | MemberStatus::Responding
                | MemberStatus::UsingTool { .. }
                | MemberStatus::WaitingPermission
                | MemberStatus::Background { .. }
        )
    })
}

/// 이 세션이 속한 주제의 맨 처음 세션(갈래가 아니면 자기 자신).
pub(crate) fn root_of(shared: &Shared, id: &str) -> String {
    std::fs::read_to_string(roster::member_dir(&shared.data_dir, id).join(FORK_OF_FILE))
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty() && shared.route(s).is_some())
        .unwrap_or_else(|| id.to_owned())
}

/// 갈래면 맨 처음 세션 id(그 세션이 아직 있을 때만). 갈래가 아니면 `None`.
pub(crate) fn fork_root(shared: &Shared, id: &str) -> Option<String> {
    let root = root_of(shared, id);
    (root != id).then_some(root)
}

/// 같은 주제의 세션들(맨 처음 세션 먼저, 그다음 갈래 순서).
pub(crate) fn family(shared: &Shared, id: &str) -> Vec<String> {
    let root = root_of(shared, id);
    let ids: Vec<String> = lock(&shared.members).iter().map(|m| m.id.clone()).collect();
    let mut out: Vec<String> = ids.into_iter().filter(|m| root_of(shared, m) == root).collect();
    out.sort_by_key(|m| (m != &root, m.clone()));
    out
}

/// 분류기가 고른 세션이 바쁘면 일을 나눈다. (보낼 세션, 새로 만들었나, 띠에 덧붙일 말)
fn spread(shared: &Arc<Shared>, chosen: &str) -> (String, bool, Option<String>) {
    if !busy(shared, chosen) {
        return (chosen.to_owned(), false, None);
    }
    let name = |id: &str| shared.member_name(id).unwrap_or_else(|| id.to_owned());
    let kin = family(shared, chosen);
    if let Some(free) = kin.iter().find(|id| !busy(shared, id)) {
        return (free.clone(), false, Some(format!("「{}」 세션이 일하는 중이라 쉬는 「{}」 세션으로", name(chosen), name(free))));
    }
    if kin.len() < AUTO_FAMILY {
        match fork_session(shared, chosen) {
            Ok(id) => {
                let why = format!("「{}」 세션이 일하는 중이라 세션을 복제해 「{}」 세션으로", name(chosen), name(&id));
                return (id, true, Some(why));
            }
            Err(e) => tracing::warn!(session = %chosen, "갈래를 만들지 못했어요: {e:#}"),
        }
    }
    (chosen.to_owned(), false, Some("모두 일하는 중이라 줄 서서 기다려요".to_owned()))
}

/// 갈래 세션을 만든다: 지금까지의 대화를 그대로 복사해 새 세션으로 갈라 나간다(처음 띄울 때 `--fork-session`).
/// 이름은 「<맨 처음 세션 이름> 2」, 색은 같은 색을 조금 밝게.
pub fn fork_session(shared: &Arc<Shared>, from: &str) -> Result<String> {
    let Some(source) = roster::load(&shared.data_dir, &[])?.into_iter().find(|m| m.id == from) else {
        bail!("`{from}` 세션을 찾을 수 없어요");
    };
    let root = root_of(shared, from);
    let kin = family(shared, from);
    if kin.len() >= MAX_FAMILY {
        bail!("한 주제에는 복제한 세션을 포함해 {MAX_FAMILY}개까지만 만들 수 있어요");
    }
    let root_name = shared.member_name(&root).unwrap_or_else(|| source.name.clone());
    let taken: Vec<String> = kin.iter().filter_map(|id| shared.member_name(id)).collect();
    let name = (2..)
        .map(|n| format!("{root_name} {n}"))
        .find(|candidate| !taken.contains(candidate))
        .unwrap_or_else(|| format!("{root_name} 2"));
    let base = source.look.as_ref().map(|l| l.top.clone()).unwrap_or_else(|| PALETTE[0].to_owned());
    let session = shared.store.current_session(from)?;
    let id = create_session_with(
        shared,
        NewSession {
            name: &name,
            description: &source.role,
            // 갈래는 원래 세션의 대화를 이어받으니 같은 작업 폴더(같은 서랍)에서 떠야 한다.
            cwd: Some(source.cwd.clone()),
            also_read: source.also_read.clone(),
            color: Some(lighten(&base, 0.35)),
            fork: Some((&root, &root_name, session.as_deref())),
            // 갈래는 원래 세션의 대화를 이어받으니 같은 도구여야 한다(Claude 대화를 Codex 가 이어받지 못한다).
            engine: Some((source.engine, source.model.clone())),
        },
    )?;
    let note = if session.is_some() {
        format!("「{}」에서 복제했어요. 복제한 시점까지의 대화를 기억해요.", source.name)
    } else {
        format!("「{}」의 복제 세션으로 만들었어요(원래 세션이 아직 대화를 시작하지 않아 빈 상태로 시작해요).", source.name)
    };
    if let Some(work) = busy_work(shared, from) {
        let file = roster::member_dir(&shared.data_dir, &id).join(FORK_BUSY_FILE);
        if let Err(e) = std::fs::write(file, format!("{}\n{}", source.name, work.text)) {
            tracing::warn!(fork = %id, "갈라질 때 하던 일을 적지 못했어요: {e:#}");
        }
    }
    if let Some(route) = shared.route(&id) {
        let _ = route.send(Cmd::Note { text: note });
    }
    Ok(id)
}

/// 일하는 중인 세션이 지금 맡은 업무(쉬고 있거나 업무 기록이 없으면 `None`).
fn busy_work(shared: &Shared, id: &str) -> Option<nh_proto::TaskInfo> {
    if !busy(shared, id) {
        return None;
    }
    let task = shared.current_task(id)?;
    shared.store.task_info(task).ok().flatten().filter(|t| t.status == "open")
}

/// 같은 주제의 다른 세션이 지금 하는 일을 알려 주는 글. 갈래와 원래 세션에 일을 보낼 때 앞에 붙인다.
/// 다른 세션이 모두 쉬고 있고 갈라질 때의 기록도 없으면 `None`.
pub(crate) fn kin_preface(shared: &Shared, id: &str, now_ms: i64) -> Option<String> {
    let root = root_of(shared, id);
    let name = |m: &str| shared.member_name(m).unwrap_or_else(|| m.to_owned());
    let mut lines = Vec::new();
    for other in family(shared, id).into_iter().filter(|m| m != id) {
        let Some(work) = busy_work(shared, &other) else { continue };
        let who = if other == root { format!("「{}」(원래 세션)", name(&other)) } else { format!("「{}」", name(&other)) };
        let minutes = ((now_ms - work.created_ms).max(0) / 60_000).max(1);
        lines.push(format!("- {who}: \"{}\" — {minutes}분째", first_line(&work.text, 160)));
    }
    let at_fork = std::fs::read_to_string(roster::member_dir(&shared.data_dir, id).join(FORK_BUSY_FILE))
        .ok()
        .and_then(|s| s.split_once('\n').map(|(n, t)| (n.trim().to_owned(), t.trim().to_owned())))
        .filter(|(_, t)| !t.is_empty());
    if lines.is_empty() && at_fork.is_none() {
        return None;
    }
    let mut out = String::from("[감독 프로그램이 붙인 글이다. 사용자가 쓴 것이 아니다.]\n");
    if !lines.is_empty() {
        out.push_str("같은 주제의 다른 세션이 지금 하고 있는 일이다. 이 일은 네 몫이 아니다. 손대지 말고, 받은 일이 이것과 겹치면 하지 말고 겹친다고 보고하라.\n");
        out.push_str(&lines.join("\n"));
        out.push('\n');
    }
    if let Some((parent, text)) = at_fork {
        out.push_str(&format!(
            "네가 갈라져 나올 때 「{parent}」 가 하던 일: \"{}\"\n\
             대화 기록 끝에 끝나지 않은 채 남은 이 요청은 「{parent}」 가 맡아 하고 있다(이미 끝냈을 수도 있다). 이어서 하거나 마무리하지 마라.\n",
            first_line(&text, 160)
        ));
    }
    out.push_str("사용자가 묻지 않으면 이 글을 따로 보고하지 마라.");
    Some(out)
}

/// `#rrggbb` 를 흰색 쪽으로 `amount` 만큼 섞는다.
fn lighten(color: &str, amount: f32) -> String {
    let hex = color.trim_start_matches('#');
    if hex.len() != 6 {
        return color.to_owned();
    }
    let channel = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(128) as f32;
    let mix = |v: f32| (v + (255.0 - v) * amount).round().clamp(0.0, 255.0) as u8;
    format!("#{:02x}{:02x}{:02x}", mix(channel(0)), mix(channel(2)), mix(channel(4)))
}

struct NewSession<'a> {
    name: &'a str,
    description: &'a str,
    /// 작업 폴더. 없으면 기본 작업 폴더(`session_cwd`).
    cwd: Option<PathBuf>,
    /// 자기 주제 말고 같이 쓸 주제(서랍 열쇠).
    also_read: Vec<String>,
    /// 없으면 번호 순서대로 고른 색.
    color: Option<String>,
    /// 갈래면 (맨 처음 세션 id, 그 이름, 갈라 나갈 Claude 세션 id).
    fork: Option<(&'a str, &'a str, Option<&'a str>)>,
    /// 도구와 모델을 정해 줄 때(갈래는 원래 세션 것). 없으면 「설정」 의 새 세션 도구·모델.
    engine: Option<(Engine, Option<String>)>,
}

/// 새 세션을 만든다: `s<번호>` id, 이름·설명, 색, 전문가 지침. 만든 id 를 돌려준다(시험용, 기본 폴더·도구).
#[cfg(test)]
pub fn create_session(shared: &Arc<Shared>, name: &str, description: &str) -> Result<String> {
    create_session_with(shared, NewSession { name, description, cwd: None, also_read: Vec::new(), color: None, fork: None, engine: None })
}

/// 새 세션을 `cwd`(서랍 폴더)에서 만든다. 없으면 기본 작업 폴더.
/// `engine` 은 「시키기」 에서 직접 고른 도구·모델. 없으면 「설정」 의 새 세션 도구·모델.
pub fn create_session_in(
    shared: &Arc<Shared>,
    name: &str,
    description: &str,
    cwd: Option<PathBuf>,
    also_read: Vec<String>,
    engine: Option<(Engine, Option<String>)>,
) -> Result<String> {
    create_session_with(shared, NewSession { name, description, cwd, also_read, color: None, fork: None, engine })
}

/// 이 id 를 예전에 누가 쓴 적이 있는가: 폴더, 휴지통(`.trash/<id>-<시각>`), 대화·세션 기록 중 하나라도.
fn id_taken(shared: &Shared, id: &str) -> bool {
    if roster::member_dir(&shared.data_dir, id).exists() || roster::in_trash(&shared.data_dir, id) {
        return true;
    }
    // 기록을 못 읽으면 안전하게 쓰인 것으로 본다.
    shared.store.member_id_used(id).unwrap_or(true)
}

fn create_session_with(shared: &Arc<Shared>, new: NewSession<'_>) -> Result<String> {
    let NewSession { name, description, cwd, also_read, color: chosen_color, fork, engine } = new;
    let (engine, model) = engine.unwrap_or_else(|| shared.session_model());
    let next = lock(&shared.members)
        .iter()
        .filter_map(|m| m.id.strip_prefix('s').and_then(|n| n.parse::<u32>().ok()))
        .max()
        .unwrap_or(0)
        + 1;
    // 지운 세션의 폴더·휴지통·대화 기록이 남아 있을 수 있으니, 한 번도 안 쓴 번호까지 넘긴다.
    // 다시 쓰면 새 세션이 옛 대화를 화면에 띄우고 옛 Claude 세션까지 이어받는다.
    let mut number = next;
    while id_taken(shared, &format!("s{number}")) {
        number += 1;
    }
    let id = format!("s{number}");
    let name = if name.trim().is_empty() { format!("세션 {number}") } else { name.trim().to_owned() };
    let color = chosen_color.unwrap_or_else(|| PALETTE[(number as usize - 1) % PALETTE.len()].to_owned());
    let color = color.as_str();
    let cfg = MemberConfig {
        id: id.clone(),
        name: name.clone(),
        role: if description.trim().is_empty() { "이 주제의 일을 맡는다".into() } else { description.trim().to_owned() },
        cwd: cwd.unwrap_or_else(|| shared.session_cwd.clone()),
        engine,
        model,
        inherit_mcp: false,
        chrome: false,
        approval: shared.session_approval(),
        also_read,
        look: Some(Look {
            skin: color.into(),
            hair: color.into(),
            hair_style: "short".into(),
            top: color.into(),
            bottom: color.into(),
            shoes: color.into(),
            long_sleeves: false,
            glasses: false,
            height: 1.0,
            props: Vec::new(),
            species: None,
        }),
        bubbles: BTreeMap::new(),
    };
    cfg.validate()?;
    roster::save(&shared.data_dir, &cfg)?;
    let mut persona = session_persona(&cfg, shared.user_name.as_deref());
    if let Some((root, root_name, session)) = fork {
        let dir = roster::member_dir(&shared.data_dir, &id);
        std::fs::write(dir.join(FORK_OF_FILE), root)?;
        if let Some(session) = session {
            std::fs::write(dir.join(member::FORK_FROM_FILE), session)?;
        }
        persona.push_str(&fork_rules(root_name));
    }
    roster::write_persona(&shared.data_dir, &id, &persona)?;
    let state = shared.store.load_member_state(&id).unwrap_or_default();
    lock(&shared.members).push(member::initial_member(&cfg, state));
    // 갈래는 맨 끝이 아니라 같은 주제 세션들 바로 뒤에 둔다(세션 줄에서 형제끼리 붙어 보이게).
    if let Some((root, ..)) = fork {
        let kin = family(shared, root);
        let mut members = lock(&shared.members);
        let last = members.iter().rposition(|m| m.id != id && kin.contains(&m.id));
        if let (Some(last), Some(at)) = (last, members.iter().position(|m| m.id == id)) {
            let me = members.remove(at);
            let to = (last + 1).min(members.len());
            members.insert(to, me);
        }
    }
    crate::team::start_actor(shared, cfg);
    let ids: Vec<String> = lock(&shared.members).iter().map(|m| m.id.clone()).collect();
    roster::save_order(&shared.data_dir, &ids)?;
    shared.broadcast(shared.hello());
    tracing::info!(%id, %name, "새 세션을 만들었어요");
    Ok(id)
}

/// 세션의 지침: 이 주제의 전문가로 혼자 끝까지 한다.
/// `user` 는 config.toml 의 user_name. 있으면 사용자를 그 이름으로 부른다.
pub fn session_persona(cfg: &MemberConfig, user: Option<&str>) -> String {
    let (who, ask) = match user {
        Some(name) => (format!("사용자는 {name}{}. ", copula(name)), format!("{name}{} 정할 것", subject(name))),
        None => (String::new(), "정할 것".to_owned()),
    };
    format!(
        "# {name}\n\n\
         너는 「{name}」 업무를 맡은 전문가 세션이다. 맡은 범위: {role}\n\
         {who}이 주제의 일은 처음부터 끝까지 네가 한다. 다른 세션에 넘기지 않는다.\n\n\
         ## 일하는 방식\n\n\
         - 고치기 전에 먼저 읽는다. 추측으로 고치지 않는다.\n\
         - 서로 상관없는 일이 여럿이면 서브에이전트(Agent 툴)로 동시에 돌리고 결과만 모은다. 몇 분짜리 읽기·찾기는 직접 한다.\n\
         - \"됐다\" 고 말하려면 이번에 직접 돌려 본 결과(빌드·테스트·실행)가 있어야 한다. 확인 못 한 것은 확인 못 했다고 쓴다.\n\
         - 사용자가 시킨 범위 안에서만 한다. 배포·운영 DB·공유 브랜치 push·삭제처럼 되돌리기 어려운 일은 시킨 경우에만 한다.\n\
         - 여러 세션이 같은 저장소 작업 트리를 쓸 수 있다. 브랜치를 바꾸지 말고 필요하면 git worktree 로 따로 뜬다. \
           커밋은 내가 고친 경로만(`git commit -- <경로>`), `git add .`·`reset --hard`·`stash` 는 쓰지 않는다. \
           worktree 에서 한 일은 커밋해 둔다. 오래 안 쓴 깨끗한 worktree 는 데몬이 지운다(브랜치는 남으니 다시 띄우면 된다).\n\
         - 비밀번호·키·토큰 값은 글에 적지 않는다. 어디에 있는지만 적는다.\n\n\
         ## 보고하는 법\n\n\
         - 첫 줄: 무슨 일에 대한 답인지와 지금 상태(끝났어 / 하는 중 / 정해 줘야 해).\n\
         - 사용자는 중간 과정을 보지 않았다고 생각하고 쓴다. 처음 나오는 용어는 한 줄로 푼다.\n\
         - 숫자는 무엇 중 몇 개인지, 좋은 건지 나쁜 건지 같이 쓴다.\n\
         - 커밋 해시·파일 경로·로그 번호 같은 근거는 맨 아래 「근거」 에 모은다.\n\
         - 이번 일로 자동 메모리에 새로 적거나 고치거나 지운 기억이 있으면 「근거」 바로 위에 `기억한 것: <기억 제목> — <한 줄>` 로 적는다. 없으면 적지 않는다.\n\
         - 기억 파일을 쓰거나 고칠 때는 머리말 바로 아래에 `<!-- 사람용 요약 -->` 와 `<!-- /사람용 요약 -->` 사이로 사람이 읽을 요약을 같이 적고 고친다. \
           해요체로 2~4줄, 줄마다 60자 안쪽, 핵심과 까닭만(경로·명령·해시·비밀값은 빼고). 노트 화면은 이것을 먼저 보이고 원본은 눌러서 본다.\n\
         - 사용자가 정해야 할 것은 맨 끝 `## {ask}` 아래에 질문으로 쓴다(안마다 어떻게 되는지 + 추천 하나).\n\
         - 한국어로, 반말 없이 담백하게.\n",
        name = cfg.name,
        role = cfg.role,
    )
}

/// 이름 끝 글자에 받침이 있는가(한글만 본다. 한글이 아니면 받침 없음으로 친다).
fn has_final(name: &str) -> bool {
    match name.chars().last() {
        Some(c @ '가'..='힣') => (c as u32 - 0xAC00) % 28 != 0,
        _ => false,
    }
}

/// 「민수다 / 지민 박이다」.
fn copula(name: &str) -> &'static str {
    if has_final(name) { "이다" } else { "다" }
}

/// 「민수가 / 지민 박이」.
fn subject(name: &str) -> &'static str {
    if has_final(name) { "이" } else { "가" }
}

/// 갈래 세션에 덧붙이는 지침.
/// 갈래 지침 맨 앞 줄. 갈래가 원래 세션이 되면 이 줄부터 끝까지 지운다(fold::merge).
pub(crate) const FORK_RULES_HEAD: &str = "\n## 너는 갈래다\n";

fn fork_rules(root_name: &str) -> String {
    format!(
        "\n## 너는 갈래다\n\n\
         너는 「{root_name}」 세션이 바쁠 때 갈라져 나온 갈래다. 갈라진 때까지의 대화는 기억하지만, 그 뒤로 원래 세션과 다른 갈래가 \
         한 일은 모른다. 지금 이 순간에도 같은 폴더·같은 저장소에서 일하고 있을 수 있다.\n\n\
         - 이번에 받은 일만 한다. 원래 세션이 하던 일을 이어서 하거나 마무리하지 않는다.\n\
         - 일을 받을 때 앞에 「다른 세션이 지금 하고 있는 일」 목록이 붙어 오면, 그 일은 하지 않는다. \
           받은 일이 그것과 겹치면 손대지 말고 겹친다고 보고한다.\n\
         - 저장소 파일을 고쳐야 하면 먼저 `git worktree add` 로 따로 떠서 거기서 고친다. 원래 작업 트리에서 직접 고치지 않는다.\n\
         - 같은 파일을 원래 세션도 고치고 있을 수 있다고 보고, 커밋 전에 `git status` 와 `git log -1` 로 남이 바꾼 것이 없는지 본다.\n"
    )
}

fn first_line(text: &str, max: usize) -> String {
    clip(text.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim(), max)
}

fn clip(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max { text.to_owned() } else { format!("{}…", chars[..max].iter().collect::<String>()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 고른_모델은_같은_도구_세션에만_건다() {
        let fable = nh_proto::RouteModel { engine: Engine::Claude, model: "claude-fable-5-2".into() };
        assert_eq!(chosen_model_step(Some(Engine::Claude), &fable, false), ModelStep::Set);
        assert_eq!(chosen_model_step(Some(Engine::Claude), &fable, true), ModelStep::Keep);
        assert_eq!(chosen_model_step(Some(Engine::Codex), &fable, false), ModelStep::OtherEngine);
    }

    #[test]
    fn 같이_쓸_주제는_있는_것만_자기_주제_빼고_셋까지() {
        let have = ["ops", "dev", "english", "housing", "dating"];
        let raw: Vec<String> = ["Ops", "dev", "ops", "nope", "english", "housing", "dating"].iter().map(|s| s.to_string()).collect();
        assert_eq!(also_keys(&raw, "dev", |k| have.contains(&k)), vec!["ops", "english", "housing"]);
        assert!(also_keys(&[], "dev", |_| true).is_empty());
        let d = parse_decision("{\"session\":\"new\",\"name\":\"대시보드\",\"drawer\":\"dev\",\"also\":[\"ops\"]}").unwrap();
        assert_eq!(d.also, vec!["ops"]);
        assert!(parse_decision("{\"session\":\"new\"}").unwrap().also.is_empty());
    }

    #[test]
    fn 분류_답을_읽는다() {
        let d = parse_decision("결과:\n```json\n{\"session\":\"s2\",\"name\":\"\",\"description\":\"\"}\n```").unwrap();
        assert_eq!(d.session, "s2");
        let d = parse_decision("{\"session\":\"new\",\"name\":\"  블로그 배포  \",\"description\":\"블로그 서버에 배포\"}").unwrap();
        assert_eq!((d.session.as_str(), d.name.as_str()), ("new", "블로그 배포"));
        assert!(parse_decision("모르겠어요").is_err());
    }

    fn task(id: i64, to: &str, origin: &str, text: &str, created_ms: i64) -> nh_proto::TaskInfo {
        serde_json::from_value(serde_json::json!({
            "id": id, "from": null, "to": to, "text": text, "status": "done", "result": null, "worktree": null,
            "origin": origin, "parent": null, "tools": 0, "created_ms": created_ms, "ended_ms": null,
        }))
        .unwrap()
    }

    #[test]
    fn 갈래는_맨_처음_세션으로_묶어_보인다() {
        let s = |id: &str, name: &str| (id.to_owned(), name.to_owned(), "레포 개발".to_owned());
        let sessions = [s("s4", "개발"), s("s5", "배포"), s("s6", "개발 2")];
        let roots: BTreeMap<String, String> =
            [("s4", "s4"), ("s5", "s5"), ("s6", "s4")].map(|(a, b)| (a.to_owned(), b.to_owned())).into();
        let min = 60_000;
        // 최근 것부터.
        let recent = [
            task(3, "s6", "user", "설정창 커밋해 줘", 100 * min),
            task(2, "s5", "handoff", "넘긴 일은 안 보인다", 99 * min),
            task(1, "s4", "user", "승인 기본값 바꾸기", 40 * min),
        ];
        let list = session_list(&sessions, &roots, &recent, 103 * min);
        assert!(!list.contains("s6"), "{list}");
        assert!(list.contains("- s4 「개발」: 레포 개발 (마지막 지시 3분 전)"), "{list}");
        // 갈래가 받은 일이 맨 처음 세션의 최근 일로, 최근 것부터.
        let s4 = list.find("s4").unwrap();
        let (a, b) = (list.find("설정창 커밋해 줘").unwrap(), list.find("승인 기본값 바꾸기").unwrap());
        assert!(s4 < a && a < b, "{list}");
        assert!(list.contains("- s5 「배포」: 레포 개발\n"), "{list}");
        assert!(!list.contains("넘긴 일"), "{list}");
    }

    #[test]
    fn 지난_시간을_읽기_쉽게() {
        assert_eq!(ago(-5), "방금");
        assert_eq!(ago(30_000), "방금");
        assert_eq!(ago(5 * 60_000), "5분 전");
        assert_eq!(ago(125 * 60_000), "2시간 전");
        assert_eq!(ago(3 * 1440 * 60_000), "3일 전");
    }

    #[test]
    fn 묻기_후보는_있는_세션만_한_번씩() {
        let d = parse_decision(
            "{\"session\":\"ask\",\"name\":\"리포트 화면\",\"description\":\"\",\"choices\":[\
             {\"session\":\"s2\",\"why\":\"같은 리포트 화면\"},{\"session\":\"s9\",\"why\":\"없는 세션\"},\
             {\"session\":\"new\",\"why\":\"새 일\"},{\"session\":\" s2 \",\"why\":\"중복\"},\
             {\"session\":\"s3\"},{\"session\":\"s4\",\"why\":\"넷째\"},{\"session\":\"s5\",\"why\":\"다섯째\"}]}",
        )
        .unwrap();
        assert_eq!(d.session, "ask");
        let known = |id: &str| ["s2", "s3", "s4", "s5"].contains(&id).then(|| format!("이름{id}"));
        let choices = ask_choices(&d, known);
        let ids: Vec<&str> = choices.iter().map(|c| c.member_id.as_str()).collect();
        assert_eq!(ids, ["s2", "s3", "s4"]);
        assert_eq!((choices[0].name.as_str(), choices[0].why.as_str()), ("이름s2", "같은 리포트 화면"));
        assert_eq!(choices[1].why, "");
        // 후보가 없거나(옛 모양의 답) 모두 없는 세션이면 빈 목록 → 새 주제로 간다.
        let old = parse_decision("{\"session\":\"s2\",\"name\":\"\",\"description\":\"\"}").unwrap();
        assert!(old.choices.is_empty());
        assert!(ask_choices(&d, |_| None).is_empty());
    }

    #[test]
    fn 지침에_이름과_범위가_들어간다() {
        let cfg = MemberConfig {
            id: "s1".into(),
            name: "엑셀 QA 정리".into(),
            role: "QA 시트 처리".into(),
            cwd: std::env::temp_dir(),
            engine: Default::default(),
            model: None,
            inherit_mcp: false,
            chrome: false,
            approval: nh_proto::Approval::Auto,
            also_read: Vec::new(),
            look: None,
            bubbles: BTreeMap::new(),
        };
        let text = session_persona(&cfg, None);
        assert!(text.starts_with("# 엑셀 QA 정리"));
        assert!(text.contains("QA 시트 처리"));
        assert!(text.contains("서브에이전트"));
        assert!(text.contains("`기억한 것: "));
        assert!(text.contains("<!-- 사람용 요약 -->"));
        assert!(!text.contains("dambi assign") && !text.contains("일을 넘기는 법"));
        // 공개판: 특정 사람 이름을 박아 두지 않는다.
        assert!(text.contains("`## 정할 것`") && !text.contains("가 정할 것") && text.contains("이 주제의 일은") && !text.contains("다. 이 주제의"));
        let named = session_persona(&cfg, Some("민수"));
        assert!(named.contains("사용자는 민수다. ") && named.contains("`## 민수가 정할 것`"));
        let named = session_persona(&cfg, Some("지민 박"));
        assert!(named.contains("사용자는 지민 박이다. ") && named.contains("`## 지민 박이 정할 것`"));
        assert!(session_persona(&cfg, Some("Alex")).contains("`## Alex가 정할 것`"));
    }

    #[test]
    fn 갈래_색은_밝게() {
        assert_eq!(lighten("#000000", 0.5), "#808080");
        assert_eq!(lighten("#7aa7ff", 0.0), "#7aa7ff");
        assert_eq!(lighten("이상한값", 0.3), "이상한값");
        assert!(fork_rules("블로그 서버").contains("worktree"));
    }

    #[test]
    fn 이름이_없으면_첫_줄로() {
        assert_eq!(fallback_name("\n  블로그 배포해줘 그리고 확인도\n둘째 줄"), "블로그 배포해줘 그리고 확…");
    }
}
