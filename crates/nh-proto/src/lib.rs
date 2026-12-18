//! 감독자 데몬과 화면이 주고받는 메시지 계약.
//!
//! 전송: WebSocket 텍스트 프레임 하나에 JSON 하나. 데몬은 127.0.0.1 에만 연다.
//!
//! 원칙: 모든 메시지는 Claude 세션이 아니라 **구성원**에 붙는다. 화면은 세션을 모른다.
//! 그래서 데몬이 세션을 갈아 끼워도 화면에는 티가 나지 않는다.
//!
//! 접속 흐름:
//! 1. 화면이 접속하면 데몬이 [`ServerMsg::Hello`] 를 보낸다.
//! 2. 화면이 구성원마다 [`ClientMsg::GetHistory`] 를 보내고 [`ServerMsg::History`] 를 받는다.
//! 3. 이후 데몬이 변화를 그대로 흘려 보낸다.
//!
//! 적용 규칙:
//! - 데몬은 구성원 한 명의 사건을 한 줄로 순서대로 내보내고, [`ServerMsg::History`] 도 그 줄에
//!   끼워 넣는다. 그래서 `History` 는 그 구성원에 대해 화면이 가진 것(항목, 쓰는 중인 글자,
//!   승인 대기)을 **통째로 바꾼다.** 덧붙이지 않는다.
//! - [`ServerMsg::ItemAdded`] 와 [`ServerMsg::MemberUpdated`] 는 같은 것이 두 번 와도 결과가 같아야 한다
//!   (이미 가진 id 면 바꿔 넣는다).
//! - 데몬은 `Origin` 헤더가 있는 접속(브라우저)을 거절한다.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// 계약이 호환되지 않게 바뀌면 올린다.
pub const PROTOCOL_VERSION: u32 = 14;
/// 데몬 기본 포트.
pub const DEFAULT_PORT: u16 = 47610;

/// 구성원 식별자. 설정 파일의 슬러그(예: `"mom"`).
pub type MemberId = String;
/// 채팅 항목 번호. 데몬 전체에서 단조 증가한다.
pub type ItemId = i64;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Member {
    pub id: MemberId,
    /// 화면에 보이는 이름.
    pub name: String,
    /// 담당 분야 설명.
    pub role: String,
    /// 작업 폴더.
    pub cwd: String,
    /// 마지막으로 실제 답한 모델 이름. 한 번도 실행하지 않았으면 없다.
    pub model: Option<String>,
    /// 이 구성원을 돌리는 AI 도구.
    #[serde(default)]
    pub engine: Engine,
    /// 다음 턴부터 쓸 모델. 없으면 그 도구(Claude Code, Codex)의 기본 모델을 쓴다.
    /// 사용자가 화면에서 고른 값이 우선이고, 고른 적이 없으면 설정 파일의 값이다.
    pub model_choice: Option<String>,
    pub status: MemberStatus,
    /// 마지막으로 계산된 컨텍스트 사용량.
    pub context: Option<ContextUsage>,
    /// 승인 요청을 어떻게 처리하는지.
    #[serde(default)]
    pub approval: Approval,
    /// 자기 주제 말고 같이 읽는 주제(서랍 열쇠). 목차가 세션 지침에 붙는다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub also_read: Vec<String>,
    /// 월드에서의 생김새. 없으면 화면이 순서에 따라 기본 모습을 고른다.
    #[serde(default)]
    pub look: Option<Look>,
    /// 월드의 말풍선에 띄울 한마디. 열쇠는 [`BUBBLE_KEYS`] 중 하나이고, 없는 열쇠는 화면의 기본 표시를 쓴다.
    #[serde(default)]
    pub bubbles: BTreeMap<String, String>,
    /// 지금 하는 일이 어디쯤인지. 일하는 중이거나 그 일의 백그라운드 작업을 기다리는 동안만 있다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
    /// 일하는 동안 사용자가 보내 줄을 선 말(먼저 보낸 것부터). 대화 기록에는 그 일을 시작할 때 들어간다.
    /// 그래서 이어 보낸 말은 지금 답이 다 끝난 뒤, 그 말에 대한 답 바로 위에 놓인다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub queued: Vec<String>,
    /// 일을 끝냈는데 사용자가 아직 그 대화를 보지 않았다. 어느 화면에서든 보면([`ClientMsg::MarkSeen`]) 모든 화면에서 꺼진다.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unread: bool,
    /// 복제한 세션이면 원본 세션의 id. 원본이거나 복제가 아니면 없다. 화면이 한 묶음으로 잇는 데 쓴다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<MemberId>,
}

/// 하는 일의 진행 정도. 남은 시간은 화면이 `history` 로 어림한다(정확하지 않다).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    /// 이 일의 업무 번호. 업무로 남지 않는 턴이면 없다.
    pub task_id: Option<i64>,
    /// 이 메시지를 보낸 때까지 이 일에 실제로 일한 시간(밀리초). 승인·백그라운드를 기다린 시간은 빠진다.
    pub elapsed_ms: u64,
    /// 시계가 도는 중인가. 참이면 화면이 받은 뒤 흐른 시간을 더한다.
    pub running: bool,
    /// 멈춘 까닭: `"permission"`(승인 대기), `"background"`(백그라운드 작업 대기).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paused: Option<String>,
    /// 이 일에서 지금까지 쓴 툴 수.
    pub tools: u32,
    /// 세션이 알려 준 단계(`<!-- nh-step: 2/4 빌드 -->`). 알려 주지 않았으면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<ProgressStep>,
    /// 세션이 스스로 어림한 남은 시간(`<!-- nh-step: 2/4 빌드 ~8분 -->`). 적지 않았으면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimate: Option<ProgressEstimate>,
    /// 지난 업무들의 `[일한 초, 툴 수]`. 이 구성원의 것이 앞에, 모자라면 다른 구성원의 것이 뒤에 온다.
    #[serde(default)]
    pub history: Vec<[u32; 2]>,
}

/// 세션이 어림한 남은 시간.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgressEstimate {
    /// 적은 때부터 끝까지 더 일할 시간(초). 승인·백그라운드를 기다리는 시간은 빠진다.
    pub left_secs: u32,
    /// 적은 때까지 이 일에 일한 시간(밀리초). 화면은 `left_secs - (지금 일한 시간 - at_ms)` 로 줄여 간다.
    pub at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgressStep {
    /// 지금 단계(1부터).
    pub index: u32,
    pub total: u32,
    pub label: String,
    /// 단계마다의 이름(`total` 개). 모르는 단계는 빈 글이다. 세션이 전체 단계를 적었거나 지나간 단계의 이름이 여기 모인다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub names: Vec<String>,
}

/// 승인 요청 처리 방식.
///
/// 기본은 [`Approval::Ask`] 다. `Auto` 는 구성원이 셸 명령 등을 사람 확인 없이 실행하게 하므로
/// 사용자가 구성원마다 골라서 켜야 한다. 설정 파일에 값이 없는 구성원도 `Ask` 로 읽는다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Approval {
    /// 데몬이 사람 대신 바로 허용한다. 무엇을 실행했는지는 채팅의 툴 카드에 남는다.
    Auto,
    /// 화면에 승인 창을 띄우고 답을 기다린다.
    #[default]
    Ask,
}

/// 구성원을 돌리는 AI 도구(엔진). 설정 파일에 값이 없는 구성원은 Claude 로 읽는다.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Engine {
    /// Claude Code CLI(`claude`).
    #[default]
    Claude,
    /// OpenAI Codex CLI(`codex app-server`).
    Codex,
}

impl Engine {
    pub fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// 구성원 한 명을 만들거나 고칠 때 보내는 내용. [`ClientMsg::SaveMember`] 참고.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MemberEdit {
    /// 영문 소문자, 숫자, `-`, `_`. 없는 id 면 새 구성원을 만든다. 만든 뒤에는 바꿀 수 없다.
    pub id: MemberId,
    pub name: String,
    pub role: String,
    /// 작업 폴더(절대 경로, 있는 폴더).
    pub cwd: String,
    /// AI 도구. `None` 이면 그대로 둔다(새 구성원은 Claude).
    #[serde(default)]
    pub engine: Option<Engine>,
    /// 모델. `None` 이면 그 도구의 기본 모델.
    pub model: Option<String>,
    #[serde(default)]
    pub approval: Approval,
    /// 자기 주제 말고 같이 읽을 주제(서랍 열쇠). `None` 이면 그대로 둔다.
    #[serde(default)]
    pub also_read: Option<Vec<String>>,
    pub look: Option<Look>,
    #[serde(default)]
    pub bubbles: BTreeMap<String, String>,
    /// 성격과 규칙 글(PERSONA.md). `None` 이면 그대로 둔다.
    pub persona: Option<String>,
}

/// 매뉴얼 한 편의 머리말. 본문은 `path` 의 파일에 있다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManualInfo {
    pub name: String,
    pub description: String,
    /// 맡는 구성원의 id. 없으면 누구나.
    pub owner: Option<MemberId>,
    pub path: String,
    /// 파일 이름(확장자 없이). 고치거나 지울 때 이것으로 가리킨다.
    #[serde(default)]
    pub file: String,
}

/// 주제 하나의 프로젝트 위키. 파일은 `dir` 에 있다(첫 장 `index.md`, 덩어리마다 한 장).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WikiInfo {
    /// 주제(서랍) 열쇠.
    pub drawer: String,
    /// 주제 이름.
    pub name: String,
    pub dir: String,
    /// 첫 장이 맨 앞, 나머지는 첫 장이 가리킨 차례.
    pub pages: Vec<WikiPage>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WikiPage {
    /// 파일 이름(확장자 없이). 첫 장은 `index`.
    pub file: String,
    /// 본문의 첫 `# 제목`. 없으면 파일 이름.
    pub title: String,
    pub modified_ms: i64,
    /// 같은 이름의 `.html` 이 옆에 있다. 화면은 md 대신 그것을 보인다.
    #[serde(default)]
    pub html: bool,
}

/// 같은 스킬 파일이 연결된 위치. 파일 발견과 세션의 활성화 여부는 다르다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillLocation {
    pub path: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub locations: Vec<SkillLocation>,
    /// 고담비가 띄운 세션이 따로 설정하지 않아도 읽는 엔진("claude"·"codex"). 비어 있으면 파일만 있고 세션은 읽지 않는다.
    #[serde(default)]
    pub used_by: Vec<String>,
    /// 세션 기록에서 센 쓰임. 아직 세지 못했으면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<SkillUsage>,
}

/// 스킬이 쓰인 기록. Claude 는 `Skill` 도구 호출, Codex 는 스킬 파일을 건드린 도구 호출로 센다.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillUsage {
    /// 이 스킬을 쓴 세션 수(한 세션에서 여러 번 써도 한 번).
    pub sessions: u32,
    /// 그중 최근 30일 안에 쓴 세션 수.
    pub recent: u32,
    /// 마지막으로 쓴 때(ms). 쓴 적이 없으면 0.
    pub last_ms: i64,
    /// 마지막으로 쓴 엔진(`"claude"`, `"codex"`). 쓴 적이 없으면 빈 글.
    pub last_engine: String,
    /// 마지막으로 쓴 세션의 작업 폴더.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_cwd: Option<String>,
}

/// 기억 폴더 하나. Claude Code 가 작업 폴더마다 따로 쌓는 자동 메모리(`~/.claude/projects/<작업 폴더>/memory`).
/// 작업 폴더가 같은 구성원들은 이 폴더를 같이 읽는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryFolder {
    /// 폴더 이름(`-Users-…`). 읽거나 지울 때 이것으로 가리킨다.
    pub key: String,
    /// 이 기억을 만드는 작업 폴더.
    pub cwd: String,
    /// 이 폴더를 읽는 구성원들의 id. 공용 층이면 작업 폴더가 층의 뿌리 아래인 구성원들.
    pub members: Vec<MemberId>,
    /// 기억 파일들(목차 `MEMORY.md` 는 빼고). 최근에 고친 것부터.
    pub notes: Vec<MemoryNote>,
    /// 서랍·공용 층 이름. 서랍 밖 작업 폴더면 비어 있다(화면이 읽는 구성원 이름을 쓴다).
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// 여러 서랍이 같이 읽는 공용 층인지.
    #[serde(default)]
    pub layer: bool,
}

/// 되돌릴 수 있는 마지막 기억 정리.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TidyLast {
    /// 정리한 때(초). 되돌릴 때 이것으로 가리킨다.
    pub stamp: u64,
    /// 그때 치운 것의 수.
    pub count: u32,
}

/// 기억 정리 제안 하나.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TidyItem {
    /// 적용할 때 이것으로 가리킨다(`topic:<열쇠>`, `stray:<폴더>`, `dup:<폴더>/<파일>`, `move:<폴더>/<파일>`).
    pub id: String,
    /// `topic`(빈 주제), `stray`(주인 없는 기억 폴더), `dup`(겹친 기억), `move`(다른 주제에 맞는 기억).
    pub kind: String,
    pub title: String,
    pub detail: String,
    /// 처음부터 골라 둘지. 기억이 든 폴더처럼 사용자가 보고 정해야 하는 것은 false.
    pub pick: bool,
    /// 왜 이렇게 제안하는지 한 줄(`move` 만 적는다). 없으면 빈 글.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub why: String,
}

/// 기억 파일 하나의 머리말.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryNote {
    /// 파일 이름(확장자 없이).
    pub file: String,
    pub name: String,
    pub description: String,
    /// `user`, `feedback`, `project`, `reference` 중 하나. 적혀 있지 않으면 없다.
    pub kind: Option<String>,
    /// 목차(`MEMORY.md`)에 줄이 있는지. 없으면 세션이 이 기억을 알아서 찾지 못한다.
    pub indexed: bool,
    pub modified_ms: i64,
    /// 머리말의 `name`(다른 기억이 `[[이것]]` 으로 가리키는 이름). 없으면 비어 있다.
    #[serde(default)]
    pub slug: String,
    /// 본문이 `[[…]]` 로 가리키는 다른 기억 이름들(적힌 순서, 겹친 것은 한 번만).
    #[serde(default)]
    pub links: Vec<String>,
    /// 목차에 없지만 목차에 있는 기억(허브)에서 `[[…]]` 연결을 따라 닿으면, 처음 거치는 그 허브의 제목.
    /// 세션은 허브를 열어야 이 기억을 찾는다. 목차에 있거나 어디서도 닿지 않으면 비어 있다.
    #[serde(default)]
    pub via: String,
    /// 확정된 새 기억이 이 기억을 대신했으면(`supersedes`) 그 새 기억의 파일 이름. 일부러 목차에서 뺀 것이라
    /// 화면은 「목차에 없다」 경고 대신 새 기억으로 가는 길을 보인다. 아니면 비어 있다.
    #[serde(default)]
    pub replaced_by: String,
}

/// 「시키기」 칸에서 사람이 직접 고른 도구·모델. 없으면 보낼 세션이 원래 쓰던 모델을 그대로 쓴다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouteModel {
    pub engine: Engine,
    pub model: String,
}

/// [`ServerMsg::RouteAsk`] 의 후보 세션 하나. `why` 는 분류기가 이 세션을 후보로 본 까닭 한 줄.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RouteChoice {
    pub member_id: MemberId,
    pub name: String,
    pub why: String,
}

/// 둘러볼 수 있는 뿌리 폴더 하나(작업물, 받은 파일, 기억, 매뉴얼).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileRoot {
    pub key: String,
    /// 화면에 보이는 이름.
    pub name: String,
    /// 데몬 PC 의 실제 폴더.
    pub dir: String,
    /// 안에 든 파일 수(지운 것 빼고). 받은 파일만 센다 — 작업물은 화면이 리포트 목록으로 안다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub count: Option<u32>,
}

/// 폴더 안의 항목 하나.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileEntry {
    pub name: String,
    pub dir: bool,
    /// 파일 크기(폴더는 0).
    pub size: u64,
    pub modified_ms: i64,
    /// 폴더 안의 항목 수(숨은 것 빼고). 파일이면 없다.
    pub items: Option<u32>,
    /// 폴더 안에 `index.html` 이 있다(HTML 리포트 폴더).
    #[serde(default)]
    pub report: bool,
    /// 폴더 안의 첫 그림 파일 이름(타일의 표지로 쓴다).
    #[serde(default)]
    pub cover: Option<String>,
    /// 받은 파일을 붙인 세션의 그때 이름. 기록이 없으면(기록하기 전에 받은 파일) 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// 받은 파일을 붙인 세션의 id. 화면은 그 세션이 아직 있으면 지금 이름으로 보인다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_id: Option<String>,
}

/// 리포트 파일 하나의 머리말. 본문은 [`ClientMsg::GetReport`] 로 받는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportInfo {
    /// 리포트 폴더 기준 경로(`/` 로 구분). 읽을 때 이것으로 가리킨다.
    pub file: String,
    pub title: String,
    /// 쓴 구성원의 이름.
    pub author: Option<String>,
    /// 머리말의 날짜(적힌 그대로).
    pub date: Option<String>,
    pub request: Option<String>,
    pub modified_ms: i64,
    pub size: u64,
    /// 「결론」 칸의 앞부분(한두 줄). 목록에서 열지 않고 결과를 알아보는 데 쓴다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    /// 「정할 것」 칸의 첫 줄. 정할 것이 없으면(칸이 없거나 「없음」) 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decide: Option<String>,
    /// 표지로 쓸 그림(리포트 폴더 기준 경로). 폴더로 된 리포트에 그림이 있을 때만 있다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    /// 사용자가 열어 봤는가. 쓴 뒤에 다시 고쳐지면 안 읽은 것으로 돌아간다.
    #[serde(default)]
    pub read: bool,
    /// 정할 것을 사용자가 「정했어요」 로 닫았는가.
    #[serde(default)]
    pub decided: bool,
    /// 계속 고쳐 가며 이어 쓰는 보고서인가. 아니면 한 번 쓰고 끝나는 보고서다.
    /// 쓴 쪽이 머리말에 적고(`종류:`·`nh-kind`), 사용자가 화면에서 바꾸면 그쪽이 먼저다.
    #[serde(default)]
    pub living: bool,
    /// 종류가 임시인가(보고 답하면 쓸모가 다하는 시안·전후 사진). 아니면 보관이다(두고 다시 본다).
    /// 임시 보고서는 「정했어요」 로 닫으면 지운 것으로 옮긴다. 이어 쓰는 보고서면 거짓이다.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub temp: bool,
    /// 이 리포트가 든 프로젝트(서랍 열쇠). 어느 서랍 것인지 모르면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project: Option<String>,
    /// 프로젝트 안에서 묶는 주제(보통 쓴 세션의 이름). 쓴 이를 모르면 없다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
}

/// 리포트를 묶는 프로젝트 하나(서랍).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReportProject {
    pub key: String,
    pub name: String,
    /// 이 주제의 작업 폴더. 화면이 세션의 자기 주제를 알아보는 데 쓴다.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub cwd: String,
}

/// 매뉴얼을 만들거나 고칠 때 화면이 보내는 내용.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ManualEdit {
    /// 고칠 매뉴얼의 파일 이름. `None` 이면 새로 만든다(파일 이름은 `name` 에서 만든다).
    pub file: Option<String>,
    pub name: String,
    pub description: String,
    pub owner: Option<MemberId>,
    /// 머리말을 뺀 본문(마크다운).
    pub body: String,
}

/// 업무 하나: 사용자가 시킨 일이거나 구성원끼리 넘긴 일. 미션(`text`)과 리포트(`result`)를 가진다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskInfo {
    pub id: i64,
    /// 맡긴 구성원. 없으면 사용자.
    pub from: Option<MemberId>,
    pub to: MemberId,
    pub text: String,
    /// `open`(하는 중), `done`, `failed`.
    pub status: String,
    pub result: Option<String>,
    pub worktree: Option<String>,
    /// `user`(대화로 직접 시킨 일) 또는 `handoff`(넘긴 일).
    pub origin: String,
    /// 이 일을 하다가 넘긴 것이면 원래 일의 번호.
    pub parent: Option<i64>,
    /// 앞 업무에 「이어서」 시킨 일이면 그 업무의 번호(넘긴 일의 `parent` 와 달리 사용자가 이은 것).
    #[serde(default)]
    pub follows: Option<i64>,
    /// 이 일을 하면서 쓴 툴의 수.
    pub tools: u32,
    pub created_ms: i64,
    pub ended_ms: Option<i64>,
    /// 이 일에 든 비용(달러, Claude Code 가 API 가격으로 셈한 값). 넘긴 일의 것은 따로 센다.
    #[serde(default)]
    pub cost_usd: f64,
    /// 이 일에 들어간 입력 토큰(캐시 포함)과 출력 토큰.
    #[serde(default)]
    pub tokens_in: u64,
    #[serde(default)]
    pub tokens_out: u64,
    /// 실제로 일한 시간(턴들의 합, 밀리초). 기다린 시간은 빠진다.
    #[serde(default)]
    pub work_ms: u64,
}

/// 지운 업무 하나(휴지통). 그 업무에서 넘긴 일도 함께 지워졌다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeletedTask {
    pub task: TaskInfo,
    pub deleted_ms: i64,
    /// 함께 지워진 업무 수(자기 포함).
    pub count: u32,
}

/// 하루 동안 구성원 한 명이 쓴 양.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageDay {
    /// 데몬 PC 의 현지 날짜(`YYYY-MM-DD`).
    pub day: String,
    pub member_id: MemberId,
    pub turns: u32,
    pub cost_usd: f64,
    pub tokens_in: u64,
    pub tokens_out: u64,
    pub work_ms: u64,
}

/// 「AI 연결」 화면의 한 줄: 구성원을 돌릴 수 있는 AI 도구 하나가 이 컴퓨터에 깔려 있고 로그인돼 있는지.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EngineInfo {
    /// `"claude"`, `"codex"`.
    pub id: String,
    pub name: String,
    /// 만든 회사와 쓰는 계정(예: 「Anthropic · Claude 구독」).
    pub vendor: String,
    /// 고담비가 이 도구로 구성원을 돌릴 수 있는지. 아직 못 하면 연결만 확인해 둔다.
    pub supported: bool,
    /// 찾은 실행 파일. 없으면 깔려 있지 않다.
    pub path: Option<String>,
    pub version: Option<String>,
    /// npm 에 올라 있는 최신 버전(예: 「0.162.1」). 못 알아내면 `None`.
    #[serde(default)]
    pub latest: Option<String>,
    /// 깔린 버전이 `latest` 보다 낮은지. 화면은 이때 「업데이트」 버튼을 보인다.
    #[serde(default)]
    pub outdated: bool,
    /// 로그인돼 있는지. 알 수 없으면 `None`.
    pub logged_in: Option<bool>,
    /// 어떤 방식으로 로그인했는지(예: 「Claude 구독」, 「ChatGPT」). 메일 주소는 담지 않는다.
    pub login_method: Option<String>,
    /// 깔 때 터미널에 칠 명령.
    pub install: String,
    /// 로그인할 때 터미널에 칠 명령.
    pub login: String,
    /// 확인하다 생긴 문제.
    pub problem: Option<String>,
}

/// 알림을 받는 기기 하나. 표(`ticket`)는 데몬 밖으로 내보내지 않는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PushDevice {
    pub id: String,
    pub name: String,
    pub added_ms: i64,
}

/// 데몬 컴퓨터의 macOS 개인정보 보호 권한. 세션(에이전트)은 데몬의 자식이라 데몬이 받은 권한을 그대로 쓴다.
/// 값마다 `Some(true)` 켜짐, `Some(false)` 꺼짐, `None` 아직 모름(물어본 적이 없어 확인하면 권한 창이 뜬다).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct MacPermissions {
    /// 문서·데스크탑·다운로드 폴더.
    pub folders: Option<bool>,
    /// 전체 디스크 접근 권한.
    pub full_disk: Option<bool>,
    /// 화면 기록(스크린샷·녹화).
    pub screen: Option<bool>,
    /// 손쉬운 사용(마우스·키보드 조작).
    pub accessibility: Option<bool>,
    /// 데몬이 앱 묶음 안에서 도는지. 그러면 시스템 설정의 목록에 「고담비」 로 나오고, 아니면 데몬 실행 파일로 나온다.
    #[serde(default)]
    pub in_app: bool,
}

/// [`ClientMsg::RequestPermission`] 으로 받아 낼 권한.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MacPermission {
    Folders,
    FullDisk,
    Screen,
    Accessibility,
    /// 다른 앱 조작. 앱마다 처음 쓸 때 macOS 가 묻는 것이라 설정 화면만 연다.
    Automation,
}

/// 「설정」 화면에서 바꾸는 데몬 설정(config.toml 에 적힌다).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct AppSettings {
    /// 「시키기」 가 새로 만드는 세션의 승인 방식. 이미 있는 구성원은 각자의 설정을 따른다.
    #[serde(default)]
    pub session_approval: Approval,
    /// 「시키기」 가 새로 만드는 세션을 돌릴 AI 도구. 갈래 세션은 원래 세션의 도구를 따른다.
    #[serde(default)]
    pub session_engine: Engine,
    /// 새 세션의 모델. 없으면 그 도구의 기본 모델이다.
    #[serde(default)]
    pub session_model: Option<String>,
    /// 데몬이 macOS 「전체 디스크 접근 권한」 을 가졌는지(config.toml 이 아니라 그때그때 본다).
    /// 없으면 세션이 바탕화면·사진·보관함 같은 보호 폴더에서 막히거나 권한 창을 기다리며 멈춘다.
    /// macOS 가 아니거나 알 수 없으면 `None`.
    #[serde(default)]
    pub disk_access: Option<bool>,
    /// 권한 목록에 더해야 할 데몬 실행 파일 경로.
    #[serde(default)]
    pub daemon_exe: Option<String>,
    /// macOS 권한 상태(그때그때 본다). macOS 가 아니면 `None`.
    #[serde(default)]
    pub permissions: Option<MacPermissions>,
}

/// 「원격 접속」: 이 데몬을 Tailscale 로 다른 기기에 여는 상태.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct RemoteInfo {
    /// Tailscale 이 깔려 있는지.
    pub installed: bool,
    pub version: Option<String>,
    /// 로그인돼 Tailscale 망에 붙어 있는지. 알 수 없으면 `None`.
    pub logged_in: Option<bool>,
    /// Tailscale 이 알려 준 상태(`Running`, `NeedsLogin`, `Stopped` 등).
    pub state: Option<String>,
    /// 이 기기의 Tailscale 이름(`macmini.tail1234.ts.net`).
    pub host: Option<String>,
    /// 이 데몬으로 이어지는 HTTPS 주소. 원격 접속이 꺼져 있으면 없다.
    pub url: Option<String>,
    /// `url` 이 데몬의 허용 출처에 들어 있는지(아니면 페이지는 떠도 WebSocket 이 막힌다).
    pub allowed: bool,
    /// 같은 Tailscale 망의 다른 기기(서버 목록 후보).
    #[serde(default)]
    pub peers: Vec<RemotePeer>,
    /// Tailscale 내려받기 주소.
    pub install_url: String,
    /// 확인하다 생긴 문제.
    pub problem: Option<String>,
}

/// 같은 Tailscale 망의 기기 하나.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemotePeer {
    /// 기기 이름(`HostName`).
    pub name: String,
    /// Tailscale 이름(`laptop.tail1234.ts.net`).
    pub host: String,
    /// 운영체제(`macOS`, `windows`, `linux`, `iOS` …).
    pub os: String,
    pub online: bool,
}

/// 고담비 자체의 새 판(업데이트) 상태. 바뀔 때마다 모든 화면에 통째로 다시 온다.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct UpdateInfo {
    /// 지금 도는 판의 이름표(`v0.2.2`). 소스에서 빌드해 띄웠으면 없다.
    pub current: Option<String>,
    /// 깔린 방식: `"mac_app"`(고담비.app), `"bundle"`(install.sh·install.ps1 로 푼 묶음), `"none"`(스스로 올릴 수 없음).
    pub install: String,
    /// 릴리스에서 찾은 최신 판. 아직 확인하지 않았거나 못 찾았으면 없다.
    pub latest: Option<String>,
    /// `"off"`(여기서는 스스로 못 올림), `"idle"`(최신이거나 아직 확인 전), `"checking"`, `"available"`(새 판이 있음),
    /// `"downloading"`, `"ready"`(받아 두었고 다시 켜면 바뀜), `"waiting"`(일하는 세션이 끝나기를 기다림),
    /// `"applying"`(바꿔 끼우고 다시 켜는 중), `"failed"`.
    pub state: String,
    /// 받아 둔 새 판을 모두 쉴 때 알아서 바꿔 끼울지.
    pub auto: bool,
    /// 마지막으로 새 판을 확인한 시각(ms).
    pub checked_ms: Option<i64>,
    /// `waiting` 일 때: 아직 일하는 세션 수.
    #[serde(default)]
    pub busy: u32,
    /// 방금 이 판으로 올라왔으면 그 전 판의 이름표(화면이 한 번 알려 준다).
    #[serde(default)]
    pub updated_from: Option<String>,
    /// 실패했거나 스스로 못 올리는 까닭 한 줄.
    pub message: Option<String>,
    /// 새 판의 릴리스 글 주소.
    pub notes_url: Option<String>,
}

/// 「업데이트」 에서 누르는 일.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpdateActionKind {
    /// 지금 새 판이 있는지 확인한다.
    Check,
    /// 새 판을 받아(아직이면) 일하는 세션이 없을 때 바꿔 끼우고 다시 켠다.
    Apply,
    /// 기다리던 바꿔 끼우기를 그만둔다(받아 둔 것은 남는다).
    Cancel,
}

/// 「원격 접속」 에서 누르는 일.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteActionKind {
    /// `tailscale serve` 로 이 데몬을 열고 그 주소를 허용 출처에 더한다.
    Enable,
    /// 연 것을 닫고 허용 출처에서 뺀다.
    Disable,
}

/// 「AI 연결」 화면에서 누르는 일: 깔기, 로그인, 하던 것 그만두기.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EngineActionKind {
    Install,
    Login,
    Cancel,
}

/// 추가로 등록한 Claude 계정 하나. 토큰과 메일 주소는 화면에 보내지 않는다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClaudeAccount {
    pub id: String,
    /// 사용자가 붙인 이름.
    pub name: String,
    /// 어느 계정인지 알아보려고 사용자가 적어 둔 메일. 토큰으로는 알아낼 수 없어 직접 적는다.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub added_ms: i64,
}

/// 「AI 연결」 화면에서 시킨 깔기·로그인 한 번의 상태. 바뀔 때마다 모든 화면에 통째로 다시 온다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EngineJob {
    /// `"claude"`, `"codex"`.
    pub engine: String,
    /// `"install"` 이나 `"login"`.
    pub action: String,
    /// `"running"`, `"done"`, `"failed"`, `"cancelled"`.
    pub state: String,
    /// 돌린 명령(보여 주기용).
    pub command: String,
    /// 명령이 낸 글(색 코드를 뺀 끝부분).
    pub log: String,
    /// 출력에서 찾은 로그인 주소.
    pub url: Option<String>,
    /// 주소에 들어가 입력할 일회용 코드(Codex).
    pub user_code: Option<String>,
    /// 로그인 뒤 받은 코드를 여기에 붙여 넣어야 하는지(Claude).
    pub wants_code: bool,
    /// 끝났을 때 한 줄 설명.
    pub message: Option<String>,
}

/// 예약 업무: 정한 시각에 데몬이 구성원에게 대신 메시지를 보낸다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Schedule {
    pub id: i64,
    pub member_id: MemberId,
    /// 보낼 글(업무 카드의 미션이 된다).
    pub text: String,
    /// 현지 시각 `HH:MM`.
    pub time: String,
    /// 반복할 요일(0 = 일요일 … 6 = 토요일). 비면 매일. `once` 가 있으면 쓰지 않는다.
    pub weekdays: Vec<u8>,
    /// 한 번만 할 날짜(`YYYY-MM-DD`). 하고 나면 꺼진다.
    pub once: Option<String>,
    pub enabled: bool,
    pub last_run_ms: Option<i64>,
    /// 다음에 보낼 시각. 꺼져 있거나 더 할 일이 없으면 없다.
    pub next_run_ms: Option<i64>,
}

/// 예약 업무를 만들거나 고칠 때 화면이 보내는 내용. `id` 가 없으면 새로 만든다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduleEdit {
    pub id: Option<i64>,
    pub member_id: MemberId,
    pub text: String,
    pub time: String,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    pub once: Option<String>,
    pub enabled: bool,
}

/// 말풍선 문구의 열쇠: 꺼짐, 한가함, 생각 중, 답변 중, 읽는 툴 사용 중, 그 밖의 툴 사용 중, 승인 대기, 실패.
pub const BUBBLE_KEYS: [&str; 8] =
    ["offline", "idle", "thinking", "responding", "reading", "working", "waiting", "failed"];

/// 월드 캐릭터의 생김새. 색은 `#rrggbb`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Look {
    pub skin: String,
    pub hair: String,
    /// 머리 모양. 화면이 아는 이름: `short`, `long`, `bob`, `perm`, `bun`, `spiky`, `baby`. 모르는 이름은 `short` 로 그린다.
    pub hair_style: String,
    pub top: String,
    pub bottom: String,
    pub shoes: String,
    /// 긴소매인가.
    #[serde(default)]
    pub long_sleeves: bool,
    #[serde(default)]
    pub glasses: bool,
    /// 키. 어른이 1.0 이고 아이는 그보다 작다.
    #[serde(default = "default_height")]
    pub height: f32,
    /// 소품 이름: `cap`, `beanie`, `headphones`, `mustache`, `bow`, `flower`. 모르는 이름은 화면이 무시한다.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub props: Vec<String>,
    /// 동물 모습일 때의 종류: `otter`, `penguin`, `cat`, `bear`. 없으면 화면이 순서대로 정한다. 모르는 이름도 순서대로.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub species: Option<String>,
}

fn default_height() -> f32 {
    1.0
}

/// 화면의 모델 목록에 보일 선택지.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModelOption {
    /// CLI 에 넘길 모델 이름(별칭이나 전체 이름).
    pub id: String,
    /// 화면에 보일 이름.
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MemberStatus {
    /// 프로세스가 떠 있지 않다. 메시지를 보내면 데몬이 띄운다.
    Offline,
    /// 프로세스를 띄우는 중이거나 첫 응답을 기다리는 중.
    Starting,
    /// 턴이 끝나 지시를 기다리는 중.
    Idle,
    /// 턴은 끝났지만 백그라운드 작업(긴 명령, 서브에이전트)이 아직 돈다. 끝나면 세션이 스스로 이어 간다.
    Background { count: u32 },
    /// 생각 중.
    Thinking,
    /// 답변 글자를 쓰는 중.
    Responding,
    /// 툴 실행 중.
    UsingTool { tool: String },
    /// 사용자 승인을 기다리는 중.
    WaitingPermission,
    /// 프로세스가 죽었거나 턴이 오류로 끝났다. 메시지를 보내면 다시 띄운다.
    Failed { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextUsage {
    /// 가장 최근 요청에 들어간 입력 토큰 수(캐시 포함).
    pub used_tokens: u64,
    /// 모델의 컨텍스트 창 크기. 첫 턴이 끝나기 전에는 0.
    pub window_tokens: u64,
}

impl ContextUsage {
    /// 사용률(0.0 ~ 1.0). 창 크기를 아직 모르면 `None`.
    pub fn ratio(&self) -> Option<f32> {
        (self.window_tokens > 0).then(|| self.used_tokens as f32 / self.window_tokens as f32)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatItem {
    pub id: ItemId,
    pub member_id: MemberId,
    /// 유닉스 시각(밀리초).
    pub ts_ms: i64,
    pub kind: ChatItemKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ChatItemKind {
    /// 사용자가 보낸 메시지.
    UserText { text: String },
    /// 구성원의 답변 한 덩어리(마크다운).
    AssistantText { text: String },
    /// 툴 호출. 결과는 나중에 [`ServerMsg::ItemUpdated`] 로 채워진다.
    ToolCall {
        tool_use_id: String,
        /// 툴 이름(예: `Bash`, `Edit`).
        name: String,
        /// 카드 제목으로 쓸 한 줄 요약(명령, 파일 경로 등).
        summary: String,
        /// 툴 입력 원문.
        input: serde_json::Value,
        result: Option<ToolResult>,
    },
    /// 데몬이 남기는 알림(중단됨, 오류, 한도 도달 등).
    Notice { level: NoticeLevel, text: String },
    /// 일을 넘겼거나(`result` 가 거짓) 넘긴 일의 결과가 돌아왔다(`result` 가 참).
    /// 맡긴 사람과 맡은 사람 양쪽의 대화에 남는다. `from` 이 없으면 사용자가 맡긴 것이다.
    Handoff {
        task_id: i64,
        from: Option<MemberId>,
        to: MemberId,
        text: String,
        result: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ToolResult {
    pub is_error: bool,
    /// 결과 본문. 길면 데몬이 자르고 `truncated` 를 켠다.
    pub text: String,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NoticeLevel {
    Info,
    Warning,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PermissionRequest {
    pub request_id: String,
    pub member_id: MemberId,
    pub tool_name: String,
    /// 한 줄 요약([`ChatItemKind::ToolCall::summary`] 와 같은 규칙).
    pub summary: String,
    pub input: serde_json::Value,
    pub tool_use_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "decision", rename_all = "snake_case")]
pub enum PermissionDecision {
    Allow,
    Deny { message: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum TurnOutcome {
    Success,
    /// 사용자가 중단했다.
    Interrupted,
    Error { message: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RateLimitInfo {
    /// CLI 가 준 상태 문자열 원문(예: `"allowed"`).
    pub status: String,
    /// 5시간 창 사용률(0.0 ~ 1.0).
    pub five_hour: Option<f32>,
    /// 7일 창 사용률(0.0 ~ 1.0).
    pub seven_day: Option<f32>,
    /// 현재 창이 초기화되는 유닉스 시각(초).
    pub resets_at: Option<i64>,
    /// 상태를 정한 창(CLI 의 `rateLimitType`, 예: `"seven_day"`). 경고가 어느 창 때문인지 알린다.
    #[serde(default)]
    pub limit_type: Option<String>,
    /// 창마다 초기화되는 유닉스 시각(초).
    #[serde(default)]
    pub five_hour_resets_at: Option<i64>,
    #[serde(default)]
    pub seven_day_resets_at: Option<i64>,
    /// Fable 주간 한도 사용률(0.0 ~ 1.0). 주간 한도와 따로 세는 모델별 창이고,
    /// CLI 는 `seven_day_overage_included` 라는 이름으로 Fable 로 대화할 때만 보낸다.
    #[serde(default)]
    pub fable: Option<f32>,
    #[serde(default)]
    pub fable_resets_at: Option<i64>,
    /// 데몬이 이 값을 받은 유닉스 시각(초). 대화할 때만 새로 오니, 얼마나 묵은 값인지 화면에 알린다.
    #[serde(default)]
    pub updated_at: Option<i64>,
}

impl RateLimitInfo {
    /// 새로 받은 값에 빠진 창이 있으면 앞서 받은 값으로 채운다.
    /// 경고 신호에는 문제 된 창만 실려 올 수 있어, 그대로 덮으면 다른 창이 「–」 로 지워진다.
    #[must_use]
    pub fn filled_from(mut self, previous: Option<&Self>) -> Self {
        if let Some(prev) = previous {
            if self.five_hour.is_none() {
                self.five_hour = prev.five_hour;
                self.five_hour_resets_at = self.five_hour_resets_at.or(prev.five_hour_resets_at);
            }
            if self.seven_day.is_none() {
                self.seven_day = prev.seven_day;
                self.seven_day_resets_at = self.seven_day_resets_at.or(prev.seven_day_resets_at);
            }
            // 다른 모델로 대화하면 이 창이 빠져서 온다. 지우지 않고 앞의 값을 둔다.
            if self.fable.is_none() {
                self.fable = prev.fable;
                self.fable_resets_at = self.fable_resets_at.or(prev.fable_resets_at);
            }
        }
        self
    }
}

/// Codex가 알려 준 실제 집계 기간과 사용률.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodexLimitWindow {
    pub used_percent: f64,
    pub window_minutes: Option<u64>,
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodexRateLimits {
    pub primary: Option<CodexLimitWindow>,
    pub secondary: Option<CodexLimitWindow>,
    /// 데몬이 이 값을 받은 유닉스 시각(초).
    #[serde(default)]
    pub updated_at: Option<i64>,
}

/// 데몬 → 화면.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ServerMsg {
    /// 접속 직후 한 번.
    Hello {
        protocol: u32,
        members: Vec<Member>,
        rate_limit: Option<RateLimitInfo>,
        #[serde(default)]
        codex_rate_limit: Option<CodexRateLimits>,
        /// 고를 수 있는 모델. 목록에 없는 이름도 [`ClientMsg::SetModel`] 로 보낼 수 있다.
        models: Vec<ModelOption>,
        /// 세션을 갈아 끼우는 컨텍스트 토큰 수(0 이면 갈지 않음). 화면의 게이지가 이것을 기준으로 찬다.
        #[serde(default)]
        rotate_tokens: u64,
        /// 방금 직접 합쳐서 아직 되돌릴 수 있는 것들([`ClientMsg::Unmerge`]). 화면이 「되돌리기」 단추를 띄운다.
        #[serde(default)]
        undoable_merges: Vec<MergeUndo>,
    },
    /// [`ClientMsg::GetHistory`] 의 답.
    History {
        member_id: MemberId,
        /// 오래된 것부터.
        items: Vec<ChatItem>,
        /// 지금 쓰고 있는, 아직 항목이 되지 않은 답변 글자.
        streaming_text: String,
        /// 아직 답하지 않은 승인 요청.
        pending_permissions: Vec<PermissionRequest>,
    },
    /// 구성원의 상태, 모델, 컨텍스트 사용량이 바뀌었다.
    MemberUpdated { member: Member },
    /// 새 채팅 항목. `AssistantText` 가 오면 그 구성원의 스트리밍 글자는 비운다.
    ItemAdded { item: ChatItem },
    /// 기존 항목이 바뀌었다(툴 결과가 채워짐).
    ItemUpdated { item: ChatItem },
    /// 쓰고 있는 답변에 덧붙일 글자.
    TextDelta { member_id: MemberId, text: String },
    PermissionRequested { request: PermissionRequest },
    /// 승인 요청이 처리됐다(어느 화면에서든). 승인 창을 닫는다.
    PermissionResolved { member_id: MemberId, request_id: String },
    TurnFinished {
        member_id: MemberId,
        #[serde(flatten)]
        outcome: TurnOutcome,
        cost_usd: Option<f64>,
        duration_ms: Option<u64>,
    },
    RateLimit { info: RateLimitInfo },
    CodexRateLimit { info: CodexRateLimits },
    /// [`ClientMsg::GetMemberProfile`] 의 답. 저장한 뒤에도 요청한 화면에 한 번 온다.
    MemberProfile { member_id: MemberId, persona: String },
    /// [`ClientMsg::Assign`] 의 답. worktree 를 만들었으면 그 경로가 온다.
    Assigned { task_id: i64, to: MemberId, worktree: Option<String> },
    /// [`ClientMsg::ListManuals`] 의 답.
    Manuals { manuals: Vec<ManualInfo> },
    /// 로컬에서 발견한 스킬 파일(활성 여부와 무관).
    Skills { skills: Vec<SkillInfo>, warnings: Vec<String> },
    Skill { id: String, text: String },
    /// [`ClientMsg::GetManual`] 의 답. 저장한 뒤에도 요청한 화면에 한 번 온다.
    Manual { file: String, name: String, description: String, owner: Option<MemberId>, body: String },
    /// [`ClientMsg::ListWikis`] 의 답. 위키가 있는 주제만 온다.
    Wikis { wikis: Vec<WikiInfo> },
    /// [`ClientMsg::GetWiki`] 의 답.
    Wiki { drawer: String, file: String, text: String },
    /// [`ClientMsg::ListMemories`] 의 답. 기억을 치운 뒤에도 모든 화면에 다시 온다.
    Memories { folders: Vec<MemoryFolder> },
    /// [`ClientMsg::GetMemory`] 의 답. `file` 이 `MEMORY` 면 목차다.
    Memory { folder: String, file: String, text: String },
    /// [`ClientMsg::ListTidy`] 의 답. 겹친 기억을 아직 찾는 중이면 `scanning` 이고, 다 찾으면 한 번 더 온다.
    /// `last` 는 되돌릴 수 있는 마지막 정리(없으면 빠진다).
    Tidy {
        items: Vec<TidyItem>,
        scanning: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        last: Option<TidyLast>,
    },
    /// [`ClientMsg::ApplyTidy`] 의 답: 적용한 수와 실패한 것(제목: 까닭).
    TidyApplied { done: u32, failed: Vec<String> },
    /// [`ClientMsg::UndoTidy`] 의 답: 되돌린 수와 실패한 것(제목: 까닭).
    TidyUndone { done: u32, failed: Vec<String> },
    /// [`ClientMsg::ListReports`] 의 답. `dir` 은 리포트 폴더, `projects` 는 리포트를 묶을 수 있는 프로젝트(서랍) 전부.
    Reports {
        dir: String,
        reports: Vec<ReportInfo>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        projects: Vec<ReportProject>,
    },
    /// [`ClientMsg::GetReport`] 의 답.
    Report { file: String, text: String },
    /// [`ClientMsg::ListFiles`] 의 답. `roots` 는 둘러볼 수 있는 뿌리 전부.
    Files { roots: Vec<FileRoot>, root: String, path: String, entries: Vec<FileEntry> },
    /// [`ClientMsg::TrashFiles`] 의 결과. `moved` 는 옮긴 개수, `failed` 는 못 옮긴 것의 까닭. 화면은 폴더 목록을 새로 받는다.
    FilesTrashed { root: String, moved: u32, failed: Vec<String> },
    /// [`ClientMsg::GetFile`] 의 답.
    FileText { root: String, path: String, text: String },
    /// [`ClientMsg::ListTasks`] 의 답(최근 것부터).
    Tasks { tasks: Vec<TaskInfo> },
    /// 업무가 생기거나 바뀌었다.
    TaskUpdated { task: TaskInfo },
    /// 업무를 지웠다(그 업무에서 넘긴 일까지). 화면은 목록에서 뺀다.
    TasksRemoved { ids: Vec<i64> },
    /// [`ClientMsg::ListDeletedTasks`] 의 답(최근에 지운 것부터, 30일 안). 지우거나 되살리면 모든 화면에 다시 온다.
    DeletedTasks { tasks: Vec<DeletedTask> },
    /// [`ClientMsg::GetUsage`] 의 답(오래된 날부터).
    Usage { days: Vec<UsageDay> },
    /// [`ClientMsg::ListEngines`] 의 답.
    Engines { engines: Vec<EngineInfo> },
    /// [`ClientMsg::ListDirs`] 의 답: `path` 바로 아래 폴더 이름(숨김 폴더 빼고, 이름 차례).
    /// `parent` 는 한 칸 위(맨 위면 없음), `home` 은 집 폴더, `problem` 은 못 읽었을 때 까닭(그때 `dirs` 는 비어 있다).
    Dirs { path: String, parent: Option<String>, home: String, dirs: Vec<String>, problem: Option<String> },
    /// [`ClientMsg::ListEngineModels`] 의 답: 그 도구로 고를 수 있는 모델.
    /// `default_model` 은 모델을 비워 두면 그 도구가 쓰는 모델(알 때만), `problem` 은 목록을 못 받았을 때 까닭.
    EngineModels { engine: Engine, models: Vec<ModelOption>, default_model: Option<String>, problem: Option<String> },
    /// 원격 접속 상태. [`ClientMsg::GetRemote`] 의 답이고, 켜고 끄거나 로그인한 뒤에는 모든 화면에 온다.
    Remote { info: RemoteInfo },
    /// 데몬 설정. [`ClientMsg::GetSettings`] 의 답이고, 바뀌면 모든 화면에 온다.
    Settings { settings: AppSettings },
    /// 「AI 연결」 에서 시킨 깔기·로그인의 진행. 모든 화면에 온다.
    EngineJob { job: EngineJob },
    /// 등록한 Claude 계정과 지금 쓰는 계정(`active` 가 없으면 이 컴퓨터의 로그인). 바뀌면 모든 화면에 다시 온다.
    /// `rate_limit` 은 지금 쓰는 계정의 마지막 한도 값이다(모르면 없음).
    ClaudeAccounts {
        accounts: Vec<ClaudeAccount>,
        #[serde(default)]
        active: Option<String>,
        /// 이 컴퓨터 로그인의 메일(`claude auth status` 가 알려 준 것). 로그인하지 않았거나 아직 모르면 없음.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        local_email: Option<String>,
        #[serde(default)]
        rate_limit: Option<RateLimitInfo>,
    },
    /// [`ClientMsg::ListSchedules`] 의 답. 바뀌면 모든 화면에 다시 온다.
    Schedules { schedules: Vec<Schedule> },
    /// [`ClientMsg::UploadFile`] 의 답. `path` 는 식구가 읽을 수 있는 데몬 PC 의 절대 경로.
    FileSaved { name: String, path: String, size: u64 },
    /// 「시키기」 로 보낸 말이 어느 세션으로 갔는지. `created` 면 새로 만든 세션, `how` 는 고른 방식.
    Routed { member_id: MemberId, name: String, created: bool, how: String, text: String },
    /// 「시키기」 로 보낸 말을 분류기가 정하지 못했다: 어느 세션으로 보낼지 사용자에게 묻는다(보낸 화면에만).
    /// 아직 아무 데도 보내지 않았다. 화면은 `choices` 와 「새 세션」 을 보여 주고, 고르면 `target` 을 붙여 다시 [`ClientMsg::Route`].
    RouteAsk { text: String, choices: Vec<RouteChoice> },
    /// 갈래 세션을 만들었다(단추로).
    Forked { from: MemberId, member_id: MemberId, name: String },
    /// [`ClientMsg::Merge`] 를 `confirm: false` 로 보낸 화면에만: 확인 카드에 보여 줄 것.
    /// `same_topic` 은 둘이 같은 주제(원래 세션과 갈래들)인지, `requests` 는 넘어갈 받은 일의 수,
    /// `blocked` 는 지금 합칠 수 없는 이유(있으면 확정해도 실패한다).
    MergePlan { from: MemberId, into: MemberId, same_topic: bool, requests: u32, blocked: Option<String> },
    /// 세션 `from`(이름 `name`)을 `into` 에 합쳤다. 세션 목록은 뒤따르는 [`ServerMsg::Hello`] 로 온다.
    /// `undo_until_ms` 까지는 [`ClientMsg::Unmerge`] 로 되돌릴 수 있다(없으면 되돌릴 수 없다).
    Merged {
        from: MemberId,
        into: MemberId,
        name: String,
        #[serde(default)]
        undo_until_ms: Option<i64>,
    },
    /// 합쳤던 세션 `from`(이름 `name`)을 `into` 에서 되돌렸다. 세션 목록은 [`ServerMsg::Hello`] 로 온다.
    Unmerged { from: MemberId, into: MemberId, name: String },
    /// 방 배치(꾸미기)가 저장됐다. 화면은 `/room.json` 을 새로 읽어 방을 다시 짓는다.
    RoomSaved,
    /// 아이폰 앱 알림을 받는 기기 목록. 등록·삭제 뒤 모든 화면에, [`ClientMsg::ListPushDevices`] 에는 그 화면에만 온다.
    /// `relay` 가 거짓이면 config.toml 에 중계기 주소(`push_relay`)가 없어 알림을 보내지 않는다.
    PushDevices { devices: Vec<PushDevice>, relay: bool },
    /// [`ClientMsg::RegisterPushDevice`] 를 보낸 화면에만: 등록된 기기의 번호.
    PushRegistered { id: String },
    /// 고담비 새 판 상태. [`ClientMsg::GetUpdate`] 에는 그 화면에만, 바뀔 때는 모든 화면에 온다.
    Update { info: UpdateInfo },
    /// 화면이 보낸 명령을 처리하지 못했다.
    Error { message: String },
}

/// 아직 되돌릴 수 있는 합치기 하나: `from`(이름 `name`)을 `into` 에 합쳤고 `until_ms` 까지 되돌릴 수 있다.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MergeUndo {
    pub from: MemberId,
    pub into: MemberId,
    pub name: String,
    pub until_ms: i64,
}

/// 화면 → 데몬.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ClientMsg {
    /// 최근 `limit` 개 항목을 달라.
    GetHistory { member_id: MemberId, limit: u32 },
    /// 구성원에게 지시한다. 턴이 진행 중이면 데몬이 줄을 세운다.
    SendMessage {
        member_id: MemberId,
        text: String,
        /// 참이면 새 업무로 시작한다. 거짓이면 이 구성원에게 바로 전에 시킨 업무에 이어 붙인다.
        #[serde(default)]
        new_task: bool,
    },
    /// 진행 중인 턴을 끊는다.
    Interrupt { member_id: MemberId },
    /// 사용자가 이 구성원의 대화를 봤다. 안 읽음 표시([`Member::unread`])를 모든 화면에서 끈다.
    MarkSeen { member_id: MemberId },
    /// 일하는 동안 보내 줄을 선 말([`Member::queued`]) 하나를 시작하기 전에 거둔다. 이미 시작했으면 아무 일도 없다.
    CancelQueued { member_id: MemberId, text: String },
    /// 구성원의 모델을 바꾼다. `None` 이면 Claude Code 의 기본 모델로 돌린다.
    /// 다음 턴부터 적용되고 대화는 그대로 이어진다. 결과는 [`ServerMsg::MemberUpdated`] 로 온다.
    SetModel { member_id: MemberId, model: Option<String> },
    ResolvePermission {
        member_id: MemberId,
        request_id: String,
        #[serde(flatten)]
        decision: PermissionDecision,
    },
    /// 구성원의 성격 글을 달라.
    GetMemberProfile { member_id: MemberId },
    /// 구성원을 만들거나 고친다.
    /// 이름·역할·생김새·말풍선은 바로 반영되고, 작업 폴더·모델·승인·성격 글은 다음 턴부터 반영된다.
    /// 고친 것은 [`ServerMsg::MemberUpdated`] 로, 새로 만든 것은 [`ServerMsg::Hello`] 로 모든 화면에 알린다.
    SaveMember { member: MemberEdit },
    /// 구성원을 없앤다. 대화 기록과 성격 글은 지우지 않고 치워 둔다. 모든 화면에 [`ServerMsg::Hello`] 가 다시 온다.
    RemoveMember { member_id: MemberId },
    /// 구성원 순서(방 안의 자리 순서)를 바꾼다. 지금 있는 id 를 모두 한 번씩 적어야 한다.
    ReorderMembers { ids: Vec<MemberId> },
    /// 일을 넘긴다. `from` 이 없으면 사용자가 맡기는 것이다.
    /// `repo` 를 주면 그 저장소의 worktree 를 새로 만들어 작업 폴더로 알려 준다.
    /// 맡은 사람의 턴이 끝나면 결과가 맡긴 사람에게 메시지로 돌아간다.
    Assign {
        from: Option<MemberId>,
        to: MemberId,
        text: String,
        repo: Option<String>,
    },
    ListManuals,
    ListSkills,
    GetSkill { id: String },
    /// 매뉴얼 한 편의 본문을 달라. `_template` 은 새 매뉴얼의 양식이다.
    GetManual { file: String },
    /// 매뉴얼을 만들거나 고친다. 모든 화면에 [`ServerMsg::Manuals`] 가 다시 온다.
    SaveManual { manual: ManualEdit },
    /// 매뉴얼을 치운다(지우지 않고 `_지운것` 폴더로 옮긴다).
    RemoveManual { file: String },
    /// 주제마다 쌓인 프로젝트 위키의 목록을 달라.
    ListWikis,
    /// 위키 한 장의 본문을 달라. `file` 은 확장자 없는 파일 이름(첫 장은 `index`).
    GetWiki { drawer: String, file: String },
    /// 구성원들이 읽는 기억 폴더와 그 안의 기억 목록을 달라.
    ListMemories,
    /// 기억 파일 하나의 내용을 달라. `file` 이 `MEMORY` 면 목차.
    GetMemory { folder: String, file: String },
    /// 기억 하나를 치운다. 지우지 않고 데이터 폴더의 `memory-trash` 로 옮기고, 목차의 그 줄을 뺀다.
    RemoveMemory { folder: String, file: String },
    /// 기억 정리 제안(빈 주제, 주인 없는 기억 폴더, 겹친 기억)을 달라.
    ListTidy,
    /// 고른 제안을 적용한다. 지우지 않고 데이터 폴더의 `memory-trash/tidy-<초>` 로 옮긴다.
    ApplyTidy { ids: Vec<String> },
    /// 정리 한 번(`memory-trash/tidy-<stamp>`)을 되돌린다: 옮긴 폴더·기억을 제자리로, 뺀 주제를 목록으로.
    UndoTidy { stamp: u64 },
    /// 최근 업무 목록을 달라.
    ListTasks,
    /// 리포트 목록을 달라.
    ListReports,
    /// 리포트 하나의 본문을 달라.
    GetReport { file: String },
    /// 리포트에 읽음·정함 표시를 적고 종류(`temp`: 임시인가 보관인가, `living`: 이어 쓰는 보고서인가)를 정한다. `None` 인 것은 그대로 둔다.
    /// 답은 새 [`ServerMsg::Reports`](모든 화면에).
    MarkReports {
        files: Vec<String>,
        #[serde(default)]
        read: Option<bool>,
        #[serde(default)]
        decided: Option<bool>,
        #[serde(default)]
        living: Option<bool>,
        #[serde(default)]
        temp: Option<bool>,
    },
    /// 리포트를 다른 프로젝트·주제로 옮긴다. `None` 인 것은 그대로 둔다. `project` 가 빈 글이면 어느 프로젝트에도 넣지 않는다.
    /// 답은 새 [`ServerMsg::Reports`](모든 화면에).
    FileReports {
        files: Vec<String>,
        #[serde(default)]
        project: Option<String>,
        #[serde(default)]
        topic: Option<String>,
    },
    /// 뿌리 `root` 안 `path`(`/` 로 구분, 빈 글이면 뿌리) 폴더의 항목을 달라.
    /// `deep` 이면 아래 폴더의 파일까지 한꺼번에 준다(이름이 `path` 기준 경로가 된다).
    ListFiles {
        root: String,
        path: String,
        #[serde(default)]
        deep: bool,
    },
    /// 작업물·받은 파일의 파일·폴더 여럿을 그 뿌리의 `_지운것/` 으로 옮긴다(파일은 남아 되살릴 수 있다).
    /// 답은 모든 화면에 [`ServerMsg::FilesTrashed`], 작업물이면 새 [`ServerMsg::Reports`] 도.
    TrashFiles { root: String, paths: Vec<String> },
    /// 글 파일 하나의 본문을 달라.
    GetFile { root: String, path: String },
    /// 업무 카드를 지운다(그 업무에서 넘긴 일까지). 대화 기록은 그대로 둔다. 하는 중인 일은 지울 수 없다.
    DeleteTask { task_id: i64 },
    /// 이어 붙은 업무를 앞 업무에서 떼어 새 흐름으로 만든다(넘긴 일은 그대로).
    DetachTask { task_id: i64 },
    /// 휴지통(최근 30일 안에 지운 업무)을 달라.
    ListDeletedTasks,
    /// 지운 업무를 그 업무에서 넘긴 일까지 되살린다.
    RestoreTask { task_id: i64 },
    /// 최근 `days` 일의 사용량을 달라(오늘 포함, 최대 92일).
    GetUsage { days: u32 },
    /// 「AI 연결」 화면: 이 컴퓨터에 깔린 AI 도구와 로그인 상태를 달라. 답은 [`ServerMsg::Engines`].
    ListEngines,
    /// 설정 창의 작업 폴더 고르기: 이 폴더 바로 아래 폴더들을 달라(없으면 집 폴더, `~` 로 시작해도 된다).
    /// 답은 [`ServerMsg::Dirs`]. 파일은 보내지 않는다.
    ListDirs {
        #[serde(default)]
        path: Option<String>,
    },
    /// 이 도구로 고를 수 있는 모델 목록을 달라. Codex 는 로그인한 계정으로 쓸 수 있는 모델을 Codex 에 물어 받는다
    /// (한 번 받으면 데몬이 기억하고, `refresh` 면 다시 묻는다). 답은 [`ServerMsg::EngineModels`].
    ListEngineModels {
        engine: Engine,
        #[serde(default)]
        refresh: bool,
    },
    /// 「AI 연결」: 정해진 깔기·로그인 명령을 돌리거나 그만둔다. 진행은 [`ServerMsg::EngineJob`] 으로 온다.
    EngineAction { engine: String, action: EngineActionKind },
    /// 로그인 중인 도구에 받은 인증 코드를 넘긴다.
    EngineLoginCode { engine: String, code: String },
    /// 등록한 Claude 계정 목록을 달라. 답은 [`ServerMsg::ClaudeAccounts`].
    ListClaudeAccounts,
    /// Claude 계정을 하나 더 등록한다. 로그인 진행은 `engine: "claude-account"` 인 [`ServerMsg::EngineJob`] 으로 오고,
    /// 받은 코드는 [`ClientMsg::EngineLoginCode`] 로 넘긴다.
    /// `email` 은 어느 계정인지 알아보려고 적어 두는 것이다(없어도 된다).
    AddClaudeAccount {
        name: String,
        #[serde(default)]
        email: Option<String>,
    },
    /// 등록한 Claude 계정에 적어 둔 메일을 고친다. 비우면 지운다.
    SetClaudeAccountEmail {
        id: String,
        #[serde(default)]
        email: Option<String>,
    },
    /// 세션이 쓸 Claude 계정을 바꾼다. `id` 가 없으면 이 컴퓨터의 로그인을 쓴다. 다음 응답부터 적용된다.
    UseClaudeAccount {
        #[serde(default)]
        id: Option<String>,
    },
    /// 등록한 Claude 계정을 지운다(쓰는 중이면 이 컴퓨터의 로그인으로 돌아간다).
    RemoveClaudeAccount { id: String },
    /// 「원격 접속」: Tailscale 상태를 달라. 답은 [`ServerMsg::Remote`].
    /// 로그인은 [`ClientMsg::EngineAction`] 에 `engine: "tailscale"`, `action: login` 으로 한다.
    GetRemote,
    /// 「원격 접속」 을 켜거나 끈다. 결과는 [`ServerMsg::Remote`] 로 모든 화면에 온다.
    RemoteAction { action: RemoteActionKind },
    /// 「설정」: 데몬 설정을 달라. 답은 [`ServerMsg::Settings`].
    GetSettings,
    /// 아이폰 앱이 알림을 받겠다고 등록한다. `ticket` 은 중계기가 준 「보내도 되는 표」(기기 토큰이 들어 있다).
    /// 같은 표로 다시 등록하면 이름만 바꾼다. 답은 [`ServerMsg::PushRegistered`] 와 [`ServerMsg::PushDevices`].
    RegisterPushDevice { name: String, ticket: String },
    /// 알림 받는 기기를 지운다(짝 끊기).
    RemovePushDevice { id: String },
    ListPushDevices,
    /// 그 기기로 시험 알림을 하나 보낸다. 실패하면 [`ServerMsg::Error`].
    TestPushDevice { id: String },
    /// 데몬 컴퓨터에서 macOS 시스템 설정의 「전체 디스크 접근 권한」 화면을 연다(권한은 사람이 직접 켜야 한다).
    OpenDiskAccessSettings,
    /// 데몬 컴퓨터에서 macOS 권한 하나를 받아 낸다: 허용 창을 띄우거나 시스템 설정의 그 칸을 연다
    /// (스위치는 사람이 직접 켜야 한다). 결과는 [`ServerMsg::Settings`] 로 온다.
    RequestPermission { what: MacPermission },
    /// 새 세션의 승인 방식을 바꾼다. config.toml 에 적고, 바로 다음 새 세션부터 따른다.
    /// 결과는 [`ServerMsg::Settings`] 로 모든 화면에 온다.
    SetSessionApproval { approval: Approval },
    /// 새 세션을 돌릴 AI 도구와 모델을 바꾼다(`model` 이 없으면 그 도구의 기본 모델).
    /// config.toml 에 적고, 바로 다음 새 세션부터 따른다. 결과는 [`ServerMsg::Settings`] 로 모든 화면에 온다.
    SetSessionModel { engine: Engine, model: Option<String> },
    ListSchedules,
    SaveSchedule { schedule: ScheduleEdit },
    RemoveSchedule { id: i64 },
    /// 예약 업무를 지금 한 번 보낸다(다음 예약 시각은 그대로).
    RunSchedule { id: i64 },
    /// 데몬 PC 의 탐색기로 리포트 폴더를 연다. `file` 이 있으면 그 파일을 골라 둔다.
    OpenReportsFolder { file: Option<String> },
    /// 리포트 하나를 리포트 폴더의 `_지운것/` 으로 옮긴다(목록에서 빠지고, 파일은 남아 되살릴 수 있다).
    /// 답은 모든 화면에 새 [`ServerMsg::Reports`].
    DeleteReport { file: String },
    /// 채팅에 끌어 놓거나 붙여 넣은 파일을 데몬 PC 의 받은 파일 폴더에 저장한다(`data` 는 base64, 10MB 까지).
    /// 답은 이 화면에만 [`ServerMsg::FileSaved`].
    UploadFile { name: String, data: String },
    /// 「시키기」: 분류기가 맞는 세션을 골라(없으면 새로 만들어) 보낸다.
    /// `target` 이 "new" 면 새 세션, 세션 id 면 그 세션으로 바로(분류 건너뛰기).
    /// `model` 이 있으면 보낼 세션을 그 모델로 바꾼 뒤 보낸다(새 세션이면 그 도구·모델로 만든다).
    /// 이미 있는 세션의 도구가 다르면(Claude 세션에 Codex 모델) 모델은 그대로 두고 `how` 에 적는다.
    Route {
        text: String,
        #[serde(default)]
        target: Option<String>,
        #[serde(default)]
        model: Option<RouteModel>,
    },
    /// 이 세션의 지금까지 대화를 그대로 복사한 갈래 세션을 만든다(「갈래 치기」). 답은 [`ServerMsg::Forked`].
    Fork { member_id: MemberId },
    /// 세션 `from` 을 `into` 에 합친다(받은 일과 마지막 보고를 넘기고 `from` 은 닫는다).
    /// `confirm` 이 거짓이면 합치지 않고 [`ServerMsg::MergePlan`] 만 돌려준다. 참이면 합치고 모든 화면에 [`ServerMsg::Merged`].
    Merge { from: MemberId, into: MemberId, #[serde(default)] confirm: bool },
    /// 직접 합쳤던 세션 `from` 을 되돌린다(합친 뒤 30분 안). 세션·대화·예약·갈래 묶임이 합치기 전으로 돌아간다.
    /// 답은 모든 화면에 [`ServerMsg::Unmerged`] 와 [`ServerMsg::Hello`].
    Unmerge { from: MemberId },
    /// 방 꾸미기로 고친 배치(JSON 글)를 저장한다. `None` 이면 지워서 기본 배치로 돌아간다.
    /// 데몬은 모양을 따지지 않고(JSON 객체인지와 크기만 본다) 데이터 폴더의 `room.json` 에 둔다.
    /// 답은 모든 화면에 [`ServerMsg::RoomSaved`].
    SaveRoom { layout: Option<String> },
    /// 고담비 새 판 상태를 달라. 답은 [`ServerMsg::Update`].
    GetUpdate,
    /// 새 판 확인·올리기·그만두기. 상태가 바뀌면 모든 화면에 [`ServerMsg::Update`].
    UpdateAction { action: UpdateActionKind },
    /// 받아 둔 새 판을 모두 쉴 때 알아서 바꿔 끼울지 정한다(데이터 폴더의 `update.json` 에 남는다).
    SetAutoUpdate { on: bool },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 시키기_모델은_없어도_된다() {
        let old: ClientMsg = serde_json::from_str(r#"{"type":"route","text":"일"}"#).unwrap();
        assert_eq!(old, ClientMsg::Route { text: "일".into(), target: None, model: None });
        let picked: ClientMsg =
            serde_json::from_str(r#"{"type":"route","text":"일","model":{"engine":"codex","model":"gpt-6-luna"}}"#).unwrap();
        let ClientMsg::Route { model: Some(m), .. } = picked else { panic!("모델을 못 읽었어요") };
        assert_eq!((m.engine, m.model.as_str()), (Engine::Codex, "gpt-6-luna"));
    }

    #[test]
    fn 메시지_모양이_고정돼_있다() {
        let msg = ClientMsg::ResolvePermission {
            member_id: "mom".into(),
            request_id: "r1".into(),
            decision: PermissionDecision::Deny { message: "안 돼".into() },
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(
            json,
            r#"{"type":"resolve_permission","member_id":"mom","request_id":"r1","decision":"deny","message":"안 돼"}"#
        );
        assert_eq!(serde_json::from_str::<ClientMsg>(&json).unwrap(), msg);

        let msg = ServerMsg::TurnFinished {
            member_id: "mom".into(),
            outcome: TurnOutcome::Interrupted,
            cost_usd: None,
            duration_ms: Some(12),
        };
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(
            json,
            r#"{"type":"turn_finished","member_id":"mom","outcome":"interrupted","cost_usd":null,"duration_ms":12}"#
        );
        assert_eq!(serde_json::from_str::<ServerMsg>(&json).unwrap(), msg);

        let msg = ClientMsg::SetModel { member_id: "mom".into(), model: None };
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(json, r#"{"type":"set_model","member_id":"mom","model":null}"#);
        assert_eq!(serde_json::from_str::<ClientMsg>(&json).unwrap(), msg);

        let msg = ClientMsg::Assign { from: None, to: "bob".into(), text: "고쳐 줘".into(), repo: None };
        let json = serde_json::to_string(&msg).unwrap();
        assert_eq!(json, r#"{"type":"assign","from":null,"to":"bob","text":"고쳐 줘","repo":null}"#);
        assert_eq!(serde_json::from_str::<ClientMsg>(&json).unwrap(), msg);
        assert_eq!(serde_json::to_string(&ClientMsg::ListManuals).unwrap(), r#"{"type":"list_manuals"}"#);

        let item = ChatItemKind::Handoff { task_id: 7, from: Some("alice".into()), to: "bob".into(), text: "t".into(), result: true };
        assert_eq!(
            serde_json::to_string(&item).unwrap(),
            r#"{"kind":"handoff","task_id":7,"from":"alice","to":"bob","text":"t","result":true}"#
        );
        assert_eq!(serde_json::to_string(&Approval::Ask).unwrap(), r#""ask""#);
        // 확인 없이 실행하는 쪽은 사용자가 골라야만 켜진다.
        assert_eq!(Approval::default(), Approval::Ask);

        let status = MemberStatus::UsingTool { tool: "Bash".into() };
        assert_eq!(serde_json::to_string(&status).unwrap(), r#"{"state":"using_tool","tool":"Bash"}"#);
    }

    #[test]
    fn 사용률은_창_크기를_알아야_나온다() {
        assert_eq!(ContextUsage { used_tokens: 10, window_tokens: 0 }.ratio(), None);
        assert_eq!(ContextUsage { used_tokens: 50, window_tokens: 200 }.ratio(), Some(0.25));
    }
}
