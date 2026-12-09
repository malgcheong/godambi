//! Claude CLI 가 stdout 으로 내는 원본 메시지를 구성원 단위 사건으로 바꾼다.
//!
//! 입출력이 없는 순수 상태 기계라서, 실측 로그를 그대로 흘려 넣어 검증할 수 있다.
//! 원본 형식은 `docs/claude-cli-protocol.md` 참고.

use nh_proto::{
    ChatItemKind, ContextUsage, MemberStatus, NoticeLevel, RateLimitInfo, ToolResult, TurnOutcome,
};
use serde_json::Value;

/// 툴 결과 본문을 저장·전송할 때의 최대 글자 수.
const MAX_RESULT_CHARS: usize = 20_000;
/// 요약 한 줄의 최대 글자 수.
const MAX_SUMMARY_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq)]
pub enum Effect {
    /// CLI 가 알려 준 세션. 턴마다 다시 나오므로 받는 쪽이 중복을 걸러야 한다.
    Session { session_id: String, model: Option<String> },
    Status(MemberStatus),
    TextDelta(String),
    AddItem(ChatItemKind),
    ToolResult { tool_use_id: String, result: ToolResult },
    Permission {
        request_id: String,
        tool_name: String,
        summary: String,
        input: Value,
        tool_use_id: Option<String>,
    },
    Context(ContextUsage),
    RateLimit(RateLimitInfo),
    CodexRateLimit(nh_proto::CodexRateLimits),
    /// `tokens_in` 은 이 턴에 들어간 입력 토큰(캐시 포함), `tokens_out` 은 출력 토큰.
    TurnFinished { outcome: TurnOutcome, cost_usd: Option<f64>, duration_ms: Option<u64>, tokens_in: u64, tokens_out: u64 },
}

/// CLI 가 Fable 주간 한도를 부르는 이름. Claude Code 화면에는 「Fable limit」 으로 나온다.
const FABLE_WINDOW: &str = "seven_day_overage_included";

/// 한도 경고를 사람 말로. 예: 「주간 사용량이 한도에 가까워요 (87% 씀 · 2일 3시간 뒤 초기화)」
fn rate_limit_notice(status: &str, limit_type: &str, used: Option<f64>, resets_in_secs: Option<i64>) -> String {
    let window = match limit_type {
        "five_hour" => "5시간 사용량",
        "seven_day" => "주간 사용량",
        FABLE_WINDOW => "Fable 주간 사용량",
        _ => "사용량",
    };
    let head = match status {
        "allowed_warning" => format!("{window}이 한도에 가까워요"),
        "rejected" => format!("{window}이 한도에 걸렸어요"),
        other => format!("{window} 한도 상태: {other}"),
    };
    let mut details = Vec::new();
    if let Some(used) = used {
        details.push(format!("{}% 씀", (used * 100.0).round() as i64));
    }
    if let Some(minutes) = resets_in_secs.map(|s| s / 60).filter(|m| *m > 0) {
        let (days, hours, mins) = (minutes / 1440, minutes % 1440 / 60, minutes % 60);
        let text = if days > 0 {
            format!("{days}일 {hours}시간")
        } else if hours > 0 {
            format!("{hours}시간 {mins}분")
        } else {
            format!("{mins}분")
        };
        details.push(format!("{text} 뒤 초기화"));
    }
    if details.is_empty() { head } else { format!("{head} ({})", details.join(" · ")) }
}

#[derive(Debug)]
pub struct Translator {
    status: MemberStatus,
    context: ContextUsage,
    /// 프로세스 누적 비용. 턴별 비용은 차이로 구한다.
    total_cost: f64,
    /// 감독자가 중단을 요청했는지. 다음 `result` 를 "중단됨" 으로 읽는다.
    interrupt_requested: bool,
    /// 이미 알린 한도 경고(창·상태·풀리는 때). 같은 것은 세션에서 한 번만 알린다.
    rate_limit_warned: std::collections::HashSet<String>,
    /// 돌고 있는 백그라운드 작업 수(CLI 의 `background_tasks_changed` 가 알려 준다).
    background: u32,
}

impl Translator {
    pub fn new(context: Option<ContextUsage>) -> Self {
        Self {
            status: MemberStatus::Offline,
            context: context.unwrap_or(ContextUsage { used_tokens: 0, window_tokens: 0 }),
            total_cost: 0.0,
            interrupt_requested: false,
            rate_limit_warned: Default::default(),
            background: 0,
        }
    }

    /// 새 프로세스를 띄웠을 때. 누적 비용은 프로세스마다 0 에서 다시 시작한다.
    pub fn process_started(&mut self) {
        self.total_cost = 0.0;
        self.interrupt_requested = false;
        self.background = 0;
    }

    pub fn mark_interrupt_requested(&mut self) {
        self.interrupt_requested = true;
    }

    /// 감독자가 직접 상태를 바꿀 때(프로세스 시작, 승인 응답, 프로세스 종료).
    /// 바뀌었으면 `true`.
    pub fn force_status(&mut self, status: MemberStatus) -> bool {
        if self.status == status {
            return false;
        }
        self.status = status;
        true
    }

    /// 지금 돌고 있는 백그라운드 작업 수. 프로세스를 내리면 이 작업들과 끝났다는 알림이 같이 사라진다.
    pub fn background_tasks(&self) -> u32 {
        self.background
    }

    fn set_status(&mut self, status: MemberStatus, out: &mut Vec<Effect>) {
        // 턴이 끝났어도 백그라운드 작업이 돌면 「한가함」 이 아니다.
        let status = match status {
            MemberStatus::Idle | MemberStatus::Background { .. } if self.background > 0 => {
                MemberStatus::Background { count: self.background }
            }
            MemberStatus::Background { .. } => MemberStatus::Idle,
            other => other,
        };
        if self.force_status(status.clone()) {
            out.push(Effect::Status(status));
        }
    }

    pub fn handle(&mut self, raw: &Value) -> Vec<Effect> {
        let mut out = Vec::new();
        // 서브에이전트가 낸 메시지는 본 대화에 섞지 않는다. 결과는 Agent 툴의 결과로 들어온다.
        if raw.get("parent_tool_use_id").is_some_and(|v| !v.is_null()) {
            return out;
        }
        match str_at(raw, "type") {
            "system" => self.on_system(raw, &mut out),
            "stream_event" => self.on_stream_event(&raw["event"], &mut out),
            "assistant" => self.on_assistant(raw, &mut out),
            "user" => self.on_user(raw, &mut out),
            "control_request" => self.on_control_request(raw, &mut out),
            "rate_limit_event" => self.on_rate_limit(&raw["rate_limit_info"], &mut out),
            "result" => self.on_result(raw, &mut out),
            _ => {}
        }
        out
    }

    fn on_system(&mut self, raw: &Value, out: &mut Vec<Effect>) {
        match str_at(raw, "subtype") {
            "init" => {
                if let Some(session_id) = raw["session_id"].as_str() {
                    out.push(Effect::Session {
                        session_id: session_id.to_owned(),
                        model: raw["model"].as_str().map(str::to_owned),
                    });
                }
            }
            "status" if str_at(raw, "status") == "requesting" => {
                // 답변을 쓰던 중이면 그대로 둔다. 요청 시작 신호는 블록 시작보다 먼저 온다.
                if !matches!(self.status, MemberStatus::Responding) {
                    self.set_status(MemberStatus::Thinking, out);
                }
            }
            "background_tasks_changed" => {
                self.background = raw["tasks"].as_array().map_or(0, |tasks| tasks.len() as u32);
                // 턴 사이에 바뀌었으면 겉모습도 바꾼다(턴 중이면 턴이 끝날 때 반영된다).
                if matches!(self.status, MemberStatus::Idle | MemberStatus::Background { .. }) {
                    self.set_status(MemberStatus::Idle, out);
                }
            }
            "compact_boundary" => out.push(Effect::AddItem(ChatItemKind::Notice {
                level: NoticeLevel::Warning,
                text: "컨텍스트가 가득 차서 자동 압축됐어요. 앞선 대화의 세부가 빠졌을 수 있어요.".into(),
            })),
            _ => {}
        }
    }

    fn on_stream_event(&mut self, event: &Value, out: &mut Vec<Effect>) {
        match str_at(event, "type") {
            "content_block_start" => {
                let block = &event["content_block"];
                match str_at(block, "type") {
                    "thinking" => self.set_status(MemberStatus::Thinking, out),
                    "text" => self.set_status(MemberStatus::Responding, out),
                    "tool_use" => self.set_status(
                        MemberStatus::UsingTool { tool: str_at(block, "name").to_owned() },
                        out,
                    ),
                    _ => {}
                }
            }
            "content_block_delta" => {
                let delta = &event["delta"];
                if str_at(delta, "type") == "text_delta" {
                    let text = str_at(delta, "text");
                    if !text.is_empty() {
                        out.push(Effect::TextDelta(text.to_owned()));
                    }
                }
            }
            _ => {}
        }
    }

    fn on_assistant(&mut self, raw: &Value, out: &mut Vec<Effect>) {
        let message = &raw["message"];
        for block in message["content"].as_array().into_iter().flatten() {
            match str_at(block, "type") {
                "text" => {
                    let text = str_at(block, "text");
                    if !text.trim().is_empty() {
                        out.push(Effect::AddItem(ChatItemKind::AssistantText { text: text.to_owned() }));
                    }
                }
                // 사용자에게 보이라고 쓴 중간 글을 CLI 가 「생각」 칸으로 바꿔 보내는 때가 있다(서명에 narration).
                // 진짜 생각은 내용이 비어 온다. 이 글을 버리면 대화창에서 사라지므로 보통 글로 남긴다.
                "thinking" if is_narration(block) => {
                    let text = str_at(block, "thinking").trim();
                    out.push(Effect::AddItem(ChatItemKind::AssistantText { text: text.to_owned() }));
                }
                "tool_use" => {
                    let name = str_at(block, "name").to_owned();
                    let input = block["input"].clone();
                    out.push(Effect::AddItem(ChatItemKind::ToolCall {
                        tool_use_id: str_at(block, "id").to_owned(),
                        summary: tool_summary(&name, &input),
                        name: name.clone(),
                        input,
                        result: None,
                    }));
                    self.set_status(MemberStatus::UsingTool { tool: name }, out);
                }
                _ => {}
            }
        }

        // 컨텍스트 사용량: 이번 요청에 들어간 입력 토큰(캐시 포함).
        let usage = &message["usage"];
        let used = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
            .iter()
            .filter_map(|k| usage[*k].as_u64())
            .sum::<u64>();
        if used > 0 && used != self.context.used_tokens {
            self.context.used_tokens = used;
            out.push(Effect::Context(self.context));
        }

        // API 오류로 만들어진 어시스턴트 메시지(문서 기준, 실물은 아직 못 봄).
        if let Some(error) = raw["error"].as_str() {
            out.push(Effect::AddItem(ChatItemKind::Notice {
                level: NoticeLevel::Error,
                text: format!("API 오류: {error}"),
            }));
        }
    }

    fn on_user(&mut self, raw: &Value, out: &mut Vec<Effect>) {
        // 내가 stdin 으로 보낸 메시지의 되울림. 보낼 때 이미 기록했다.
        if raw["isReplay"].as_bool() == Some(true) {
            return;
        }
        let mut got_result = false;
        for block in raw["message"]["content"].as_array().into_iter().flatten() {
            if str_at(block, "type") != "tool_result" {
                continue;
            }
            got_result = true;
            let (text, truncated) = truncate_chars(&flatten_content(&block["content"]), MAX_RESULT_CHARS);
            out.push(Effect::ToolResult {
                tool_use_id: str_at(block, "tool_use_id").to_owned(),
                result: ToolResult {
                    is_error: block["is_error"].as_bool().unwrap_or(false),
                    text,
                    truncated,
                },
            });
        }
        if got_result {
            self.set_status(MemberStatus::Thinking, out);
        }
    }

    fn on_control_request(&mut self, raw: &Value, out: &mut Vec<Effect>) {
        let request = &raw["request"];
        if str_at(request, "subtype") != "can_use_tool" {
            return;
        }
        let Some(request_id) = raw["request_id"].as_str() else { return };
        let tool_name = str_at(request, "tool_name").to_owned();
        let input = request["input"].clone();
        out.push(Effect::Permission {
            request_id: request_id.to_owned(),
            summary: tool_summary(&tool_name, &input),
            tool_name,
            input,
            tool_use_id: request["tool_use_id"].as_str().map(str::to_owned),
        });
        self.set_status(MemberStatus::WaitingPermission, out);
    }

    fn on_rate_limit(&mut self, info: &Value, out: &mut Vec<Effect>) {
        let status = str_at(info, "status").to_owned();
        let windows = &info["unifiedWindows"];
        out.push(Effect::RateLimit(RateLimitInfo {
            status: status.clone(),
            five_hour: windows["five_hour"]["utilization"].as_f64().map(|v| v as f32),
            seven_day: windows["seven_day"]["utilization"].as_f64().map(|v| v as f32),
            resets_at: info["resetsAt"].as_i64(),
            limit_type: info["rateLimitType"].as_str().map(str::to_owned),
            five_hour_resets_at: windows["five_hour"]["resetsAt"].as_i64(),
            seven_day_resets_at: windows["seven_day"]["resetsAt"].as_i64(),
            fable: windows[FABLE_WINDOW]["utilization"].as_f64().map(|v| v as f32),
            fable_resets_at: windows[FABLE_WINDOW]["resetsAt"].as_i64(),
            updated_at: None,
        }));
        // 신호는 창(5시간·7일)마다 따로 온다. 「바뀌었는지」로 보면 한 창이 경고인 동안
        // 다른 창의 허용 신호가 올 때마다 다시 알리게 된다. 창·상태·풀리는 때가 같으면 한 번만 알린다.
        if status == "allowed" || status.is_empty() {
            return;
        }
        let limit_type = str_at(info, "rateLimitType");
        let resets_at = info["resetsAt"].as_i64().or_else(|| windows[limit_type]["resetsAt"].as_i64());
        let key = format!("{limit_type}:{status}:{}", resets_at.unwrap_or(0));
        if !self.rate_limit_warned.insert(key) {
            return;
        }
        let used = windows[limit_type]["utilization"].as_f64().or_else(|| info["utilization"].as_f64());
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        out.push(Effect::AddItem(ChatItemKind::Notice {
            level: NoticeLevel::Warning,
            text: rate_limit_notice(&status, limit_type, used, resets_at.map(|at| at - now)),
        }));
    }

    fn on_result(&mut self, raw: &Value, out: &mut Vec<Effect>) {
        // 컨텍스트 창 크기는 여기서만 알 수 있다.
        let window = raw["modelUsage"]
            .as_object()
            .into_iter()
            .flat_map(|m| m.values())
            .filter_map(|v| v["contextWindow"].as_u64())
            .max();
        if let Some(window) = window
            && window != self.context.window_tokens
        {
            self.context.window_tokens = window;
            out.push(Effect::Context(self.context));
        }

        let total = raw["total_cost_usd"].as_f64();
        let cost_usd = total.map(|t| (t - self.total_cost).max(0.0));
        if let Some(total) = total {
            self.total_cost = total;
        }

        let failed = raw["is_error"].as_bool().unwrap_or(false) || str_at(raw, "subtype") != "success";
        let aborted = str_at(raw, "terminal_reason").starts_with("aborted");
        let outcome = if !failed {
            TurnOutcome::Success
        } else if self.interrupt_requested || aborted {
            TurnOutcome::Interrupted
        } else {
            let message = raw["result"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    let errors: Vec<&str> =
                        raw["errors"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
                    (!errors.is_empty()).then(|| errors.join("\n"))
                })
                .unwrap_or_else(|| str_at(raw, "subtype").to_owned());
            TurnOutcome::Error { message }
        };
        self.interrupt_requested = false;

        match &outcome {
            TurnOutcome::Success => {}
            TurnOutcome::Interrupted => out.push(Effect::AddItem(ChatItemKind::Notice {
                level: NoticeLevel::Info,
                text: "중단했어요.".into(),
            })),
            TurnOutcome::Error { message } => out.push(Effect::AddItem(ChatItemKind::Notice {
                level: NoticeLevel::Error,
                text: format!("응답이 오류로 끝났어요: {message}"),
            })),
        }
        self.set_status(MemberStatus::Idle, out);
        let usage = &raw["usage"];
        let tokens_in = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"]
            .iter()
            .filter_map(|k| usage[*k].as_u64())
            .sum::<u64>();
        let tokens_out = usage["output_tokens"].as_u64().unwrap_or(0);
        out.push(Effect::TurnFinished {
            outcome,
            cost_usd,
            duration_ms: raw["duration_ms"].as_u64(),
            tokens_in,
            tokens_out,
        });
    }
}

fn str_at<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

/// 카드 제목으로 쓸 한 줄 요약.
pub fn tool_summary(name: &str, input: &Value) -> String {
    let pick = |key: &str| input[key].as_str().filter(|s| !s.is_empty());
    let text = match name {
        "Bash" | "PowerShell" => pick("command"),
        "Read" | "Write" | "Edit" | "NotebookEdit" => pick("file_path").or_else(|| pick("notebook_path")),
        "Grep" | "Glob" => pick("pattern"),
        "WebFetch" => pick("url"),
        "WebSearch" => pick("query"),
        "Agent" | "Task" => pick("description"),
        "Skill" => pick("skill"),
        _ => None,
    }
    // 모르는 툴은 첫 번째 문자열 값을 쓴다.
    .or_else(|| input.as_object().and_then(|m| m.values().find_map(Value::as_str)))
    .unwrap_or("");
    let first_line = text.lines().next().unwrap_or("");
    truncate_chars(first_line, MAX_SUMMARY_CHARS).0
}

/// 툴 결과 본문은 문자열이거나 블록 배열이다.
fn flatten_content(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .map(|block| match str_at(block, "type") {
                "text" => str_at(block, "text").to_owned(),
                "image" => "[이미지]".to_owned(),
                other => format!("[{other}]"),
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// 글자 수 기준으로 자른다. 잘랐으면 둘째 값이 `true`.
pub(crate) fn truncate_chars(text: &str, max: usize) -> (String, bool) {
    match text.char_indices().nth(max) {
        Some((byte_index, _)) => (text[..byte_index].to_owned(), true),
        None => (text.to_owned(), false),
    }
}

/// 「생각」 칸이 실은 사용자에게 보이라고 쓴 중간 글인가. 내용이 있고, 서명을 풀면 `narration` 이 들어 있다.
/// 서명 모양이 바뀌면 그냥 생각으로 보고 넘어간다(예전처럼 안 보일 뿐 틀린 글이 끼지는 않는다).
fn is_narration(block: &Value) -> bool {
    use base64::Engine as _;
    if str_at(block, "thinking").trim().is_empty() {
        return false;
    }
    let signature = str_at(block, "signature");
    base64::engine::general_purpose::STANDARD
        .decode(signature)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(signature.trim_end_matches('=')))
        .is_ok_and(|raw| raw.windows(b"narration".len()).any(|w| w == b"narration"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn 생각_칸으로_온_중간_글은_대화에_남긴다() {
        use base64::Engine as _;
        let sign = |kind: &[u8]| base64::engine::general_purpose::STANDARD.encode([b"\x08\x14".as_slice(), kind, b"\x12\x0c"].concat());
        let mut t = Translator::new(None);
        let raw = json!({"type":"assistant","message":{"content":[
            {"type":"thinking","thinking":"","signature": sign(b"thinking")},
            {"type":"thinking","thinking":"구조를 파악했습니다. 고치겠습니다.\n\n","signature": sign(b"narration")},
            {"type":"thinking","thinking":"속으로 한 생각","signature": sign(b"thinking")},
            {"type":"thinking","thinking":"","signature": sign(b"narration")},
        ]}});
        let texts: Vec<String> = t
            .handle(&raw)
            .into_iter()
            .filter_map(|e| match e {
                Effect::AddItem(ChatItemKind::AssistantText { text }) => Some(text),
                _ => None,
            })
            .collect();
        assert_eq!(texts, ["구조를 파악했습니다. 고치겠습니다."]);
    }

    #[test]
    fn 백그라운드_작업이_돌면_한가함이_아니다() {
        // 실측: 백그라운드 명령을 걸고 턴을 끝냄 → 15초 뒤 작업이 끝나 세션이 스스로 한 턴 더 함.
        let mut t = Translator::new(None);
        let statuses: Vec<MemberStatus> = replay("background_task", &mut t)
            .into_iter()
            .filter_map(|e| if let Effect::Status(s) = e { Some(s) } else { None })
            .collect();
        let first_end = statuses.iter().position(|s| matches!(s, MemberStatus::Background { count: 1 })).expect("첫 턴 뒤 백그라운드");
        assert!(!statuses[..first_end].contains(&MemberStatus::Idle), "첫 턴이 끝날 때 한가함으로 보이면 안 된다");
        assert_eq!(statuses.last(), Some(&MemberStatus::Idle), "작업이 끝나고 마지막 턴 뒤에는 한가함");
        assert_eq!(t.background_tasks(), 0);
    }

    #[test]
    fn 도는_백그라운드_작업_수를_알려_준다() {
        let mut t = Translator::new(None);
        assert_eq!(t.background_tasks(), 0);
        t.handle(&serde_json::json!({"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"a"},{"task_id":"b"}]}));
        assert_eq!(t.background_tasks(), 2);
        t.handle(&serde_json::json!({"type":"system","subtype":"background_tasks_changed","tasks":[]}));
        assert_eq!(t.background_tasks(), 0);
        t.handle(&serde_json::json!({"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"a"}]}));
        t.process_started();
        assert_eq!(t.background_tasks(), 0, "새 프로세스에는 옛 작업이 없다");
    }

    /// 실측 로그(stdout 줄만 추린 것)를 흘려 넣는다.
    fn replay(name: &str, translator: &mut Translator) -> Vec<Effect> {
        let path = format!("{}/tests/fixtures/{name}.ndjson", env!("CARGO_MANIFEST_DIR"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .flat_map(|l| translator.handle(&serde_json::from_str(l).unwrap()))
            .collect()
    }

    fn texts(effects: &[Effect]) -> Vec<&str> {
        effects
            .iter()
            .filter_map(|e| match e {
                Effect::AddItem(ChatItemKind::AssistantText { text }) => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    fn finishes(effects: &[Effect]) -> Vec<&TurnOutcome> {
        effects
            .iter()
            .filter_map(|e| match e {
                Effect::TurnFinished { outcome, .. } => Some(outcome),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn 두_턴_대화() {
        let mut t = Translator::new(None);
        let effects = replay("turns", &mut t);

        assert_eq!(finishes(&effects), vec![&TurnOutcome::Success, &TurnOutcome::Success]);
        let answers = texts(&effects);
        assert_eq!(answers.len(), 2);
        assert!(answers[0].to_lowercase().contains("apple"), "{answers:?}");
        assert!(answers[1].contains("사과"), "{answers:?}");

        // 스트리밍 글자를 이으면 완성된 답변과 같아야 한다.
        let streamed: String = effects
            .iter()
            .filter_map(|e| match e {
                Effect::TextDelta(s) => Some(s.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(streamed, answers.concat());

        // 세션은 턴마다 다시 알려 오지만 같은 값이다.
        let sessions: Vec<_> = effects
            .iter()
            .filter_map(|e| match e {
                Effect::Session { session_id, .. } => Some(session_id.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0], sessions[1]);

        // 컨텍스트: 사용량과 창 크기가 모두 채워진다.
        assert_eq!(t.context.window_tokens, 1_000_000);
        assert!(t.context.used_tokens > 30_000, "{:?}", t.context);
        assert_eq!(t.status, MemberStatus::Idle);

        // 사용자 메시지의 되울림은 항목으로 만들지 않는다.
        assert!(!effects.iter().any(|e| matches!(e, Effect::AddItem(ChatItemKind::UserText { .. }))));
    }

    #[test]
    fn 턴별_비용은_누적값의_차이() {
        let mut t = Translator::new(None);
        let costs: Vec<f64> = replay("turns", &mut t)
            .iter()
            .filter_map(|e| match e {
                Effect::TurnFinished { cost_usd, .. } => *cost_usd,
                _ => None,
            })
            .collect();
        assert_eq!(costs.len(), 2);
        assert!((costs[0] + costs[1] - t.total_cost).abs() < 1e-9);
        assert!(costs[1] < costs[0], "둘째 턴은 캐시를 읽어 더 싸야 한다: {costs:?}");
    }

    #[test]
    fn 중단하면_중단됨으로_끝나고_다음_턴은_정상() {
        let mut t = Translator::new(None);
        let effects = replay("interrupt", &mut t);
        assert_eq!(finishes(&effects), vec![&TurnOutcome::Interrupted, &TurnOutcome::Success]);
        assert!(effects.iter().any(|e| matches!(
            e,
            Effect::AddItem(ChatItemKind::Notice { level: NoticeLevel::Info, .. })
        )));
        // 끊기기 전까지 쓴 글은 답변 항목으로 남는다.
        assert!(texts(&effects).len() >= 2);
        assert_eq!(texts(&effects).last().unwrap().trim(), "네");
    }

    #[test]
    fn 권한_요청과_툴_결과() {
        let mut t = Translator::new(None);
        let effects = replay("permission", &mut t);

        let asked: Vec<_> = effects
            .iter()
            .filter_map(|e| match e {
                Effect::Permission { tool_name, summary, tool_use_id, .. } => {
                    Some((tool_name.as_str(), summary.as_str(), tool_use_id.clone()))
                }
                _ => None,
            })
            .collect();
        assert_eq!(asked.len(), 2);
        assert!(asked.iter().all(|(tool, ..)| *tool == "Write"));
        assert!(asked[0].1.ends_with("note1.txt"), "{asked:?}");
        assert!(asked[1].1.ends_with("note2.txt"), "{asked:?}");

        // 툴 호출 항목과 결과가 같은 id 로 짝지어진다.
        let calls: Vec<_> = effects
            .iter()
            .filter_map(|e| match e {
                Effect::AddItem(ChatItemKind::ToolCall { tool_use_id, .. }) => Some(tool_use_id.clone()),
                _ => None,
            })
            .collect();
        let results: Vec<_> = effects
            .iter()
            .filter_map(|e| match e {
                Effect::ToolResult { tool_use_id, result } => Some((tool_use_id.clone(), result.is_error)),
                _ => None,
            })
            .collect();
        assert_eq!(calls.len(), 2);
        assert_eq!(results.len(), 2);
        assert_eq!(calls, results.iter().map(|(id, _)| id.clone()).collect::<Vec<_>>());
        assert_eq!(asked[0].2.as_deref(), Some(calls[0].as_str()));
        // 첫 요청은 허용, 둘째는 거절했다.
        assert_eq!(results.iter().map(|(_, e)| *e).collect::<Vec<_>>(), vec![false, true]);

        // 승인 대기 상태를 거친다.
        assert!(effects.contains(&Effect::Status(MemberStatus::WaitingPermission)));
        assert_eq!(finishes(&effects), vec![&TurnOutcome::Success]);
    }

    #[test]
    fn 경고_신호에_빠진_창은_앞의_값으로_채운다() {
        let mut t = Translator::new(None);
        let raw = serde_json::json!({
            "type": "rate_limit_event",
            "rate_limit_info": {
                "status": "allowed_warning", "resetsAt": 1795316400, "rateLimitType": "seven_day",
                "unifiedWindows": { "seven_day": { "utilization": 0.7, "resetsAt": 1795316400, "status": "allowed_warning" } }
            }
        });
        let info = t
            .handle(&raw)
            .into_iter()
            .find_map(|e| match e {
                Effect::RateLimit(info) => Some(info),
                _ => None,
            })
            .expect("한도 정보");
        assert_eq!(info.limit_type.as_deref(), Some("seven_day"));
        assert_eq!(info.five_hour, None);
        let before = RateLimitInfo {
            status: "allowed".into(),
            five_hour: Some(0.41),
            seven_day: Some(0.6),
            resets_at: None,
            limit_type: Some("five_hour".into()),
            five_hour_resets_at: Some(1795081800),
            seven_day_resets_at: None,
            fable: Some(0.5),
            fable_resets_at: Some(1795316400),
            updated_at: None,
        };
        let merged = info.filled_from(Some(&before));
        // Fable 창이 빠진 신호(다른 모델로 대화)가 와도 앞의 값이 남는다.
        assert_eq!(merged.fable, Some(0.5));
        assert_eq!(merged.fable_resets_at, Some(1795316400));
        assert_eq!(merged.five_hour, Some(0.41));
        assert_eq!(merged.five_hour_resets_at, Some(1795081800));
        // 새로 받은 창은 새 값을 쓴다.
        assert_eq!(merged.seven_day, Some(0.7));
        assert_eq!(merged.status, "allowed_warning");
    }

    #[test]
    fn fable_주간_한도를_따로_읽고_알린다() {
        let mut t = Translator::new(None);
        // 2026-12-05 실제 CLI 가 Fable 대화에서 보낸 신호.
        let raw = serde_json::json!({
            "type": "rate_limit_event",
            "rate_limit_info": {
                "status": "allowed_warning", "resetsAt": 1796446800, "rateLimitType": "seven_day_overage_included",
                "utilization": 0.93, "surpassedThreshold": 0.75,
                "unifiedWindows": {
                    "seven_day": { "utilization": 0.7, "resetsAt": 1796446800, "status": "allowed" },
                    "seven_day_overage_included": { "utilization": 0.93, "resetsAt": 1796446800, "status": "allowed_warning", "surpassedThreshold": 0.75 }
                }
            }
        });
        let effects = t.handle(&raw);
        let info = effects
            .iter()
            .find_map(|e| match e {
                Effect::RateLimit(info) => Some(info.clone()),
                _ => None,
            })
            .expect("한도 정보");
        assert_eq!(info.seven_day, Some(0.7));
        assert_eq!(info.fable, Some(0.93));
        assert_eq!(info.fable_resets_at, Some(1796446800));
        let notice = effects
            .iter()
            .find_map(|e| match e {
                Effect::AddItem(ChatItemKind::Notice { text, .. }) => Some(text.clone()),
                _ => None,
            })
            .expect("경고 알림");
        assert!(notice.starts_with("Fable 주간 사용량이 한도에 가까워요 (93% 씀"), "{notice}");
    }

    #[test]
    fn 사용량_한도_정보를_읽는다() {
        let mut t = Translator::new(None);
        let effects = replay("permission", &mut t);
        let info = effects
            .iter()
            .find_map(|e| match e {
                Effect::RateLimit(info) => Some(info.clone()),
                _ => None,
            })
            .expect("rate_limit_event 가 있어야 한다");
        assert_eq!(info.status, "allowed");
        assert!(info.five_hour.is_some() && info.seven_day.is_some() && info.resets_at.is_some());
        assert_eq!(info.limit_type.as_deref(), Some("five_hour"));
        assert!(info.five_hour_resets_at.is_some() && info.seven_day_resets_at.is_some());
        // 허용 상태에서는 알림을 만들지 않는다.
        assert!(!effects.iter().any(|e| matches!(
            e,
            Effect::AddItem(ChatItemKind::Notice { level: NoticeLevel::Warning, .. })
        )));
    }

    #[test]
    fn 한도에_걸리면_한_번만_알린다() {
        let mut t = Translator::new(None);
        let event = json!({"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1}});
        let first = t.handle(&event);
        let second = t.handle(&event);
        assert_eq!(first.iter().filter(|e| matches!(e, Effect::AddItem(_))).count(), 1);
        assert_eq!(second.iter().filter(|e| matches!(e, Effect::AddItem(_))).count(), 0);
    }

    #[test]
    fn 다른_창의_허용_신호가_끼어도_경고를_다시_알리지_않는다() {
        let mut t = Translator::new(None);
        let warn = json!({"type":"rate_limit_event","rate_limit_info":{
            "status":"allowed_warning","resetsAt":1795316400,"rateLimitType":"seven_day",
            "unifiedWindows":{"seven_day":{"utilization":0.87,"resetsAt":1795316400,"status":"allowed_warning"}}}});
        let ok = json!({"type":"rate_limit_event","rate_limit_info":{
            "status":"allowed","resetsAt":1795081800,"rateLimitType":"five_hour"}});
        let notices = |effects: Vec<Effect>| effects.into_iter().filter(|e| matches!(e, Effect::AddItem(_))).count();
        assert_eq!(notices(t.handle(&warn)), 1);
        assert_eq!(notices(t.handle(&ok)), 0);
        assert_eq!(notices(t.handle(&warn)), 0);
        // 창이 새로 시작된 뒤 다시 가까워지면 알린다.
        let mut next = warn.clone();
        next["rate_limit_info"]["resetsAt"] = json!(1795921200);
        assert_eq!(notices(t.handle(&next)), 1);
    }

    #[test]
    fn 한도_경고는_사람_말과_퍼센트로_쓴다() {
        assert_eq!(
            rate_limit_notice("allowed_warning", "seven_day", Some(0.87), Some(2 * 86400 + 3 * 3600)),
            "주간 사용량이 한도에 가까워요 (87% 씀 · 2일 3시간 뒤 초기화)"
        );
        assert_eq!(rate_limit_notice("rejected", "five_hour", None, Some(125 * 60)), "5시간 사용량이 한도에 걸렸어요 (2시간 5분 뒤 초기화)");
        assert_eq!(rate_limit_notice("allowed_warning", "", None, None), "사용량이 한도에 가까워요");
    }

    #[test]
    fn 서브에이전트_메시지는_무시한다() {
        let mut t = Translator::new(None);
        let effects = t.handle(&json!({
            "type":"assistant","parent_tool_use_id":"toolu_x",
            "message":{"content":[{"type":"text","text":"하위 작업 중"}],"usage":{"input_tokens":5}}
        }));
        assert!(effects.is_empty());
    }

    #[test]
    fn 오류로_끝난_턴은_사유를_남긴다() {
        let mut t = Translator::new(None);
        let effects = t.handle(&json!({
            "type":"result","subtype":"error_max_turns","is_error":true,"total_cost_usd":0.5,"duration_ms":10
        }));
        assert_eq!(
            finishes(&effects),
            vec![&TurnOutcome::Error { message: "error_max_turns".into() }]
        );
    }

    #[test]
    fn 요약과_자르기() {
        assert_eq!(tool_summary("Bash", &json!({"command":"ls -la\necho hi"})), "ls -la");
        assert_eq!(tool_summary("Edit", &json!({"file_path":"a/b.rs","old_string":"x"})), "a/b.rs");
        assert_eq!(tool_summary("mcp__x__y", &json!({"n":1,"q":"찾기"})), "찾기");
        assert_eq!(tool_summary("Bash", &json!({})), "");
        assert_eq!(truncate_chars("가나다라", 2), ("가나".to_owned(), true));
        assert_eq!(truncate_chars("가나", 2), ("가나".to_owned(), false));
        assert_eq!(
            flatten_content(&json!([{"type":"text","text":"a"},{"type":"image"}])),
            "a\n[이미지]"
        );
    }
}
