//! `codex app-server` 의 알림과 승인 요청을 구성원 사건([`Effect`])으로 바꾼다.
//!
//! Claude 번역기(`translate`)와 같은 사건을 내므로 구성원 쪽은 엔진을 몰라도 된다.
//! 툴 이름은 화면이 이미 아는 이름으로 맞춘다: 명령 실행은 `Bash`, 파일 편집은 `Edit`.
//! 원본 형식은 `docs/codex-app-server-protocol.md` 참고.

use crate::translate::{Effect, tool_summary, truncate_chars};
use nh_proto::{ChatItemKind, ContextUsage, MemberStatus, NoticeLevel, ToolResult, TurnOutcome};
use serde_json::{Value, json};

const MAX_RESULT_CHARS: usize = 20_000;

#[derive(Debug)]
pub struct CodexTranslator {
    status: MemberStatus,
    context: ContextUsage,
    /// 본 대화의 스레드. 다른 스레드(하위 에이전트)의 알림은 섞지 않는다.
    thread_id: Option<String>,
    interrupt_requested: bool,
    /// 이번 턴에 든 토큰(요청마다 오는 `last` 를 더한다).
    turn_in: u64,
    turn_out: u64,
}

impl CodexTranslator {
    pub fn new(context: Option<ContextUsage>) -> Self {
        Self {
            status: MemberStatus::Offline,
            context: context.unwrap_or(ContextUsage { used_tokens: 0, window_tokens: 0 }),
            thread_id: None,
            interrupt_requested: false,
            turn_in: 0,
            turn_out: 0,
        }
    }

    pub fn process_started(&mut self) {
        self.thread_id = None;
        self.interrupt_requested = false;
        self.turn_in = 0;
        self.turn_out = 0;
    }

    pub fn mark_interrupt_requested(&mut self) {
        self.interrupt_requested = true;
    }

    /// Codex 는 턴 밖에서 도는 작업을 알려 주지 않는다.
    pub fn background_tasks(&self) -> u32 {
        0
    }

    pub fn force_status(&mut self, status: MemberStatus) -> bool {
        if self.status == status {
            return false;
        }
        self.status = status;
        true
    }

    fn set_status(&mut self, status: MemberStatus, out: &mut Vec<Effect>) {
        if self.force_status(status.clone()) {
            out.push(Effect::Status(status));
        }
    }

    pub fn handle(&mut self, raw: &Value) -> Vec<Effect> {
        let mut out = Vec::new();
        let method = str_at(raw, "method");
        let params = &raw["params"];
        if method == "nh/thread" {
            self.thread_id = params["threadId"].as_str().map(str::to_owned);
            if let Some(thread_id) = &self.thread_id {
                out.push(Effect::Session {
                    session_id: thread_id.clone(),
                    model: params["model"].as_str().map(str::to_owned),
                });
            }
            return out;
        }
        // 다른 스레드의 알림은 버린다. 스레드가 없는 알림(계정, MCP 상태)은 통과.
        if let (Some(mine), Some(theirs)) = (&self.thread_id, params["threadId"].as_str())
            && mine != theirs
        {
            return out;
        }
        match method {
            "turn/started" => {
                self.turn_in = 0;
                self.turn_out = 0;
                self.set_status(MemberStatus::Thinking, &mut out);
            }
            "item/started" => self.on_item_started(&params["item"], &mut out),
            "item/agentMessage/delta" => {
                let text = str_at(params, "delta");
                if !text.is_empty() {
                    out.push(Effect::TextDelta(text.to_owned()));
                }
            }
            "item/completed" => self.on_item_completed(&params["item"], &mut out),
            "item/commandExecution/requestApproval"
            | "item/fileChange/requestApproval"
            | "item/permissions/requestApproval" => self.on_approval(method, raw, &mut out),
            "account/rateLimits/updated" => {
                if let Some(info) = rate_limits(&params["rateLimits"]) {
                    out.push(Effect::CodexRateLimit(info));
                }
            }
            "thread/tokenUsage/updated" => self.on_usage(&params["tokenUsage"], &mut out),
            "error" => {
                // 다시 시도할 오류는 알리지 않는다. 끝내 실패하면 턴 종료에 사유가 실린다.
                if params["willRetry"].as_bool() != Some(true) {
                    let message = str_at(&params["error"], "message");
                    out.push(notice(NoticeLevel::Error, format!("Codex 오류: {message}")));
                }
            }
            "turn/completed" => self.on_turn_completed(&params["turn"], &mut out),
            "nh/turnFailed" => {
                let message = str_at(params, "message").to_owned();
                self.finish(TurnOutcome::Error { message }, None, &mut out);
            }
            _ => {}
        }
        out
    }

    fn on_item_started(&mut self, item: &Value, out: &mut Vec<Effect>) {
        match str_at(item, "type") {
            "reasoning" => self.set_status(MemberStatus::Thinking, out),
            "agentMessage" => self.set_status(MemberStatus::Responding, out),
            "contextCompaction" => out.push(notice(
                NoticeLevel::Warning,
                "컨텍스트가 가득 차서 자동 압축됐어요. 앞선 대화의 세부가 빠졌을 수 있어요.",
            )),
            _ => {
                if let Some((name, input)) = tool_call(item) {
                    out.push(Effect::AddItem(ChatItemKind::ToolCall {
                        tool_use_id: str_at(item, "id").to_owned(),
                        summary: tool_summary(&name, &input),
                        name: name.clone(),
                        input,
                        result: None,
                    }));
                    self.set_status(MemberStatus::UsingTool { tool: name }, out);
                }
            }
        }
    }

    fn on_item_completed(&mut self, item: &Value, out: &mut Vec<Effect>) {
        match str_at(item, "type") {
            "agentMessage" => {
                let text = str_at(item, "text");
                if !text.trim().is_empty() {
                    out.push(Effect::AddItem(ChatItemKind::AssistantText { text: text.to_owned() }));
                }
            }
            _ if tool_call(item).is_some() => {
                let (text, is_error) = tool_output(item);
                let (text, truncated) = truncate_chars(&text, MAX_RESULT_CHARS);
                out.push(Effect::ToolResult {
                    tool_use_id: str_at(item, "id").to_owned(),
                    result: ToolResult { is_error, text, truncated },
                });
                self.set_status(MemberStatus::Thinking, out);
            }
            _ => {}
        }
    }

    fn on_approval(&mut self, method: &str, raw: &Value, out: &mut Vec<Effect>) {
        let Some(request_id) = raw["nhRequestId"].as_str() else { return };
        let params = &raw["params"];
        let (tool_name, summary) = match method {
            "item/commandExecution/requestApproval" => ("Bash", inner_command(params)),
            "item/fileChange/requestApproval" => {
                ("Edit", params["reason"].as_str().or(params["grantRoot"].as_str()).unwrap_or("파일 수정").to_owned())
            }
            _ => ("권한", params["reason"].as_str().unwrap_or("추가 권한을 요청해요").to_owned()),
        };
        out.push(Effect::Permission {
            request_id: request_id.to_owned(),
            tool_name: tool_name.to_owned(),
            summary: tool_summary(tool_name, &json!({ "command": summary })),
            input: params.clone(),
            tool_use_id: params["itemId"].as_str().map(str::to_owned),
        });
        self.set_status(MemberStatus::WaitingPermission, out);
    }

    fn on_usage(&mut self, usage: &Value, out: &mut Vec<Effect>) {
        let last = &usage["last"];
        let input = last["inputTokens"].as_u64().unwrap_or(0);
        self.turn_in += input;
        self.turn_out += last["outputTokens"].as_u64().unwrap_or(0);
        let window = usage["modelContextWindow"].as_u64().unwrap_or(self.context.window_tokens);
        // 입력 토큰(캐시 포함)이 곧 지금 컨텍스트에 든 양이다.
        let changed = (input > 0 && input != self.context.used_tokens) || window != self.context.window_tokens;
        if changed {
            if input > 0 {
                self.context.used_tokens = input;
            }
            self.context.window_tokens = window;
            out.push(Effect::Context(self.context));
        }
    }

    fn on_turn_completed(&mut self, turn: &Value, out: &mut Vec<Effect>) {
        let outcome = match str_at(turn, "status") {
            "completed" => TurnOutcome::Success,
            "interrupted" => TurnOutcome::Interrupted,
            _ if self.interrupt_requested => TurnOutcome::Interrupted,
            other => {
                let message = turn["error"]["message"].as_str().filter(|m| !m.is_empty()).unwrap_or(other).to_owned();
                TurnOutcome::Error { message }
            }
        };
        self.finish(outcome, turn["durationMs"].as_u64(), out);
    }

    fn finish(&mut self, outcome: TurnOutcome, duration_ms: Option<u64>, out: &mut Vec<Effect>) {
        self.interrupt_requested = false;
        match &outcome {
            TurnOutcome::Success => {}
            TurnOutcome::Interrupted => out.push(notice(NoticeLevel::Info, "중단했어요.")),
            TurnOutcome::Error { message } => {
                out.push(notice(NoticeLevel::Error, format!("응답이 오류로 끝났어요: {message}")))
            }
        }
        self.set_status(MemberStatus::Idle, out);
        out.push(Effect::TurnFinished {
            outcome,
            // 구독(ChatGPT 로그인)으로 돌면 돈으로 셀 값이 없다.
            cost_usd: None,
            duration_ms,
            tokens_in: std::mem::take(&mut self.turn_in),
            tokens_out: std::mem::take(&mut self.turn_out),
        });
    }
}

fn notice(level: NoticeLevel, text: impl Into<String>) -> Effect {
    Effect::AddItem(ChatItemKind::Notice { level, text: text.into() })
}

fn str_at<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or("")
}

/// 셸로 감싼 명령(`/bin/zsh -lc '...'`) 대신 모델이 쓴 명령. 없으면 감싼 명령 그대로.
fn inner_command(value: &Value) -> String {
    value["commandActions"]
        .as_array()
        .and_then(|actions| actions.first())
        .and_then(|action| action["command"].as_str())
        .or(value["command"].as_str())
        .unwrap_or("")
        .to_owned()
}

/// 툴 호출로 보일 항목이면 (툴 이름, 입력).
fn tool_call(item: &Value) -> Option<(String, Value)> {
    Some(match str_at(item, "type") {
        "commandExecution" => {
            ("Bash".to_owned(), json!({ "command": inner_command(item), "cwd": item["cwd"] }))
        }
        "fileChange" => {
            let paths: Vec<&str> =
                item["changes"].as_array().into_iter().flatten().filter_map(|c| c["path"].as_str()).collect();
            ("Edit".to_owned(), json!({ "file_path": paths.join(", "), "changes": item["changes"] }))
        }
        "mcpToolCall" => (
            format!("mcp__{}__{}", str_at(item, "server"), str_at(item, "tool")),
            item["arguments"].clone(),
        ),
        "webSearch" => ("WebSearch".to_owned(), json!({ "query": item["query"] })),
        _ => return None,
    })
}

/// 툴 결과 본문과 실패 여부.
fn tool_output(item: &Value) -> (String, bool) {
    let status = str_at(item, "status");
    let failed = !matches!(status, "completed" | "");
    match str_at(item, "type") {
        "commandExecution" => {
            let mut text = str_at(item, "aggregatedOutput").to_owned();
            let code = item["exitCode"].as_i64();
            if status == "declined" {
                text = "거절돼서 실행하지 않았어요.".into();
            } else if let Some(code) = code.filter(|c| *c != 0) {
                text.push_str(&format!("\n(종료 코드 {code})"));
            }
            (text, failed || code.is_some_and(|c| c != 0))
        }
        "fileChange" => {
            let diffs: Vec<String> = item["changes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|c| format!("{} ({})\n{}", str_at(c, "path"), kind_label(&c["kind"]), str_at(c, "diff")))
                .collect();
            let text = if status == "declined" { "거절돼서 바꾸지 않았어요.".to_owned() } else { diffs.join("\n\n") };
            (text, failed)
        }
        "mcpToolCall" => {
            let body = if item["error"].is_null() { &item["result"] } else { &item["error"] };
            (if body.is_null() { String::new() } else { body.to_string() }, failed || !item["error"].is_null())
        }
        _ => (String::new(), failed),
    }
}

fn kind_label(kind: &Value) -> String {
    match kind {
        Value::String(s) => s.clone(),
        Value::Object(map) => map.get("type").and_then(Value::as_str).unwrap_or("update").to_owned(),
        _ => "update".to_owned(),
    }
}

fn rate_limits(value: &Value) -> Option<nh_proto::CodexRateLimits> {
    // 모델별 추가 한도로 계정 전체 표시를 덮어쓰지 않는다.
    if value["limitId"].as_str().is_some_and(|id| id != "codex") { return None; }
    let window = |v: &Value| -> Option<nh_proto::CodexLimitWindow> {
        let used = v["usedPercent"].as_f64()?;
        if !used.is_finite() || used < 0.0 { return None; }
        Some(nh_proto::CodexLimitWindow {
            used_percent: used,
            window_minutes: v["windowDurationMins"].as_u64(),
            resets_at: v["resetsAt"].as_i64(),
        })
    };
    let info = nh_proto::CodexRateLimits { primary: window(&value["primary"]), secondary: window(&value["secondary"]), updated_at: None };
    (info.primary.is_some() || info.secondary.is_some()).then_some(info)
}

#[cfg(test)]
mod tests {
    #[test]
    fn 계정_한도는_실제_집계_기간으로_읽고_다른_모델_한도는_무시한다() {
        let mut translator = super::CodexTranslator::new(None);
        let effects = translator.handle(&serde_json::json!({"method":"account/rateLimits/updated","params":{"rateLimits":{
            "limitId":"codex","primary":{"usedPercent":25,"windowDurationMins":300,"resetsAt":123},
            "secondary":{"usedPercent":80,"windowDurationMins":10080}
        }}}));
        let [crate::translate::Effect::CodexRateLimit(info)] = effects.as_slice() else { panic!("한도 정보 필요") };
        assert_eq!(info.primary.as_ref().unwrap().used_percent, 25.0);
        assert_eq!(info.primary.as_ref().unwrap().window_minutes, Some(300));
        assert_eq!(info.secondary.as_ref().unwrap().window_minutes, Some(10080));
        assert!(super::rate_limits(&serde_json::json!({"limitId":"codex_other","primary":{"usedPercent":99}})).is_none());
        assert!(super::rate_limits(&serde_json::json!({})).is_none());
        let partial = super::rate_limits(&serde_json::json!({"primary":{"usedPercent":0,"windowDurationMins":15}})).unwrap();
        assert!(partial.secondary.is_none());
        assert_eq!(partial.primary.unwrap().window_minutes, Some(15));
    }

    use super::*;

    /// 실측 기록(`codex_*.ndjson`, 받은 줄만 추린 것)을 흘려 넣는다.
    /// 승인 요청에는 프로세스가 붙이는 `nhRequestId` 를 똑같이 붙인다.
    fn replay(name: &str, t: &mut CodexTranslator) -> Vec<Effect> {
        let path = format!("{}/tests/fixtures/{name}.ndjson", env!("CARGO_MANIFEST_DIR"));
        let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .flat_map(|l| {
                let mut v: Value = serde_json::from_str(l).unwrap();
                if v.get("id").is_some() && v.get("method").is_some() {
                    v["nhRequestId"] = json!(v["id"].to_string());
                }
                t.handle(&v)
            })
            .collect()
    }

    fn finishes(effects: &[Effect]) -> Vec<TurnOutcome> {
        effects
            .iter()
            .filter_map(|e| if let Effect::TurnFinished { outcome, .. } = e { Some(outcome.clone()) } else { None })
            .collect()
    }

    fn texts(effects: &[Effect]) -> Vec<String> {
        effects
            .iter()
            .filter_map(|e| match e {
                Effect::AddItem(ChatItemKind::AssistantText { text }) => Some(text.clone()),
                _ => None,
            })
            .collect()
    }

    fn start(t: &mut CodexTranslator, thread: &str) {
        t.handle(&json!({"method":"nh/thread","params":{"threadId":thread,"model":"gpt-6-luna"}}));
    }

    #[test]
    fn 세_턴_대화와_명령_승인() {
        let mut t = CodexTranslator::new(None);
        start(&mut t, "01a1fe48-4ce1-72b0-84d7-d48a92f1ed96");
        let effects = replay("codex_turns", &mut t);
        assert_eq!(finishes(&effects), vec![TurnOutcome::Success; 3]);
        let answers = texts(&effects);
        assert_eq!(answers.len(), 3, "{answers:?}");
        assert!(answers[1].contains("mango"), "{answers:?}");

        // 스트리밍 글자를 이으면 완성된 답변과 같다.
        let streamed: String =
            effects.iter().filter_map(|e| if let Effect::TextDelta(s) = e { Some(s.as_str()) } else { None }).collect();
        assert_eq!(streamed, answers.concat());

        // 명령 실행: 호출 카드 → 승인 요청(같은 id) → 결과.
        let call = effects.iter().find_map(|e| match e {
            Effect::AddItem(ChatItemKind::ToolCall { tool_use_id, name, summary, .. }) => {
                Some((tool_use_id.clone(), name.clone(), summary.clone()))
            }
            _ => None,
        });
        let (call_id, name, summary) = call.expect("툴 호출 카드");
        assert_eq!(name, "Bash");
        assert!(summary.starts_with("cat note.txt"), "{summary}");
        let asked = effects.iter().find_map(|e| match e {
            Effect::Permission { request_id, tool_use_id, .. } => Some((request_id.clone(), tool_use_id.clone())),
            _ => None,
        });
        assert_eq!(asked, Some(("0".to_owned(), Some(call_id.clone()))));
        let result = effects.iter().find_map(|e| match e {
            Effect::ToolResult { tool_use_id, result } if *tool_use_id == call_id => Some(result.clone()),
            _ => None,
        });
        let result = result.expect("툴 결과");
        assert!(!result.is_error && result.text.contains("probe-member-42"), "{result:?}");
        assert!(effects.contains(&Effect::Status(MemberStatus::WaitingPermission)));

        // 컨텍스트 창과 사용량.
        assert_eq!(t.context.window_tokens, 258_400);
        assert!(t.context.used_tokens > 15_000, "{:?}", t.context);
        // 턴마다 토큰이 실린다.
        let tokens: Vec<u64> = effects
            .iter()
            .filter_map(|e| if let Effect::TurnFinished { tokens_in, .. } = e { Some(*tokens_in) } else { None })
            .collect();
        assert!(tokens.iter().all(|n| *n > 0), "{tokens:?}");
        assert_eq!(t.status, MemberStatus::Idle);
    }

    #[test]
    fn 중단과_거절() {
        let mut t = CodexTranslator::new(None);
        start(&mut t, "01a1fe48-4ce1-72b0-84d7-d48a92f1ed96");
        let effects = replay("codex_resume_interrupt", &mut t);
        assert_eq!(finishes(&effects), vec![TurnOutcome::Success, TurnOutcome::Interrupted]);
        assert!(effects.iter().any(|e| matches!(e, Effect::AddItem(ChatItemKind::Notice { level: NoticeLevel::Info, .. }))));

        let mut t = CodexTranslator::new(None);
        start(&mut t, "01a1fe48-4ce1-72b0-84d7-d48a92f1ed96");
        let effects = replay("codex_deny", &mut t);
        let declined = effects.iter().find_map(|e| match e {
            Effect::ToolResult { result, .. } => Some(result.clone()),
            _ => None,
        });
        assert!(declined.is_some_and(|r| r.is_error && r.text.contains("거절")));
        assert_eq!(finishes(&effects), vec![TurnOutcome::Success]);
    }

    #[test]
    fn 다른_스레드_알림은_버린다() {
        let mut t = CodexTranslator::new(None);
        start(&mut t, "main");
        let other = json!({"method":"item/agentMessage/delta","params":{"threadId":"sub","delta":"x"}});
        assert!(t.handle(&other).is_empty());
        let mine = json!({"method":"item/agentMessage/delta","params":{"threadId":"main","delta":"x"}});
        assert_eq!(t.handle(&mine), vec![Effect::TextDelta("x".into())]);
    }

    #[test]
    fn 턴을_시작하지_못하면_오류로_끝난다() {
        let mut t = CodexTranslator::new(None);
        start(&mut t, "main");
        let effects = t.handle(&json!({"method":"nh/turnFailed","params":{"message":"model not found"}}));
        assert_eq!(finishes(&effects), vec![TurnOutcome::Error { message: "model not found".into() }]);
    }

    #[test]
    fn 실패한_턴은_사유를_남긴다() {
        let mut t = CodexTranslator::new(None);
        start(&mut t, "main");
        let effects = t.handle(&json!({"method":"turn/completed","params":{"threadId":"main","turn":{
            "status":"failed","error":{"message":"usage limit reached"},"durationMs":5}}}));
        assert_eq!(finishes(&effects), vec![TurnOutcome::Error { message: "usage limit reached".into() }]);
        // 다시 시도할 오류는 알리지 않는다.
        let retry = json!({"method":"error","params":{"threadId":"main","willRetry":true,"error":{"message":"x"}}});
        assert!(t.handle(&retry).is_empty());
    }

    #[test]
    fn 파일_편집_결과() {
        let item = json!({"type":"fileChange","id":"f1","status":"completed",
            "changes":[{"path":"a.txt","kind":{"type":"add"},"diff":"+hi"}]});
        let (name, input) = tool_call(&item).unwrap();
        assert_eq!((name.as_str(), tool_summary(&name, &input).as_str()), ("Edit", "a.txt"));
        let (text, failed) = tool_output(&item);
        assert!(!failed && text.contains("a.txt (add)") && text.contains("+hi"), "{text}");
    }
}
