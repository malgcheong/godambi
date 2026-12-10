//! 갈래 합치기: 일을 끝내고 오래 쉰 갈래 세션을 닫고, 한 일을 원래 세션에 넘긴다.
//!
//! 갈래는 원래 세션이 바쁠 때 갈라져 나온다(router::spread). 그대로 두면 탭이 쌓이고, 원래 세션은 갈래가 한 일을 모른다.
//! 그래서 갈래가 [`IDLE`] 동안 쉬면(사용자 결정 11-21: 30분)
//!   1. 갈래가 받은 일과 마지막 보고를 몇 줄로 묶어 원래 세션 폴더의 [`FOLDED_FILE`] 에 덧붙이고,
//!   2. 원래 세션의 대화에 안내 한 줄을 남기고,
//!   3. 갈래를 없앤다(폴더는 `members/.trash` 로 옮겨지고 대화 기록은 저장소에 남는다).
//!
//! 원래 세션은 다음 일을 받을 때 그 묶음을 앞에 붙여 받는다(member::start_turn). 쉬는 세션을 깨워 사용량을 쓰지 않으려고
//! 바로 보내지 않는다. 갈래에게 정리를 따로 시키지도 않는다(이미 남은 기록에서 뽑는다).
//!
//! 합치지 않는 경우: 일하는 중·승인 대기·백그라운드 작업 중, 끝나지 않은 넘긴 일이 있음, 그 갈래를 대상으로 한 예약이 있음,
//! 갈래가 띄운 worktree 에 커밋하지 않은 변경이 있음.
//! 갈래가 「정할 것」 을 묻고 답을 못 받았어도 합친다(사용자 결정 11-21). 그 질문은 묶음에 남아 원래 세션이 이어 묻고,
//! 답은 원래 세션에 하면 된다. 보고가 길어 잘라야 할 때도 「정할 것」 부분은 남긴다.
//!
//! 사용자가 직접 합칠 수도 있다([`merge`], 화면의 「합치기」 단추나 세션 칩 끌어 놓기). 기다리지 않고 바로, 갈래가 아닌
//! 세션끼리도 합친다(사용자 결정 11-21). 같은 묶음을 넘기고, 합친 세션에 걸린 예약은 받는 세션으로 옮긴다.
//! 화면은 먼저 [`merge_plan`] 으로 받는 일 수·같은 주제인지·막는 이유를 받아 확인 카드에 보여 준 뒤 확정한다.
//!
//! 직접 합친 것은 [`UNDO_WINDOW`] 동안 되돌릴 수 있다([`unmerge`]). 합칠 때 되돌리는 데 필요한 것(명부 자리, 닫은 엔진 세션,
//! 옮긴 예약, 다시 이은 갈래, 받는 세션에 덧붙인 묶음)을 합쳐진 세션 폴더의 [`UNDO_FILE`] 에 적어 두고, 폴더째 휴지통으로 간다.
//! 파일로 남기므로 데몬을 다시 띄워도 되돌릴 수 있다. 쉬어서 저절로 합쳐진 갈래는 되돌리기 대상이 아니다.

use crate::{
    member::{Cmd, Shared},
    roster, router,
    store::now_ms,
    schedule, team,
};
use anyhow::{bail, Context as _, Result};
use nh_proto::{ChatItem, ChatItemKind, MemberStatus, MergeUndo};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

/// 이만큼 쉬면 합친다.
pub const IDLE: Duration = Duration::from_secs(30 * 60);
/// 원래 세션 폴더에 쌓이는 합친 갈래의 묶음. 다음 턴 앞에 붙고 지워진다.
pub const FOLDED_FILE: &str = "FOLDED_IN";
/// 답을 못 받은 질문이 있는 갈래의 묶음에 붙는 줄. 원래 세션이 이어서 물어보게 한다.
const ASKED_LINE: &str =
    "답을 못 받은 「정할 것」 이 있음 — 마지막 보고 끝의 질문을 사용자에게 이어서 물어볼 것(답은 이 세션으로 온다).";
/// 직접 합친 뒤 이만큼은 되돌릴 수 있다.
pub const UNDO_WINDOW: Duration = Duration::from_secs(30 * 60);
/// 합쳐진 세션 폴더(휴지통으로 간다)에 남기는 되돌리기 기록.
pub const UNDO_FILE: &str = "MERGE_UNDO.json";
/// 복제한 세션이 모두 합쳐진 뒤 원본에게 시키는 정리. 넘겨받은 묶음이 이 글 앞에 붙어 간다.
pub const RECAP_REQUEST: &str = "[감독 프로그램이 보낸 글이다. 사용자가 쓴 것이 아니다.]\n\
    네가 바쁠 때 갈라져 나간 복제 세션이 모두 닫혀 이 세션 하나로 합쳐졌다. 위에 붙은 묶음이 그 세션들이 받은 일과 마지막 보고다. \
    너는 이 주제의 원본 세션이니 사용자에게 한 번 정리해 보고하라.\n\
    - 세션마다 무슨 일을 받았고 어떻게 끝났는지 한두 줄씩. 네가 그동안 한 일도 같이 적는다.\n\
    - 서로 겹치거나 어긋난 것(같은 파일을 고쳤다, 결론이 다르다, 합치지 않은 브랜치·worktree 가 남았다)이 있으면 적는다. \
      필요하면 읽기 전용으로 확인하되(git status, git log, git worktree list 등) 새로 고치거나 합치거나 지우지는 않는다.\n\
    - 답을 못 받은 「정할 것」 은 모아서 끝에 다시 묻는다.\n\
    - 남은 일이 있으면 무엇인지만 적는다. 시키지 않은 일을 이어서 하지 않는다.\n\
    묶음에 없는 것을 지어내지 말고, 확인하지 못한 것은 그렇다고 적는다. 짧게 쓴다.";
const TICK: Duration = Duration::from_secs(60);
/// 갈래 대화에서 읽는 최근 항목 수(툴 호출이 섞여 있어 넉넉히).
const READ_ITEMS: u32 = 3000;
/// 묶음에 넣는 받은 일의 수, 한 줄 길이, 마지막 보고 길이.
const MAX_REQUESTS: usize = 8;
const REQUEST_CHARS: usize = 160;
const REPORT_CHARS: usize = 1800;

pub async fn run(shared: Arc<Shared>) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        tick(&shared, now_ms()).await;
    }
}

async fn tick(shared: &Arc<Shared>, now: i64) {
    for member in shared.members() {
        let Some(root) = router::fork_root(shared, &member.id) else { continue };
        if !matches!(member.status, MemberStatus::Idle | MemberStatus::Offline | MemberStatus::Failed { .. }) {
            continue;
        }
        match plan(shared, &member.id, &member.cwd, now).await {
            Ok(Ok(bundle)) => {
                let title = format!("### 갈래 「{}」", member.name);
                if let Err(e) = fold(shared, &member.id, &member.name, &root, &title, &bundle, "", None) {
                    tracing::warn!(member = %member.id, "갈래를 합치지 못했어요: {e:#}");
                }
            }
            Ok(Err(why)) => tracing::debug!(member = %member.id, "갈래를 아직 합치지 않아요: {why}"),
            Err(e) => tracing::warn!(member = %member.id, "갈래를 살피지 못했어요: {e:#}"),
        }
    }
}

/// 합쳐도 되면 원래 세션에 넘길 묶음, 아니면 그 이유.
async fn plan(shared: &Shared, id: &str, cwd: &str, now: i64) -> Result<std::result::Result<String, String>> {
    let items = shared.store.recent_items(id, READ_ITEMS)?;
    let quiet = now - last_active(shared, id, &items);
    if quiet < IDLE.as_millis() as i64 {
        return Ok(Err(format!("{}분째 쉬는 중", quiet / 60_000)));
    }
    if shared.store.schedules()?.iter().any(|(s, _)| s.member_id == id) {
        return Ok(Err("이 갈래에 걸린 예약이 있음".into()));
    }
    if let Some(why) = blocker(shared, id, cwd, &items).await? {
        return Ok(Err(why));
    }
    Ok(Ok(bundle(&items, &format!("{}분 쉬고 닫힘.", quiet / 60_000))))
}

/// 마지막으로 무언가 한 때(대화 항목, 없으면 갈래가 만들어진 때).
fn last_active(shared: &Shared, id: &str, items: &[ChatItem]) -> i64 {
    let born = std::fs::metadata(roster::member_dir(&shared.data_dir, id).join(router::FORK_OF_FILE))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as i64);
    items.last().map_or(born, |item| item.ts_ms.max(born))
}

/// 자동이든 직접이든 합치면 안 되는 이유: 끝나지 않은 넘긴 일, 커밋하지 않은 변경이 있는 worktree.
async fn blocker(shared: &Shared, id: &str, cwd: &str, items: &[ChatItem]) -> Result<Option<String>> {
    if shared.store.open_handoffs_of(id)? > 0 {
        return Ok(Some("끝나지 않은 넘긴 일이 있음".into()));
    }
    for path in worktrees(items, Path::new(cwd)) {
        if dirty(&path).await {
            return Ok(Some(format!("커밋하지 않은 변경이 있는 worktree: {}", path.display())));
        }
    }
    Ok(None)
}

/// 「합치기」 확인 카드에 보여 줄 것.
#[derive(Debug, Clone, PartialEq)]
pub struct MergePlan {
    /// 둘이 같은 주제(원래 세션과 그 갈래들)인가.
    pub same_topic: bool,
    /// 넘어갈 받은 일의 수(묶음에는 최근 [`MAX_REQUESTS`] 개까지).
    pub requests: usize,
    /// 지금 합칠 수 없으면 그 이유.
    pub blocked: Option<String>,
}

/// 사용자가 `from` 을 `into` 에 합치려 한다. 합치지는 않고 확인 카드에 보여 줄 것을 돌려준다.
pub async fn merge_plan(shared: &Shared, from: &str, into: &str) -> Result<MergePlan> {
    let items = shared.store.recent_items(from, READ_ITEMS)?;
    Ok(MergePlan {
        same_topic: router::root_of(shared, from) == router::root_of(shared, into),
        requests: requests(&items).len(),
        blocked: merge_blocker(shared, from, into, &items).await?,
    })
}

async fn merge_blocker(shared: &Shared, from: &str, into: &str, items: &[ChatItem]) -> Result<Option<String>> {
    let members = shared.members();
    let Some(source) = members.iter().find(|m| m.id == from) else { bail!("세션 `{from}` 를 찾을 수 없어요") };
    if !members.iter().any(|m| m.id == into) {
        bail!("`{into}` 세션을 찾을 수 없어요");
    }
    if from == into {
        return Ok(Some("같은 세션끼리는 합칠 수 없어요".into()));
    }
    if !matches!(source.status, MemberStatus::Idle | MemberStatus::Offline | MemberStatus::Failed { .. }) {
        return Ok(Some(format!("「{}」 세션이 일하는 중이에요. 끝난 뒤에 합쳐 주세요", source.name)));
    }
    blocker(shared, from, &source.cwd, items).await
}

/// 합치기를 되돌리는 데 필요한 것. 합쳐진 세션 폴더의 [`UNDO_FILE`] 에 적는다.
#[derive(Debug, Default, Serialize, Deserialize)]
struct UndoRecord {
    from: String,
    name: String,
    into: String,
    at_ms: i64,
    /// 명부에서 있던 자리.
    position: usize,
    /// 합칠 때 열려 있던 엔진 세션. 되돌리면 다시 열어 이어받는다.
    session: Option<String>,
    /// `into` 로 옮긴 예약 번호.
    schedules: Vec<i64>,
    /// `from` 을 원래 세션으로 두었다가 다시 이은 갈래들.
    forks: Vec<ForkUndo>,
    /// `into` 의 [`FOLDED_FILE`] 에 덧붙인 글 그대로. 아직 남아 있으면 되돌릴 때 뺀다.
    handed: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct ForkUndo {
    id: String,
    /// 갈래 표시에 새로 적은 원래 세션. `None` 이면 이 갈래가 원래 세션이 되어 표시를 지웠다.
    wrote: Option<String>,
    /// 원래 세션이 되면서 성격 글에서 뗀 갈래 지침.
    rules: Option<String>,
    /// 같이 지운 「갈라질 때 하던 일」 기록.
    busy: Option<String>,
}

/// 사용자가 `from` 을 `into` 에 합친다. 쉬었는지 기다리지 않고, 갈래가 아니어도 된다.
/// `from` 의 묶음을 `into` 에 넘기고, `from` 의 예약을 `into` 로 옮기고, `from` 을 원래 세션으로 둔 갈래들을 다시 잇고, `from` 을 없앤다.
/// 되돌릴 수 있는 마지막 시각을 돌려준다([`unmerge`]).
pub async fn merge(shared: &Arc<Shared>, from: &str, into: &str) -> Result<Option<i64>> {
    let items = shared.store.recent_items(from, READ_ITEMS)?;
    if let Some(why) = merge_blocker(shared, from, into, &items).await? {
        bail!("{why}");
    }
    let name = shared.member_name(from).unwrap_or_else(|| from.to_owned());
    let last = last_active(shared, from, &items);
    let when = if last > 0 { format!("(마지막 활동 {}분 전)", (now_ms() - last) / 60_000) } else { String::new() };
    let head = format!("사용자가 직접 이 세션으로 합침{when}. 이 세션이 맡던 일은 이제 네가 이어 맡는다.");
    let at_ms = now_ms();
    let mut undo = UndoRecord {
        from: from.to_owned(),
        name: name.clone(),
        into: into.to_owned(),
        at_ms,
        position: shared.members().iter().position(|m| m.id == from).unwrap_or(usize::MAX),
        session: shared.store.current_session(from).unwrap_or(None),
        schedules: shared.store.schedule_ids_of(from)?,
        ..Default::default()
    };
    let moved = shared.store.move_schedules(from, into)?;
    undo.forks = regroup(shared, from, into)?;
    let mut extra = String::new();
    if moved > 0 {
        extra.push_str(&format!(" 걸려 있던 예약 {moved}개도 이 세션으로 옮겼어요."));
    }
    fold(shared, from, &name, into, &format!("### 합친 세션 「{name}」"), &bundle(&items, &head), &extra, Some(undo))?;
    if moved > 0 {
        schedule::broadcast(shared);
    }
    Ok(Some(at_ms + UNDO_WINDOW.as_millis() as i64))
}

/// `from` 을 원래 세션으로 둔 갈래들이 `from` 이 없어진 뒤에도 한 주제로 묶이게 한다.
/// `into` 가 `from` 의 갈래면 `into` 가 새 원래 세션이 되고(갈래 지침을 뗀다), 아니면 `into` 의 원래 세션을 따른다.
/// 바꾼 것을 돌려준다(되돌리기 기록).
fn regroup(shared: &Shared, from: &str, into: &str) -> Result<Vec<ForkUndo>> {
    let into_root = router::root_of(shared, into);
    let new_root = if into_root == from { into.to_owned() } else { into_root };
    let mut changed = Vec::new();
    for member in shared.members() {
        if member.id == from {
            continue;
        }
        let dir = roster::member_dir(&shared.data_dir, &member.id);
        let file = dir.join(router::FORK_OF_FILE);
        if std::fs::read_to_string(&file).map(|s| s.trim() == from).unwrap_or(false) {
            if member.id == new_root {
                std::fs::remove_file(&file)?;
                let busy_file = dir.join(router::FORK_BUSY_FILE);
                let busy = std::fs::read_to_string(&busy_file).ok();
                let _ = std::fs::remove_file(busy_file);
                let persona = roster::read_persona(&shared.data_dir, &member.id);
                let mut rules = None;
                if let Some(at) = persona.find(router::FORK_RULES_HEAD) {
                    rules = Some(persona[at..].to_owned());
                    roster::write_persona(&shared.data_dir, &member.id, &persona[..at])?;
                }
                changed.push(ForkUndo { id: member.id.clone(), wrote: None, rules, busy });
            } else {
                std::fs::write(&file, &new_root)?;
                changed.push(ForkUndo { id: member.id.clone(), wrote: Some(new_root.clone()), rules: None, busy: None });
            }
        }
    }
    Ok(changed)
}

#[allow(clippy::too_many_arguments)]
fn fold(
    shared: &Arc<Shared>,
    id: &str,
    name: &str,
    root: &str,
    title: &str,
    bundle: &str,
    extra: &str,
    undo: Option<UndoRecord>,
) -> Result<()> {
    use std::io::Write as _;
    let file = roster::member_dir(&shared.data_dir, root).join(FOLDED_FILE);
    let mut handed = format!("{title}\n{bundle}\n\n");
    // 없어질 세션이 앞서 넘겨받아 아직 다음 턴에 쓰지 않은 묶음도 같이 넘긴다(폴더와 함께 사라지지 않게).
    if let Ok(pending) = std::fs::read_to_string(roster::member_dir(&shared.data_dir, id).join(FOLDED_FILE)) {
        if !pending.trim().is_empty() {
            handed.push_str(&format!("{}\n\n", pending.trim()));
        }
    }
    let mut out = std::fs::OpenOptions::new().create(true).append(true).open(&file)?;
    out.write_all(handed.as_bytes())?;
    drop(out);
    // 되돌리기 기록은 없어질 세션 폴더에 둔다. 폴더째 휴지통으로 가고, 되돌릴 때 거기서 읽는다.
    if let Some(mut undo) = undo {
        undo.handed = handed;
        let path = roster::member_dir(&shared.data_dir, id).join(UNDO_FILE);
        if let Err(e) = serde_json::to_vec_pretty(&undo).map_err(anyhow::Error::from).and_then(|body| Ok(std::fs::write(&path, body)?)) {
            tracing::warn!(member = %id, "되돌리기 기록을 남기지 못했어요: {e:#}");
        }
    }
    // 원본의 복제였고 이것이 마지막이면, 원본이 한 번 정리해 보고하게 한다.
    let last_fork = router::fork_root(shared, id).as_deref() == Some(root) && router::family(shared, root).len() == 2;
    if let Some(route) = shared.route(root) {
        let ask = if bundle.contains(ASKED_LINE) { " 그 세션이 물은 「정할 것」은 이 세션에 답하면 돼요." } else { "" };
        let why = if title.starts_with("### 갈래") {
            format!("「{name}」 세션(복제한 세션)이 {}분 넘게 쉬어서 이 세션으로 합쳤어요.", IDLE.as_secs() / 60)
        } else {
            format!("「{name}」 세션을 이 세션으로 합쳤어요.")
        };
        let next = if last_fork { "" } else { " 받은 일과 마지막 보고는 다음 일을 시킬 때 함께 넘겨요." };
        let _ = route.send(Cmd::Note { text: format!("{why}{next}{extra}{ask}") });
    }
    team::remove_member(shared, id)?;
    tracing::info!(fork = %id, %root, "쉬는 갈래를 원래 세션으로 합쳤어요");
    if last_fork {
        if let Some(route) = shared.route(root) {
            let _ = route.send(Cmd::Recap);
        }
    }
    Ok(())
}

/// 휴지통에서 이 세션의 되돌리기 기록을 찾는다(가장 최근에 치운 것).
fn undo_record(data_dir: &Path, from: &str) -> Option<(PathBuf, UndoRecord)> {
    roster::trashed(data_dir, from).into_iter().find_map(|(path, _)| {
        let record: UndoRecord = serde_json::from_slice(&std::fs::read(path.join(UNDO_FILE)).ok()?).ok()?;
        (record.from == from).then_some((path, record))
    })
}

/// 지금 되돌릴 수 있는 합치기들(화면이 「되돌리기」 단추를 띄운다).
pub fn undoable(data_dir: &Path, now: i64) -> Vec<MergeUndo> {
    let window = UNDO_WINDOW.as_millis() as i64;
    let mut found = Vec::new();
    for (path, name) in roster::trash_entries(data_dir) {
        // 폴더 이름 끝의 치운 시각으로 먼저 거른다(오래된 휴지통 폴더는 열어 보지 않는다).
        let Some(trashed_at) = name.rsplit_once('-').and_then(|(_, at)| at.parse::<i64>().ok()) else { continue };
        if now - trashed_at > window {
            continue;
        }
        let Some(record) = std::fs::read(path.join(UNDO_FILE)).ok().and_then(|b| serde_json::from_slice::<UndoRecord>(&b).ok()) else {
            continue;
        };
        if now - record.at_ms > window || roster::member_dir(data_dir, &record.from).exists() {
            continue;
        }
        found.push(MergeUndo { from: record.from, into: record.into, name: record.name, until_ms: record.at_ms + window });
    }
    found.sort_by_key(|u| u.until_ms);
    found
}

/// 직접 합쳤던 세션 `from` 을 되돌린다. 받았던 세션 id 와 되돌린 세션 이름을 돌려준다.
///
/// 폴더를 휴지통에서 꺼내 명부의 원래 자리에 넣고, 닫았던 엔진 세션을 다시 열어 대화를 이어받게 하고,
/// 옮긴 예약과 다시 이은 갈래를 원래대로 돌리고, 받은 세션에 덧붙인 묶음을 뺀다.
/// 받은 세션이 그 묶음을 이미 읽었으면(다음 턴에 써 버렸으면) 그 일은 맡지 않는다는 글을 대신 남긴다.
/// 엔진 세션을 다시 열지 못하면(합칠 때 열린 세션이 없었거나 엔진이 그 세션을 잃었으면) 최근 대화만 넘겨받아 새로 시작한다.
pub fn unmerge(shared: &Arc<Shared>, from: &str) -> Result<(String, String)> {
    let data_dir = &shared.data_dir;
    let Some((trash, record)) = undo_record(data_dir, from) else {
        bail!("되돌릴 합치기 기록이 없어요");
    };
    if now_ms() - record.at_ms > UNDO_WINDOW.as_millis() as i64 {
        bail!("합친 지 {}분이 지나 되돌릴 수 없어요", UNDO_WINDOW.as_secs() / 60);
    }
    let home = roster::member_dir(data_dir, from);
    if home.exists() || shared.members().iter().any(|m| m.id == from) {
        bail!("같은 id(`{from}`)의 세션이 다시 생겨 되돌릴 수 없어요");
    }
    std::fs::rename(&trash, &home).with_context(|| format!("{} 폴더를 되돌려 놓지 못했어요", trash.display()))?;
    let cfg = match roster::read_member(data_dir, from) {
        Ok(cfg) => cfg,
        Err(e) => {
            let _ = std::fs::rename(&home, &trash);
            return Err(e);
        }
    };
    let _ = std::fs::remove_file(home.join(UNDO_FILE));

    // 닫았던 엔진 세션을 다시 연다. 다시 띄운 구성원이 그 세션을 이어받는다.
    if let Some(session) = &record.session {
        match shared.store.reopen_session(from, session) {
            Ok(true) => {}
            Ok(false) => tracing::warn!(member = %from, "닫았던 세션을 다시 열지 못했어요. 새 대화로 시작해요"),
            Err(e) => tracing::warn!(member = %from, "닫았던 세션을 다시 열지 못했어요: {e:#}"),
        }
    }

    // 갈래 묶임을 원래대로. 그 사이 다르게 바뀐 것은 건드리지 않는다.
    for fork in &record.forks {
        let dir = roster::member_dir(data_dir, &fork.id);
        if !dir.is_dir() {
            continue;
        }
        let file = dir.join(router::FORK_OF_FILE);
        let now_points = std::fs::read_to_string(&file).ok().map(|s| s.trim().to_owned());
        match &fork.wrote {
            Some(wrote) if now_points.as_deref() == Some(wrote.as_str()) => std::fs::write(&file, from)?,
            None if now_points.is_none() => {
                std::fs::write(&file, from)?;
                if let Some(busy) = &fork.busy {
                    std::fs::write(dir.join(router::FORK_BUSY_FILE), busy)?;
                }
                let persona = roster::read_persona(data_dir, &fork.id);
                if let Some(rules) = fork.rules.as_deref().filter(|_| !persona.contains(router::FORK_RULES_HEAD)) {
                    roster::write_persona(data_dir, &fork.id, &format!("{persona}{rules}"))?;
                }
            }
            _ => {}
        }
    }

    let moved = shared.store.return_schedules(&record.schedules, &record.into, from)?;

    // 받은 세션에 덧붙인 묶음을 뺀다. 이미 읽고 지웠으면 그 일은 맡지 않는다는 글을 남긴다.
    let into_alive = shared.members().iter().any(|m| m.id == record.into);
    if into_alive {
        let file = roster::member_dir(data_dir, &record.into).join(FOLDED_FILE);
        let text = std::fs::read_to_string(&file).unwrap_or_default();
        let unread = !record.handed.is_empty() && text.contains(&record.handed);
        if unread {
            let rest = text.replacen(&record.handed, "", 1);
            if rest.trim().is_empty() {
                let _ = std::fs::remove_file(&file);
            } else {
                std::fs::write(&file, rest)?;
            }
        } else {
            use std::io::Write as _;
            let mut out = std::fs::OpenOptions::new().create(true).append(true).open(&file)?;
            write!(
                out,
                "### 되돌린 합치기 「{name}」\n사용자가 「{name}」 을 이 세션에 합쳤던 것을 되돌렸다(잘못 합친 것). \
                 앞서 넘겨받은 「{name}」 의 받은 일과 마지막 보고는 네 몫이 아니다. 이어 맡지 말고, 그 세션이 다시 맡는다.\n\n",
                name = record.name
            )?;
        }
        if let Some(route) = shared.route(&record.into) {
            let schedules = if moved > 0 { format!(" 옮겨 왔던 예약 {moved}개도 돌려보냈어요.") } else { String::new() };
            let _ = route.send(Cmd::Note { text: format!("「{}」 합치기를 되돌렸어요. 그 세션이 다시 열렸어요.{schedules}", record.name) });
        }
    }

    team::restore_member(shared, cfg, record.position)?;
    if let Some(route) = shared.route(from) {
        let _ = route.send(Cmd::Note { text: "합치기를 되돌려 이 세션을 다시 열었어요. 하던 대화를 이어서 하면 돼요.".into() });
    }
    if moved > 0 {
        schedule::broadcast(shared);
    }
    Ok((record.into, record.name))
}

/// 원래 세션이 받을 묶음: 갈래가 받은 일(최근 것부터 몇 개)과 마지막 보고.
/// 받은 일(사용자가 시킨 것, 넘겨받은 것)을 한 줄씩.
fn requests(items: &[ChatItem]) -> Vec<String> {
    items
        .iter()
        .filter_map(|item| match &item.kind {
            ChatItemKind::UserText { text } => Some(format!("- {}", first_line(text, REQUEST_CHARS))),
            ChatItemKind::Handoff { text, result: false, to, .. } if *to == item.member_id => {
                Some(format!("- (넘겨받은 일) {}", first_line(text, REQUEST_CHARS)))
            }
            _ => None,
        })
        .collect()
}

/// 받는 세션에 넘길 묶음. `head` 는 첫 줄(어떻게 닫혔는지).
fn bundle(items: &[ChatItem], head: &str) -> String {
    let mut requests = requests(items);
    let dropped = requests.len().saturating_sub(MAX_REQUESTS);
    let requests = requests.split_off(dropped);
    let report = items.iter().rev().find_map(|item| match &item.kind {
        ChatItemKind::AssistantText { text } => Some(clip_keeping_ask(text.trim(), REPORT_CHARS)),
        _ => None,
    });
    let mut text = format!("{head}\n");
    if asked_unanswered(items) {
        text.push_str(ASKED_LINE);
        text.push('\n');
    }
    if requests.is_empty() {
        text.push_str("받은 일: 없음\n");
    } else {
        text.push_str(&format!("받은 일{}:\n{}\n", if dropped > 0 { format!("(앞의 {dropped}개 생략)") } else { String::new() }, requests.join("\n")));
    }
    text.push_str(&format!("마지막 보고:\n{}", report.as_deref().unwrap_or("없음")));
    text
}

/// 마지막 답이 사용자에게 정할 것을 물었고, 그 뒤로 사용자 글이 없다.
fn asked_unanswered(items: &[ChatItem]) -> bool {
    for item in items.iter().rev() {
        match &item.kind {
            ChatItemKind::UserText { .. } => return false,
            ChatItemKind::AssistantText { text } => return text.contains("정할 것"),
            _ => {}
        }
    }
    false
}

/// 갈래가 명령으로 만든 worktree 폴더들(`git ... worktree add [옵션] <경로>`). 상대 경로는 작업 폴더 기준.
fn worktrees(items: &[ChatItem], cwd: &Path) -> Vec<PathBuf> {
    let mut paths = Vec::new();
    for item in items {
        let ChatItemKind::ToolCall { input, .. } = &item.kind else { continue };
        let Some(command) = input.get("command").and_then(|c| c.as_str()) else { continue };
        for path in worktree_paths(command) {
            let path = PathBuf::from(&path);
            let path = if path.is_absolute() { path } else { cwd.join(path) };
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
    }
    paths
}

/// 명령 글에서 `worktree add` 뒤의 경로를 뽑는다. 값을 받는 옵션(-b, -B, --reason)은 값까지 건너뛴다.
pub(crate) fn worktree_paths(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = command;
    while let Some(at) = rest.find("worktree add") {
        rest = &rest[at + "worktree add".len()..];
        let mut words = split_words(rest).into_iter();
        while let Some(word) = words.next() {
            match word.as_str() {
                "-b" | "-B" | "--reason" => {
                    words.next();
                }
                w if w.starts_with('-') => {}
                w => {
                    if !w.contains('$') && !w.contains('{') {
                        out.push(w.to_owned());
                    }
                    break;
                }
            }
        }
    }
    out
}

/// 한 줄(명령 하나) 안의 낱말을 따옴표를 벗겨 나눈다. 줄 끝이나 `;`·`&&`·`|` 에서 멈춘다.
pub(crate) fn split_words(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut word = String::new();
    let mut quote: Option<char> = None;
    for c in text.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            Some(_) => word.push(c),
            None if c == '"' || c == '\'' => quote = Some(c),
            None if c == '\n' || c == ';' || c == '&' || c == '|' => break,
            None if c.is_whitespace() => {
                if !word.is_empty() {
                    words.push(std::mem::take(&mut word));
                }
            }
            None => word.push(c),
        }
    }
    if !word.is_empty() {
        words.push(word);
    }
    words
}

/// 폴더가 git 작업 트리이고 커밋하지 않은 변경이 있으면 참. 폴더가 없거나 git 이 실패하면 거짓(지운 worktree 는 상관없다).
/// 추적하지 않는 바로가기(세션이 원본의 `node_modules` 를 걸어 둔 것 등)는 변경으로 치지 않는다([`crate::tidy::changes`]).
async fn dirty(path: &Path) -> bool {
    if !path.is_dir() {
        return false;
    }
    match crate::tidy::changes(path).await {
        Ok(changes) => !changes.is_empty(),
        // 30초 안에 못 끝나면 모르는 것이니 합치지 않는 쪽으로.
        Err(e) => e.to_string().contains(crate::tidy::TIMEOUT_MARK),
    }
}

/// 원래 세션의 다음 턴 앞에 붙일 글. 묶음이 없으면 `None`. 보낸 뒤 [`clear_folded`] 로 지운다.
pub fn folded_preface(data_dir: &Path, member_id: &str) -> Option<String> {
    let text = std::fs::read_to_string(roster::member_dir(data_dir, member_id).join(FOLDED_FILE)).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| {
        format!(
            "[감독 프로그램이 붙인 글이다. 사용자가 쓴 것이 아니다.]\n\
             다른 세션이 닫히면서 한 일을 이 세션에 넘겼다(네가 바쁠 때 갈라져 나간 갈래가 오래 쉬었거나, 사용자가 직접 합쳤다). \
             아래는 그 세션이 받은 일과 마지막 보고다. \
             같은 저장소를 고쳤을 수 있으니 관련된 일을 할 때 참고하라. 사용자가 묻지 않으면 이 글을 따로 보고하지 마라.\n\n{text}"
        )
    })
}

pub fn clear_folded(data_dir: &Path, member_id: &str) {
    let _ = std::fs::remove_file(roster::member_dir(data_dir, member_id).join(FOLDED_FILE));
}

fn first_line(text: &str, max: usize) -> String {
    clip(text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or(""), max)
}

/// 보고를 max 자 안으로 줄이되, 끝의 「정할 것」 부분(그 제목 줄부터 끝까지)은 되도록 남긴다.
/// 그 부분이 max 의 절반을 넘으면 그것도 잘린다.
pub(crate) fn clip_keeping_ask(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let Some(at) = text.rfind("정할 것") else { return clip(text, max) };
    let start = text[..at].rfind('\n').map_or(0, |i| i + 1);
    let ask = clip(text[start..].trim_end(), max / 2);
    // 사이의 "\n…\n" 3자와 앞부분을 자를 때 붙는 "…" 1자.
    let room = max.saturating_sub(ask.chars().count() + 4);
    format!("{}\n…\n{ask}", clip(text[..start].trim_end(), room))
}

fn clip(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max { text.to_owned() } else { format!("{}…", chars[..max].iter().collect::<String>()) }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    fn item(kind: ChatItemKind) -> ChatItem {
        ChatItem { id: 0, member_id: "s9".into(), ts_ms: 0, kind }
    }
    fn user(t: &str) -> ChatItem {
        item(ChatItemKind::UserText { text: t.into() })
    }
    fn answer(t: &str) -> ChatItem {
        item(ChatItemKind::AssistantText { text: t.into() })
    }

    #[test]
    fn worktree_경로를_뽑는다() {
        assert_eq!(worktree_paths("git -C D:/repo worktree add -b nh/x D:/repo-wt main"), vec!["D:/repo-wt"]);
        assert_eq!(worktree_paths("git worktree add --detach \"C:\\a b\\wt\" HEAD && cd x"), vec!["C:\\a b\\wt"]);
        assert_eq!(worktree_paths("git worktree add ../wt\ngit worktree add -B y ../wt2"), vec!["../wt", "../wt2"]);
        assert!(worktree_paths("git worktree list").is_empty());
        assert!(worktree_paths("git worktree add $env:TEMP\\wt").is_empty());
    }

    #[test]
    fn 정할_것을_묻고_답이_없으면_기다린다() {
        assert!(asked_unanswered(&[user("해 줘"), answer("끝났어\n## 정할 것\n- 할까요?")]));
        assert!(!asked_unanswered(&[answer("## 정할 것"), user("추천대로 가"), answer("했어요")]));
        assert!(!asked_unanswered(&[user("해 줘"), answer("끝났어요")]));
        assert!(!asked_unanswered(&[]));
    }

    #[test]
    fn 묶음에는_받은_일과_마지막_보고가_들어간다() {
        let mut items: Vec<ChatItem> = (1..=10).map(|n| user(&format!("일 {n}\n둘째 줄"))).collect();
        items.push(answer("첫 보고"));
        items.push(answer("마지막 보고\n근거"));
        let text = bundle(&items, "31분 쉬고 닫힘.");
        assert!(text.starts_with("31분 쉬고 닫힘."));
        assert!(text.contains("(앞의 2개 생략)"));
        assert!(text.contains("- 일 3\n") && text.contains("- 일 10\n") && !text.contains("- 일 2\n"));
        assert!(!text.contains("둘째 줄"));
        assert!(text.ends_with("마지막 보고:\n마지막 보고\n근거"));
        assert!(bundle(&[], "x").contains("받은 일: 없음"));
    }

    pub(crate) fn test_shared(dir: &Path) -> Arc<Shared> {
        let (bus, _) = tokio::sync::broadcast::channel(64);
        Arc::new(Shared {
            store: Arc::new(crate::store::Store::in_memory().unwrap()),
            bus,
            members: std::sync::Mutex::new(Vec::new()),
            routes: std::sync::Mutex::new(Default::default()),
            rate_limit: std::sync::Mutex::new(None),
            codex_rate_limit: std::sync::Mutex::new(None),
            current_tasks: std::sync::Mutex::new(Default::default()),
            models: Vec::new(),
            web: Default::default(),
            data_dir: dir.to_path_buf(),
            claude: PathBuf::from("claude-not-used"),
            git_bash: None,
            nh: None,
            port: 0,
            rotate_tokens: 0,
            reports_dir: dir.join("reports"),
            session_cwd: dir.join("work"),
            session_approval: Default::default(),
            session_model: Default::default(),
            user_name: None,
            push_relay: None,
        })
    }

    fn ids(shared: &Shared) -> Vec<String> {
        shared.members().into_iter().map(|m| m.id).collect()
    }

    fn set_busy(shared: &Shared, id: &str, text: Option<&str>) {
        let status = if text.is_some() { nh_proto::MemberStatus::Thinking } else { nh_proto::MemberStatus::Idle };
        if let Some(m) = shared.members.lock().unwrap().iter_mut().find(|m| m.id == id) {
            m.status = status;
        }
        if let Some(text) = text {
            let task = shared.store.create_task(None, id, text, "user", None).unwrap();
            shared.current_tasks.lock().unwrap().insert(id.to_owned(), task);
        }
    }

    #[tokio::test]
    async fn 세션이_적은_새_이름으로_바꾸되_갈래_지침과_고정은_지킨다() {
        let dir = std::env::temp_dir().join(format!("nh-title-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let root = router::create_session(&shared, "개발", "공개 배포 준비").unwrap();
        let fork = router::fork_session(&shared, &root).unwrap();
        assert_eq!(shared.member_name(&fork).as_deref(), Some("개발 2"));

        // 갈래 이름을 하는 일로 바꾼다. 지침 앞머리만 바뀌고 갈래 지침은 남는다.
        let old = router::rename_session(&shared, &fork, "캐릭터 문 삭제", "캐릭터를 문에 끌어 지우기").unwrap();
        assert_eq!(old.as_deref(), Some("개발 2"));
        assert_eq!(shared.member_name(&fork).as_deref(), Some("캐릭터 문 삭제"));
        let persona = roster::read_persona(&dir, &fork);
        assert!(persona.starts_with("# 캐릭터 문 삭제\n"), "{persona}");
        assert!(persona.contains("맡은 범위: 캐릭터를 문에 끌어 지우기") && persona.contains("너는 갈래다"), "{persona}");
        // 같은 이름이면 아무것도 하지 않는다. 긴 이름은 자른다.
        assert_eq!(router::rename_session(&shared, &fork, "캐릭터 문 삭제", "").unwrap(), None);
        router::rename_session(&shared, &root, "아주아주아주아주아주아주아주 긴 이름입니다", "").unwrap();
        assert_eq!(shared.member_name(&root).unwrap().chars().count(), 21);

        // 사용자가 이름을 직접 고친 세션은 자동으로 바꾸지 않는다.
        std::fs::write(roster::member_dir(&dir, &fork).join(router::NAME_PINNED_FILE), "").unwrap();
        assert_eq!(router::rename_session(&shared, &fork, "다른 이름", "").unwrap(), None);
        assert_eq!(shared.member_name(&fork).as_deref(), Some("캐릭터 문 삭제"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 새_세션은_설정의_도구를_쓰고_갈래는_원래_도구를_따른다() {
        use nh_proto::Engine;
        let dir = std::env::temp_dir().join(format!("nh-engine-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let load = |id: &str| roster::load(&dir, &[]).unwrap().into_iter().find(|m| m.id == id).unwrap();
        // 아무것도 안 고르면 예전처럼 Claude 와 기본 세션 모델.
        let claude = router::create_session(&shared, "기본", "").unwrap();
        assert_eq!((load(&claude).engine, load(&claude).model.as_deref()), (Engine::Claude, Some(router::SESSION_MODEL)));
        assert_eq!(shared.settings().session_model.as_deref(), Some(router::SESSION_MODEL));

        // Codex 를 고르면 새 세션이 Codex 기본 모델로 뜬다.
        *shared.session_model.lock().unwrap() = (Engine::Codex, None);
        let codex = router::create_session(&shared, "챗지피티", "").unwrap();
        assert_eq!((load(&codex).engine, load(&codex).model), (Engine::Codex, None));

        // 갈래는 설정이 아니라 원래 세션의 도구를 따른다.
        let fork = router::fork_session(&shared, &claude).unwrap();
        assert_eq!((load(&fork).engine, load(&fork).model.as_deref()), (Engine::Claude, Some(router::SESSION_MODEL)));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 갈래는_원래_세션이_하는_일을_안다() {
        let dir = std::env::temp_dir().join(format!("nh-kin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let root = router::create_session(&shared, "개발", "설명").unwrap();
        let now = now_ms();
        // 다른 세션이 쉬고 있으면 붙일 글이 없다.
        assert_eq!(router::kin_preface(&shared, &root, now), None);
        let idle_fork = router::fork_session(&shared, &root).unwrap();
        assert_eq!(router::kin_preface(&shared, &idle_fork, now), None, "쉬는 세션에서 갈라지면 기록하지 않는다");

        // 원래 세션이 일하는 중에 갈라지면: 지금 하는 일과 갈라질 때 하던 일을 둘 다 안다.
        set_busy(&shared, &root, Some("공개판 태그 빌드 점검\n자세히"));
        let fork = router::fork_session(&shared, &root).unwrap();
        let text = router::kin_preface(&shared, &fork, now).unwrap();
        assert!(text.contains("- 「개발」(원래 세션): \"공개판 태그 빌드 점검\""), "{text}");
        assert!(text.contains("네가 갈라져 나올 때 「개발」 가 하던 일: \"공개판 태그 빌드 점검\""), "{text}");
        assert!(!text.contains("자세히"));
        // 먼저 쉬던 갈래도 이제 원래 세션이 하는 일을 안다(갈라질 때 기록은 없다).
        let text = router::kin_preface(&shared, &idle_fork, now).unwrap();
        assert!(text.contains("공개판 태그 빌드 점검") && !text.contains("갈라져 나올 때"));

        // 원래 세션이 일을 마쳐도, 대화 끝에 남은 그 요청은 이어 하지 말라는 말은 남는다.
        set_busy(&shared, &root, None);
        let text = router::kin_preface(&shared, &fork, now).unwrap();
        assert!(!text.contains("원래 세션)") && text.contains("이어서 하거나 마무리하지 마라"));

        // 원래 세션도 갈래가 하는 일을 안다.
        set_busy(&shared, &fork, Some("README 영어 요약"));
        let text = router::kin_preface(&shared, &root, now).unwrap();
        assert!(text.contains("- 「개발 3」: \"README 영어 요약\""), "{text}");
        assert!(roster::read_persona(&dir, &fork).contains("다른 세션이 지금 하고 있는 일"));

        // 갈래가 원래 세션이 되면 갈라질 때 기록도 지운다.
        merge(&shared, &root, &fork).await.unwrap();
        assert!(!roster::member_dir(&dir, &fork).join(router::FORK_BUSY_FILE).exists());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 쉬는_갈래를_원래_세션으로_합친다() {
        let dir = std::env::temp_dir().join(format!("nh-fold-e2e-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let root = router::create_session(&shared, "주제", "설명").unwrap();
        let done = router::fork_session(&shared, &root).unwrap();
        let asking = router::fork_session(&shared, &root).unwrap();
        shared.store.insert_item(&done, ChatItemKind::UserText { text: "탭 줄 고쳐 줘\n자세히".into() }).unwrap();
        shared.store.insert_item(&done, ChatItemKind::AssistantText { text: "고쳤습니다. 커밋 abc".into() }).unwrap();
        shared.store.insert_item(&asking, ChatItemKind::UserText { text: "이거 볼래?".into() }).unwrap();
        shared.store.insert_item(&asking, ChatItemKind::AssistantText { text: "## 정할 것\n- A?".into() }).unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        let now = now_ms();
        let minute = 60_000;

        // 10분 쉰 것으로는 합치지 않는다.
        tick(&shared, now + 10 * minute).await;
        assert_eq!(ids(&shared), vec![root.clone(), done.clone(), asking.clone()]);

        // 31분: 둘 다 합친다. 답을 기다리던 갈래는 그 질문이 묶음에 남고, 이어 물으라는 줄이 붙는다.
        tick(&shared, now + 31 * minute).await;
        assert_eq!(ids(&shared), vec![root.clone()]);
        assert!(!roster::member_dir(&dir, &done).exists(), "갈래 폴더는 .trash 로 옮겨진다");
        let preface = folded_preface(&dir, &root).unwrap();
        let (first, second) = preface.split_once("### 갈래 「주제 3」").unwrap();
        assert!(first.contains("### 갈래 「주제 2」") && first.contains("- 탭 줄 고쳐 줘") && first.contains("고쳤습니다. 커밋 abc"));
        assert!(!first.contains(ASKED_LINE));
        assert!(second.contains(ASKED_LINE) && second.contains("## 정할 것\n- A?"));
        tokio::time::sleep(Duration::from_millis(200)).await;
        let notes = shared.store.recent_items(&root, 20).unwrap();
        let notes: Vec<&str> = notes
            .iter()
            .filter_map(|i| match &i.kind {
                ChatItemKind::Notice { text, .. } if text.contains("합쳤어요") => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(notes.len(), 2);
        assert_eq!(notes.iter().filter(|t| t.contains("이 세션에 답하면")).count(), 1);
        // 원래 세션은 갈래가 아니라 합쳐지지 않는다.
        tick(&shared, now + 100 * 60 * minute).await;
        assert_eq!(ids(&shared), vec![root.clone()]);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 직접_합치면_기다리지_않고_예약과_갈래도_옮긴다() {
        let dir = std::env::temp_dir().join(format!("nh-merge-e2e-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let other = router::create_session(&shared, "다른 주제", "설명").unwrap();
        let root = router::create_session(&shared, "주제", "설명").unwrap();
        let fork = router::fork_session(&shared, &root).unwrap();
        let sibling = router::fork_session(&shared, &root).unwrap();
        shared.store.insert_item(&other, ChatItemKind::UserText { text: "정리해 줘".into() }).unwrap();
        shared.store.insert_item(&other, ChatItemKind::AssistantText { text: "정리했습니다".into() }).unwrap();
        let schedule = nh_proto::ScheduleEdit {
            id: None,
            member_id: other.clone(),
            text: "매일 보기".into(),
            time: "09:00".into(),
            weekdays: vec![],
            once: None,
            enabled: true,
        };
        shared.store.save_schedule(&schedule).unwrap();

        // 미리 묻기: 다른 주제, 받은 일 1개, 막는 것 없음. 같은 세션은 막는다.
        let plan = merge_plan(&shared, &other, &root).await.unwrap();
        assert_eq!(plan, MergePlan { same_topic: false, requests: 1, blocked: None });
        assert!(merge_plan(&shared, &fork, &root).await.unwrap().same_topic);
        assert!(merge_plan(&shared, &root, &root).await.unwrap().blocked.is_some());
        assert!(merge_plan(&shared, "없음", &root).await.is_err());

        // 다른 주제를 바로 합친다(30분 기다리지 않음). 예약이 따라온다.
        merge(&shared, &other, &root).await.unwrap();
        assert_eq!(ids(&shared), vec![root.clone(), fork.clone(), sibling.clone()]);
        let preface = folded_preface(&dir, &root).unwrap();
        assert!(preface.contains("### 합친 세션 「다른 주제」") && preface.contains("사용자가 직접") && preface.contains("- 정리해 줘"));
        assert!(shared.store.schedules().unwrap().iter().all(|(s, _)| s.member_id == root));

        // 원래 세션을 그 갈래에 합치면 갈래가 원래 세션이 되고, 다른 갈래는 그쪽을 따른다.
        merge(&shared, &root, &fork).await.unwrap();
        assert_eq!(ids(&shared), vec![fork.clone(), sibling.clone()]);
        assert_eq!(router::fork_root(&shared, &fork), None);
        assert_eq!(router::fork_root(&shared, &sibling), Some(fork.clone()));
        assert!(!roster::read_persona(&dir, &fork).contains("너는 갈래다"));
        assert!(roster::read_persona(&dir, &sibling).contains("너는 갈래다"));
        assert!(shared.store.schedules().unwrap().iter().all(|(s, _)| s.member_id == fork));
        // 앞 세션이 넘겨받아 아직 다음 턴에 쓰지 않은 묶음은 사라지지 않고 같이 넘어간다.
        let preface = folded_preface(&dir, &fork).unwrap();
        assert!(preface.contains("### 합친 세션 「주제」") && preface.contains("### 합친 세션 「다른 주제」"), "{preface}");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 마지막_복제가_합쳐지면_원본이_정리한다() {
        let dir = std::env::temp_dir().join(format!("nh-recap-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let root = router::create_session(&shared, "주제", "설명").unwrap();
        // 직접 복제는 원본 말고 셋까지.
        let forks: Vec<String> = (0..3).map(|_| router::fork_session(&shared, &root).unwrap()).collect();
        assert!(router::fork_session(&shared, &root).is_err());
        // 화면에는 복제마다 원본이 적혀 나간다.
        let roots: Vec<Option<String>> = shared.members_with_roots().into_iter().map(|m| m.root).collect();
        assert_eq!(roots, vec![None, Some(root.clone()), Some(root.clone()), Some(root.clone())]);

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        shared.routes.lock().unwrap().insert(root.clone(), tx);
        let mut recaps = |rx: &mut tokio::sync::mpsc::UnboundedReceiver<Cmd>| {
            let mut n = 0;
            while let Ok(cmd) = rx.try_recv() {
                n += matches!(cmd, Cmd::Recap) as usize;
            }
            n
        };
        merge(&shared, &forks[0], &root).await.unwrap();
        merge(&shared, &forks[1], &root).await.unwrap();
        assert_eq!(recaps(&mut rx), 0, "복제가 남아 있으면 아직 정리하지 않는다");
        merge(&shared, &forks[2], &root).await.unwrap();
        assert_eq!(recaps(&mut rx), 1);
        assert!(folded_preface(&dir, &root).unwrap().matches("### 합친 세션").count() == 3);

        // 복제가 아닌 세션을 합칠 때는 정리하지 않는다.
        let other = router::create_session(&shared, "다른 주제", "설명").unwrap();
        merge(&shared, &other, &root).await.unwrap();
        assert_eq!(recaps(&mut rx), 0);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 직접_합친_것을_되돌리면_합치기_전으로_돌아간다() {
        let dir = std::env::temp_dir().join(format!("nh-unmerge-e2e-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = test_shared(&dir);
        let dev = router::create_session(&shared, "개발", "설명").unwrap();
        let fork = router::fork_session(&shared, &dev).unwrap();
        let sibling = router::fork_session(&shared, &dev).unwrap();
        let life = router::create_session(&shared, "개인 운영", "설명").unwrap();
        let before = ids(&shared);
        shared.store.insert_item(&dev, ChatItemKind::UserText { text: "진행 막대 만들어 줘".into() }).unwrap();
        shared.store.insert_item(&dev, ChatItemKind::AssistantText { text: "만들었습니다".into() }).unwrap();
        shared.store.start_session(&dev, "engine-session-1", "새 세션").unwrap();
        let schedule = |member: &str, text: &str| nh_proto::ScheduleEdit {
            id: None,
            member_id: member.to_owned(),
            text: text.into(),
            time: "09:00".into(),
            weekdays: vec![],
            once: None,
            enabled: true,
        };
        let dev_schedule = shared.store.save_schedule(&schedule(&dev, "빌드 보기")).unwrap();
        let life_schedule = shared.store.save_schedule(&schedule(&life, "체중 적기")).unwrap();
        let owner = |id: i64| shared.store.schedules().unwrap().into_iter().find(|(s, _)| s.id == id).unwrap().0.member_id;
        // 개발 세션이 앞서 넘겨받아 아직 쓰지 않은 묶음, 받는 세션이 원래 갖고 있던 묶음.
        std::fs::write(roster::member_dir(&dir, &dev).join(FOLDED_FILE), "### 갈래 「개발 9」\n예전 일\n\n").unwrap();
        std::fs::write(roster::member_dir(&dir, &life).join(FOLDED_FILE), "### 갈래 「개인 운영 2」\n식단\n\n").unwrap();
        assert!(unmerge(&shared, &dev).is_err(), "합친 적이 없으면 되돌릴 것이 없다");

        // 실수로 다른 주제에 합친다.
        let until = merge(&shared, &dev, &life).await.unwrap().unwrap();
        assert_eq!(ids(&shared), vec![fork.clone(), sibling.clone(), life.clone()]);
        assert_eq!(shared.store.current_session(&dev).unwrap(), None);
        assert_eq!(owner(dev_schedule), life);
        assert_eq!(router::fork_root(&shared, &fork), Some(life.clone()));
        let listed = undoable(&dir, now_ms());
        assert_eq!(listed, vec![MergeUndo { from: dev.clone(), into: life.clone(), name: "개발".into(), until_ms: until }]);
        assert!(undoable(&dir, until + 1).is_empty(), "30분이 지나면 목록에서 빠진다");

        // 되돌린다: 폴더·명부 자리·세션·예약·갈래·묶음이 모두 돌아온다.
        assert_eq!(unmerge(&shared, &dev).unwrap(), (life.clone(), "개발".to_owned()));
        assert_eq!(ids(&shared), before);
        assert!(roster::member_dir(&dir, &dev).join("member.toml").is_file());
        assert!(!roster::member_dir(&dir, &dev).join(UNDO_FILE).exists());
        assert!(!roster::in_trash(&dir, &dev));
        assert_eq!(shared.store.current_session(&dev).unwrap().as_deref(), Some("engine-session-1"));
        assert_eq!(owner(dev_schedule), dev);
        assert_eq!(owner(life_schedule), life, "원래 받는 세션 것이던 예약은 그대로");
        assert_eq!(router::fork_root(&shared, &fork), Some(dev.clone()));
        assert_eq!(router::fork_root(&shared, &sibling), Some(dev.clone()));
        let life_folded = std::fs::read_to_string(roster::member_dir(&dir, &life).join(FOLDED_FILE)).unwrap();
        assert_eq!(life_folded, "### 갈래 「개인 운영 2」\n식단\n\n", "받는 세션에는 원래 묶음만 남는다");
        assert!(folded_preface(&dir, &dev).unwrap().contains("### 갈래 「개발 9」"), "되돌린 세션의 미사용 묶음도 돌아온다");
        assert!(undoable(&dir, now_ms()).is_empty());
        assert!(unmerge(&shared, &dev).is_err(), "두 번 되돌릴 수 없다");
        tokio::time::sleep(Duration::from_millis(200)).await;
        let notes = shared.store.recent_items(&life, 20).unwrap();
        assert!(notes.iter().any(|i| matches!(&i.kind, ChatItemKind::Notice { text, .. } if text.contains("합치기를 되돌렸어요"))));

        // 받는 세션이 묶음을 이미 읽었으면(파일이 비워졌으면) 맡지 않는다는 글을 남긴다.
        merge(&shared, &dev, &life).await.unwrap();
        clear_folded(&dir, &life);
        unmerge(&shared, &dev).unwrap();
        let text = folded_preface(&dir, &life).unwrap();
        assert!(text.contains("### 되돌린 합치기 「개발」") && text.contains("네 몫이 아니다"), "{text}");
        clear_folded(&dir, &life);

        // 원래 세션을 그 갈래에 합쳤다가 되돌리면, 갈래는 다시 갈래가 되고 지침도 돌아온다.
        merge(&shared, &dev, &fork).await.unwrap();
        assert_eq!(router::fork_root(&shared, &fork), None);
        assert!(!roster::read_persona(&dir, &fork).contains("너는 갈래다"));
        assert_eq!(router::fork_root(&shared, &sibling), Some(fork.clone()));
        unmerge(&shared, &dev).unwrap();
        assert_eq!(ids(&shared), before);
        assert_eq!(router::fork_root(&shared, &fork), Some(dev.clone()));
        assert_eq!(router::fork_root(&shared, &sibling), Some(dev.clone()));
        assert!(roster::read_persona(&dir, &fork).contains("너는 갈래다"));
        assert_eq!(roster::read_persona(&dir, &fork).matches("너는 갈래다").count(), 1);

        // 30분이 지난 기록은 거절한다.
        merge(&shared, &dev, &life).await.unwrap();
        let (trash, mut record) = undo_record(&dir, &dev).unwrap();
        record.at_ms -= UNDO_WINDOW.as_millis() as i64 + 1000;
        std::fs::write(trash.join(UNDO_FILE), serde_json::to_vec(&record).unwrap()).unwrap();
        let why = unmerge(&shared, &dev).unwrap_err().to_string();
        assert!(why.contains("30분이 지나"), "{why}");
        assert!(!ids(&shared).contains(&dev));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 긴_보고는_정할_것을_남기고_자른다() {
        let body = "가".repeat(3000);
        let text = format!("끝났어요\n{body}\n## 정할 것\n- 이름을 바꿀까요?");
        let out = clip_keeping_ask(&text, 200);
        assert!(out.chars().count() <= 200, "{}", out.chars().count());
        assert!(out.starts_with("끝났어요") && out.ends_with("## 정할 것\n- 이름을 바꿀까요?"));
        // 묻지 않은 보고는 앞에서부터 자른다.
        let plain = format!("끝났어요\n{body}");
        assert_eq!(clip_keeping_ask(&plain, 200), clip(&plain, 200));
        // 짧으면 그대로.
        assert_eq!(clip_keeping_ask("짧음\n## 정할 것", 200), "짧음\n## 정할 것");
    }

    #[test]
    fn 묶음_파일은_앞글로_붙고_지워진다() {
        let dir = std::env::temp_dir().join(format!("nh-fold-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(roster::member_dir(&dir, "s1")).unwrap();
        assert!(folded_preface(&dir, "s1").is_none());
        std::fs::write(roster::member_dir(&dir, "s1").join(FOLDED_FILE), "### 갈래 「x 2」\n한 일\n").unwrap();
        let text = folded_preface(&dir, "s1").unwrap();
        assert!(text.starts_with("[감독 프로그램") && text.ends_with("### 갈래 「x 2」\n한 일"));
        clear_folded(&dir, "s1");
        assert!(folded_preface(&dir, "s1").is_none());
        std::fs::remove_dir_all(&dir).ok();
    }
}
