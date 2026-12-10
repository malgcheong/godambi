//! 자동 기억: 세션이 쉴 때 그 사이 사용자가 쓴 글을 모아 한 번 살피고, 다음에도 쓸 것을 그 주제의 기억으로 남긴다.
//!
//! 일하는 세션은 일에 몰두해 기억 남기기를 빠뜨린다. 그래서 다른 눈이 사용자의 글만 따로 본다(사용자 결정 12-10:
//! 모아서 한 번, 큰 모델로, 묻지 않고 바로 확정 기억으로).
//!   1. 세션이 [`QUIET`] 동안 조용하면, 지난번에 본 뒤로 사용자가 쓴 글을 모은다. 글마다 바로 앞의 답 끝부분을 붙인다
//!      (「추천대로 가」 같은 글이 무엇을 정한 것인지 알 수 있게).
//!   2. 그 주제의 기억 목차와 함께 모델에 한 번 묻는다([`crate::oneshot`]). 이미 있는 기억은 다시 적지 않게 한다.
//!   3. 돌아온 기억을 확정 기억으로 저장하고([`crate::shared_memory::save_watched`]) 그 세션의 대화에 안내 한 줄을 남긴다.
//!      무엇을 기억했는지 사용자가 바로 보고, 틀렸으면 노트 화면에서 지울 수 있게 하려는 것이다.
//!
//! 어디까지 봤는지는 세션 폴더의 [`MARK_FILE`] 에 적는다(대화 항목 번호). 파일이 없는 세션은 지금까지를 본 것으로 친다
//! (이 기능이 켜진 날 옛 대화를 한꺼번에 훑어 사용량을 쓰지 않게). 새 글이 없으면 모델을 부르지 않는다.
//! 예약이 보낸 글과 감독 프로그램이 보낸 글은 사용자의 새 말이 아니므로 보지 않는다.
//! 모델 호출이 실패하면(한도 등) [`RETRY`] 뒤에 다시 해 본다. 끄려면 config.toml 에 `auto_memory = false`.

use crate::{member::{Cmd, Shared}, roster, router, schedule, store::now_ms};
use anyhow::{Context as _, Result, bail};
use nh_proto::{ChatItem, ChatItemKind, MemberStatus};
use serde::Deserialize;
use std::{collections::HashMap, path::{Path, PathBuf}, sync::Arc, time::Duration};

/// 이만큼 조용하면 그 사이의 글을 살핀다.
pub const QUIET: Duration = Duration::from_secs(10 * 60);
/// 어디까지 봤는지(대화 항목 번호)를 적는 세션 폴더의 파일.
pub const MARK_FILE: &str = "MEMORY_WATCH";
const TICK: Duration = Duration::from_secs(60);
/// 모델 호출이 실패한 세션은 이만큼 지나서 다시 해 본다.
const RETRY: Duration = Duration::from_secs(30 * 60);
/// 세션 대화에서 읽는 최근 항목 수(툴 호출이 섞여 있어 넉넉히).
const READ_ITEMS: u32 = 3000;
/// 한 번에 보는 사용자 글 수(넘으면 최근 것만), 글 하나의 길이, 앞에 붙이는 답의 길이, 목차 길이.
const MAX_SAID: usize = 30;
const SAID_CHARS: usize = 1500;
const BEFORE_CHARS: usize = 700;
const INDEX_CHARS: usize = 8000;
/// 한 번에 남기는 기억 수.
const MAX_SAVES: usize = 3;
/// 감독 프로그램이 사용자 자리에 넣는 글의 머리.
const SUPERVISOR: &str = "[감독 프로그램";

/// 사용자가 쓴 글 하나와 그 바로 앞의 답.
#[derive(Debug, PartialEq)]
struct Said { before: Option<String>, text: String }

#[derive(Debug, Deserialize)]
struct Answer { #[serde(default)] memories: Vec<Found> }

#[derive(Debug, Deserialize)]
struct Found {
    title: String,
    #[serde(default)]
    summary: Vec<String>,
    body: String,
    #[serde(default)]
    supersedes: Option<String>,
}

pub async fn run(shared: Arc<Shared>) {
    let mut ticker = tokio::time::interval(TICK);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut retry_at: HashMap<String, i64> = HashMap::new();
    loop {
        ticker.tick().await;
        tick(&shared, now_ms(), &mut retry_at).await;
    }
}

async fn tick(shared: &Arc<Shared>, now: i64, retry_at: &mut HashMap<String, i64>) {
    for member in shared.members() {
        if !matches!(member.status, MemberStatus::Idle | MemberStatus::Offline) {
            continue;
        }
        if retry_at.get(&member.id.to_string()).is_some_and(|at| now < *at) {
            continue;
        }
        let (said, upto) = match due(shared, &member.id, now) {
            Ok(Some(found)) => found,
            Ok(None) => continue,
            Err(e) => {
                tracing::warn!(member = %member.id, "자동 기억: 대화를 읽지 못했어요: {e:#}");
                continue;
            }
        };
        match review(shared, &member.id, &member.name, Path::new(&member.cwd), &said).await {
            Ok(titles) => {
                retry_at.remove(&member.id.to_string());
                set_mark(&shared.data_dir, &member.id, upto);
                tracing::info!(member = %member.id, read = said.len(), saved = titles.len(), "자동 기억: 사용자 글을 살폈어요");
                if !titles.is_empty() {
                    if let Some(route) = shared.route(&member.id) {
                        let list = titles.iter().map(|t| format!("「{t}」")).collect::<Vec<_>>().join(", ");
                        let _ = route.send(Cmd::Note { text: format!("기억했어요: {list}. 틀렸으면 노트에서 지워 주세요.") });
                    }
                }
            }
            Err(e) => {
                tracing::warn!(member = %member.id, "자동 기억: 살피지 못했어요. 나중에 다시 해요: {e:#}");
                retry_at.insert(member.id.to_string(), now + RETRY.as_millis() as i64);
            }
        }
    }
}

/// 지금 살필 글이 있으면 그 글들과 어디까지 봤는지(마지막 항목 번호). 아직 조용하지 않거나 새 글이 없으면 없다.
fn due(shared: &Shared, id: &str, now: i64) -> Result<Option<(Vec<Said>, i64)>> {
    let items = shared.store.recent_items(id, READ_ITEMS)?;
    let last = items.last().map_or(0, |item| item.id);
    let Some(mark) = mark(&shared.data_dir, id) else {
        // 처음 보는 세션: 지금까지를 본 것으로 친다.
        set_mark(&shared.data_dir, id, last);
        return Ok(None);
    };
    if last <= mark {
        return Ok(None);
    }
    let said = said_since(&items, mark);
    if said.is_empty() {
        // 사용자 글 없이 답·툴만 늘었다. 다음에 다시 훑지 않게 넘긴다.
        set_mark(&shared.data_dir, id, last);
        return Ok(None);
    }
    let quiet = now - items.last().map_or(now, |item| item.ts_ms);
    if quiet < QUIET.as_millis() as i64 {
        return Ok(None);
    }
    Ok(Some((said, last)))
}

/// `mark` 뒤로 사용자가 쓴 글들. 글마다 바로 앞의 답 끝부분을 붙인다. 많으면 최근 것만.
fn said_since(items: &[ChatItem], mark: i64) -> Vec<Said> {
    let mut before: Option<&str> = None;
    let mut out = Vec::new();
    for item in items {
        match &item.kind {
            ChatItemKind::AssistantText { text } => before = Some(text),
            ChatItemKind::UserText { text } if item.id > mark => {
                let text = text.trim();
                if text.is_empty() || text.starts_with(schedule::PREFIX) || text.starts_with(SUPERVISOR) {
                    continue;
                }
                out.push(Said {
                    before: before.map(|b| crate::fold::clip_keeping_ask(b.trim(), BEFORE_CHARS)),
                    text: clip(text, SAID_CHARS),
                });
            }
            _ => {}
        }
    }
    let dropped = out.len().saturating_sub(MAX_SAID);
    out.split_off(dropped)
}

/// 모델에 묻고, 돌아온 기억을 저장한다. 저장한 기억의 제목들을 돌려준다.
async fn review(shared: &Shared, id: &str, name: &str, cwd: &Path, said: &[Said]) -> Result<Vec<String>> {
    let index = crate::shared_memory::index_of(&shared.data_dir, cwd);
    let prompt = prompt(shared.user_name.as_deref(), name, &index, said);
    let answer = crate::oneshot::ask(shared, router::MODEL, &prompt).await?;
    let found = parse(&answer)?;
    let stamp = shared.store.local_stamp().unwrap_or_default();
    let source = format!("자동 기억: 세션 {id} 「{name}」 의 사용자 글({stamp} 에 살핌)");
    let mut titles = Vec::new();
    for memory in found.into_iter().take(MAX_SAVES) {
        let title = clip(memory.title.lines().next().unwrap_or("").trim(), 60);
        let summary = summary_lines(&memory.summary);
        match crate::shared_memory::save_watched(&shared.data_dir, cwd, &title, summary, memory.body.trim(), &source, memory.supersedes.as_deref()) {
            Ok(file) => {
                tracing::info!(member = %id, %file, %title, "자동 기억: 기억을 남겼어요");
                titles.push(title);
            }
            Err(e) => tracing::warn!(member = %id, %title, "자동 기억: 기억을 남기지 못했어요: {e:#}"),
        }
    }
    Ok(titles)
}

/// 사람용 요약을 저장 규칙(2~4줄, 줄마다 60자 안)에 맞춘다. 모델이 어겨도 기억을 버리지 않으려는 것이다.
fn summary_lines(lines: &[String]) -> Vec<String> {
    let mut out: Vec<String> = lines
        .iter()
        .map(|l| l.replace(['\n', '\r'], " ").replace("-->", "→"))
        .map(|l| l.trim().chars().take(60).collect::<String>())
        .filter(|l| !l.is_empty())
        .take(4)
        .collect();
    if out.is_empty() {
        out.push("대화에서 자동으로 기억했어요.".into());
    }
    if out.len() < 2 {
        out.push("틀렸으면 노트에서 지워 주세요.".into());
    }
    out
}

fn prompt(user_name: Option<&str>, session: &str, index: &str, said: &[Said]) -> String {
    let who = user_name.unwrap_or("사용자");
    let mut talk = String::new();
    for (n, s) in said.iter().enumerate() {
        if let Some(before) = &s.before {
            talk.push_str(&format!("(바로 앞 세션의 답 끝부분)\n{before}\n\n"));
        }
        talk.push_str(&format!("【{who}의 글 {}】\n{}\n\n", n + 1, s.text));
    }
    let index = if index.trim().is_empty() { "(아직 없음)".to_owned() } else { clip(index.trim(), INDEX_CHARS) };
    format!(
        "너는 AI 코딩 에이전트 세션 「{session}」 과 {who}의 대화를 옆에서 지켜보는 기억 담당이다. 세션은 일하느라 기억 남기기를 빠뜨린다.\n\
         아래 【{who}의 글】 가운데 다음 세션들도 알아야 할 것만 골라 기억으로 적어라. 도구는 쓰지 말고 아래 글만 보고 답한다.\n\
         \n\
         남길 것(둘 다 맞아야 한다):\n\
         - 쓸모: 다음 세션의 행동을 실제로 바꾼다. 일하는 방식에 대한 지적·교정(「이렇게 하지 마」), 오래 갈 취향·기준, 앞으로도 지킬 결정, \
           매번 다시 말해야 할 환경 사실(계정, 기기, 외부 서비스가 어떻게 돼 있는지).\n\
         - 오래감: 이 일 하나가 아니라 앞으로 여러 일에 걸쳐 맞는 말이다.\n\
         남기지 않을 것:\n\
         - 이번 일의 지시·진행 상태·결과(「이거 고쳐 줘」, 「추천대로 가」 로 이번 일을 정한 것, 재시작·배포 승인처럼 한 번짜리 허락).\n\
         - 코드·저장소·git 기록을 보면 아는 것. 어떤 기능을 어떻게 만들지 정한 것도 만들고 나면 코드에 남으니 적지 않는다.\n\
         - 지나가는 생각이나 「어때?」 하고 물어본 아이디어(정한 것이 아니다).\n\
         - 한 번 내린 결정을 넓힌 일반 규칙. {who}가 한 가지 일에 대해 고른 것을 「앞으로 이런 일은 늘 이렇게」 로 넓히지 않는다. \
           {who}가 스스로 늘 그렇다고 말했거나 같은 지적을 되풀이했을 때만 규칙으로 적는다.\n\
         - 세션의 답에만 있고 {who}가 말하거나 받아들이지 않은 것. 비밀번호·키·토큰 값.\n\
         - 아래 「이미 있는 기억」 에 있는 것. 같은 내용이면 다시 적지 않는다. 옛 기억을 뒤집는 새 결정이면 supersedes 에 그 파일 이름\
           (목차 줄의 괄호 안, `.md` 뺀 것)을 적는다.\n\
         헷갈리면 남기지 않는다. 대부분의 대화에는 남길 것이 없다. 많아야 {MAX_SAVES}개.\n\
         \n\
         답은 JSON 하나만 쓴다(앞뒤에 다른 글 없이):\n\
         {{\"memories\":[{{\"title\":\"한 줄 제목\",\"summary\":[\"사람이 읽을 요약 첫 줄이에요.\",\"까닭을 적어요.\"],\"body\":\"본문\",\"supersedes\":null}}]}}\n\
         - title: 40자 안, 무엇에 대한 기억인지.\n\
         - summary: 해요체로 2~4줄, 줄마다 60자 안. 핵심과 까닭만(경로·명령은 뺀다).\n\
         - body: 사실 한두 문장, 이어서 `**Why:**` 줄(왜 그런지, {who}가 한 말을 따옴표로 그대로)과 `**How to apply:**` 줄(언제 어떻게 따를지). \
           네 해석은 해석이라고 적는다. {who}가 말하지 않은 것을 지어내지 않는다.\n\
         남길 것이 없으면 {{\"memories\":[]}} 만 쓴다.\n\
         \n\
         ## 이미 있는 기억(목차)\n{index}\n\
         \n\
         ## 대화\n{talk}"
    )
}

fn parse(answer: &str) -> Result<Vec<Found>> {
    let start = answer.find('{').context("JSON 이 없어요")?;
    let end = answer.rfind('}').context("JSON 이 끝나지 않았어요")?;
    if end < start {
        bail!("JSON 이 올바르지 않아요");
    }
    let answer: Answer = serde_json::from_str(&answer[start..=end])?;
    Ok(answer.memories.into_iter().filter(|m| !m.title.trim().is_empty() && !m.body.trim().is_empty()).collect())
}

fn mark_path(data_dir: &Path, id: &str) -> PathBuf {
    roster::member_dir(data_dir, id).join(MARK_FILE)
}

fn mark(data_dir: &Path, id: &str) -> Option<i64> {
    std::fs::read_to_string(mark_path(data_dir, id)).ok()?.trim().parse().ok()
}

fn set_mark(data_dir: &Path, id: &str, upto: i64) {
    let path = mark_path(data_dir, id);
    // 세션 폴더가 없으면(막 지워진 세션) 만들지 않는다.
    if path.parent().is_some_and(Path::is_dir) {
        if let Err(e) = std::fs::write(&path, upto.to_string()) {
            tracing::warn!(member = %id, "자동 기억: 어디까지 봤는지 적지 못했어요: {e}");
        }
    }
}

fn clip(text: &str, max: usize) -> String {
    let chars: Vec<char> = text.chars().collect();
    if chars.len() <= max { text.to_owned() } else { format!("{}…", chars[..max].iter().collect::<String>()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: i64, ts_ms: i64, kind: ChatItemKind) -> ChatItem {
        ChatItem { id, member_id: "m1".into(), ts_ms, kind }
    }
    fn user(id: i64, t: &str) -> ChatItem {
        item(id, id * 1000, ChatItemKind::UserText { text: t.into() })
    }
    fn answer(id: i64, t: &str) -> ChatItem {
        item(id, id * 1000, ChatItemKind::AssistantText { text: t.into() })
    }

    #[test]
    fn 본_뒤의_사용자_글만_앞의_답과_함께_모은다() {
        let items = vec![
            user(1, "옛 글"),
            answer(2, "옛 답"),
            user(3, "화면에 설명 글 많이 넣지 마"),
            answer(4, "뺐습니다.\n\n## 청우가 정할 것\n1. 배포할까요?"),
            user(5, "추천대로 가"),
            user(6, "[예약] 아침 점검"),
            user(7, "[감독 프로그램이 보낸 글이다. 사용자가 쓴 것이 아니다.]\n정리하라"),
        ];
        let said = said_since(&items, 2);
        assert_eq!(said.len(), 2, "예약과 감독 프로그램의 글은 뺀다");
        assert_eq!(said[0], Said { before: Some("옛 답".into()), text: "화면에 설명 글 많이 넣지 마".into() });
        assert_eq!(said[1].text, "추천대로 가");
        assert!(said[1].before.as_deref().unwrap().contains("배포할까요"));
        assert!(said_since(&items, 7).is_empty());
    }

    #[test]
    fn 글이_많으면_최근_것만_본다() {
        let items: Vec<ChatItem> = (1..=50).map(|n| user(n, &format!("글 {n}"))).collect();
        let said = said_since(&items, 0);
        assert_eq!(said.len(), MAX_SAID);
        assert_eq!(said.last().unwrap().text, "글 50");
    }

    #[test]
    fn 답에서_기억을_읽는다() {
        let found = parse("```json\n{\"memories\":[{\"title\":\"설명 글 줄이기\",\"summary\":[\"a\",\"b\"],\"body\":\"본문\"},{\"title\":\" \",\"body\":\"x\"}]}\n```").unwrap();
        assert_eq!(found.len(), 1, "제목이 빈 것은 버린다");
        assert_eq!(found[0].title, "설명 글 줄이기");
        assert!(found[0].supersedes.is_none());
        assert!(parse("{\"memories\":[]}").unwrap().is_empty());
        assert!(parse("남길 것이 없습니다").is_err());
    }

    #[test]
    fn 요약을_저장_규칙에_맞춘다() {
        let long = "가".repeat(80);
        let out = summary_lines(&[long, " ".into(), "둘째 --> 줄\n이어짐".into(), "3".into(), "4".into(), "5".into()]);
        assert_eq!(out.len(), 4);
        assert_eq!(out[0].chars().count(), 60);
        assert_eq!(out[1], "둘째 → 줄 이어짐");
        assert_eq!(summary_lines(&[]).len(), 2);
        assert_eq!(summary_lines(&["하나".into()]).len(), 2);
    }

    #[test]
    fn 처음_보는_세션은_지금까지를_본_것으로_치고_조용해진_뒤에만_살핀다() {
        let dir = std::env::temp_dir().join(format!("nh-memory-watch-{}", uuid::Uuid::new_v4()));
        let shared = crate::fold::tests::test_shared(&dir);
        let id = "m1";
        std::fs::create_dir_all(roster::member_dir(&dir, id)).unwrap();
        let first = shared.store.insert_item(id, ChatItemKind::UserText { text: "옛 글".into() }).unwrap();
        let now = first.ts_ms;

        assert!(due(&shared, id, now + QUIET.as_millis() as i64 * 2).unwrap().is_none(), "처음에는 살피지 않는다");
        assert_eq!(mark(&dir, id), Some(first.id));

        let said = shared.store.insert_item(id, ChatItemKind::UserText { text: "난 점선이 좋아".into() }).unwrap();
        let last = shared.store.insert_item(id, ChatItemKind::AssistantText { text: "알겠습니다".into() }).unwrap();
        assert!(due(&shared, id, last.ts_ms + 1000).unwrap().is_none(), "아직 조용하지 않다");
        assert_eq!(mark(&dir, id), Some(first.id), "살피기 전에는 넘기지 않는다");

        let (found, upto) = due(&shared, id, last.ts_ms + QUIET.as_millis() as i64).unwrap().unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].text, "난 점선이 좋아");
        assert_eq!(upto, last.id);
        assert!(said.id < upto);

        // 살핀 뒤에는 새 글이 없으면 다시 묻지 않는다. 답만 늘면 표시만 넘긴다.
        set_mark(&dir, id, upto);
        let more = shared.store.insert_item(id, ChatItemKind::AssistantText { text: "덧붙임".into() }).unwrap();
        assert!(due(&shared, id, more.ts_ms + QUIET.as_millis() as i64 * 2).unwrap().is_none());
        assert_eq!(mark(&dir, id), Some(more.id));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 실제 대화로 모델에 보낼 글을 뽑아 본다(손으로 돌리는 확인용). 환경 변수로 DB 사본·세션·어디부터 볼지를 준다.
    #[test]
    #[ignore]
    fn 실제_대화로_보낼_글을_뽑는다() {
        let var = |k: &str| std::env::var(k).unwrap();
        let store = crate::store::Store::open(Path::new(&var("NH_WATCH_DB"))).unwrap();
        let items = store.recent_items(&var("NH_WATCH_MEMBER"), READ_ITEMS).unwrap();
        let said = said_since(&items, var("NH_WATCH_MARK").parse().unwrap());
        let index = crate::shared_memory::index_of(Path::new(&var("NH_WATCH_DATA")), Path::new(&var("NH_WATCH_CWD")));
        std::fs::write(var("NH_WATCH_OUT"), prompt(Some("청우"), &var("NH_WATCH_NAME"), &index, &said)).unwrap();
    }
}
