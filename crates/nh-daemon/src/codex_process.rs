//! `codex app-server` 프로세스 하나를 띄우고 JSON-RPC(한 줄에 JSON 하나, stdio)로 주고받는다.
//!
//! 메시지 모양은 codex-cli 0.162.1 을 실제로 돌려 잰 것이다. `docs/codex-app-server-protocol.md` 참고.
//!
//! 순서: `initialize` → `initialized` → `thread/start`(새 세션) · `thread/resume`(이어받기) · `thread/fork`(갈래)
//! → 메시지마다 `turn/start`. 스레드가 준비되기 전에 온 메시지는 모아 뒀다가 준비되면 보낸다.
//! 이어받기가 실패하면 프로세스를 끝낸다. 그러면 구성원 쪽이 Claude 때와 똑같이 새 세션으로 다시 시작한다.
//!
//! 번역기(`codex_translate`)로 넘기는 것은 서버 알림, 승인 요청, 그리고 여기서 만든 알림 둘이다.
//! - `nh/thread` `{threadId, model}`: 스레드가 준비됐다(세션 id).
//! - `nh/turnFailed` `{message}`: `turn/start` 가 거절됐다(턴이 시작도 안 했다).

use crate::{
    connect::find_tool,
    process::{ProcEvent, SpawnSpec},
};
use anyhow::{Context as _, Result, bail};
use nh_proto::PermissionDecision;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, VecDeque},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::{mpsc, oneshot},
};

const STDERR_TAIL_LINES: usize = 12;

/// 승인 요청 가운데 화면에 물어볼 것. 나머지 서버 요청은 여기서 바로 "못 해요" 로 답한다.
const APPROVAL_METHODS: [&str; 3] =
    ["item/commandExecution/requestApproval", "item/fileChange/requestApproval", "item/permissions/requestApproval"];

/// 파일 편집은 작업 폴더 안에서 묻지 않고, 밖으로 나가거나 네트워크가 필요하면 묻는다.
/// Claude 쪽 `--permission-mode acceptEdits` 와 같은 결이다.
const APPROVAL_POLICY: &str = "on-request";
const SANDBOX: &str = "workspace-write";

#[derive(Debug, Clone, Copy, PartialEq)]
enum Pending {
    Initialize,
    RateLimits,
    Thread { resuming: bool },
    Turn,
    Other,
}

#[derive(Default)]
struct State {
    next_id: i64,
    pending: HashMap<i64, Pending>,
    thread_id: Option<String>,
    turn_id: Option<String>,
    /// 스레드가 준비되기 전에 받은 메시지.
    queued: Vec<String>,
    /// 답하지 않은 승인 요청: 요청 id(JSON 글) → 메서드.
    approvals: HashMap<String, String>,
}

impl State {
    /// 요청 하나를 만든다. id 는 여기서 매긴다.
    fn request(&mut self, kind: Pending, method: &str, params: Value) -> Value {
        self.next_id += 1;
        self.pending.insert(self.next_id, kind);
        json!({ "id": self.next_id, "method": method, "params": params })
    }

    fn turn_start(&mut self, text: &str) -> Option<Value> {
        let thread_id = self.thread_id.clone()?;
        Some(self.request(Pending::Turn, "turn/start", turn_params(&thread_id, text)))
    }
}

pub struct CodexProcess {
    out: mpsc::UnboundedSender<Value>,
    state: Arc<Mutex<State>>,
    /// 떨어뜨리면 읽기 작업이 프로세스를 죽인다.
    _kill: oneshot::Sender<()>,
}

fn lock(state: &Mutex<State>) -> std::sync::MutexGuard<'_, State> {
    state.lock().unwrap_or_else(|p| p.into_inner())
}

/// `codex app-server` 에 넘길 인자.
pub fn args(spec: &SpawnSpec) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "app-server".into(),
        // 사용자 전역 훅은 물려주지 않는다(Claude 쪽 `--setting-sources project` 와 같은 뜻).
        "--disable".into(),
        "hooks".into(),
        // 공통 규칙은 CLAUDE.md 에 있다. AGENTS.md 가 없는 폴더에서는 이것을 읽게 한다.
        "-c".into(),
        r#"project_doc_fallback_filenames=["CLAUDE.md"]"#.into(),
    ];
    if !spec.inherit_mcp {
        args.extend(["-c".into(), "mcp_servers={}".into()]);
    }
    args
}

/// 스레드를 여는 요청의 메서드와 내용.
pub fn thread_request(spec: &SpawnSpec, instructions: Option<&str>) -> (&'static str, Value) {
    let mut params = json!({
        "cwd": spec.cwd.display().to_string(),
        "approvalPolicy": APPROVAL_POLICY,
        "sandbox": SANDBOX,
    });
    if let Some(model) = &spec.model {
        params["model"] = json!(model);
    }
    if let Some(text) = instructions {
        params["developerInstructions"] = json!(text);
    }
    match &spec.resume {
        None => ("thread/start", params),
        Some(thread_id) => {
            params["threadId"] = json!(thread_id);
            // 지난 대화 원문은 받지 않는다. 이어서 말하기만 하면 된다.
            params["excludeTurns"] = json!(true);
            (if spec.fork { "thread/fork" } else { "thread/resume" }, params)
        }
    }
}

pub fn turn_params(thread_id: &str, text: &str) -> Value {
    json!({ "threadId": thread_id, "input": [{ "type": "text", "text": text, "text_elements": [] }] })
}

/// 승인 요청에 줄 답. `params` 는 요청에 실려 온 내용이다.
pub fn approval_result(method: &str, decision: &PermissionDecision, params: &Value) -> Value {
    let allow = matches!(decision, PermissionDecision::Allow);
    match method {
        // 요청한 권한을 그대로 이번 턴에만 준다. 거절이면 빈 권한.
        "item/permissions/requestApproval" if allow => json!({ "permissions": params["permissions"], "scope": "turn" }),
        "item/permissions/requestApproval" => json!({ "permissions": {} }),
        // 명령 실행·파일 편집. 거절해도 턴은 이어지고, 모델이 거절됐다고 알아듣는다(실측).
        _ => json!({ "decision": if allow { "accept" } else { "decline" } }),
    }
}

impl CodexProcess {
    pub fn spawn(spec: &SpawnSpec) -> Result<(Self, mpsc::UnboundedReceiver<ProcEvent>)> {
        if !spec.cwd.is_dir() {
            bail!("작업 폴더가 없어요: {} (구성원 편집에서 있는 폴더로 고쳐 주세요)", spec.cwd.display());
        }
        let codex = find_tool("codex").context(
            "codex 를 찾지 못했어요. Codex CLI 를 깔고(npm install -g @openai/codex) 「AI 연결」 에서 확인해 주세요",
        )?;
        let instructions = match &spec.persona_file {
            Some(file) => Some(
                std::fs::read_to_string(file).with_context(|| format!("성격 글을 읽지 못했어요: {}", file.display()))?,
            ),
            None => None,
        };

        let mut command = Command::new(&codex);
        command
            .args(args(spec))
            .current_dir(&spec.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        command.envs(spec.env.iter().map(|(key, value)| (key, value)));
        #[cfg(windows)]
        command.creation_flags(0x0800_0000);
        let mut child = command.spawn().with_context(|| format!("codex 실행 실패: {}", codex.display()))?;
        let mut stdin = child.stdin.take().context("stdin 을 열지 못했어요")?;
        let stdout = child.stdout.take().context("stdout 을 열지 못했어요")?;
        let stderr = child.stderr.take().context("stderr 를 열지 못했어요")?;

        let tail = Arc::new(Mutex::new(VecDeque::with_capacity(STDERR_TAIL_LINES)));
        let push_tail = {
            let tail = tail.clone();
            move |line: String| {
                let mut tail = tail.lock().unwrap_or_else(|p| p.into_inner());
                if tail.len() == STDERR_TAIL_LINES {
                    tail.pop_front();
                }
                tail.push_back(line);
            }
        };
        let stderr_task = tokio::spawn({
            let push_tail = push_tail.clone();
            async move {
                let mut lines = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    tracing::debug!(target: "codex_stderr", "{line}");
                    push_tail(line);
                }
            }
        });

        // 쓰기는 한 곳에서만 한다. 읽기 작업도 답(승인 거절, 인사 다음 단계)을 여기로 보낸다.
        let (out_tx, mut out_rx) = mpsc::unbounded_channel::<Value>();
        tokio::spawn(async move {
            while let Some(value) = out_rx.recv().await {
                let mut line = match serde_json::to_vec(&value) {
                    Ok(line) => line,
                    Err(_) => continue,
                };
                line.push(b'\n');
                if stdin.write_all(&line).await.is_err() || stdin.flush().await.is_err() {
                    break;
                }
            }
        });

        let state = Arc::new(Mutex::new(State::default()));
        let init = lock(&state).request(
            Pending::Initialize,
            "initialize",
            json!({
                "clientInfo": { "name": "sudal_gym", "title": "Go Dambi", "version": env!("CARGO_PKG_VERSION") },
                "capabilities": { "experimentalApi": false },
            }),
        );
        out_tx.send(init).ok();

        let (tx, rx) = mpsc::unbounded_channel();
        let (kill_tx, mut kill_rx) = oneshot::channel::<()>();
        let reader = Reader {
            state: state.clone(),
            out: out_tx.clone(),
            events: tx.clone(),
            thread: thread_request(spec, instructions.as_deref()),
            model: spec.model.clone(),
        };
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            loop {
                tokio::select! {
                    line = lines.next_line() => match line {
                        Ok(Some(line)) => match serde_json::from_str::<Value>(&line) {
                            Ok(message) => match reader.handle(message) {
                                Flow::Continue => {}
                                Flow::Stop(reason) => {
                                    tracing::warn!(target: "codex", "{reason}");
                                    push_tail(reason);
                                    let _ = child.start_kill();
                                    break;
                                }
                            },
                            Err(_) => tracing::debug!(target: "codex_stdout", "JSON 이 아닌 줄: {line}"),
                        },
                        _ => break,
                    },
                    _ = &mut kill_rx => {
                        let _ = child.start_kill();
                        break;
                    }
                }
            }
            let code = child.wait().await.ok().and_then(|status| status.code());
            let _ = tokio::time::timeout(Duration::from_secs(1), stderr_task).await;
            let stderr_tail =
                tail.lock().unwrap_or_else(|p| p.into_inner()).iter().cloned().collect::<Vec<_>>().join("\n");
            let _ = tx.send(ProcEvent::Exited { code, stderr_tail });
        });

        Ok((Self { out: out_tx, state, _kill: kill_tx }, rx))
    }

    fn write(&self, value: Value) -> Result<()> {
        self.out.send(value).map_err(|_| anyhow::anyhow!("codex 프로세스가 이미 끝났어요"))
    }

    pub async fn send_user(&mut self, text: &str) -> Result<()> {
        let request = {
            let mut state = lock(&self.state);
            match state.turn_start(text) {
                Some(request) => request,
                None => {
                    state.queued.push(text.to_owned());
                    return Ok(());
                }
            }
        };
        self.write(request)
    }

    pub async fn send_interrupt(&mut self) -> Result<()> {
        let request = {
            let mut state = lock(&self.state);
            let (Some(thread_id), Some(turn_id)) = (state.thread_id.clone(), state.turn_id.clone()) else {
                // 턴이 아직 시작되지 않았다. 멈출 것이 없다.
                return Ok(());
            };
            state.request(Pending::Other, "turn/interrupt", json!({ "threadId": thread_id, "turnId": turn_id }))
        };
        self.write(request)
    }

    pub async fn send_permission(&mut self, request_id: &str, decision: &PermissionDecision, input: &Value) -> Result<()> {
        let method = lock(&self.state).approvals.remove(request_id).unwrap_or_default();
        // 요청 id 는 받은 JSON 값을 글로 적어 둔 것이다(숫자면 숫자로 돌려줘야 한다).
        let id: Value = serde_json::from_str(request_id).unwrap_or_else(|_| json!(request_id));
        self.write(json!({ "id": id, "result": approval_result(&method, decision, input) }))
    }
}

enum Flow {
    Continue,
    /// 프로세스를 끝낸다. 사유는 stderr 끝에 붙어 구성원 쪽 오류 문구가 된다.
    Stop(String),
}

struct Reader {
    state: Arc<Mutex<State>>,
    out: mpsc::UnboundedSender<Value>,
    events: mpsc::UnboundedSender<ProcEvent>,
    thread: (&'static str, Value),
    model: Option<String>,
}

impl Reader {
    fn emit(&self, message: Value) {
        let _ = self.events.send(ProcEvent::Message(message));
    }

    fn handle(&self, message: Value) -> Flow {
        let method = message["method"].as_str();
        match (message.get("id"), method) {
            // 서버가 묻는다.
            (Some(id), Some(method)) => {
                if APPROVAL_METHODS.contains(&method) {
                    lock(&self.state).approvals.insert(id.to_string(), method.to_owned());
                    let mut message = message.clone();
                    message["nhRequestId"] = json!(id.to_string());
                    self.emit(message);
                } else {
                    // 입력 받기, MCP 질문 같은 것은 화면이 다루지 않는다. 기다리게 두지 않고 바로 거절한다.
                    tracing::info!(target: "codex", "다루지 않는 서버 요청을 거절해요: {method}");
                    let _ = self.out.send(json!({
                        "id": id,
                        "error": { "code": -32601, "message": "고담비는 이 요청을 다루지 않아요" },
                    }));
                }
                Flow::Continue
            }
            // 내 요청에 대한 답.
            (Some(id), None) => self.on_response(id.as_i64().unwrap_or(-1), &message),
            // 알림.
            (None, Some(method)) => {
                {
                    let mut state = lock(&self.state);
                    match method {
                        "turn/started" => state.turn_id = message["params"]["turn"]["id"].as_str().map(str::to_owned),
                        "turn/completed" => state.turn_id = None,
                        // 다른 화면이 먼저 답했거나 턴이 끝나 요청이 사라졌다.
                        "serverRequest/resolved" => {
                            let id = message["params"]["requestId"].to_string();
                            state.approvals.remove(&id);
                        }
                        _ => {}
                    }
                }
                self.emit(message);
                Flow::Continue
            }
            (None, None) => Flow::Continue,
        }
    }

    fn on_response(&self, id: i64, message: &Value) -> Flow {
        let kind = lock(&self.state).pending.remove(&id).unwrap_or(Pending::Other);
        let error = message.get("error").filter(|e| !e.is_null());
        let error_text = || error.map(|e| e["message"].as_str().unwrap_or("").to_owned()).unwrap_or_default();
        match kind {
            Pending::Initialize => {
                if error.is_some() {
                    return Flow::Stop(format!("codex 인사(initialize)가 거절됐어요: {}", error_text()));
                }
                let _ = self.out.send(json!({ "method": "initialized" }));
                let request = lock(&self.state).request(Pending::RateLimits, "account/rateLimits/read", json!({}));
                let _ = self.out.send(request);
                let (method, params) = &self.thread;
                let resuming = *method != "thread/start";
                let request = lock(&self.state).request(Pending::Thread { resuming }, method, params.clone());
                let _ = self.out.send(request);
                Flow::Continue
            }
            Pending::RateLimits => {
                // API 키 계정 등에서 조회 실패해도 대화 시작은 막지 않는다.
                if error.is_none() {
                    let result = &message["result"];
                    let limits = result["rateLimitsByLimitId"].get("codex").unwrap_or(&result["rateLimits"]);
                    self.emit(json!({"method":"account/rateLimits/updated", "params":{"rateLimits":limits}}));
                }
                Flow::Continue
            }
            Pending::Thread { resuming } => {
                let thread = &message["result"]["thread"];
                let Some(thread_id) = thread["id"].as_str().filter(|_| error.is_none()) else {
                    let what = if resuming { "이전 대화를 이어받지 못했어요" } else { "새 대화를 열지 못했어요" };
                    return Flow::Stop(format!("codex: {what}: {}", error_text()));
                };
                let model = message["result"]["model"].as_str().map(str::to_owned).or_else(|| self.model.clone());
                self.emit(json!({ "method": "nh/thread", "params": { "threadId": thread_id, "model": model } }));
                let queued: Vec<Value> = {
                    let mut state = lock(&self.state);
                    state.thread_id = Some(thread_id.to_owned());
                    let texts = std::mem::take(&mut state.queued);
                    texts.iter().filter_map(|text| state.turn_start(text)).collect()
                };
                for request in queued {
                    let _ = self.out.send(request);
                }
                Flow::Continue
            }
            Pending::Turn => {
                if error.is_some() {
                    self.emit(json!({ "method": "nh/turnFailed", "params": { "message": error_text() } }));
                } else if let Some(turn_id) = message["result"]["turn"]["id"].as_str() {
                    // turn/started 보다 먼저 올 수 있다. 중단은 이 id 로 한다.
                    lock(&self.state).turn_id.get_or_insert_with(|| turn_id.to_owned());
                }
                Flow::Continue
            }
            Pending::Other => Flow::Continue,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec() -> SpawnSpec {
        SpawnSpec {
            claude: "claude".into(),
            cwd: "/tmp/w".into(),
            model: None,
            resume: None,
            fork: false,
            persona_file: None,
            inherit_mcp: false,
            chrome: false,
            git_bash: None,
            env: Vec::new(),
            memory_dir: None,
        }
    }

    #[test]
    fn 인자() {
        let a = args(&spec());
        assert_eq!(a[0], "app-server");
        assert!(a.windows(2).any(|w| w == ["--disable", "hooks"]));
        assert!(a.windows(2).any(|w| w == ["-c", "mcp_servers={}"]));
        assert!(!args(&SpawnSpec { inherit_mcp: true, ..spec() }).contains(&"mcp_servers={}".to_owned()));
    }

    #[test]
    fn 스레드_요청() {
        let (method, p) = thread_request(&spec(), Some("너는 구성원이다"));
        assert_eq!(method, "thread/start");
        assert_eq!(p["cwd"], "/tmp/w");
        assert_eq!(p["approvalPolicy"], APPROVAL_POLICY);
        assert_eq!(p["sandbox"], SANDBOX);
        assert_eq!(p["developerInstructions"], "너는 구성원이다");
        assert!(p.get("model").is_none() && p.get("threadId").is_none());

        let resume = SpawnSpec { resume: Some("t1".into()), model: Some("gpt-6-luna".into()), ..spec() };
        let (method, p) = thread_request(&resume, None);
        assert_eq!(method, "thread/resume");
        assert_eq!((p["threadId"].as_str(), p["model"].as_str(), p["excludeTurns"].as_bool()), (Some("t1"), Some("gpt-6-luna"), Some(true)));
        assert_eq!(thread_request(&SpawnSpec { fork: true, ..resume }, None).0, "thread/fork");
    }

    #[test]
    fn 승인_답_모양은_실측과_같다() {
        let cmd = "item/commandExecution/requestApproval";
        assert_eq!(approval_result(cmd, &PermissionDecision::Allow, &json!({})), json!({"decision":"accept"}));
        let deny = PermissionDecision::Deny { message: "안 돼".into() };
        assert_eq!(approval_result(cmd, &deny, &json!({})), json!({"decision":"decline"}));
        let perm = "item/permissions/requestApproval";
        let params = json!({"permissions": {"network": {"enabled": true}}});
        assert_eq!(
            approval_result(perm, &PermissionDecision::Allow, &params),
            json!({"permissions": {"network": {"enabled": true}}, "scope": "turn"})
        );
        assert_eq!(approval_result(perm, &deny, &params), json!({"permissions": {}}));
    }

    #[test]
    fn 스레드가_준비되기_전_메시지는_모았다가_보낸다() {
        let (out, mut out_rx) = mpsc::unbounded_channel();
        let (events, mut events_rx) = mpsc::unbounded_channel();
        let state = Arc::new(Mutex::new(State::default()));
        let init = lock(&state).request(Pending::Initialize, "initialize", json!({}));
        let reader = Reader { state: state.clone(), out, events, thread: thread_request(&spec(), None), model: None };
        lock(&state).queued.push("안녕".into());

        assert!(matches!(reader.handle(json!({"id": init["id"], "result": {}})), Flow::Continue));
        assert_eq!(out_rx.try_recv().unwrap(), json!({"method":"initialized"}));
        let limits = out_rx.try_recv().unwrap();
        assert_eq!(limits["method"], "account/rateLimits/read");
        reader.handle(json!({"id":limits["id"], "result":{"rateLimits":{"primary":{"usedPercent":25,"windowDurationMins":300}}}}));
        let ProcEvent::Message(usage) = events_rx.try_recv().unwrap() else { panic!() };
        assert_eq!(usage["method"], "account/rateLimits/updated");
        let start = out_rx.try_recv().unwrap();
        assert_eq!(start["method"], "thread/start");

        reader.handle(json!({"id": start["id"], "result": {"thread": {"id": "th"}, "model": "gpt-6-luna"}}));
        let ProcEvent::Message(session) = events_rx.try_recv().unwrap() else { panic!() };
        assert_eq!(session, json!({"method":"nh/thread","params":{"threadId":"th","model":"gpt-6-luna"}}));
        let turn = out_rx.try_recv().unwrap();
        assert_eq!(turn["method"], "turn/start");
        assert_eq!(turn["params"], turn_params("th", "안녕"));

        // 턴 id 를 알아야 중단할 수 있다.
        reader.handle(json!({"id": turn["id"], "result": {"turn": {"id": "tu"}}}));
        assert_eq!(lock(&state).turn_id.as_deref(), Some("tu"));
    }

    #[test]
    fn 이어받기가_실패하면_프로세스를_끝낸다() {
        let (out, mut out_rx) = mpsc::unbounded_channel();
        let (events, _events_rx) = mpsc::unbounded_channel();
        let state = Arc::new(Mutex::new(State::default()));
        let init = lock(&state).request(Pending::Initialize, "initialize", json!({}));
        let resume = SpawnSpec { resume: Some("gone".into()), ..spec() };
        let reader = Reader { state, out, events, thread: thread_request(&resume, None), model: None };
        reader.handle(json!({"id": init["id"], "result": {}}));
        let _ = out_rx.try_recv();
        let limits = out_rx.try_recv().unwrap();
        // 사용량을 못 받아도 스레드는 연다.
        assert!(matches!(reader.handle(json!({"id":limits["id"], "error":{"message":"not supported"}})), Flow::Continue));
        let request = out_rx.try_recv().unwrap();
        let flow = reader.handle(json!({"id": request["id"], "error": {"code": -32600, "message": "no rollout found"}}));
        let Flow::Stop(reason) = flow else { panic!("멈춰야 한다") };
        assert!(reason.contains("이어받지 못했어요") && reason.contains("no rollout found"), "{reason}");
    }

    #[test]
    fn 다루지_않는_서버_요청은_바로_거절한다() {
        let (out, mut out_rx) = mpsc::unbounded_channel();
        let (events, mut events_rx) = mpsc::unbounded_channel();
        let reader = Reader {
            state: Arc::new(Mutex::new(State::default())),
            out,
            events,
            thread: thread_request(&spec(), None),
            model: None,
        };
        reader.handle(json!({"id": 7, "method": "item/tool/requestUserInput", "params": {}}));
        assert_eq!(out_rx.try_recv().unwrap()["error"]["code"], -32601);
        assert!(events_rx.try_recv().is_err());

        reader.handle(json!({"id": 0, "method": "item/commandExecution/requestApproval", "params": {"itemId": "x"}}));
        let ProcEvent::Message(m) = events_rx.try_recv().unwrap() else { panic!() };
        assert_eq!(m["nhRequestId"], "0");
        assert_eq!(lock(&reader.state).approvals.get("0").map(String::as_str), Some("item/commandExecution/requestApproval"));
    }
}
