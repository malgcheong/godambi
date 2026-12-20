//! 화면이 들고 있는 상태와, 데몬 메시지를 그 상태에 반영하는 규칙.
//!
//! 여기는 GPUI 를 모른다. 뷰는 [`Model::apply`] 가 돌려준 [`Effect`] 만 보고
//! 가상 목록과 스트리밍 글자를 맞춘다.

use std::{collections::HashMap, sync::Arc};

use nh_proto::{
    ChatItem, ChatItemKind, ClientMsg, ItemId, Member, MemberId, MemberStatus, ModelOption, NoticeLevel,
    PROTOCOL_VERSION, PermissionRequest, RateLimitInfo, ServerMsg, TurnOutcome,
};

/// 구성원마다 처음에 받아 오는 항목 수.
pub const HISTORY_LIMIT: u32 = 500;

#[derive(Debug, Clone, PartialEq)]
pub enum ConnState {
    /// 아직 한 번도 붙지 못했다.
    Connecting,
    Connected,
    /// 끊겼고 다시 붙는 중. 이유를 같이 든다.
    Disconnected { reason: String },
}

/// 채팅 한 줄. 글자는 `Arc<str>` 로 들고 있어 그릴 때마다 복사하지 않는다.
#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub id: ItemId,
    pub ts_ms: i64,
    pub body: EntryBody,
}

#[derive(Debug, Clone, PartialEq)]
pub enum EntryBody {
    User { text: Arc<str> },
    Assistant { text: Arc<str> },
    Tool(ToolEntry),
    Notice { level: NoticeLevel, text: Arc<str> },
    /// 넘긴 일(`result` 가 거짓)이나 돌아온 결과(`result` 가 참). `from` 이 없으면 사용자가 맡긴 것이다.
    Handoff { task_id: i64, from: Option<MemberId>, to: MemberId, text: Arc<str>, result: bool },
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolEntry {
    pub tool_use_id: String,
    pub name: Arc<str>,
    pub summary: Arc<str>,
    /// 보기 좋게 들여 쓴 입력 JSON.
    pub input: Arc<str>,
    /// 없으면 아직 실행 중.
    pub result: Option<ToolOutcome>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ToolOutcome {
    pub is_error: bool,
    pub text: Arc<str>,
    pub truncated: bool,
}

/// 답을 기다리는 승인 요청.
#[derive(Debug, Clone, PartialEq)]
pub struct Permission {
    pub request_id: String,
    pub tool_name: Arc<str>,
    pub summary: Arc<str>,
    pub input: Arc<str>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TurnSummary {
    pub outcome: TurnOutcome,
    pub cost_usd: Option<f64>,
    pub duration_ms: Option<u64>,
}

#[derive(Debug, Default)]
pub struct Chat {
    pub entries: Vec<Entry>,
    /// 아직 항목이 되지 않은, 지금 쓰고 있는 답변 글자.
    pub streaming: String,
    pub permissions: Vec<Permission>,
    /// 기록을 받았는가.
    pub loaded: bool,
    pub last_turn: Option<TurnSummary>,
}

impl Chat {
    /// 가상 목록의 줄 수. 스트리밍 글자가 있으면 꼬리 한 줄이 더 붙는다.
    pub fn row_count(&self) -> usize {
        self.entries.len() + usize::from(!self.streaming.is_empty())
    }
}

/// 모델이 바뀐 뒤 바깥이 해야 할 일.
#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    /// 데몬에 보낸다.
    Send(ClientMsg),
    /// 접속이 새로 맺어졌다. 구성원별 화면 상태를 모두 버린다.
    AllReset,
    /// 그 구성원의 기록이 통째로 바뀌었다. 목록과 스트리밍 글자를 다시 만든다.
    ChatReset(MemberId),
    /// 줄 수가 달라졌을 수 있다. `changed` 가 있으면 그 줄은 높이를 다시 잰다.
    RowsChanged { member_id: MemberId, changed: Option<usize> },
    /// 스트리밍 글자 끝에 덧붙었다.
    StreamAppended { member_id: MemberId, text: String },
    /// 스트리밍 글자가 비워졌다.
    StreamCleared(MemberId),
    /// 구성원의 성격 글이 왔다(달라고 했거나, 저장이 끝났거나).
    Profile { member_id: MemberId, persona: String },
}

#[derive(Debug)]
pub struct Model {
    pub conn: ConnState,
    pub members: Vec<Member>,
    pub rate_limit: Option<RateLimitInfo>,
    /// 고를 수 있는 모델 목록(접속할 때 받는다).
    pub models: Vec<ModelOption>,
    pub selected: Option<MemberId>,
    /// 데몬이 알려 온 오류나 버전 불일치. 화면 위쪽에 띄운다.
    pub error: Option<String>,
    chats: HashMap<MemberId, Chat>,
}

impl Default for Model {
    fn default() -> Self {
        Self::new()
    }
}

impl Model {
    pub fn new() -> Self {
        Self {
            conn: ConnState::Connecting,
            members: Vec::new(),
            rate_limit: None,
            models: Vec::new(),
            selected: None,
            error: None,
            chats: HashMap::new(),
        }
    }

    pub fn is_connected(&self) -> bool {
        self.conn == ConnState::Connected
    }

    pub fn chat(&self, member_id: &str) -> Option<&Chat> {
        self.chats.get(member_id)
    }

    pub fn member(&self, member_id: &str) -> Option<&Member> {
        self.members.iter().find(|m| m.id == member_id)
    }

    pub fn selected_member(&self) -> Option<&Member> {
        self.selected.as_deref().and_then(|id| self.member(id))
    }

    pub fn select(&mut self, member_id: &str) {
        if self.member(member_id).is_some() {
            self.selected = Some(member_id.to_string());
        }
    }

    /// 소켓이 열렸다. 내용은 곧 올 `Hello` 가 채운다.
    pub fn on_connected(&mut self) {
        self.conn = ConnState::Connected;
    }

    /// 소켓이 끊겼다. 보던 내용은 그대로 두고(읽을 수는 있게) 상태만 바꾼다.
    pub fn on_disconnected(&mut self, reason: String) {
        self.conn = ConnState::Disconnected { reason };
    }

    pub fn apply(&mut self, msg: ServerMsg) -> Vec<Effect> {
        match msg {
            ServerMsg::Hello { protocol, members, rate_limit, models, .. } => {
                self.chats.clear();
                self.rate_limit = rate_limit;
                self.models = models;
                if protocol != PROTOCOL_VERSION {
                    self.members.clear();
                    self.selected = None;
                    self.error = Some(format!(
                        "데몬과 화면의 계약 버전이 다릅니다 (데몬 {protocol}, 화면 {PROTOCOL_VERSION})"
                    ));
                    return vec![Effect::AllReset];
                }
                self.error = None;
                self.members = members;
                let keep = self.selected.as_deref().is_some_and(|id| self.member(id).is_some());
                if !keep {
                    self.selected = self.members.first().map(|m| m.id.clone());
                }
                let mut effects = vec![Effect::AllReset];
                effects.extend(self.members.iter().map(|m| {
                    Effect::Send(ClientMsg::GetHistory { member_id: m.id.clone(), limit: HISTORY_LIMIT })
                }));
                effects
            }
            ServerMsg::History { member_id, items, streaming_text, pending_permissions } => {
                let chat = self.chats.entry(member_id.clone()).or_default();
                chat.entries = items.into_iter().map(Entry::from).collect();
                chat.entries.sort_by_key(|e| e.id);
                chat.streaming = streaming_text;
                chat.permissions = pending_permissions.into_iter().map(Permission::from).collect();
                chat.loaded = true;
                vec![Effect::ChatReset(member_id)]
            }
            ServerMsg::MemberUpdated { member } => {
                match self.members.iter_mut().find(|m| m.id == member.id) {
                    Some(slot) => {
                        *slot = member;
                        Vec::new()
                    }
                    None => {
                        // 접속 뒤에 새로 생긴 구성원.
                        let member_id = member.id.clone();
                        self.members.push(member);
                        if self.selected.is_none() {
                            self.selected = Some(member_id.clone());
                        }
                        vec![Effect::Send(ClientMsg::GetHistory { member_id, limit: HISTORY_LIMIT })]
                    }
                }
            }
            ServerMsg::ItemAdded { item } => {
                let member_id = item.member_id.clone();
                let chat = self.chats.entry(member_id.clone()).or_default();
                let mut effects = Vec::new();
                if matches!(item.kind, ChatItemKind::AssistantText { .. }) && !chat.streaming.is_empty() {
                    chat.streaming.clear();
                    effects.push(Effect::StreamCleared(member_id.clone()));
                }
                let entry = Entry::from(item);
                // 번호는 단조 증가하므로 보통은 맨 끝이다. 같은 번호가 이미 있으면 덮어쓴다.
                let index = match chat.entries.binary_search_by_key(&entry.id, |e| e.id) {
                    Ok(index) => {
                        chat.entries[index] = entry;
                        index
                    }
                    Err(index) => {
                        chat.entries.insert(index, entry);
                        index
                    }
                };
                effects.push(Effect::RowsChanged { member_id, changed: Some(index) });
                effects
            }
            ServerMsg::ItemUpdated { item } => {
                let member_id = item.member_id.clone();
                let Some(chat) = self.chats.get_mut(&member_id) else {
                    return Vec::new();
                };
                match chat.entries.binary_search_by_key(&item.id, |e| e.id) {
                    Ok(index) => {
                        chat.entries[index] = Entry::from(item);
                        vec![Effect::RowsChanged { member_id, changed: Some(index) }]
                    }
                    // 받아 온 범위 밖의 옛 항목이면 버린다.
                    Err(_) => Vec::new(),
                }
            }
            ServerMsg::TextDelta { member_id, text } => {
                if text.is_empty() {
                    return Vec::new();
                }
                let chat = self.chats.entry(member_id.clone()).or_default();
                let started = chat.streaming.is_empty();
                chat.streaming.push_str(&text);
                let mut effects = Vec::new();
                if started {
                    effects.push(Effect::RowsChanged { member_id: member_id.clone(), changed: None });
                }
                effects.push(Effect::StreamAppended { member_id, text });
                effects
            }
            ServerMsg::PermissionRequested { request } => {
                let chat = self.chats.entry(request.member_id.clone()).or_default();
                if !chat.permissions.iter().any(|p| p.request_id == request.request_id) {
                    chat.permissions.push(Permission::from(request));
                }
                Vec::new()
            }
            ServerMsg::PermissionResolved { member_id, request_id } => {
                if let Some(chat) = self.chats.get_mut(&member_id) {
                    chat.permissions.retain(|p| p.request_id != request_id);
                }
                Vec::new()
            }
            ServerMsg::TurnFinished { member_id, outcome, cost_usd, duration_ms } => {
                let chat = self.chats.entry(member_id.clone()).or_default();
                chat.last_turn = Some(TurnSummary { outcome, cost_usd, duration_ms });
                // 턴이 끝났는데 항목이 되지 못한 글자가 남아 있으면 다음 턴 글자와 섞인다. 비운다.
                if chat.streaming.is_empty() {
                    Vec::new()
                } else {
                    chat.streaming.clear();
                    vec![
                        Effect::StreamCleared(member_id.clone()),
                        Effect::RowsChanged { member_id, changed: None },
                    ]
                }
            }
            ServerMsg::CodexRateLimit { .. } => Vec::new(),
            ServerMsg::RateLimit { info } => {
                self.rate_limit = Some(info);
                Vec::new()
            }
            ServerMsg::Error { message } => {
                self.error = Some(message);
                Vec::new()
            }
            ServerMsg::MemberProfile { member_id, persona } => vec![Effect::Profile { member_id, persona }],
            // `nh` 명령이 받는 답이다. 화면은 쓰지 않는다.
            ServerMsg::Assigned { .. }
            | ServerMsg::Update { .. }
            | ServerMsg::Manuals { .. }
            | ServerMsg::Manual { .. }
            | ServerMsg::Memories { .. }
            | ServerMsg::Memory { .. }
            | ServerMsg::Tidy { .. }
            | ServerMsg::TidyApplied { .. }
            | ServerMsg::TidyUndone { .. }
            | ServerMsg::Reports { .. }
            | ServerMsg::Report { .. }
            | ServerMsg::TasksRemoved { .. }
            | ServerMsg::DeletedTasks { .. }
            | ServerMsg::Usage { .. }
            | ServerMsg::Engines { .. }
            | ServerMsg::EngineModels { .. }
            | ServerMsg::Dirs { .. }
            | ServerMsg::EngineJob { .. }
            | ServerMsg::Schedules { .. }
            | ServerMsg::FileSaved { .. }
            | ServerMsg::Routed { .. }
            | ServerMsg::RouteAsk { .. }
            | ServerMsg::Forked { .. }
            | ServerMsg::MergePlan { .. }
            | ServerMsg::Merged { .. }
            | ServerMsg::Unmerged { .. }
            | ServerMsg::RoomSaved
            | ServerMsg::PushDevices { .. }
            | ServerMsg::PushRegistered { .. }
            | ServerMsg::Tasks { .. }
            | ServerMsg::TaskUpdated { .. }
            | ServerMsg::Remote { .. }
            | ServerMsg::Skills { .. }
            | ServerMsg::Skill { .. }
            | ServerMsg::Files { .. }
            | ServerMsg::FileText { .. }
            | ServerMsg::FilesTrashed { .. }
            | ServerMsg::ClaudeAccounts { .. }
            | ServerMsg::Wikis { .. }
            | ServerMsg::Wiki { .. }
            | ServerMsg::Settings { .. } => Vec::new(),
        }
    }

    /// 화면에 보일 이름. 모르는 id 면 id 를 그대로 쓴다.
    pub fn member_name(&self, member_id: &str) -> String {
        self.member(member_id).map_or_else(|| member_id.to_string(), |member| member.name.clone())
    }
}

impl From<ChatItem> for Entry {
    fn from(item: ChatItem) -> Self {
        let body = match item.kind {
            ChatItemKind::UserText { text } => EntryBody::User { text: text.into() },
            ChatItemKind::AssistantText { text } => EntryBody::Assistant { text: text.into() },
            ChatItemKind::ToolCall { tool_use_id, name, summary, input, result } => EntryBody::Tool(ToolEntry {
                tool_use_id,
                name: name.into(),
                summary: summary.into(),
                input: pretty_json(&input),
                result: result.map(|r| ToolOutcome {
                    is_error: r.is_error,
                    text: r.text.into(),
                    truncated: r.truncated,
                }),
            }),
            ChatItemKind::Notice { level, text } => EntryBody::Notice { level, text: text.into() },
            ChatItemKind::Handoff { task_id, from, to, text, result } => {
                EntryBody::Handoff { task_id, from, to, text: text.into(), result }
            }
        };
        Entry { id: item.id, ts_ms: item.ts_ms, body }
    }
}

impl From<PermissionRequest> for Permission {
    fn from(request: PermissionRequest) -> Self {
        Permission {
            request_id: request.request_id,
            tool_name: request.tool_name.into(),
            summary: request.summary.into(),
            input: pretty_json(&request.input),
        }
    }
}

/// 기본 모델(고르지 않음)을 가리키는 표시 이름.
pub const DEFAULT_MODEL_LABEL: &str = "기본값";

/// 고른 모델을 화면에 보일 이름. 목록에 있으면 그 이름표, 없으면 원문, 고르지 않았으면 "기본값".
pub fn model_choice_label(models: &[ModelOption], choice: Option<&str>) -> String {
    match choice {
        None => DEFAULT_MODEL_LABEL.to_string(),
        Some(id) => {
            models.iter().find(|option| option.id == id).map_or_else(|| id.to_string(), |option| option.label.clone())
        }
    }
}

/// 고른 모델이 아직 적용되지 않았는가(마지막으로 답한 모델과 다른가).
///
/// 고른 값은 `opus` 같은 별칭일 수 있고 실제 이름은 `claude-opus-4-…` 꼴이라,
/// 실제 이름이 고른 값을 품고 있으면 같은 것으로 본다. 기본값은 견줄 수 없으니 알리지 않는다.
pub fn model_change_pending(member: &Member) -> bool {
    match (&member.model_choice, &member.model) {
        (Some(choice), Some(actual)) => !actual.to_lowercase().contains(&choice.to_lowercase()),
        _ => false,
    }
}

fn pretty_json(value: &serde_json::Value) -> Arc<str> {
    serde_json::to_string_pretty(value).unwrap_or_else(|_| value.to_string()).into()
}

/// 상태 표시 색을 고르는 기준.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatusTone {
    Off,
    Ready,
    Working,
    Attention,
    Failed,
}

/// 턴이 진행 중이라 중단 버튼을 보여야 하는가.
pub fn is_busy(status: &MemberStatus) -> bool {
    matches!(
        status,
        MemberStatus::Starting
            | MemberStatus::Thinking
            | MemberStatus::Responding
            | MemberStatus::UsingTool { .. }
            | MemberStatus::WaitingPermission
    )
}

pub fn status_label(status: &MemberStatus) -> String {
    match status {
        MemberStatus::Offline => "꺼짐".into(),
        MemberStatus::Starting => "시작 중".into(),
        MemberStatus::Idle => "대기".into(),
        MemberStatus::Background { count } => format!("뒤에서 {count}건"),
        MemberStatus::Thinking => "생각 중".into(),
        MemberStatus::Responding => "답변 중".into(),
        MemberStatus::UsingTool { tool } => format!("{tool} 실행 중"),
        MemberStatus::WaitingPermission => "승인 대기".into(),
        MemberStatus::Failed { .. } => "오류".into(),
    }
}

pub fn status_tone(status: &MemberStatus) -> StatusTone {
    match status {
        MemberStatus::Offline => StatusTone::Off,
        MemberStatus::Idle => StatusTone::Ready,
        MemberStatus::Starting
        | MemberStatus::Background { .. }
        | MemberStatus::Thinking
        | MemberStatus::Responding
        | MemberStatus::UsingTool { .. } => StatusTone::Working,
        MemberStatus::WaitingPermission => StatusTone::Attention,
        MemberStatus::Failed { .. } => StatusTone::Failed,
    }
}

/// 사용률(0.0 ~ 1.0)을 `42%` 꼴로.
pub fn percent(ratio: f32) -> String {
    format!("{:.0}%", (ratio.clamp(0.0, 9.99) * 100.0).round())
}

/// 초기화 시각까지 남은 시간을 `2시간 5분` 꼴로. 이미 지났으면 `None`.
pub fn remaining_label(resets_at_secs: i64, now_secs: i64) -> Option<String> {
    let left = resets_at_secs - now_secs;
    if left <= 0 {
        return None;
    }
    let minutes = left / 60;
    Some(match (minutes / 1440, (minutes / 60) % 24, minutes % 60) {
        (0, 0, m) => format!("{}분", m.max(1)),
        (0, h, m) => format!("{h}시간 {m}분"),
        (d, h, _) => format!("{d}일 {h}시간"),
    })
}

pub fn turn_label(turn: &TurnSummary) -> String {
    let mut parts = vec![match &turn.outcome {
        TurnOutcome::Success => "지난 턴 완료".to_string(),
        TurnOutcome::Interrupted => "지난 턴 중단됨".to_string(),
        TurnOutcome::Error { message } => format!("지난 턴 오류: {message}"),
    }];
    if let Some(ms) = turn.duration_ms {
        parts.push(format!("{:.1}초", ms as f64 / 1000.0));
    }
    if let Some(cost) = turn.cost_usd {
        parts.push(format!("${cost:.3}"));
    }
    parts.join(" · ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use nh_proto::{ContextUsage, PermissionDecision, ToolResult};
    use serde_json::json;

    fn member(id: &str) -> Member {
        Member {
            id: id.into(),
            name: id.to_uppercase(),
            role: "역할".into(),
            cwd: "D:/work".into(),
            model: None,
            engine: Default::default(),
            model_choice: None,
            approval: Default::default(),
            look: None,
            bubbles: Default::default(),
            progress: None,
            queued: Vec::new(),
            unread: false,
            root: None,
            status: MemberStatus::Idle,
            context: Some(ContextUsage { used_tokens: 10, window_tokens: 100 }),
        }
    }

    fn item(id: ItemId, member_id: &str, kind: ChatItemKind) -> ChatItem {
        ChatItem { id, member_id: member_id.into(), ts_ms: 1_000 + id, kind }
    }

    fn user(id: ItemId, text: &str) -> ChatItem {
        item(id, "mom", ChatItemKind::UserText { text: text.into() })
    }

    fn assistant(id: ItemId, text: &str) -> ChatItem {
        item(id, "mom", ChatItemKind::AssistantText { text: text.into() })
    }

    fn tool(id: ItemId, result: Option<ToolResult>) -> ChatItem {
        item(
            id,
            "mom",
            ChatItemKind::ToolCall {
                tool_use_id: format!("tu{id}"),
                name: "Bash".into(),
                summary: "ls".into(),
                input: json!({"command": "ls"}),
                result,
            },
        )
    }

    fn permission(request_id: &str) -> PermissionRequest {
        PermissionRequest {
            request_id: request_id.into(),
            member_id: "mom".into(),
            tool_name: "Bash".into(),
            summary: "rm -rf".into(),
            input: json!({"command": "rm -rf x"}),
            tool_use_id: None,
        }
    }

    fn options() -> Vec<ModelOption> {
        vec![
            ModelOption { id: "opus".into(), label: "Opus".into() },
            ModelOption { id: "sonnet".into(), label: "Sonnet".into() },
        ]
    }

    #[test]
    fn 모델_목록을_받고_고른_모델을_따라간다() {
        let mut model = Model::new();
        hello(&mut model);
        assert_eq!(model.models, options());
        assert_eq!(model.member("mom").unwrap().model_choice, None);

        let mut mom = member("mom");
        mom.model_choice = Some("sonnet".into());
        assert!(model.apply(ServerMsg::MemberUpdated { member: mom }).is_empty());
        let mom = model.member("mom").unwrap();
        assert_eq!(mom.model_choice.as_deref(), Some("sonnet"));
        assert_eq!(model_choice_label(&model.models, mom.model_choice.as_deref()), "Sonnet");
        // 다른 구성원은 그대로다.
        assert_eq!(model.member("dad").unwrap().model_choice, None);
    }

    #[test]
    fn 모델_이름표는_목록에_없으면_원문으로_떨어진다() {
        let models = options();
        assert_eq!(model_choice_label(&models, Some("opus")), "Opus");
        assert_eq!(model_choice_label(&models, Some("claude-custom-1")), "claude-custom-1");
        assert_eq!(model_choice_label(&models, None), DEFAULT_MODEL_LABEL);
        assert_eq!(model_choice_label(&[], Some("opus")), "opus");
    }

    #[test]
    fn 고른_모델이_아직_적용되지_않았는지_안다() {
        let mut mom = member("mom");
        // 아직 답한 적이 없거나 기본값이면 알릴 것이 없다.
        assert!(!model_change_pending(&mom));
        mom.model_choice = Some("opus".into());
        assert!(!model_change_pending(&mom));
        mom.model = Some("claude-sonnet-4-5".into());
        assert!(model_change_pending(&mom));
        // 별칭은 실제 이름에 들어 있으면 같은 모델로 본다.
        mom.model = Some("claude-opus-4-1".into());
        assert!(!model_change_pending(&mom));
        mom.model_choice = None;
        assert!(!model_change_pending(&mom));
    }

    fn hello(model: &mut Model) -> Vec<Effect> {
        model.on_connected();
        model.apply(ServerMsg::Hello {
            protocol: PROTOCOL_VERSION,
            members: vec![member("mom"), member("dad")],
            rate_limit: None,
            codex_rate_limit: None,
            models: options(),
            rotate_tokens: 0,
            undoable_merges: Vec::new(),
        })
    }

    fn history(model: &mut Model, items: Vec<ChatItem>) -> Vec<Effect> {
        model.apply(ServerMsg::History {
            member_id: "mom".into(),
            items,
            streaming_text: String::new(),
            pending_permissions: Vec::new(),
        })
    }

    #[test]
    fn 접속하면_구성원마다_기록을_청한다() {
        let mut model = Model::new();
        let effects = hello(&mut model);
        assert_eq!(
            effects,
            vec![
                Effect::AllReset,
                Effect::Send(ClientMsg::GetHistory { member_id: "mom".into(), limit: HISTORY_LIMIT }),
                Effect::Send(ClientMsg::GetHistory { member_id: "dad".into(), limit: HISTORY_LIMIT }),
            ]
        );
        assert_eq!(model.selected.as_deref(), Some("mom"));
        assert!(model.is_connected());
    }

    #[test]
    fn 계약_버전이_다르면_기록을_청하지_않는다() {
        let mut model = Model::new();
        let effects = model.apply(ServerMsg::Hello {
            protocol: PROTOCOL_VERSION + 1,
            members: vec![member("mom")],
            rate_limit: None,
            codex_rate_limit: None,
            models: Vec::new(),
            rotate_tokens: 0,
            undoable_merges: Vec::new(),
        });
        assert_eq!(effects, vec![Effect::AllReset]);
        assert!(model.members.is_empty());
        assert!(model.error.is_some());
    }

    #[test]
    fn 기록을_받으면_통째로_바꾼다() {
        let mut model = Model::new();
        hello(&mut model);
        let effects = model.apply(ServerMsg::History {
            member_id: "mom".into(),
            items: vec![user(1, "안녕"), assistant(2, "네")],
            streaming_text: "쓰는 중".into(),
            pending_permissions: vec![permission("r1")],
        });
        assert_eq!(effects, vec![Effect::ChatReset("mom".into())]);
        let chat = model.chat("mom").unwrap();
        assert!(chat.loaded);
        assert_eq!(chat.entries.len(), 2);
        assert_eq!(chat.streaming, "쓰는 중");
        assert_eq!(chat.permissions.len(), 1);
        // 항목 둘에 스트리밍 꼬리 한 줄.
        assert_eq!(chat.row_count(), 3);
        assert!(model.chat("dad").is_none());
    }

    #[test]
    fn 글자_조각은_쌓이고_답변_항목이_오면_비운다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, vec![user(1, "안녕")]);

        let first = model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: "안녕".into() });
        assert_eq!(
            first,
            vec![
                Effect::RowsChanged { member_id: "mom".into(), changed: None },
                Effect::StreamAppended { member_id: "mom".into(), text: "안녕".into() },
            ]
        );
        // 두 번째부터는 줄 수가 그대로다.
        let second = model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: "하세요".into() });
        assert_eq!(second, vec![Effect::StreamAppended { member_id: "mom".into(), text: "하세요".into() }]);
        assert!(model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: String::new() }).is_empty());
        assert_eq!(model.chat("mom").unwrap().streaming, "안녕하세요");
        assert_eq!(model.chat("mom").unwrap().row_count(), 2);

        let done = model.apply(ServerMsg::ItemAdded { item: assistant(2, "안녕하세요") });
        assert_eq!(
            done,
            vec![
                Effect::StreamCleared("mom".into()),
                Effect::RowsChanged { member_id: "mom".into(), changed: Some(1) },
            ]
        );
        let chat = model.chat("mom").unwrap();
        assert!(chat.streaming.is_empty());
        assert_eq!(chat.row_count(), 2);
    }

    #[test]
    fn 툴_호출_항목은_글자를_비우지_않는다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, Vec::new());
        model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: "확인".into() });
        let effects = model.apply(ServerMsg::ItemAdded { item: tool(5, None) });
        assert_eq!(effects, vec![Effect::RowsChanged { member_id: "mom".into(), changed: Some(0) }]);
        assert_eq!(model.chat("mom").unwrap().streaming, "확인");
    }

    #[test]
    fn 항목은_번호로_찾아_바꾼다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, vec![user(1, "해 줘"), tool(2, None), assistant(3, "끝")]);

        let result = ToolResult { is_error: true, text: "실패".into(), truncated: false };
        let effects = model.apply(ServerMsg::ItemUpdated { item: tool(2, Some(result)) });
        assert_eq!(effects, vec![Effect::RowsChanged { member_id: "mom".into(), changed: Some(1) }]);
        let chat = model.chat("mom").unwrap();
        assert_eq!(chat.entries.len(), 3);
        let EntryBody::Tool(entry) = &chat.entries[1].body else {
            panic!("툴 항목이어야 한다");
        };
        let outcome = entry.result.as_ref().unwrap();
        assert!(outcome.is_error);
        assert_eq!(&*outcome.text, "실패");

        // 모르는 번호는 버린다.
        assert!(model.apply(ServerMsg::ItemUpdated { item: tool(99, None) }).is_empty());
        assert_eq!(model.chat("mom").unwrap().entries.len(), 3);
    }

    #[test]
    fn 같은_번호가_다시_오면_겹치지_않는다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, vec![user(1, "하나"), user(3, "셋")]);
        model.apply(ServerMsg::ItemAdded { item: user(3, "셋 고침") });
        let late = model.apply(ServerMsg::ItemAdded { item: user(2, "둘") });
        assert_eq!(late, vec![Effect::RowsChanged { member_id: "mom".into(), changed: Some(1) }]);
        let ids: Vec<ItemId> = model.chat("mom").unwrap().entries.iter().map(|e| e.id).collect();
        assert_eq!(ids, vec![1, 2, 3]);
        assert_eq!(model.chat("mom").unwrap().entries[2].body, EntryBody::User { text: "셋 고침".into() });
    }

    #[test]
    fn 승인_요청은_붙었다가_처리되면_사라진다() {
        let mut model = Model::new();
        hello(&mut model);
        model.apply(ServerMsg::PermissionRequested { request: permission("r1") });
        model.apply(ServerMsg::PermissionRequested { request: permission("r1") });
        model.apply(ServerMsg::PermissionRequested { request: permission("r2") });
        assert_eq!(model.chat("mom").unwrap().permissions.len(), 2);

        model.apply(ServerMsg::PermissionResolved { member_id: "mom".into(), request_id: "r1".into() });
        let left: Vec<&str> =
            model.chat("mom").unwrap().permissions.iter().map(|p| p.request_id.as_str()).collect();
        assert_eq!(left, vec!["r2"]);
        // 없는 요청이나 모르는 구성원은 무시한다.
        model.apply(ServerMsg::PermissionResolved { member_id: "nobody".into(), request_id: "r2".into() });
        assert_eq!(model.chat("mom").unwrap().permissions.len(), 1);
    }

    #[test]
    fn 다시_접속하면_옛_내용을_버린다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, vec![user(1, "안녕")]);
        model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: "쓰다 만".into() });
        model.apply(ServerMsg::PermissionRequested { request: permission("r1") });
        model.select("dad");

        model.on_disconnected("끊김".into());
        assert!(!model.is_connected());
        // 끊긴 동안에도 보던 내용은 남아 있다.
        assert_eq!(model.chat("mom").unwrap().entries.len(), 1);

        let effects = hello(&mut model);
        assert_eq!(effects[0], Effect::AllReset);
        assert!(model.chat("mom").is_none());
        assert!(model.is_connected());
        // 고른 구성원은 그대로다.
        assert_eq!(model.selected.as_deref(), Some("dad"));

        history(&mut model, vec![user(1, "안녕"), assistant(2, "쓰다 만 답")]);
        let chat = model.chat("mom").unwrap();
        assert!(chat.streaming.is_empty());
        assert!(chat.permissions.is_empty());
        assert_eq!(chat.entries.len(), 2);
    }

    #[test]
    fn 구성원이_바뀌면_자리를_지키고_새_구성원은_기록을_청한다() {
        let mut model = Model::new();
        hello(&mut model);
        let mut mom = member("mom");
        mom.status = MemberStatus::UsingTool { tool: "Bash".into() };
        assert!(model.apply(ServerMsg::MemberUpdated { member: mom }).is_empty());
        assert_eq!(model.members.len(), 2);
        assert!(is_busy(&model.member("mom").unwrap().status));

        let effects = model.apply(ServerMsg::MemberUpdated { member: member("kid") });
        assert_eq!(
            effects,
            vec![Effect::Send(ClientMsg::GetHistory { member_id: "kid".into(), limit: HISTORY_LIMIT })]
        );
        assert_eq!(model.members.len(), 3);
    }

    #[test]
    fn 턴이_끝나면_남은_글자를_비우고_결과를_적는다() {
        let mut model = Model::new();
        hello(&mut model);
        history(&mut model, Vec::new());
        model.apply(ServerMsg::TextDelta { member_id: "mom".into(), text: "쓰다 만".into() });
        let effects = model.apply(ServerMsg::TurnFinished {
            member_id: "mom".into(),
            outcome: TurnOutcome::Interrupted,
            cost_usd: Some(0.0123),
            duration_ms: Some(1500),
        });
        assert_eq!(
            effects,
            vec![
                Effect::StreamCleared("mom".into()),
                Effect::RowsChanged { member_id: "mom".into(), changed: None },
            ]
        );
        let chat = model.chat("mom").unwrap();
        assert_eq!(chat.row_count(), 0);
        assert_eq!(turn_label(chat.last_turn.as_ref().unwrap()), "지난 턴 중단됨 · 1.5초 · $0.012");
    }

    #[test]
    fn 한도와_오류를_적어_둔다() {
        let mut model = Model::new();
        hello(&mut model);
        model.apply(ServerMsg::RateLimit {
            info: RateLimitInfo { status: "allowed".into(), five_hour: Some(0.5), seven_day: None, resets_at: None, limit_type: None, five_hour_resets_at: None, seven_day_resets_at: None, fable: None, fable_resets_at: None, updated_at: None },
        });
        assert_eq!(model.rate_limit.as_ref().unwrap().five_hour, Some(0.5));
        model.apply(ServerMsg::Error { message: "모르는 구성원".into() });
        assert_eq!(model.error.as_deref(), Some("모르는 구성원"));
    }

    #[test]
    fn 상태_표시_규칙() {
        assert!(!is_busy(&MemberStatus::Idle));
        assert!(!is_busy(&MemberStatus::Offline));
        assert!(!is_busy(&MemberStatus::Failed { message: "x".into() }));
        for busy in [
            MemberStatus::Starting,
            MemberStatus::Thinking,
            MemberStatus::Responding,
            MemberStatus::UsingTool { tool: "Edit".into() },
            MemberStatus::WaitingPermission,
        ] {
            assert!(is_busy(&busy), "{busy:?}");
        }
        assert_eq!(status_label(&MemberStatus::UsingTool { tool: "Edit".into() }), "Edit 실행 중");
        assert_eq!(status_tone(&MemberStatus::WaitingPermission), StatusTone::Attention);
        assert_eq!(percent(0.4249), "42%");
        assert_eq!(remaining_label(100, 100), None);
        assert_eq!(remaining_label(130, 100).as_deref(), Some("1분"));
        assert_eq!(remaining_label(100 + 2 * 3600 + 5 * 60, 100).as_deref(), Some("2시간 5분"));
        assert_eq!(remaining_label(100 + 3 * 86400 + 4 * 3600, 100).as_deref(), Some("3일 4시간"));
    }

    #[test]
    fn 거절_메시지_모양() {
        // 화면이 보내는 거절이 계약대로 직렬화되는지.
        let msg = ClientMsg::ResolvePermission {
            member_id: "mom".into(),
            request_id: "r1".into(),
            decision: PermissionDecision::Allow,
        };
        assert_eq!(
            serde_json::to_string(&msg).unwrap(),
            r#"{"type":"resolve_permission","member_id":"mom","request_id":"r1","decision":"allow"}"#
        );
    }
}
