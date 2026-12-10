//! 화면 검증용 가짜 데몬. nh-proto 계약대로 말하지만 Claude 는 띄우지 않는다.
//!
//! 실행: `cargo run -p nh-app --example fake_daemon`
//!
//! - 포트: `NH_FAKE_PORT` (기본 47600)
//! - 장면: `NH_FAKE_SCENARIO` 에 쉼표로 나열
//!   - `permission` : 접속하자마자 엄마에게 승인 요청이 하나 걸려 있다
//!   - `stream`     : 기록을 준 뒤 엄마가 혼자 긴 답을 천천히 쓰기 시작한다
//!   - `long`       : 엄마 기록 앞에 항목 400개를 더 넣는다(가상 목록 확인용)
//!   - `cycle`      : 엄마가 모든 상태를 차례로 돈다(월드 확인용). 한 단계는
//!                    `NH_FAKE_STEP_MS` 밀리초(기본 4000). 단계 이름을 표준 출력에 적는다
//! - 화면에서 메시지를 보내면 답을 흘려 쓴다. 글에 `승인` 이 있으면 툴 승인을 먼저 묻고,
//!   `오류` 가 있으면 턴을 오류로 끝낸다. 중단 버튼도 듣는다.

use std::{
    collections::HashMap,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicI64, Ordering},
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use futures_util::{SinkExt as _, StreamExt as _};
use nh_proto::{
    ChatItem, ChatItemKind, ClientMsg, ContextUsage, Member, MemberStatus, NoticeLevel, PROTOCOL_VERSION,
    ModelOption, PermissionDecision, PermissionRequest, RateLimitInfo, ServerMsg, ToolResult, TurnOutcome,
};
use serde_json::json;
use tokio::{
    net::{TcpListener, TcpStream},
    sync::{mpsc, oneshot},
};
use tokio_tungstenite::tungstenite::Message;

const LONG_ANSWER: &str = r#"## 가계부 앱 구조 정리

`budget-app` 은 **Vite** 로 묶는 React 앱입니다. 살펴본 내용을 정리하면 이렇습니다.

1. 첫 화면은 이번 달 지출 목록과 합계입니다.
2. 매달 1일에 지난달 기록을 묶어 월별 요약을 만듭니다.
3. 저장소는 둘입니다.
   - `localStore` — 브라우저 안 IndexedDB
   - `syncStore` — 다른 기기와 맞추는 백업

기록을 저장하는 부분은 아래처럼 생겼습니다.

```ts
export async function addExpense(store: Store, item: Expense) {
  await store.put('expenses', { ...item, createdAt: item.createdAt ?? today() });
  return monthlyTotal(store, item.month); // 저장 → 합계 다시 계산
}
```

| 기능 | 주기 | 비고 |
| --- | --- | --- |
| `addExpense` | 입력할 때마다 | 지출 한 줄 저장 |
| `monthlySummary` | 매달 1일 | 지난달 요약 |
| 백업 | 매일 22:00 | 다른 기기와 맞추기 |

> 참고: 느린 테스트는 기본으로 건너뜁니다. `npm test -- --run --slow` 로 켜야 합니다.

더 볼 곳이 있으면 말씀해 주세요. *한글과 English 가 섞인 긴 문장도 줄바꿈이 자연스럽게 되는지 확인하기 위해 일부러 길게 적은 문단입니다.*"#;

struct Conn {
    tx: mpsc::UnboundedSender<ServerMsg>,
    next_id: AtomicI64,
    members: Mutex<Vec<Member>>,
    /// 진행 중인 턴의 중단 깃발.
    turns: Mutex<HashMap<String, Arc<AtomicBool>>>,
    /// 답을 기다리는 승인 요청. 값은 허용 여부를 턴에 돌려주는 통로.
    pending: Mutex<HashMap<String, (PermissionRequest, Option<oneshot::Sender<bool>>)>>,
    /// 화면에서 저장한 성격 글.
    personas: Mutex<HashMap<String, String>>,
}

impl Conn {
    fn send(&self, msg: ServerMsg) {
        let _ = self.tx.send(msg);
    }

    fn item(&self, member_id: &str, kind: ChatItemKind) -> ChatItem {
        ChatItem {
            id: self.next_id.fetch_add(1, Ordering::SeqCst),
            member_id: member_id.to_string(),
            ts_ms: now_ms(),
            kind,
        }
    }

    fn add(&self, member_id: &str, kind: ChatItemKind) -> ChatItem {
        let item = self.item(member_id, kind);
        self.send(ServerMsg::ItemAdded { item: item.clone() });
        item
    }

    fn set_status(&self, member_id: &str, status: MemberStatus, grow_context: u64) {
        let member = {
            let mut members = self.members.lock().unwrap();
            let Some(member) = members.iter_mut().find(|m| m.id == member_id) else {
                return;
            };
            member.status = status;
            if let Some(context) = member.context.as_mut() {
                context.used_tokens = (context.used_tokens + grow_context).min(context.window_tokens);
            }
            member.clone()
        };
        self.send(ServerMsg::MemberUpdated { member });
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn scenario(flag: &str) -> bool {
    std::env::var("NH_FAKE_SCENARIO").is_ok_and(|v| v.split(',').any(|s| s.trim() == flag))
}

fn members() -> Vec<Member> {
    vec![
        Member {
            id: "mom".into(),
            name: "엄마".into(),
            role: "백엔드 · 데이터 담당".into(),
            cwd: "D:\\projects\\budget-app".into(),
            model: Some("claude-fable-5-2".into()),
            model_choice: Some("fable".into()),
            approval: Default::default(),
            look: None,
            bubbles: Default::default(),
            status: MemberStatus::Idle,
            context: Some(ContextUsage { used_tokens: 84_000, window_tokens: 200_000 }),
            engine: Default::default(),
            progress: None,
            queued: Vec::new(),
            unread: false,
            root: None,
        },
        Member {
            id: "dad".into(),
            name: "아빠".into(),
            role: "프론트엔드 · 화면 담당".into(),
            cwd: "D:\\projects\\blog".into(),
            model: None,
            model_choice: None,
            approval: Default::default(),
            look: None,
            bubbles: Default::default(),
            status: MemberStatus::Offline,
            context: None,
            engine: Default::default(),
            progress: None,
            queued: Vec::new(),
            unread: false,
            root: None,
        },
        Member {
            id: "kid".into(),
            name: "막내".into(),
            role: "문서 · 테스트 담당".into(),
            cwd: "D:\\projects\\docs".into(),
            model: Some("claude-fable-5-2".into()),
            model_choice: Some("claude-custom-preview".into()),
            approval: Default::default(),
            look: None,
            bubbles: Default::default(),
            status: MemberStatus::Idle,
            context: Some(ContextUsage { used_tokens: 151_000, window_tokens: 200_000 }),
            engine: Default::default(),
            progress: None,
            queued: Vec::new(),
            unread: false,
            root: None,
        },
    ]
}

/// 엄마가 모든 상태를 차례로 돈다. 접속이 끊기면(보낼 곳이 없으면) 멈춘다.
async fn run_cycle(conn: Arc<Conn>) {
    let step = Duration::from_millis(
        std::env::var("NH_FAKE_STEP_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(4000),
    );
    let member_id = "mom";
    let cancel = AtomicBool::new(false);
    let mut round = 0u32;
    loop {
        round += 1;
        let hold = |name: &str| {
            println!("단계 {round} {name}");
            tokio::time::sleep(step)
        };

        conn.set_status(member_id, MemberStatus::Offline, 0);
        hold("offline").await;
        conn.set_status(member_id, MemberStatus::Starting, 0);
        hold("starting").await;
        conn.set_status(member_id, MemberStatus::Thinking, 0);
        hold("thinking").await;

        conn.set_status(member_id, MemberStatus::Responding, 0);
        let text = "가계부 앱 구조를 살펴보겠습니다.\n먼저 `package.json` 과 저장소 설정부터 읽어 볼게요";
        let (sent, _) = stream_text(&conn, member_id, text, &cancel, Duration::from_millis(40)).await;
        hold("responding").await;
        conn.add(member_id, ChatItemKind::AssistantText { text: sent });

        let read_input = json!({"file_path": "budget-app/package.json"});
        let read = conn.add(member_id, tool_call("cy-read", "Read", "budget-app/package.json", read_input.clone(), None));
        conn.set_status(member_id, MemberStatus::UsingTool { tool: "Read".into() }, 3_000);
        hold("tool-read").await;
        let result = ToolResult { is_error: false, text: "{ \"name\": \"budget-app\", … }".into(), truncated: true };
        conn.send(ServerMsg::ItemUpdated {
            item: ChatItem { kind: tool_call("cy-read", "Read", "budget-app/package.json", read_input, Some(result)), ..read },
        });

        conn.set_status(member_id, MemberStatus::Thinking, 0);
        hold("thinking-2").await;

        let bash_input = json!({"command": "npm run build"});
        let bash = conn.add(member_id, tool_call("cy-bash", "Bash", "npm run build", bash_input.clone(), None));
        conn.set_status(member_id, MemberStatus::UsingTool { tool: "Bash".into() }, 2_000);
        hold("tool-bash").await;

        let request = PermissionRequest {
            request_id: format!("perm-cycle-{round}"),
            member_id: member_id.into(),
            tool_name: "Bash".into(),
            summary: "npm run build".into(),
            input: bash_input.clone(),
            tool_use_id: Some("cy-bash".into()),
        };
        conn.pending.lock().unwrap().insert(request.request_id.clone(), (request.clone(), None));
        conn.set_status(member_id, MemberStatus::WaitingPermission, 0);
        conn.send(ServerMsg::PermissionRequested { request: request.clone() });
        hold("permission").await;
        // 화면에서 먼저 답했으면 이미 지워져 있다.
        if conn.pending.lock().unwrap().remove(&request.request_id).is_some() {
            conn.send(ServerMsg::PermissionResolved { member_id: member_id.into(), request_id: request.request_id });
        }
        let result = ToolResult { is_error: false, text: "built in 1.2s".into(), truncated: false };
        conn.send(ServerMsg::ItemUpdated {
            item: ChatItem { kind: tool_call("cy-bash", "Bash", "npm run build", bash_input, Some(result)), ..bash },
        });

        conn.set_status(member_id, MemberStatus::Responding, 0);
        let text = "빌드는 통과했습니다.\n이어서 테스트를 돌려 보겠습니다";
        let (sent, _) = stream_text(&conn, member_id, text, &cancel, Duration::from_millis(40)).await;
        hold("responding-2").await;
        conn.add(member_id, ChatItemKind::AssistantText { text: sent });

        let message = "프로세스가 죽었습니다".to_string();
        conn.add(member_id, ChatItemKind::Notice { level: NoticeLevel::Error, text: format!("턴이 오류로 끝났습니다: {message}") });
        conn.set_status(member_id, MemberStatus::Failed { message: message.clone() }, 0);
        conn.send(ServerMsg::TurnFinished {
            member_id: member_id.into(),
            outcome: TurnOutcome::Error { message },
            cost_usd: None,
            duration_ms: Some(31_000),
        });
        hold("failed").await;

        conn.set_status(member_id, MemberStatus::Idle, 0);
        hold("idle").await;
        if conn.tx.is_closed() {
            return;
        }
    }
}

fn tool_call(tool_use_id: &str, name: &str, summary: &str, input: serde_json::Value, result: Option<ToolResult>) -> ChatItemKind {
    ChatItemKind::ToolCall {
        tool_use_id: tool_use_id.into(),
        name: name.into(),
        summary: summary.into(),
        input,
        result,
    }
}

/// 모든 항목 종류가 한 번씩 들어간 엄마의 기록.
fn mom_history(conn: &Conn) -> Vec<ChatItem> {
    let mut items = Vec::new();
    if scenario("long") {
        for n in 0..200 {
            items.push(conn.item("mom", ChatItemKind::UserText { text: format!("옛 질문 {n}") }));
            items.push(conn.item(
                "mom",
                ChatItemKind::AssistantText { text: format!("옛 답변 {n}: 목록이 길어도 **부드럽게** 넘어가는지 봅니다.") },
            ));
        }
    }
    let kinds = vec![
        ChatItemKind::Notice { level: NoticeLevel::Info, text: "세션을 새로 시작했습니다".into() },
        ChatItemKind::UserText { text: "budget-app 이 어떻게 짜여 있는지 정리해 줘.\n기록 저장하는 코드도 같이 보여 줘.".into() },
        tool_call(
            "tu-1",
            "Bash",
            "ls budget-app/src",
            json!({"command": "ls budget-app/src", "description": "소스 목록"}),
            Some(ToolResult {
                is_error: false,
                text: "App.tsx\nmain.tsx\nstore.ts\nsummary.ts\ncomponents/\nroutes/".into(),
                truncated: false,
            }),
        ),
        tool_call(
            "tu-2",
            "Read",
            "budget-app/src/NoSuchFile.ts",
            json!({"file_path": "budget-app/src/NoSuchFile.ts"}),
            Some(ToolResult {
                is_error: true,
                text: "File does not exist. 파일을 찾지 못했습니다.".into(),
                truncated: false,
            }),
        ),
        ChatItemKind::AssistantText { text: LONG_ANSWER.into() },
        ChatItemKind::Notice { level: NoticeLevel::Warning, text: "5시간 한도의 80%를 썼습니다".into() },
        ChatItemKind::UserText { text: "테스트도 돌려 봐".into() },
        ChatItemKind::Notice { level: NoticeLevel::Error, text: "턴이 오류로 끝났습니다: 프로세스가 죽었습니다".into() },
        ChatItemKind::UserText { text: "다시".into() },
        tool_call(
            "tu-3",
            "Bash",
            "npm test -- --run --slow",
            json!({"command": "npm test -- --run --slow", "timeout": 600000}),
            None,
        ),
    ];
    items.extend(kinds.into_iter().map(|kind| conn.item("mom", kind)));
    items
}

fn startup_permission() -> PermissionRequest {
    PermissionRequest {
        request_id: "perm-start".into(),
        member_id: "mom".into(),
        tool_name: "Bash".into(),
        summary: "npm test -- --run --slow".into(),
        input: json!({"command": "npm test -- --run --slow", "timeout": 600000, "description": "테스트 실행"}),
        tool_use_id: Some("tu-3".into()),
    }
}

/// 글자를 조금씩 흘려 보낸다. 중단되면 그때까지 보낸 글자를 돌려준다.
async fn stream_text(conn: &Conn, member_id: &str, text: &str, cancel: &AtomicBool, delay: Duration) -> (String, bool) {
    let mut sent = String::new();
    let chars: Vec<char> = text.chars().collect();
    for chunk in chars.chunks(5) {
        if cancel.load(Ordering::SeqCst) {
            return (sent, true);
        }
        let piece: String = chunk.iter().collect();
        sent.push_str(&piece);
        conn.send(ServerMsg::TextDelta { member_id: member_id.to_string(), text: piece });
        tokio::time::sleep(delay).await;
    }
    (sent, false)
}

async fn run_turn(conn: Arc<Conn>, member_id: String, prompt: String, echo_user: bool, delay: Duration) {
    let cancel = Arc::new(AtomicBool::new(false));
    conn.turns.lock().unwrap().insert(member_id.clone(), cancel.clone());

    if echo_user {
        conn.add(&member_id, ChatItemKind::UserText { text: prompt.clone() });
    }
    conn.set_status(&member_id, MemberStatus::Thinking, 0);
    tokio::time::sleep(Duration::from_millis(500)).await;

    let mut outcome = TurnOutcome::Success;
    'turn: {
        if prompt.contains("오류") {
            conn.add(&member_id, ChatItemKind::Notice { level: NoticeLevel::Error, text: "턴이 오류로 끝났습니다: 가짜 오류".into() });
            outcome = TurnOutcome::Error { message: "가짜 오류".into() };
            break 'turn;
        }

        if prompt.contains("승인") {
            let input = json!({"command": "rm -rf target/tmp", "description": "임시 폴더 지우기"});
            let tool_use_id = format!("tu-{}", now_ms());
            let call = conn.add(&member_id, tool_call(&tool_use_id, "Bash", "rm -rf target/tmp", input.clone(), None));
            let request = PermissionRequest {
                request_id: format!("perm-{}", call.id),
                member_id: member_id.clone(),
                tool_name: "Bash".into(),
                summary: "rm -rf target/tmp".into(),
                input: input.clone(),
                tool_use_id: Some(tool_use_id.clone()),
            };
            let (answer_tx, answer_rx) = oneshot::channel();
            conn.pending.lock().unwrap().insert(request.request_id.clone(), (request.clone(), Some(answer_tx)));
            conn.set_status(&member_id, MemberStatus::WaitingPermission, 0);
            conn.send(ServerMsg::PermissionRequested { request });

            // 중단되면 통로가 닫힌다.
            let Ok(allowed) = answer_rx.await else {
                outcome = TurnOutcome::Interrupted;
                break 'turn;
            };
            let result = if allowed {
                conn.set_status(&member_id, MemberStatus::UsingTool { tool: "Bash".into() }, 0);
                tokio::time::sleep(Duration::from_millis(800)).await;
                ToolResult { is_error: false, text: "지웠습니다 (파일 12개)".into(), truncated: false }
            } else {
                ToolResult { is_error: true, text: "사용자가 거절했습니다".into(), truncated: false }
            };
            conn.send(ServerMsg::ItemUpdated {
                item: ChatItem { kind: tool_call(&tool_use_id, "Bash", "rm -rf target/tmp", input, Some(result)), ..call },
            });
        }

        conn.set_status(&member_id, MemberStatus::Responding, 0);
        let reply = if prompt.contains("길게") || !echo_user {
            LONG_ANSWER.to_string()
        } else {
            format!(
                "받았습니다: **{prompt}**\n\n가짜 데몬이라 실제로 일하지는 않지만, 글자가 흘러나오는 모습은 진짜와 같습니다.\n\n- 첫째, 조각이 올 때마다 꼬리만 다시 그립니다.\n- 둘째, 끝나면 항목 하나로 바뀝니다.\n\n```rust\nfn main() {{\n    println!(\"안녕하세요\");\n}}\n```"
            )
        };
        let (sent, interrupted) = stream_text(&conn, &member_id, &reply, &cancel, delay).await;
        if !sent.is_empty() {
            conn.add(&member_id, ChatItemKind::AssistantText { text: sent });
        }
        if interrupted {
            outcome = TurnOutcome::Interrupted;
        }
    }

    if outcome == TurnOutcome::Interrupted {
        conn.add(&member_id, ChatItemKind::Notice { level: NoticeLevel::Info, text: "중단했습니다".into() });
    }
    conn.turns.lock().unwrap().remove(&member_id);
    let status = match &outcome {
        TurnOutcome::Error { message } => MemberStatus::Failed { message: message.clone() },
        _ => MemberStatus::Idle,
    };
    conn.set_status(&member_id, status, 9_000);
    conn.send(ServerMsg::TurnFinished { member_id, outcome, cost_usd: Some(0.0421), duration_ms: Some(3200) });
}

fn interrupt(conn: &Conn, member_id: &str) {
    if let Some(cancel) = conn.turns.lock().unwrap().get(member_id) {
        cancel.store(true, Ordering::SeqCst);
    }
    // 승인을 기다리던 턴은 통로를 닫아 깨운다.
    let waiting: Vec<String> = conn
        .pending
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, (request, _))| request.member_id == member_id)
        .map(|(id, _)| id.clone())
        .collect();
    for request_id in waiting {
        conn.pending.lock().unwrap().remove(&request_id);
        conn.send(ServerMsg::PermissionResolved { member_id: member_id.to_string(), request_id });
    }
}

fn handle(conn: &Arc<Conn>, msg: ClientMsg) {
    match msg {
        // 방 배치 저장은 가짜 데몬에서 할 일이 없다.
        ClientMsg::SaveRoom { .. } => {}
        ClientMsg::GetHistory { member_id, limit } => {
            let known = conn.members.lock().unwrap().iter().any(|m| m.id == member_id);
            if !known {
                conn.send(ServerMsg::Error { message: format!("모르는 구성원: {member_id}") });
                return;
            }
            let mut items = if member_id == "mom" { mom_history(conn) } else { Vec::new() };
            let skip = items.len().saturating_sub(limit as usize);
            items.drain(..skip);
            let pending_permissions: Vec<PermissionRequest> = conn
                .pending
                .lock()
                .unwrap()
                .values()
                .filter(|(request, _)| request.member_id == member_id)
                .map(|(request, _)| request.clone())
                .collect();
            conn.send(ServerMsg::History { member_id: member_id.clone(), items, streaming_text: String::new(), pending_permissions });
            if member_id == "mom" && scenario("stream") {
                tokio::spawn(run_turn(conn.clone(), member_id, String::new(), false, Duration::from_millis(120)));
            }
        }
        ClientMsg::SendMessage { member_id, text, .. } => {
            let busy = conn.turns.lock().unwrap().contains_key(&member_id);
            if busy {
                conn.send(ServerMsg::Error { message: "가짜 데몬은 줄을 세우지 않습니다. 턴이 끝난 뒤 보내세요".into() });
                return;
            }
            tokio::spawn(run_turn(conn.clone(), member_id, text, true, Duration::from_millis(30)));
        }
        ClientMsg::Interrupt { member_id } => interrupt(conn, &member_id),
        ClientMsg::SetModel { member_id, model } => {
            // 다음 턴부터 쓸 모델만 바꾼다. 마지막으로 답한 모델(`model`)은 그대로다.
            let member = {
                let mut members = conn.members.lock().unwrap();
                members.iter_mut().find(|m| m.id == member_id).map(|member| {
                    member.model_choice = model;
                    member.clone()
                })
            };
            match member {
                Some(member) => conn.send(ServerMsg::MemberUpdated { member }),
                None => conn.send(ServerMsg::Error { message: format!("모르는 구성원: {member_id}") }),
            }
        }
        ClientMsg::ResolvePermission { member_id, request_id, decision } => {
            let entry = conn.pending.lock().unwrap().remove(&request_id);
            match entry {
                Some((_, answer)) => {
                    conn.send(ServerMsg::PermissionResolved { member_id: member_id.clone(), request_id });
                    match answer {
                        Some(answer) => {
                            let _ = answer.send(decision == PermissionDecision::Allow);
                        }
                        // 접속할 때부터 걸려 있던 요청: 턴이 없으니 상태만 되돌린다.
                        None => conn.set_status(&member_id, MemberStatus::Idle, 0),
                    }
                }
                None => conn.send(ServerMsg::Error { message: format!("없는 승인 요청: {request_id}") }),
            }
        }
        ClientMsg::GetMemberProfile { member_id } => {
            let persona = conn.personas.lock().unwrap().get(&member_id).cloned().unwrap_or_else(|| {
                format!("# {member_id}

가짜 데몬이 지어낸 성격 글입니다.

- 한국어로 답한다.
")
            });
            conn.send(ServerMsg::MemberProfile { member_id, persona });
        }
        ClientMsg::SaveMember { member: edit } => {
            if edit.name.trim().is_empty() {
                conn.send(ServerMsg::Error { message: format!("구성원 `{}` 의 이름이 비어 있어요", edit.id) });
                return;
            }
            if let Some(persona) = edit.persona.clone() {
                conn.personas.lock().unwrap().insert(edit.id.clone(), persona);
            }
            let (member, is_new) = {
                let mut members = conn.members.lock().unwrap();
                let is_new = !members.iter().any(|m| m.id == edit.id);
                if is_new {
                    members.push(Member {
                        id: edit.id.clone(),
                        name: String::new(),
                        role: String::new(),
                        cwd: String::new(),
                        model: None,
                        model_choice: None,
                        approval: Default::default(),
                        look: None,
                        bubbles: Default::default(),
                        status: MemberStatus::Offline,
                        context: None,
                        engine: Default::default(),
                        progress: None,
                        queued: Vec::new(),
                        unread: false,
                        root: None,
                    });
                }
                let member = members.iter_mut().find(|m| m.id == edit.id).expect("방금 넣었다");
                member.name = edit.name.clone();
                member.role = edit.role.clone();
                member.cwd = edit.cwd.clone();
                member.model_choice = edit.model.clone();
                member.approval = edit.approval;
                member.look = edit.look.clone();
                member.bubbles = edit.bubbles.clone();
                (member.clone(), is_new)
            };
            if is_new {
                send_hello(conn);
            } else {
                conn.send(ServerMsg::MemberUpdated { member });
            }
            let persona = conn.personas.lock().unwrap().get(&edit.id).cloned().unwrap_or_default();
            conn.send(ServerMsg::MemberProfile { member_id: edit.id, persona });
        }
        ClientMsg::RemoveMember { member_id } => {
            conn.members.lock().unwrap().retain(|m| m.id != member_id);
            send_hello(conn);
        }
        ClientMsg::ReorderMembers { ids } => {
            conn.members.lock().unwrap().sort_by_key(|m| ids.iter().position(|id| id == &m.id));
            send_hello(conn);
        }
        // 일 넘기기와 매뉴얼은 `nh` 명령이 쓰는 것이라 화면 시험에는 필요 없다.
        ClientMsg::Assign { .. }
        | ClientMsg::ListManuals
        | ClientMsg::GetManual { .. }
        | ClientMsg::SaveManual { .. }
        | ClientMsg::RemoveManual { .. }
        | ClientMsg::ListTasks
        | ClientMsg::ListReports
        | ClientMsg::GetReport { .. }
        | ClientMsg::MarkReports { .. }
        | ClientMsg::DeleteTask { .. }
        | ClientMsg::DetachTask { .. }
        | ClientMsg::ListDeletedTasks
        | ClientMsg::RestoreTask { .. }
        | ClientMsg::GetUsage { .. }
        | ClientMsg::ListSchedules
        | ClientMsg::SaveSchedule { .. }
        | ClientMsg::RemoveSchedule { .. }
        | ClientMsg::RunSchedule { .. }
        | ClientMsg::OpenReportsFolder { .. }
        | ClientMsg::DeleteReport { .. }
        | ClientMsg::UploadFile { .. }
        | ClientMsg::Route { .. }
        | ClientMsg::Fork { .. }
        | ClientMsg::Merge { .. }
        | ClientMsg::Unmerge { .. }
        | ClientMsg::ListEngines
        | ClientMsg::EngineAction { .. }
        | ClientMsg::EngineLoginCode { .. }
        | ClientMsg::GetRemote
        | ClientMsg::RemoteAction { .. }
        | ClientMsg::GetSettings
        | ClientMsg::SetSessionApproval { .. }
        | ClientMsg::SetSessionModel { .. }
        | ClientMsg::ListEngineModels { .. }
        | ClientMsg::ListDirs { .. } => {
            conn.send(ServerMsg::Error { message: "가짜 데몬은 이 명령을 처리하지 않습니다".into() });
        }
    }
}

fn send_hello(conn: &Conn) {
    conn.send(ServerMsg::Hello {
        protocol: PROTOCOL_VERSION,
        members: conn.members.lock().unwrap().clone(),
        rate_limit: Some(rate_limit()),
        codex_rate_limit: None,
        models: models(),
        rotate_tokens: 150_000,
        undoable_merges: Vec::new(),
    });
}

async fn serve(stream: TcpStream) -> anyhow::Result<()> {
    let socket = tokio_tungstenite::accept_async(stream).await?;
    let (mut write, mut read) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<ServerMsg>();

    let mut members = members();
    let mut pending = HashMap::new();
    if scenario("permission") {
        members[0].status = MemberStatus::WaitingPermission;
        let request = startup_permission();
        pending.insert(request.request_id.clone(), (request, None));
    }
    if scenario("cycle") {
        // 여러 아바타가 서로 다른 모습으로 보이도록.
        members[1].status = MemberStatus::Idle;
        members[2].status = MemberStatus::Thinking;
    }
    let conn = Arc::new(Conn {
        tx,
        next_id: AtomicI64::new(1),
        members: Mutex::new(members.clone()),
        turns: Mutex::new(HashMap::new()),
        pending: Mutex::new(pending),
        personas: Mutex::new(HashMap::new()),
    });

    send_hello(&conn);

    if scenario("cycle") {
        tokio::spawn(run_cycle(conn.clone()));
    }

    loop {
        tokio::select! {
            outgoing = rx.recv() => {
                let Some(msg) = outgoing else { break };
                write.send(Message::text(serde_json::to_string(&msg)?)).await?;
            }
            incoming = read.next() => match incoming {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<ClientMsg>(text.as_str()) {
                    Ok(msg) => {
                        println!("← {msg:?}");
                        handle(&conn, msg);
                    }
                    Err(err) => conn.send(ServerMsg::Error { message: format!("해석하지 못함: {err}") }),
                },
                Some(Ok(Message::Close(_))) | None => break,
                Some(Ok(_)) => {}
                Some(Err(err)) => return Err(err.into()),
            },
        }
    }
    Ok(())
}

fn main() -> anyhow::Result<()> {
    let port = std::env::var("NH_FAKE_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(nh_proto::DEFAULT_PORT);
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    runtime.block_on(async move {
        let listener = TcpListener::bind(("127.0.0.1", port)).await?;
        println!("가짜 데몬: ws://127.0.0.1:{port}");
        loop {
            let (stream, peer) = listener.accept().await?;
            println!("접속: {peer}");
            tokio::spawn(async move {
                if let Err(err) = serve(stream).await {
                    println!("연결 오류: {err}");
                }
                println!("끊김: {peer}");
            });
        }
    })
}

fn rate_limit() -> RateLimitInfo {
    RateLimitInfo {
            status: "allowed".into(),
            five_hour: Some(0.37),
            seven_day: Some(0.62),
            resets_at: Some(now_ms() / 1000 + 2 * 3600 + 14 * 60),
            limit_type: Some("five_hour".into()),
            five_hour_resets_at: Some(now_ms() / 1000 + 2 * 3600 + 14 * 60),
            seven_day_resets_at: None,
            fable: Some(0.81),
            fable_resets_at: Some(now_ms() / 1000 + 3 * 86400),
            updated_at: None,
        }
}

fn models() -> Vec<ModelOption> {
    vec![
            ModelOption { id: "fable".into(), label: "Fable 5.2".into() },
            ModelOption { id: "opus".into(), label: "Opus 4.5".into() },
            ModelOption { id: "sonnet".into(), label: "Sonnet 4.5".into() },
            ModelOption { id: "haiku".into(), label: "Haiku 4.5".into() },
        ]
}
