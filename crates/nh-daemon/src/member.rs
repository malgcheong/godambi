//! 구성원 한 명을 맡는 작업. 프로세스, 대기열, 승인 대기, 세션, 넘겨받은 일을 한곳에서 관리한다.
//!
//! 구성원의 모든 사건은 이 작업 하나가 순서대로 내보낸다. 그래서 화면은 받은 순서대로만
//! 적용하면 되고, 기록 요청의 답([`ServerMsg::History`])도 같은 줄에 끼워 넣어 앞뒤가 맞는다.

use crate::{
    config::{Approval, MemberConfig},
    manuals,
    engine::{AgentProcess, AgentTranslator},
    process::{ProcEvent, SpawnSpec},
    roster,
    store::{MemberState, Store},
    translate::Effect,
};
use nh_proto::{
    ChatItemKind, ContextUsage, Member, MemberId, MemberStatus, NoticeLevel, PROTOCOL_VERSION,
    PermissionDecision, PermissionRequest, RateLimitInfo, ServerMsg, TurnOutcome,
};
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{broadcast, mpsc};

/// 화면으로 나가는 메시지. `to` 가 있으면 그 접속에만 보낸다.
#[derive(Debug, Clone)]
pub struct Envelope {
    pub to: Option<u64>,
    pub msg: ServerMsg,
}

/// 모든 구성원 작업과 서버가 함께 쓰는 것.
pub struct Shared {
    pub store: Arc<Store>,
    pub bus: broadcast::Sender<Envelope>,
    /// 지금 있는 구성원. 순서가 방 안의 자리 순서다.
    pub members: Mutex<Vec<Member>>,
    /// 구성원 작업으로 가는 명령 통로.
    pub routes: Mutex<HashMap<MemberId, mpsc::UnboundedSender<Cmd>>>,
    pub rate_limit: Mutex<Option<RateLimitInfo>>,
    pub codex_rate_limit: Mutex<Option<nh_proto::CodexRateLimits>>,
    /// 구성원이 지금 하고 있는 업무. 그 구성원이 일을 넘기면 이 업무의 아래에 달린다.
    pub current_tasks: Mutex<HashMap<MemberId, i64>>,
    /// 화면에 보일 모델 선택지.
    pub models: Vec<nh_proto::ModelOption>,
    /// 웹 화면 서빙과 출처 허용.
    pub web: crate::web::WebConfig,
    pub data_dir: PathBuf,
    pub claude: PathBuf,
    pub git_bash: Option<PathBuf>,
    /// 에이전트가 일을 넘길 때 부르는 `nh` 명령의 경로. 없으면 넘기는 법을 알려 주지 않는다.
    pub nh: Option<PathBuf>,
    pub port: u16,
    /// 컨텍스트가 이 토큰 수를 넘으면 세션을 갈아 끼운다. 0 이면 하지 않는다.
    pub rotate_tokens: u64,
    /// 리포트를 모아 두는 폴더.
    pub reports_dir: PathBuf,
    /// 새 세션이 일을 시작하는 폴더.
    pub session_cwd: PathBuf,
    /// 새 세션의 승인 방식. 「설정」 화면에서 바꾸면 데몬을 다시 띄우지 않아도 다음 새 세션부터 따른다.
    pub session_approval: Mutex<nh_proto::Approval>,
    /// 새 세션을 돌릴 AI 도구와 모델(config.toml 에 적힌 그대로, 모델이 없으면 도구 기본). 「설정」 화면에서 바꾼다.
    pub session_model: Mutex<(nh_proto::Engine, Option<String>)>,
    /// 세션 지침에 적을 사용자 이름(config.toml `user_name`).
    pub user_name: Option<String>,
    /// 아이폰 앱 알림 중계기 주소(config.toml `push_relay`). 없으면 알림을 보내지 않는다(`push.rs`).
    pub push_relay: Option<String>,
}

impl Shared {
    fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
        // 잠금을 쥔 채 패닉한 작업이 있어도 값 자체는 쓸 수 있다.
        mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn session_approval(&self) -> nh_proto::Approval {
        *Self::lock(&self.session_approval)
    }

    /// 새 세션의 도구와 모델. Claude 에 모델이 적혀 있지 않으면 [`crate::router::SESSION_MODEL`].
    pub fn session_model(&self) -> (nh_proto::Engine, Option<String>) {
        let (engine, model) = Self::lock(&self.session_model).clone();
        let model = model.or_else(|| (engine == nh_proto::Engine::Claude).then(|| crate::router::SESSION_MODEL.to_owned()));
        (engine, model)
    }

    pub fn settings(&self) -> nh_proto::AppSettings {
        let (session_engine, session_model) = self.session_model();
        nh_proto::AppSettings {
            session_approval: self.session_approval(),
            session_engine,
            session_model,
            disk_access: crate::privacy::full_disk_access(),
            daemon_exe: crate::privacy::daemon_exe(),
            permissions: crate::privacy::permissions(&self.data_dir),
        }
    }

    pub fn members(&self) -> Vec<Member> {
        Self::lock(&self.members).clone()
    }

    /// 화면에 보내는 목록. 복제한 세션에는 지금의 원본을 적어 보낸다(합치거나 되돌리면 바뀐다).
    pub(crate) fn members_with_roots(&self) -> Vec<Member> {
        let mut members = self.members();
        for member in &mut members {
            member.root = crate::router::fork_root(self, &member.id);
        }
        members
    }

    pub fn route(&self, id: &str) -> Option<mpsc::UnboundedSender<Cmd>> {
        Self::lock(&self.routes).get(id).cloned()
    }

    pub fn member_name(&self, id: &str) -> Option<String> {
        Self::lock(&self.members).iter().find(|m| m.id == id).map(|m| m.name.clone())
    }

    /// Claude 한도 신호를 받아 둔다. 빠진 창은 앞의 값으로 채우고, 받은 시각을 찍어 파일에도 남긴다.
    pub fn note_claude_limit(&self, info: RateLimitInfo) -> RateLimitInfo {
        let info = {
            let mut slot = Self::lock(&self.rate_limit);
            let mut info = info.filled_from(slot.as_ref());
            info.updated_at = Some(crate::store::now_ms() / 1000);
            *slot = Some(info.clone());
            info
        };
        self.save_limits();
        info
    }

    /// ChatGPT 한도를 받아 둔다. 받은 시각을 찍어 파일에도 남긴다.
    pub fn note_codex_limit(&self, mut info: nh_proto::CodexRateLimits) -> nh_proto::CodexRateLimits {
        info.updated_at = Some(crate::store::now_ms() / 1000);
        *Self::lock(&self.codex_rate_limit) = Some(info.clone());
        self.save_limits();
        info
    }

    pub(crate) fn save_limits(&self) {
        let saved = crate::limits::Saved {
            claude: Self::lock(&self.rate_limit).clone(),
            codex: Self::lock(&self.codex_rate_limit).clone(),
        };
        crate::limits::save(&self.data_dir, &saved);
    }

    /// 접속 직후에, 그리고 구성원이 늘거나 줄거나 순서가 바뀐 뒤에 보내는 인사.
    pub fn hello(&self) -> ServerMsg {
        ServerMsg::Hello {
            protocol: PROTOCOL_VERSION,
            members: self.members_with_roots(),
            rate_limit: Self::lock(&self.rate_limit).clone(),
            codex_rate_limit: Self::lock(&self.codex_rate_limit).clone(),
            models: self.models.clone(),
            rotate_tokens: self.rotate_tokens,
            undoable_merges: crate::fold::undoable(&self.data_dir, crate::store::now_ms()),
        }
    }

    /// 모든 화면에 보낸다. 접속한 화면이 없으면 실패하는데, 그건 정상이다.
    pub fn broadcast(&self, msg: ServerMsg) {
        let _ = self.bus.send(Envelope { to: None, msg });
    }

    /// 한 화면에만 보낸다.
    pub fn send_to(&self, conn_id: u64, msg: ServerMsg) {
        let _ = self.bus.send(Envelope { to: Some(conn_id), msg });
    }

    pub fn current_task(&self, member_id: &str) -> Option<i64> {
        Self::lock(&self.current_tasks).get(member_id).copied()
    }

    /// 업무가 생기거나 바뀐 것을 모든 화면에 알린다.
    pub fn task_changed(&self, task_id: i64) {
        match self.store.task_info(task_id) {
            Ok(Some(task)) => self.broadcast(ServerMsg::TaskUpdated { task }),
            Ok(None) => {}
            Err(e) => tracing::error!(task_id, "업무 조회 실패: {e:#}"),
        }
    }
}

#[derive(Debug)]
pub enum Cmd {
    /// 사용자가 보낸 말. `new_task` 가 거짓이면 바로 전에 시킨 업무에 이어 붙인다.
    Send { text: String, new_task: bool },
    Interrupt,
    /// 사용자가 이 대화를 봤다. 안 읽음 표시를 끈다.
    Seen,
    /// 줄 선 말 하나를 시작하기 전에 거둔다.
    CancelQueued { text: String },
    Resolve { request_id: String, decision: PermissionDecision },
    History { conn_id: u64, limit: u32 },
    /// `None` 은 기본 모델.
    SetModel(Option<String>),
    /// 설정이 바뀌었다. `respawn` 이면 다음 턴 전에 프로세스를 다시 띄운다.
    Reconfigure { cfg: MemberConfig, respawn: bool },
    /// 일을 넘겨받았다. `from` 이 없으면 사용자가 맡긴 것이다.
    Assigned { task_id: i64, from: Option<MemberId>, from_name: String, text: String },
    /// 내가 일을 넘겼다는 기록만 남긴다(턴은 시작하지 않는다).
    NoteHandoff { task_id: i64, to: MemberId, text: String },
    /// 내가 넘긴 일의 결과가 돌아왔다.
    TaskResult { task_id: i64, worker: MemberId, worker_name: String, text: String },
    /// 대화에 안내 한 줄만 남긴다(턴은 시작하지 않는다).
    Note { text: String },
    /// 복제한 세션이 모두 합쳐졌다. 원본이 넘겨받은 묶음을 읽고 한 번 정리해 보고한다.
    Recap,
    /// 매뉴얼 목록이 바뀌었다. 다음 턴 전에 프로세스를 다시 띄워 새 목록을 읽게 한다.
    RefreshPrompt,
}

/// 구성원 작업을 띄우고 명령 통로를 돌려준다. 구성원은 이미 `Shared::members` 에 들어 있어야 한다.
pub fn spawn(cfg: MemberConfig, shared: Arc<Shared>) -> mpsc::UnboundedSender<Cmd> {
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(new_actor(cfg, shared).run(rx));
    tx
}

fn new_actor(cfg: MemberConfig, shared: Arc<Shared>) -> Actor {
    let member = shared
        .members()
        .into_iter()
        .find(|m| m.id == cfg.id)
        .unwrap_or_else(|| initial_member(&cfg, MemberState::default()));
    // 갈래 세션은 처음 띄울 때 원래 세션을 이어받아 새 id 로 갈라 나간다(표시 파일이 있으면).
    let fork_from = std::fs::read_to_string(roster::member_dir(&shared.data_dir, &cfg.id).join(FORK_FROM_FILE))
        .ok()
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let fork_pending = fork_from.is_some();
    let session_id = fork_from.or_else(|| {
        shared.store.current_session(&cfg.id).unwrap_or_else(|e| {
            tracing::error!(member = %cfg.id, "세션 조회 실패: {e:#}");
            None
        })
    });
    Actor {
        translator: AgentTranslator::new(cfg.engine, member.context),
        member,
        cfg,
        shared,
        proc: None,
        events: None,
        respawn_needed: false,
        session_id,
        fork_pending,
        carry_from: None,
        resume_unconfirmed: false,
        turn: None,
        queue: VecDeque::new(),
        streaming: String::new(),
        pending: Vec::new(),
        last_answer: None,
        title_hint: None,
        turn_tools: 0,
        handoff: None,
        internal_text: String::new(),
        rotate_skip: 0,
        last_activity: tokio::time::Instant::now(),
        progress: None,
    }
}

/// 저장된 상태로 구성원의 처음 모습을 만든다.
pub fn initial_member(cfg: &MemberConfig, state: MemberState) -> Member {
    Member {
        id: cfg.id.clone(),
        name: cfg.name.clone(),
        role: cfg.role.clone(),
        cwd: cfg.cwd.display().to_string(),
        engine: cfg.engine,
        model_choice: cfg.model.clone(),
        model: state.model,
        status: MemberStatus::Offline,
        context: state.context,
        approval: cfg.approval,
        also_read: cfg.also_read.clone(),
        look: cfg.look.clone(),
        bubbles: cfg.bubbles.clone(),
        progress: None,
        queued: Vec::new(),
        unread: state.unread,
        root: None,
    }
}

/// 클로드에게 보낼 일 하나.
#[derive(Debug, Clone)]
struct Job {
    /// 클로드에게 보내는 글. 채팅에 남는 글과 다를 수 있다(넘겨받은 일의 머리말 등).
    prompt: String,
    /// 넘겨받은 일이면 그 번호. 턴이 끝나면 결과를 맡긴 사람에게 돌려준다.
    task: Option<i64>,
    /// 세션을 갈아 끼우려고 인계서를 쓰게 하는 턴. 화면에는 보이지 않는다.
    internal: bool,
    /// 넘긴 일의 결과를 받아 이어 가는 턴이면, 그 일을 낳은 내 업무의 번호.
    /// 이 턴의 답이 그 업무의 리포트가 된다.
    follow: Option<i64>,
    /// 일을 시작할 때 대화에 넣을 항목(사용자가 보낸 말 등). 일하는 중에 받은 말을 지금 답 중간에 끼우지 않고,
    /// 그 말에 대한 답 바로 위에 놓으려고 미뤄 둔다. 기다리는 동안은 `Member::queued` 로 화면에 보인다.
    shown: Vec<ChatItemKind>,
}

impl Job {
    #[allow(dead_code)]
    fn plain(prompt: String) -> Self {
        Self { prompt, task: None, internal: false, follow: None, shown: Vec::new() }
    }
}

/// 줄에서 사용자가 보낸 말 `text` 로 기다리는 일을 빼낸다. 같은 말이 여럿이면 가장 나중 것.
fn take_queued(queue: &mut VecDeque<Job>, text: &str) -> Option<Job> {
    let at = queue.iter().rposition(|job| {
        !job.internal && job.shown.iter().any(|item| matches!(item, ChatItemKind::UserText { text: t } if t == text))
    })?;
    queue.remove(at)
}

/// 세션을 갈아 끼우기 전에 옛 세션에 보내는 글.
const HANDOFF_REQUEST: &str = "[감독 프로그램이 보내는 요청이다. 사용자가 보낸 것이 아니고, 사용자에게는 보이지 않는다.]\n\
이 대화는 곧 새 세션으로 이어진다. 새 세션의 너는 지금까지의 대화를 보지 못하고, 네가 지금 쓰는 인계서만 본다.\n\
도구를 쓰지 말고, 아래 제목 그대로 인계서만 써라. 모르는 것은 지어내지 말고 \"없음\" 이라고 적어라.\n\n\
## 지금 하던 일\n(무슨 일을 어디까지 했는지. 진행 단계.)\n\n\
## 내린 결정과 근거\n(사용자가 정한 것은 사용자의 말 그대로.)\n\n\
## 다시 하지 않을 것\n(이미 끝낸 것: 고친 파일, 커밋, 배포 등.)\n\n\
## 검증하지 못했거나 믿으면 안 되는 것\n\n\
## 사용자의 답을 기다리는 것\n\n\
## 다음 할 일\n(순서대로.)\n\n\
## 사용자에 대해 기억할 것\n(부르는 말, 선호, 이번 대화에서 생긴 약속.)";

/// 인계서에 붙이는 최근 대화의 수와 한 줄의 최대 글자 수.
const HANDOFF_DIALOGUE_LINES: u32 = 12;
const HANDOFF_LINE_CHARS: usize = 1500;
/// 인계서 쓰기에 실패하면 이만큼의 턴 동안 다시 시도하지 않는다.
const ROTATE_RETRY_AFTER_TURNS: u32 = 3;
/// 이만큼 아무 일이 없으면 프로세스를 내린다(대화는 남고, 다음 일이 오면 같은 세션으로 이어 띄운다).
/// 갈래 세션의 표시 파일: 처음 띄울 때 갈라 나갈 원래 세션 id.
pub const FORK_FROM_FILE: &str = "FORK_FROM";

const IDLE_SHUTDOWN: std::time::Duration = std::time::Duration::from_secs(15 * 60);

struct Actor {
    member: Member,
    cfg: MemberConfig,
    shared: Arc<Shared>,
    translator: AgentTranslator,
    proc: Option<AgentProcess>,
    events: Option<mpsc::UnboundedReceiver<ProcEvent>>,
    /// 설정이 바뀌어서 다음 턴 전에 프로세스를 다시 띄워야 한다.
    respawn_needed: bool,
    /// 지금 쓰는 Claude 세션. 화면에는 알리지 않는다.
    session_id: Option<String>,
    /// `--resume` 으로 띄웠고 아직 세션 시작 신호를 못 받았다.
    resume_unconfirmed: bool,
    /// 다음에 띄울 때 `session_id` 를 갈라 나가야 한다(갈래 세션의 첫 실행).
    fork_pending: bool,
    /// 작업 폴더를 옮겼으면 대화 파일이 있는 옛 폴더. 다음에 띄울 때 대화 파일을 새 폴더 쪽에 복사한다.
    carry_from: Option<PathBuf>,
    /// 진행 중인 턴.
    turn: Option<Job>,
    /// 턴이 끝나기를 기다리는 일.
    queue: VecDeque<Job>,
    /// 아직 항목이 되지 않은 답변 글자.
    streaming: String,
    pending: Vec<PermissionRequest>,
    /// 이번 턴의 마지막 답변 글. 넘겨받은 일의 결과로 돌려준다.
    last_answer: Option<String>,
    /// 이번 턴의 답 끝에 세션이 적은 새 이름·범위(roster::take_title). 턴이 잘 끝나면 이름을 바꾼다.
    title_hint: Option<(String, String)>,
    /// 이번 턴에 쓴 툴의 수.
    turn_tools: u32,
    /// 새 세션의 첫 메시지 앞에 붙일 인계서.
    handoff: Option<String>,
    /// 보이지 않는 턴에서 받은 글(인계서 초안).
    internal_text: String,
    /// 0 보다 크면 그만큼의 턴 동안 세션 교체를 시도하지 않는다.
    rotate_skip: u32,
    /// 마지막으로 명령이나 사건이 있었던 때. 오래 쉬면 프로세스를 내린다.
    last_activity: tokio::time::Instant,
    /// 하는 일의 진행(화면의 진행 막대). 일하는 중이거나 그 일의 백그라운드 작업을 기다리는 동안만 있다.
    progress: Option<crate::progress::Track>,
}

impl Actor {
    async fn run(mut self, mut cmds: mpsc::UnboundedReceiver<Cmd>) {
        loop {
            // 백그라운드 작업이 도는 동안에는 내리지 않는다(내리면 그 작업도 같이 죽는다).
            let idle = self.turn.is_none()
                && self.queue.is_empty()
                && self.pending.is_empty()
                && self.proc.is_some()
                && !matches!(self.member.status, MemberStatus::Background { .. });
            let wake = self.last_activity + IDLE_SHUTDOWN;
            tokio::select! {
                cmd = cmds.recv() => match cmd {
                    Some(cmd) => {
                        self.last_activity = tokio::time::Instant::now();
                        self.on_cmd(cmd).await
                    }
                    // 구성원이 없어졌거나 데몬이 내려가는 중. 프로세스는 떨어뜨리면 죽는다.
                    None => break,
                },
                event = next_event(&mut self.events) => {
                    self.last_activity = tokio::time::Instant::now();
                    self.on_event(event).await
                }
                _ = tokio::time::sleep_until(wake), if idle => self.shutdown_idle(),
            }
        }
        // 하던 일이 넘겨받은 것이었다면 맡긴 사람이 마냥 기다리지 않게 알려 준다.
        let unfinished: Vec<i64> = self.turn.iter().chain(self.queue.iter()).filter_map(|job| job.task).collect();
        for task_id in unfinished {
            self.report_task(task_id, "failed", "맡은 사람이 자리를 비워서 끝내지 못했어요.".into());
        }
    }

    /// 오래 쉰 프로세스를 내린다. 세션 id 는 남겨 두어 다음 일 때 같은 대화로 이어 띄운다.
    fn shutdown_idle(&mut self) {
        tracing::info!(member = %self.member.id, "오래 쉬어서 프로세스를 내려요");
        self.proc = None;
        self.events = None;
        self.set_status(MemberStatus::Offline);
        self.sync_member();
    }

    fn publish(&self, msg: ServerMsg) {
        self.shared.broadcast(msg);
    }

    fn in_internal_turn(&self) -> bool {
        self.turn.as_ref().is_some_and(|job| job.internal)
    }

    /// 구성원 정보가 바뀐 것을 공유 목록, 저장소, 화면에 반영한다.
    fn sync_member(&mut self) {
        // 진행 막대: 상태에 맞춰 시계를 돌리거나 멈춘다. 일이 끝났으면 버린다.
        let now = crate::store::now_ms();
        self.member.progress = self.progress.as_mut().and_then(|track| track.observe(&self.member.status, now));
        if self.member.progress.is_none() {
            // 어림한 일이 끝났으면 실제와 견줘 적어 둔다(어림이 얼마나 맞는지 나중에 본다).
            if let Some(track) = self.progress.take() {
                if let Some(guess) = track.first_total_secs() {
                    let actual = track.elapsed_ms(now) / 1000;
                    tracing::info!(member = %self.member.id, task = ?track.task_id(), "어림 {guess}초 → 실제 {actual}초");
                }
            }
        }
        self.member.root = crate::router::fork_root(&self.shared, &self.member.id);
        {
            let mut members = Shared::lock(&self.shared.members);
            // 방금 없어진 구성원이면 목록에 없다.
            let Some(slot) = members.iter_mut().find(|m| m.id == self.member.id) else { return };
            *slot = self.member.clone();
        }
        let state = MemberState { model: self.member.model.clone(), context: self.member.context, model_choice: None, unread: self.member.unread };
        if let Err(e) = self.shared.store.save_member_state(&self.member.id, &state) {
            tracing::error!(member = %self.member.id, "상태 저장 실패: {e:#}");
        }
        self.publish(ServerMsg::MemberUpdated { member: self.member.clone() });
    }

    fn set_status(&mut self, status: MemberStatus) {
        self.translator.force_status(status.clone());
        self.member.status = status;
    }

    fn add_item(&mut self, mut kind: ChatItemKind) {
        let mut step_changed = false;
        if let ChatItemKind::AssistantText { text } = &mut kind {
            self.streaming.clear();
            // 진행 단계 줄도 기록에 남기지 않고 진행 막대에만 쓴다.
            let (kept, note) = crate::progress::take_step(text);
            if text.contains(crate::progress::STEP_OPEN) {
                *text = kept;
            }
            if let Some(track) = &mut self.progress {
                if let Some(step) = note.step {
                    track.set_step(step);
                    step_changed = true;
                }
                if let Some(left_secs) = note.left_secs {
                    // 첫 어림은 업무에 적어 둔다(끝난 뒤 실제 일한 시간과 견준다).
                    if let Some(total) = track.set_estimate(left_secs, crate::store::now_ms()) {
                        tracing::info!(member = %self.member.id, task = ?track.task_id(), "세션이 이 일을 {total}초로 어림했어요");
                        if let Some(task) = track.task_id() {
                            if let Err(e) = self.shared.store.set_task_estimate(task, total) {
                                tracing::warn!(member = %self.member.id, "어림을 적지 못했어요: {e:#}");
                            }
                        }
                    }
                    step_changed = true;
                }
            }
            // 답 끝의 「새 이름」 줄은 기록·업무 결과에 남기지 않는다.
            let (kept, title) = roster::take_title(text);
            if title.is_some() {
                *text = kept;
                self.title_hint = title;
            }
            self.last_answer = Some(text.clone());
        }
        if matches!(kind, ChatItemKind::ToolCall { .. }) {
            self.turn_tools += 1;
            if let Some(track) = &mut self.progress {
                track.add_tool();
            }
        }
        match self.shared.store.insert_item(&self.member.id, kind) {
            Ok(item) => self.publish(ServerMsg::ItemAdded { item }),
            Err(e) => tracing::error!(member = %self.member.id, "항목 저장 실패: {e:#}"),
        }
        if step_changed {
            self.sync_member();
        }
    }

    fn clear_fork_marker(&mut self) {
        self.fork_pending = false;
        let _ = std::fs::remove_file(roster::member_dir(&self.shared.data_dir, &self.member.id).join(FORK_FROM_FILE));
    }

    fn notice(&mut self, level: NoticeLevel, text: impl Into<String>) {
        self.add_item(ChatItemKind::Notice { level, text: text.into() });
    }

    fn clear_pending(&mut self) {
        for request in std::mem::take(&mut self.pending) {
            self.publish(ServerMsg::PermissionResolved {
                member_id: self.member.id.clone(),
                request_id: request.request_id,
            });
        }
    }

    /// 일을 줄 세우거나 바로 시작한다.
    async fn enqueue(&mut self, job: Job) {
        if self.turn.is_some() {
            self.queue.push_back(job);
            // 인계서를 쓰는 중이었다면 겉으로는 한가해 보인다. 기다리게 된 것을 알 수 있게 한다.
            if self.in_internal_turn() && self.member.status == MemberStatus::Idle {
                self.set_status(MemberStatus::Thinking);
                self.sync_member();
            }
        } else {
            self.start_turn(job).await;
        }
    }

    async fn on_cmd(&mut self, cmd: Cmd) {
        match cmd {
            Cmd::Note { text } => self.notice(NoticeLevel::Info, text),
            Cmd::Recap => {
                // 넘겨받은 묶음이 이미 다른 일에 붙어 나갔으면 정리할 것이 없다.
                if crate::fold::folded_preface(&self.shared.data_dir, &self.member.id).is_some() {
                    self.notice(NoticeLevel::Info, "복제한 세션이 모두 합쳐져서 한 일을 정리해요.".to_owned());
                    self.enqueue(Job { prompt: crate::fold::RECAP_REQUEST.into(), task: None, internal: false, follow: None, shown: Vec::new() }).await;
                }
            }
            Cmd::Send { text, new_task } => {
                // 받은 파일 경로가 든 말이면 그 파일을 이 세션에 붙였다고 적어 둔다(파일 화면이 보인다).
                crate::inbox::note_origins(&self.shared.data_dir, &text, &self.member.id.to_string(), &self.member.name);
                let mut shown = Vec::new();
                if new_task {
                    shown.push(ChatItemKind::Notice { level: NoticeLevel::Info, text: "── 새 업무 ──".into() });
                }
                shown.push(ChatItemKind::UserText { text: text.clone() });
                // 말을 걸었으면 그 대화는 본 것이다(옛 판 화면은 봤다는 신호를 따로 보내지 않는다).
                self.member.unread = false;
                if self.turn.is_some() {
                    // 일하는 중: 대화에는 그 일을 시작할 때 넣고, 그때까지는 줄 선 말로 보인다.
                    self.member.queued.push(text.clone());
                    self.sync_member();
                } else {
                    for item in std::mem::take(&mut shown) {
                        self.add_item(item);
                    }
                }
                // 직접 시킨 일도 업무로 남긴다. 업무 화면에서 미션과 리포트로 본다.
                let task = match self.shared.store.create_task(None, &self.member.id, &text, "user", None) {
                    Ok(task_id) => {
                        // 업무 화면의 흐름: 「업무 #N … 이어서」로 시켰으면 그 업무에, 아니면 새 업무가 아닌 한
                        // 이 식구에게 바로 전에 시킨 업무에 잇는다.
                        let store = &self.shared.store;
                        let linked = store.link_follow(task_id, &text).map(|t| t.is_some());
                        let result = match linked {
                            Ok(true) => Ok(()),
                            Ok(false) if new_task => Ok(()),
                            Ok(false) => store
                                .previous_user_task(&self.member.id, task_id)
                                .and_then(|prev| prev.map_or(Ok(()), |prev| store.set_follows(task_id, Some(prev)))),
                            Err(e) => Err(e),
                        };
                        if let Err(e) = result {
                            tracing::warn!(member = %self.member.id, "이어진 업무 기록 실패: {e:#}");
                        }
                        self.shared.task_changed(task_id);
                        Some(task_id)
                    }
                    Err(e) => {
                        tracing::error!(member = %self.member.id, "업무 기록 실패: {e:#}");
                        None
                    }
                };
                self.enqueue(Job { prompt: text, task, internal: false, follow: None, shown }).await;
            }
            Cmd::RefreshPrompt => self.respawn_needed = true,
            Cmd::Seen => {
                if self.member.unread {
                    self.member.unread = false;
                    self.sync_member();
                }
            }
            Cmd::Interrupt => {
                if self.turn.is_none() {
                    return;
                }
                // 프로세스 없이 턴만 남았으면 끝났다는 사건이 오지 않는다. 여기서 바로 닫아 화면에서 풀 수 있게 한다.
                if self.proc.is_none() {
                    if self.close_orphan_turn("하던 일을 멈췄어요.") {
                        self.after_turn().await;
                    }
                    return;
                }
                if self.in_internal_turn() {
                    return;
                }
                if let Some(proc) = &mut self.proc {
                    self.translator.mark_interrupt_requested();
                    if let Err(e) = proc.send_interrupt().await {
                        tracing::warn!(member = %self.member.id, "중단 요청 실패: {e:#}");
                    }
                }
            }
            Cmd::CancelQueued { text } => {
                // 이미 시작한 말이면 줄에 없다. 그때는 그대로 둔다.
                let Some(job) = take_queued(&mut self.queue, &text) else { return };
                if let Some(at) = self.member.queued.iter().rposition(|q| *q == text) {
                    self.member.queued.remove(at);
                }
                // 시작도 안 한 일이라 업무 기록도 거둔다(끝난 것으로 닫은 뒤 지운 것으로 표시).
                if let Some(task_id) = job.task {
                    let store = &self.shared.store;
                    match store.finish_task(task_id, "failed", "시작하기 전에 취소했어요.").and_then(|_| store.delete_task(task_id)) {
                        Ok(ids) => self.publish(ServerMsg::TasksRemoved { ids }),
                        Err(e) => tracing::warn!(member = %self.member.id, task_id, "취소한 업무 기록 실패: {e:#}"),
                    }
                }
                // 인계서를 쓰는 중에 기다리던 말이 다 없어졌으면 다시 한가해 보이게 한다.
                if self.in_internal_turn() && self.queue.is_empty() && self.member.status == MemberStatus::Thinking {
                    self.set_status(resting_status(self.translator.background_tasks()));
                }
                self.sync_member();
            }
            Cmd::Resolve { request_id, decision } => self.resolve(request_id, decision).await,
            Cmd::SetModel(model) => {
                if self.cfg.model == model {
                    return;
                }
                let change = model_change_notice(self.cfg.engine, self.cfg.model.as_deref(), self.cfg.engine, model.as_deref());
                self.cfg.model = model.clone();
                if let Err(e) = roster::save(&self.shared.data_dir, &self.cfg) {
                    tracing::error!(member = %self.member.id, "설정 저장 실패: {e:#}");
                }
                // 대화는 --resume 으로 이어진다.
                self.respawn_needed = true;
                self.member.model_choice = model;
                if let Some(text) = change { self.notice(NoticeLevel::Info, text); }
                self.sync_member();
            }
            Cmd::Reconfigure { cfg, respawn } => {
                let change = model_change_notice(self.cfg.engine, self.cfg.model.as_deref(), cfg.engine, cfg.model.as_deref());
                self.member.name = cfg.name.clone();
                self.member.role = cfg.role.clone();
                self.member.cwd = cfg.cwd.display().to_string();
                self.member.model_choice = cfg.model.clone();
                self.member.engine = cfg.engine;
                self.member.approval = cfg.approval;
                self.member.also_read = cfg.also_read.clone();
                self.member.look = cfg.look.clone();
                self.member.bubbles = cfg.bubbles.clone();
                let engine_changed = cfg.engine != self.cfg.engine;
                // 작업 폴더를 옮기면 Claude Code 는 새 폴더 쪽에서 대화 파일을 찾는다.
                // 대화 파일이 있는 옛 폴더를 기억해 두고, 다음에 띄울 때(턴이 끝나 파일이 다 쓰인 뒤) 옮긴다.
                if !crate::drawer::same_dir(&self.cfg.cwd, &cfg.cwd) && self.carry_from.is_none() {
                    self.carry_from = Some(self.cfg.cwd.clone());
                }
                self.cfg = cfg;
                self.respawn_needed |= respawn;
                if engine_changed {
                    self.switch_engine().await;
                }
                if let Some(text) = change { self.notice(NoticeLevel::Info, text); }
                // 일하는 중에 엔진을 바꿨으면 하던 턴은 옛 프로세스와 함께 사라졌다. 사용자가 멈춘 것처럼 닫는다.
                let stopped = engine_changed && self.close_orphan_turn("엔진을 바꾸면서 하던 일이 멈췄어요.");
                self.sync_member();
                if stopped {
                    self.after_turn().await;
                }
            }
            Cmd::Assigned { task_id, from, from_name, text } => {
                self.add_item(ChatItemKind::Handoff {
                    task_id,
                    from,
                    to: self.member.id.clone(),
                    text: text.clone(),
                    result: false,
                });
                let prompt = format!(
                    "【{from_name}이(가) 맡긴 일 · 업무 #{task_id}】\n{text}\n\n\
                     끝나면 결과를 마지막 답 하나로 정리해라(한 일, 확인한 방법과 결과, 확인하지 못한 것, 남은 일). \
                     그 답이 {from_name}에게 그대로 전달된다."
                );
                self.enqueue(Job { prompt, task: Some(task_id), internal: false, follow: None, shown: Vec::new() }).await;
            }
            Cmd::NoteHandoff { task_id, to, text } => {
                self.add_item(ChatItemKind::Handoff {
                    task_id,
                    from: Some(self.member.id.clone()),
                    to,
                    text,
                    result: false,
                });
            }
            Cmd::TaskResult { task_id, worker, worker_name, text } => {
                self.add_item(ChatItemKind::Handoff {
                    task_id,
                    from: Some(worker),
                    to: self.member.id.clone(),
                    text: text.clone(),
                    result: true,
                });
                let prompt = format!(
                    "【{worker_name}의 결과 · 업무 #{task_id}】\n{text}\n\n\
                     이 결과를 확인해라. 돌려 본 결과나 수치 같은 증거가 없으면 그대로 믿지 말고 다시 시키거나 검증을 맡겨라. \
                     계획한 다음 단계가 남았으면 사용자에게 보고하지 말고 다음 단계를 맡긴 뒤 한 줄만 남겨라. \
                     다 됐거나, 사용자만 정할 수 있는 결정이 생겼거나, 계획이 틀어졌을 때만 사용자에게 보고할 내용을 정리해라."
                );
                // 이 결과가 사용자가 시킨 내 업무에서 넘긴 일의 것이면, 이어지는 답이 그 업무의 리포트가 된다.
                let store = &self.shared.store;
                let follow = store
                    .task_info(task_id)
                    .ok()
                    .flatten()
                    .and_then(|child| child.parent)
                    .and_then(|parent| store.task_info(parent).ok().flatten())
                    .filter(|parent| parent.to == self.member.id && parent.origin == "user" && parent.status == "open")
                    .map(|parent| parent.id);
                self.enqueue(Job { prompt, task: None, internal: false, follow, shown: Vec::new() }).await;
            }
            Cmd::History { conn_id, limit } => {
                let items = self.shared.store.recent_items(&self.member.id, limit).unwrap_or_else(|e| {
                    tracing::error!(member = %self.member.id, "기록 조회 실패: {e:#}");
                    Vec::new()
                });
                self.shared.send_to(
                    conn_id,
                    ServerMsg::History {
                        member_id: self.member.id.clone(),
                        items,
                        streaming_text: self.streaming.clone(),
                        pending_permissions: self.pending.clone(),
                    },
                );
            }
        }
    }

    async fn resolve(&mut self, request_id: String, decision: PermissionDecision) {
        // 다른 화면이 먼저 답했거나 턴이 이미 끝났으면 없다.
        let Some(position) = self.pending.iter().position(|r| r.request_id == request_id) else { return };
        let Some(proc) = &mut self.proc else { return };
        let request = &self.pending[position];
        if let Err(e) = proc.send_permission(&request_id, &decision, &request.input).await {
            // 쓰기에 실패했다면 프로세스가 죽은 것이고, 곧 종료 사건이 와서 정리된다.
            tracing::warn!(member = %self.member.id, "승인 응답 실패: {e:#}");
            return;
        }
        let request = self.pending.remove(position);
        self.publish(ServerMsg::PermissionResolved { member_id: self.member.id.clone(), request_id });
        self.set_status(match decision {
            PermissionDecision::Allow => MemberStatus::UsingTool { tool: request.tool_name },
            PermissionDecision::Deny { .. } => MemberStatus::Thinking,
        });
        self.sync_member();
    }

    fn spawn_spec(&self) -> SpawnSpec {
        // 성격 글에 명단, 일 넘기는 법, 매뉴얼 목록을 붙인 글을 그때그때 새로 만든다.
        let prompt_file = roster::compose_prompt(
            &self.shared.data_dir,
            &self.cfg,
            &self.shared.members(),
            &manuals::list(&self.shared.data_dir),
            self.shared.nh.as_deref(),
            Some(&self.shared.reports_dir),
        )
        .map_err(|e| tracing::error!(member = %self.member.id, "넘길 글을 만들지 못했어요: {e:#}"))
        .ok();
        SpawnSpec {
            claude: self.shared.claude.clone(),
            cwd: self.cfg.cwd.clone(),
            model: self.cfg.model.clone(),
            resume: self.session_id.clone(),
            fork: self.fork_pending,
            persona_file: prompt_file,
            inherit_mcp: self.cfg.inherit_mcp,
            chrome: self.cfg.chrome,
            git_bash: self.shared.git_bash.clone(),
            env: [
                ("NH_MEMBER_ID".into(), self.member.id.clone()),
                ("NH_DAEMON_URL".into(), format!("ws://127.0.0.1:{}", self.shared.port)),
            ]
            .into_iter()
            // 등록한 Claude 계정을 쓰는 중이면 그 계정의 토큰을 넘긴다(Codex 세션에는 넘기지 않는다).
            .chain(if self.cfg.engine == nh_proto::Engine::Claude { crate::accounts::env(&self.shared.data_dir) } else { Vec::new() })
            .collect(),
            // 기억은 데이터 폴더 아래에 모은다. 옛 자리에 있으면 이때 옮겨 온다.
            memory_dir: crate::memory::claude_home()
                .and_then(|home| crate::memory::gather(&home, &self.cfg.cwd.display().to_string())),
        }
    }

    /// 일을 보내 턴을 시작한다. 프로세스가 없으면 띄운다.
    async fn start_turn(&mut self, mut job: Job) {
        self.show_queued(&mut job);
        // 백그라운드 작업이 돌면 다시 띄우기를 미룬다(바뀐 설정은 작업이 끝난 뒤의 턴부터 든다).
        if respawn_now(self.respawn_needed, self.translator.background_tasks()) {
            self.respawn_needed = false;
            // 떨어뜨리면 읽기 작업이 프로세스를 죽인다. 종료 사건은 받는 쪽이 없어 버려진다.
            self.proc = None;
            self.events = None;
        }
        let mut new_session = false;
        if self.proc.is_none() {
            if let Some(from) = self.carry_from.take()
                && let (Some(session), Some(home)) = (self.session_id.as_deref(), crate::memory::claude_home())
                && let Err(e) = carry_session(&home, &from, &self.cfg.cwd, session)
            {
                tracing::warn!(member = %self.member.id, "작업 폴더를 옮기며 대화 파일을 옮겨 두지 못했어요: {e:#}");
            }
            let spec = self.spawn_spec();
            match AgentProcess::spawn(self.cfg.engine, &spec) {
                Ok((proc, events)) => {
                    self.proc = Some(proc);
                    self.events = Some(events);
                    self.resume_unconfirmed = spec.resume.is_some();
                    new_session = spec.resume.is_none();
                    self.translator.process_started();
                    if !job.internal {
                        self.set_status(MemberStatus::Starting);
                    }
                }
                Err(e) => return self.fail(Some(job), format!("{e:#}")),
            }
        } else if !job.internal {
            self.set_status(MemberStatus::Thinking);
        }

        // 새 세션의 첫 메시지에는 이전 세션의 인계서를 앞에 붙인다. 채팅 기록에는 남기지 않는다.
        let with_handoff = (new_session && !job.internal).then(|| self.handoff.as_ref()).flatten();
        // 합쳐진 갈래가 한 일이 있으면 그것도 앞에 붙인다(fold.rs). 보낸 뒤 지운다.
        let folded = (!job.internal).then(|| crate::fold::folded_preface(&self.shared.data_dir, &self.member.id)).flatten();
        // 같은 주제의 다른 세션(원래 세션·갈래)이 지금 하는 일을 앞에 붙인다. 겹쳐서 같은 일을 두 번 하지 않게.
        let kin = (!job.internal).then(|| crate::router::kin_preface(&self.shared, &self.member.id, crate::store::now_ms())).flatten();
        let mut prompt = job.prompt.clone();
        if let Some(kin) = &kin {
            prompt = format!("{kin}\n\n---\n\n{prompt}");
        }
        if let Some(folded) = &folded {
            prompt = format!("{folded}\n\n---\n\n{prompt}");
        }
        if let Some(handoff) = with_handoff {
            prompt = format!("{handoff}\n\n---\n\n{prompt}");
        }
        let sent = match &mut self.proc {
            Some(proc) => proc.send_user(&prompt).await,
            None => unreachable!("바로 위에서 프로세스를 확보했다"),
        };
        if let Err(e) = sent {
            self.proc = None;
            self.events = None;
            return self.fail(Some(job), format!("{e:#}"));
        }
        if with_handoff.is_some() {
            self.handoff = None;
        }
        if folded.is_some() {
            crate::fold::clear_folded(&self.shared.data_dir, &self.member.id);
        }
        self.last_answer = None;
        self.title_hint = None;
        self.turn_tools = 0;
        self.note_current_task(job.task.or(job.follow));
        if !job.internal {
            self.track_progress(job.task.or(job.follow));
        }
        let internal = job.internal;
        self.turn = Some(job);
        if !internal {
            self.sync_member();
        }
    }

    /// 진행 막대를 이 일에 맞춘다. 같은 업무를 이어 가는 턴이면 하던 것을 그대로 쓴다.
    fn track_progress(&mut self, task: Option<i64>) {
        if self.progress.as_ref().is_some_and(|track| task.is_some() && track.task_id() == task) {
            return;
        }
        let store = &self.shared.store;
        let info = task.and_then(|id| store.task_info(id).ok().flatten());
        let (work_ms, tools) = info.map_or((0, 0), |t| (t.work_ms, t.tools));
        let history = store.eta_history(&self.member.id, 80, 160).unwrap_or_else(|e| {
            tracing::warn!(member = %self.member.id, "지난 업무 기록을 읽지 못했어요: {e:#}");
            Vec::new()
        });
        self.progress = Some(crate::progress::Track::new(task, work_ms, tools, history));
    }

    /// 내가 지금 하는 업무를 적어 둔다. 내가 일을 넘기면 그 업무 아래에 달린다.
    fn note_current_task(&self, task: Option<i64>) {
        let mut current = Shared::lock(&self.shared.current_tasks);
        match task {
            Some(task_id) => current.insert(self.member.id.clone(), task_id),
            None => current.remove(&self.member.id),
        };
    }

    /// 사용자가 시킨 업무의 턴이 끝났다. 넘긴 일이 아직 돌고 있으면 닫지 않고 중간 보고만 남긴다.
    fn settle_task(&self, task_id: i64, status: &str, text: String, defer_while_children: bool) {
        let store = &self.shared.store;
        if self.turn_tools > 0
            && let Err(e) = store.add_task_tools(task_id, self.turn_tools)
        {
            tracing::error!(task_id, "툴 수 기록 실패: {e:#}");
        }
        let waiting = defer_while_children && status == "done" && store.open_children(task_id).unwrap_or(0) > 0;
        if waiting {
            if let Err(e) = store.set_task_result(task_id, &text) {
                tracing::error!(task_id, "중간 보고 기록 실패: {e:#}");
            }
            self.shared.task_changed(task_id);
        } else {
            self.report_task(task_id, status, text);
        }
    }

    /// 줄 서 있던 일의 말을 이제 대화에 넣고, 줄 선 말 목록에서 뺀다.
    fn show_queued(&mut self, job: &mut Job) {
        if job.shown.is_empty() {
            return;
        }
        for item in std::mem::take(&mut job.shown) {
            if let ChatItemKind::UserText { text } = &item
                && let Some(at) = self.member.queued.iter().position(|q| q == text)
            {
                self.member.queued.remove(at);
            }
            self.add_item(item);
        }
        self.sync_member();
    }

    /// 프로세스 없이 남은 턴을 사용자가 멈춘 것처럼 닫는다(일하는 중에 엔진을 바꿔 프로세스를 내렸을 때).
    /// 프로세스가 없으면 턴이 끝났다는 사건이 오지 않으므로 여기서 직접 정리한다. 줄 선 일은 그대로 둔다
    /// (부른 쪽이 `after_turn` 으로 이어 간다). 닫은 턴이 있으면 참.
    fn close_orphan_turn(&mut self, note: &str) -> bool {
        if self.proc.is_some() {
            return false;
        }
        let Some(job) = self.turn.take() else { return false };
        self.streaming.clear();
        self.clear_pending();
        self.note_current_task(None);
        if job.internal {
            // 인계서를 쓰던 턴은 사용자에게 보이지 않던 일이다. 조용히 버린다.
            self.internal_text.clear();
        } else {
            if let Some(task_id) = job.task.or(job.follow) {
                self.settle_task(task_id, "failed", "중단됐어요.".to_owned(), false);
            }
            self.notice(NoticeLevel::Info, note);
        }
        self.set_status(MemberStatus::Idle);
        self.sync_member();
        if !job.internal {
            self.publish(ServerMsg::TurnFinished {
                member_id: self.member.id.clone(),
                outcome: TurnOutcome::Interrupted,
                cost_usd: None,
                duration_ms: None,
            });
        }
        true
    }

    /// 턴을 시작하지 못했거나 도중에 프로세스를 잃었을 때. `job` 은 그때 하던 일이다.
    fn fail(&mut self, job: Option<Job>, message: String) {
        self.streaming.clear();
        self.clear_pending();
        self.note_current_task(None);
        let mut dropped: Vec<Job> = self.queue.drain(..).collect();
        // 줄 서 있던 말은 버려지더라도 대화에는 남긴다(무엇을 보냈는지 잃지 않게).
        for waiting in &mut dropped {
            self.show_queued(waiting);
        }
        let waiting = dropped.iter().filter(|j| !j.internal).count();
        let internal = job.as_ref().is_some_and(|j| j.internal);

        // 넘겨받은 일이었다면 맡긴 사람에게 실패를 알린다.
        for task_id in job.iter().chain(dropped.iter()).filter_map(|j| j.task.or(j.follow)) {
            self.report_task(task_id, "failed", format!("실패: {message}"));
        }
        if internal {
            // 인계서를 쓰다 죽었다. 사용자에게는 보이지 않던 일이므로 조용히 넘어가고, 한동안 다시 시도하지 않는다.
            tracing::warn!(member = %self.member.id, "인계서를 쓰는 중에 프로세스를 잃었어요: {message}");
            self.rotate_skip = ROTATE_RETRY_AFTER_TURNS;
            self.internal_text.clear();
            if waiting == 0 {
                self.set_status(MemberStatus::Offline);
                self.sync_member();
                return;
            }
        }
        let mut text = message.clone();
        if waiting > 0 {
            text.push_str(&format!("\n기다리던 메시지 {waiting}개는 보내지 않았어요. 다시 보내 주세요."));
        }
        self.notice(NoticeLevel::Error, text);
        self.member.unread = true;
        self.set_status(MemberStatus::Failed { message: message.clone() });
        self.sync_member();
        self.publish(ServerMsg::TurnFinished {
            member_id: self.member.id.clone(),
            outcome: TurnOutcome::Error { message },
            cost_usd: None,
            duration_ms: None,
        });
    }

    /// 넘겨받은 일을 끝내고 결과를 맡긴 사람에게 돌려준다.
    fn report_task(&self, task_id: i64, status: &str, text: String) {
        let finished = self.shared.store.finish_task(task_id, status, &text);
        self.shared.task_changed(task_id);
        let from = match finished {
            // 이미 끝난 일이거나 사용자가 맡긴 일이면 돌려줄 곳이 없다(사용자는 화면에서 본다).
            Ok(None) | Ok(Some(None)) => return,
            Ok(Some(Some(from))) => from,
            Err(e) => return tracing::error!(member = %self.member.id, task_id, "업무 종료 기록 실패: {e:#}"),
        };
        match self.shared.route(&from) {
            Some(route) => {
                let _ = route.send(Cmd::TaskResult {
                    task_id,
                    worker: self.member.id.clone(),
                    worker_name: self.member.name.clone(),
                    text,
                });
            }
            None => tracing::warn!(member = %self.member.id, task_id, "맡긴 사람 `{from}` 이 없어 결과를 돌려주지 못했어요"),
        }
    }

    async fn on_event(&mut self, event: Option<ProcEvent>) {
        match event {
            Some(ProcEvent::Message(raw)) => self.on_message(raw).await,
            Some(ProcEvent::Exited { code, stderr_tail }) => self.on_exit(code, stderr_tail).await,
            // 종료 사건 없이 통로가 닫혔다. 읽기 작업이 패닉한 경우뿐이다.
            None => self.on_exit(None, "출력 읽기 작업이 비정상 종료됐어요".into()).await,
        }
    }

    async fn on_message(&mut self, raw: serde_json::Value) {
        // 이어받을 대화가 없으면 CLI 는 세션을 알리지 않고 실패한 결과 하나만 내고 끝난다.
        // 여기서 턴을 닫으면 다음 턴도 같은 세션을 찾다 또 실패하므로, 턴을 그대로 두어
        // 곧 오는 종료 사건(`on_exit`)이 새 세션으로 같은 일을 다시 보내게 한다.
        if self.resume_unconfirmed && is_failed_result(&raw) {
            tracing::warn!(member = %self.member.id, "이어받을 세션을 열지 못했어요. 프로세스가 끝나면 새 세션으로 다시 보내요");
            return;
        }
        if self.in_internal_turn() {
            return self.on_internal_message(raw).await;
        }
        let mut member_changed = false;
        // 턴이 끝났는지. 백그라운드 작업이 끝나 세션이 스스로 이어 간 턴(맡긴 일 없이 끝난다)도 센다:
        // 작업이 도는 동안 미뤄 둔 세션 교체를 그 턴이 끝날 때 다시 본다.
        let mut turn_ended = false;
        // 자동 승인한 툴. 뒤따라오는 "승인 대기" 상태를 "툴 실행 중" 으로 바꿔 읽는다.
        let mut auto_allowed: Option<String> = None;
        for effect in self.translator.handle(&raw) {
            match effect {
                Effect::Session { session_id, model } => {
                    self.note_session(session_id);
                    if model.is_some() && self.member.model != model {
                        self.member.model = model;
                        member_changed = true;
                    }
                }
                Effect::Status(MemberStatus::WaitingPermission) if auto_allowed.is_some() => {
                    if let Some(tool) = auto_allowed.take() {
                        self.set_status(MemberStatus::UsingTool { tool });
                        member_changed = true;
                    }
                }
                Effect::Status(status) => {
                    self.member.status = status;
                    member_changed = true;
                }
                Effect::TextDelta(text) => {
                    self.streaming.push_str(&text);
                    self.publish(ServerMsg::TextDelta { member_id: self.member.id.clone(), text });
                }
                Effect::AddItem(kind) => self.add_item(kind),
                Effect::ToolResult { tool_use_id, result } => {
                    match self.shared.store.set_tool_result(&self.member.id, &tool_use_id, result) {
                        Ok(Some(item)) => self.publish(ServerMsg::ItemUpdated { item }),
                        Ok(None) => {}
                        Err(e) => tracing::error!(member = %self.member.id, "툴 결과 저장 실패: {e:#}"),
                    }
                }
                Effect::Permission { request_id, tool_name, input, .. } if self.cfg.approval == Approval::Auto => {
                    // 화면에 묻지 않고 바로 허용한다. 실행 내역은 툴 호출 항목으로 남는다.
                    if let Some(proc) = &mut self.proc
                        && let Err(e) =
                            proc.send_permission(&request_id, &PermissionDecision::Allow, &input).await
                    {
                        // 쓰기에 실패했다면 프로세스가 죽은 것이고, 곧 종료 사건이 와서 정리된다.
                        tracing::warn!(member = %self.member.id, "자동 승인 응답 실패: {e:#}");
                    }
                    auto_allowed = Some(tool_name);
                }
                Effect::Permission { request_id, tool_name, summary, input, tool_use_id } => {
                    let request = PermissionRequest {
                        request_id,
                        member_id: self.member.id.clone(),
                        tool_name,
                        summary,
                        input,
                        tool_use_id,
                    };
                    self.pending.push(request.clone());
                    self.publish(ServerMsg::PermissionRequested { request });
                }
                Effect::Context(context) => {
                    self.member.context = Some(context);
                    member_changed = true;
                }
                Effect::RateLimit(info) => self.note_rate_limit(info),
                Effect::CodexRateLimit(info) => {
                    let info = self.shared.note_codex_limit(info);
                    self.publish(ServerMsg::CodexRateLimit { info });
                }
                Effect::TurnFinished { outcome, cost_usd, duration_ms, tokens_in, tokens_out } => {
                    let job = self.turn.take();
                    self.streaming.clear();
                    self.clear_pending();
                    // 일이 끝났다: 사용자가 볼 때까지 안 읽음으로 둔다. 사용자가 직접 멈춘 일은 알릴 것이 없다.
                    if outcome != TurnOutcome::Interrupted && !self.member.unread {
                        self.member.unread = true;
                        member_changed = true;
                    }
                    // 오류·한도로 끝난 턴은 「다 했다」 가 아니다. 대기 대신 멈춤으로 두어 화면이 빨갛게 알리게 한다.
                    if let Some(status) = status_after_turn(&outcome, &self.member.status) {
                        self.set_status(status);
                        member_changed = true;
                    }
                    // 턴 종료 알림을 받은 화면이 마지막 상태(대기, 컨텍스트)를 이미 알고 있어야 한다.
                    if std::mem::take(&mut member_changed) {
                        self.sync_member();
                    }
                    self.note_current_task(None);
                    if let Some((name, role)) = self.title_hint.take().filter(|_| outcome == TurnOutcome::Success) {
                        if let Err(e) = crate::router::rename_session(&self.shared, &self.member.id, &name, &role) {
                            tracing::warn!(member = %self.member.id, "세션 이름 바꾸기 실패: {e:#}");
                        }
                    }
                    // 맡은 일이면 그 일을, 넘긴 일의 결과를 이어 가는 턴이면 원래 업무를 정리한다.
                    let own = job.as_ref().and_then(|j| j.task);
                    // 든 양은 업무를 닫기 전에 더한다(닫으며 보내는 업무 소식에 담기게).
                    self.record_turn(own.or(job.as_ref().and_then(|j| j.follow)), cost_usd, duration_ms, tokens_in, tokens_out);
                    if let Some(task_id) = own.or(job.as_ref().and_then(|j| j.follow)) {
                        let (status, text) = match &outcome {
                            TurnOutcome::Success => {
                                ("done", self.last_answer.clone().unwrap_or_else(|| "(답 없이 끝났어요)".into()))
                            }
                            TurnOutcome::Interrupted => ("failed", "중단됐어요.".to_owned()),
                            TurnOutcome::Error { message } => ("failed", format!("실패: {message}")),
                        };
                        // 넘겨받은 일은 턴이 끝나면 바로 결과를 돌려준다. 사용자가 시킨 일만 넘긴 일을 기다린다.
                        let defer = own.is_none()
                            || self.shared.store.task_info(task_id).ok().flatten().is_some_and(|t| t.origin == "user");
                        self.settle_task(task_id, status, text, defer);
                    }
                    self.publish(ServerMsg::TurnFinished {
                        member_id: self.member.id.clone(),
                        outcome,
                        cost_usd,
                        duration_ms,
                    });
                    turn_ended = true;
                }
            }
        }
        if member_changed {
            self.sync_member();
        }
        if turn_ended {
            self.rotate_skip = self.rotate_skip.saturating_sub(1);
            self.sweep_memory_trash();
            self.after_turn().await;
        }
    }

    /// 턴 동안 세션이 메모리 폴더 옆 `memory-trash/` 로 치운 기억을 노트 화면의 휴지통(데이터 폴더)으로 옮긴다.
    fn sweep_memory_trash(&self) {
        if self.cfg.engine != nh_proto::Engine::Claude {
            return;
        }
        let Some(home) = crate::memory::claude_home() else { return };
        match crate::memory::sweep_trash(&home, &self.shared.data_dir, &self.cfg.cwd.display().to_string()) {
            Ok(0) => {}
            Ok(n) => tracing::info!(member = %self.member.id, "세션이 치운 기억 {n}개를 휴지통으로 옮겼어요"),
            Err(e) => tracing::warn!(member = %self.member.id, "세션이 치운 기억을 옮기지 못했어요: {e:#}"),
        }
    }

    /// 턴이 끝난 뒤: 기다리는 일이 있으면 시작하고, 없으면 세션을 갈아 끼울 때인지 본다.
    async fn after_turn(&mut self) {
        if let Some(next) = self.queue.pop_front() {
            return self.start_turn(next).await;
        }
        let live = self.session_id.is_some() && self.proc.is_some();
        if should_rotate(self.shared.rotate_tokens, self.member.context, self.rotate_skip, live, self.translator.background_tasks()) {
            tracing::info!(member = %self.member.id, context = ?self.member.context, "세션을 갈아 끼우려고 인계서를 받아요");
            self.internal_text.clear();
            self.start_turn(Job { prompt: HANDOFF_REQUEST.into(), task: None, internal: true, follow: None, shown: Vec::new() }).await;
        }
    }

    fn note_session(&mut self, session_id: String) {
        self.resume_unconfirmed = false;
        if self.fork_pending {
            // 갈라 나간 새 id 를 받았다. 이제부터는 이 세션을 이어 쓴다.
            self.clear_fork_marker();
        }
        if self.session_id.as_deref() != Some(session_id.as_str()) {
            if let Err(e) = self.shared.store.start_session(&self.member.id, &session_id, "새 세션으로 교체") {
                tracing::error!(member = %self.member.id, "세션 기록 실패: {e:#}");
            }
            self.session_id = Some(session_id);
        }
    }

    /// 턴 하나에 든 비용·토큰·시간을 남긴다.
    fn record_turn(&self, task: Option<i64>, cost_usd: Option<f64>, duration_ms: Option<u64>, tokens_in: u64, tokens_out: u64) {
        let cost = cost_usd.unwrap_or(0.0);
        let work = duration_ms.unwrap_or(0);
        if cost == 0.0 && work == 0 && tokens_in == 0 && tokens_out == 0 {
            return;
        }
        if let Err(e) = self.shared.store.record_turn(&self.member.id, task, cost, tokens_in, tokens_out, work) {
            tracing::error!(member = %self.member.id, "사용량 기록 실패: {e:#}");
        }
    }

    fn note_rate_limit(&self, info: RateLimitInfo) {
        let info = self.shared.note_claude_limit(info);
        self.publish(ServerMsg::RateLimit { info });
    }

    /// 인계서를 쓰는 보이지 않는 턴의 메시지. 채팅에 남기지 않고 화면에도 알리지 않는다.
    async fn on_internal_message(&mut self, raw: serde_json::Value) {
        let mut outcome = None;
        for effect in self.translator.handle(&raw) {
            match effect {
                Effect::Session { session_id, .. } => self.note_session(session_id),
                Effect::AddItem(ChatItemKind::AssistantText { text }) => {
                    if !self.internal_text.is_empty() {
                        self.internal_text.push_str("\n\n");
                    }
                    self.internal_text.push_str(&text);
                }
                Effect::Permission { request_id, input, .. } => {
                    // 인계서는 글로만 쓰게 했다. 도구를 쓰려 하면 거절한다.
                    let deny = PermissionDecision::Deny { message: "인계서는 도구 없이 글로만 써라.".into() };
                    if let Some(proc) = &mut self.proc {
                        let _ = proc.send_permission(&request_id, &deny, &input).await;
                    }
                }
                Effect::RateLimit(info) => self.note_rate_limit(info),
                Effect::CodexRateLimit(info) => {
                    let info = self.shared.note_codex_limit(info);
                    self.publish(ServerMsg::CodexRateLimit { info });
                }
                Effect::TurnFinished { outcome: result, cost_usd, duration_ms, tokens_in, tokens_out } => {
                    // 인계서를 쓰는 턴도 사용량에는 넣는다(업무에는 붙이지 않는다).
                    self.record_turn(None, cost_usd, duration_ms, tokens_in, tokens_out);
                    outcome = Some(result);
                }
                // 상태, 글자 조각, 툴 호출, 컨텍스트 사용량은 겉으로 드러내지 않는다.
                _ => {}
            }
        }
        let Some(outcome) = outcome else { return };
        self.turn = None;
        self.streaming.clear();
        let draft = std::mem::take(&mut self.internal_text);
        if outcome == TurnOutcome::Success && !draft.trim().is_empty() {
            self.rotate(draft).await;
        } else {
            tracing::warn!(member = %self.member.id, ?outcome, "인계서를 받지 못해 세션을 그대로 둬요");
            self.rotate_skip = ROTATE_RETRY_AFTER_TURNS;
        }
        // 인계서를 쓰는 동안 기다리게 된 일이 없으면 다시 한가한 모습으로.
        if self.queue.is_empty() {
            self.set_status(resting_status(self.translator.background_tasks()));
            self.sync_member();
        }
        if let Some(next) = self.queue.pop_front() {
            self.start_turn(next).await;
        }
    }

    /// 옛 세션을 닫고, 인계서를 남겨 다음 메시지 때 새 세션이 그것을 읽고 시작하게 한다.
    async fn rotate(&mut self, draft: String) {
        let handoff = self.build_handoff(Some(&draft)).await;
        let folder = roster::member_dir(&self.shared.data_dir, &self.member.id).join("handoffs");
        let file = folder.join(format!("{}.md", crate::store::now_ms()));
        if let Err(e) = std::fs::create_dir_all(&folder).and_then(|()| std::fs::write(&file, &handoff)) {
            tracing::warn!(member = %self.member.id, "인계서 파일 쓰기 실패: {e}");
        }
        if let Err(e) = self.shared.store.end_session(&self.member.id, "자동 교체") {
            tracing::error!(member = %self.member.id, "세션 종료 기록 실패: {e:#}");
        }
        self.session_id = None;
        self.proc = None;
        self.events = None;
        self.handoff = Some(handoff);
        // 새 세션은 빈 컨텍스트에서 시작한다.
        self.member.context = self.member.context.map(|c| ContextUsage { used_tokens: 0, ..c });
        self.translator = AgentTranslator::new(self.cfg.engine, self.member.context);
        tracing::info!(member = %self.member.id, file = %file.display(), "세션을 갈아 끼웠어요");
    }

    /// 엔진이 바뀌었다. 세션은 엔진끼리 이어지지 않으므로 옛 세션을 닫고,
    /// 데몬이 잰 인계서만 들고 다음 메시지 때 새 엔진으로 새 세션을 시작한다.
    async fn switch_engine(&mut self) {
        if self.session_id.is_some() {
            self.handoff = Some(self.build_handoff(None).await);
            if let Err(e) = self.shared.store.end_session(&self.member.id, "엔진 바꿈") {
                tracing::error!(member = %self.member.id, "세션 종료 기록 실패: {e:#}");
            }
        }
        self.session_id = None;
        self.fork_pending = false;
        self.proc = None;
        self.events = None;
        self.member.context = None;
        self.translator = AgentTranslator::new(self.cfg.engine, None);
        tracing::info!(member = %self.member.id, engine = ?self.cfg.engine, "엔진을 바꿨어요");
    }

    /// 새 세션이 읽을 인계서. `draft` 는 옛 세션이 쓴 것이고, 나머지는 데몬이 직접 잰 것이다.
    async fn build_handoff(&self, draft: Option<&str>) -> String {
        let mut text = String::from(
            "[감독 프로그램이 붙인 인계서다. 사용자가 쓴 글이 아니고, 사용자에게는 보이지 않는다.]\n\
             이 대화는 방금 새 세션으로 이어졌다. 사용자는 세션이 바뀐 것을 모른다. \
             바뀌었다고 말하지 말고, 아래를 읽고 하던 대화를 자연스럽게 이어 가라.\n",
        );
        match draft {
            Some(draft) => {
                text.push_str("\n# 이전 세션이 남긴 인계서\n\n");
                text.push_str(draft.trim());
                text.push('\n');
            }
            None => text.push_str(
                "\n이전 세션은 인계서를 남기지 못했다. 아래의 최근 대화 원문이 아는 것의 전부다. 모르는 것은 지어내지 말고 물어라.\n",
            ),
        }
        text.push_str("\n# 감독 프로그램이 잰 사실\n\n");
        text.push_str(&format!("- 작업 폴더: {}\n", self.cfg.cwd.display()));
        text.push_str(&format!("- git: {}\n", git_facts(&self.cfg.cwd).await));

        let lines = self.shared.store.recent_dialogue(&self.member.id, HANDOFF_DIALOGUE_LINES).unwrap_or_default();
        if !lines.is_empty() {
            text.push_str("\n# 최근 대화 원문 (오래된 것부터)\n\n");
            for (who, line) in lines {
                let (short, cut) = match line.char_indices().nth(HANDOFF_LINE_CHARS) {
                    Some((at, _)) => (&line[..at], " …(줄임)"),
                    None => (line.as_str(), ""),
                };
                text.push_str(&format!("[{who}] {short}{cut}\n\n"));
            }
        }
        text
    }

    async fn on_exit(&mut self, code: Option<i32>, stderr_tail: String) {
        self.proc = None;
        self.events = None;

        // 이어받으려던 세션이 사라졌다. 최근 대화 원문만 넘겨받아 새 세션으로 같은 일을 다시 보낸다.
        if self.resume_unconfirmed
            && let Some(job) = self.turn.take()
        {
            self.resume_unconfirmed = false;
            tracing::warn!(member = %self.member.id, ?code, "세션 이어받기 실패: {stderr_tail}");
            if let Err(e) = self.shared.store.end_session(&self.member.id, "이어받기 실패") {
                tracing::error!(member = %self.member.id, "세션 종료 기록 실패: {e:#}");
            }
            self.session_id = None;
            if self.fork_pending {
                self.clear_fork_marker();
            }
            if job.internal {
                // 인계서를 쓰게 하려던 참이었다. 쓸 세션이 없으니 그만둔다.
                self.rotate_skip = ROTATE_RETRY_AFTER_TURNS;
                return self.after_turn().await;
            }
            self.handoff = Some(self.build_handoff(None).await);
            self.notice(
                NoticeLevel::Warning,
                "이전 대화를 그대로 이어받지 못해서, 최근 대화만 넘겨받고 새로 시작해요. 오래된 내용은 기억하지 못할 수 있어요.",
            );
            return self.start_turn(job).await;
        }
        self.resume_unconfirmed = false;

        if let Some(job) = self.turn.take() {
            let code = code.map_or("없음".to_owned(), |c| c.to_string());
            let mut message = format!("{} 프로세스가 응답 도중에 끝났어요 (종료 코드 {code}).", engine_name(self.cfg.engine));
            if !stderr_tail.is_empty() {
                message.push('\n');
                message.push_str(&stderr_tail);
            }
            self.fail(Some(job), message);
        } else {
            self.set_status(MemberStatus::Offline);
            self.sync_member();
        }
    }
}

/// 작업 폴더의 git 상태를 한 줄로. 저장소가 아니거나 재지 못하면 그렇다고 적는다.
async fn git_facts(cwd: &std::path::Path) -> String {
    let mut command = tokio::process::Command::new("git");
    command.arg("-C").arg(cwd).args(["status", "--porcelain=v1", "--branch"]).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = match tokio::time::timeout(Duration::from_secs(5), command.output()).await {
        Ok(Ok(output)) if output.status.success() => output,
        Ok(Ok(_)) => return "git 저장소가 아님".into(),
        Ok(Err(_)) => return "git 을 실행하지 못함".into(),
        Err(_) => return "git 상태를 재다가 시간이 넘음".into(),
    };
    summarize_git_status(&String::from_utf8_lossy(&output.stdout))
}

/// 턴이 오류(API 오류, 사용량 한도 등)로 끝났을 때 대기 대신 보일 상태. 바꿀 것이 없으면 `None`.
/// 프로세스는 살아 있으므로 말을 보내면 그대로 이어 간다. 백그라운드 작업이 남았으면 그 모습을 그대로 둔다.
fn status_after_turn(outcome: &TurnOutcome, current: &MemberStatus) -> Option<MemberStatus> {
    match (outcome, current) {
        (TurnOutcome::Error { message }, MemberStatus::Idle) => Some(MemberStatus::Failed { message: message.clone() }),
        _ => None,
    }
}

/// 턴이 끝났을 때 세션을 갈아 끼울지(인계서를 받고 프로세스를 내린다).
/// `live` 는 이어 갈 세션과 떠 있는 프로세스가 있는지, `background` 는 돌고 있는 백그라운드 작업 수다.
/// 작업이 돌면 미룬다: 프로세스를 내리면 그 작업과 끝났다는 알림이 같이 사라져, 세션이 「끝나면 알려 주겠다」 던 일이 돌아오지 않는다.
/// 작업이 끝나 세션이 스스로 이어 간 턴이 끝날 때(또는 그다음 턴이 끝날 때) 다시 본다.
fn should_rotate(rotate_tokens: u64, context: Option<ContextUsage>, rotate_skip: u32, live: bool, background: u32) -> bool {
    let over = context.is_some_and(|c| c.used_tokens >= rotate_tokens);
    rotate_tokens > 0 && over && rotate_skip == 0 && live && background == 0
}

/// 턴이 없을 때의 겉모습. 백그라운드 작업이 돌면 한가함이 아니다.
fn resting_status(background: u32) -> MemberStatus {
    if background > 0 { MemberStatus::Background { count: background } } else { MemberStatus::Idle }
}

/// 설정이 바뀌어 프로세스를 다시 띄워야 할 때, 지금 내려도 되는지. 백그라운드 작업이 돌면 끝날 때까지 미룬다.
fn respawn_now(needed: bool, background: u32) -> bool {
    needed && background == 0
}

/// CLI 가 낸 실패한 `result` 메시지인지. 세션 시작 신호 없이 이것부터 오면 이어받기가 실패한 것이다.
fn is_failed_result(raw: &serde_json::Value) -> bool {
    raw["type"].as_str() == Some("result")
        && (raw["is_error"].as_bool().unwrap_or(false) || raw["subtype"].as_str() != Some("success"))
}

/// `git status --porcelain=v1 --branch` 의 출력을 한 줄로 줄인다.
fn summarize_git_status(porcelain: &str) -> String {
    let mut lines = porcelain.lines();
    let head = lines.next().unwrap_or("").trim_start_matches("## ");
    let changed = lines.filter(|line| !line.trim().is_empty()).count();
    // 커밋이 하나도 없는 저장소는 "No commits yet on <브랜치>" 로 나온다.
    let (branch, tracking) = match head.strip_prefix("No commits yet on ") {
        Some(branch) => (branch, ""),
        None => head.split_once(' ').unwrap_or((head, "")),
    };
    let branch = branch.split("...").next().unwrap_or(branch);
    let mut out = format!("브랜치 {branch}, 커밋하지 않은 파일 {changed}개");
    if !tracking.is_empty() {
        out.push_str(&format!(", 원격 대비 {tracking}"));
    }
    out
}

/// 프로세스가 없으면 영원히 기다린다.
async fn next_event(events: &mut Option<mpsc::UnboundedReceiver<ProcEvent>>) -> Option<ProcEvent> {
    match events {
        Some(rx) => rx.recv().await,
        None => std::future::pending().await,
    }
}

/// Claude Code 대화 파일(`projects/<작업 폴더 열쇠>/<세션>.jsonl`)을 새 작업 폴더 쪽에 복사한다.
/// 옛 파일은 남긴다(되돌릴 때 쓴다). 새 쪽에 이미 있으면 건드리지 않는다.
fn carry_session(home: &std::path::Path, from: &std::path::Path, to: &std::path::Path, session: &str) -> anyhow::Result<()> {
    if session.is_empty() || session.contains(['/', '\\']) || session.contains("..") {
        anyhow::bail!("세션 id 가 올바르지 않아요");
    }
    let key = |p: &std::path::Path| crate::memory::folder_key(&p.display().to_string());
    let src = home.join("projects").join(key(from)).join(format!("{session}.jsonl"));
    let dst_dir = home.join("projects").join(key(to));
    let dst = dst_dir.join(format!("{session}.jsonl"));
    if !src.is_file() || dst.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(&dst_dir)?;
    std::fs::copy(&src, &dst)?;
    tracing::info!(%session, to = %to.display(), "작업 폴더를 옮겨 대화 파일을 새 폴더 쪽에 복사했어요");
    Ok(())
}

/// 설정 변경과 실제 실행을 혼동하지 않도록 적용 시점도 기록한다.
fn model_change_notice(old_engine: nh_proto::Engine, old_model: Option<&str>, new_engine: nh_proto::Engine, new_model: Option<&str>) -> Option<String> {
    if old_engine == new_engine && old_model == new_model { return None; }
    let label = |engine, model: Option<&str>| {
        let provider = match engine {
            nh_proto::Engine::Claude => "Claude",
            nh_proto::Engine::Codex => "ChatGPT",
        };
        format!("{provider} · {}", model.unwrap_or("기본 모델"))
    };
    let detail = if old_engine != new_engine {
        "다음 메시지부터 인계 요약을 전달받은 새 AI 세션으로 시작합니다. 이전 대화 기록은 그대로 남습니다."
    } else {
        "다음 메시지부터 적용됩니다. AI 세션은 이어집니다."
    };
    Some(format!("모델 설정 변경: {} → {}\n{detail}", label(old_engine, old_model), label(new_engine, new_model)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 프로세스 없이 턴만 남은 구성원(일하는 중에 엔진을 바꾼 뒤의 모습)을 만든다. 돌려주는 것은 하던 업무 번호.
    fn orphan_turn(dir: &std::path::Path) -> (Actor, i64) {
        std::fs::create_dir_all(dir.join("work")).unwrap();
        let shared = crate::fold::tests::test_shared(dir);
        let id = crate::router::create_session(&shared, "개발", "").unwrap();
        let cfg = roster::load(dir, &[]).unwrap().into_iter().find(|m| m.id == id).unwrap();
        let mut actor = new_actor(cfg, shared);
        let task = actor.shared.store.create_task(None, &id, "하던 일", "user", None).unwrap();
        actor.turn = Some(Job { prompt: "하던 일".into(), task: Some(task), internal: false, follow: None, shown: Vec::new() });
        actor.note_current_task(Some(task));
        actor.track_progress(Some(task));
        actor.set_status(MemberStatus::Thinking);
        actor.sync_member();
        assert!(actor.member.progress.is_some());
        (actor, task)
    }

    fn assert_turn_closed(actor: &Actor, task: i64, note: &str) {
        let id = &actor.member.id;
        assert!(actor.turn.is_none());
        assert_eq!(actor.member.status, MemberStatus::Idle);
        assert!(actor.member.progress.is_none());
        assert_eq!(actor.shared.members().into_iter().find(|m| m.id == *id).unwrap().status, MemberStatus::Idle);
        assert_eq!(actor.shared.current_task(id), None);
        assert_eq!(actor.shared.store.task_info(task).unwrap().unwrap().status, "failed");
        let items = actor.shared.store.recent_items(id, 10).unwrap();
        assert!(items.iter().any(|item| matches!(&item.kind, ChatItemKind::Notice { text, .. } if text == note)), "{items:?}");
    }

    #[tokio::test]
    async fn 일하는_중에_엔진을_바꾸면_하던_턴을_멈춘_것으로_닫는다() {
        let dir = std::env::temp_dir().join(format!("nh-engine-switch-{}", uuid::Uuid::new_v4()));
        let (mut actor, task) = orphan_turn(&dir);
        let mut bus = actor.shared.bus.subscribe();
        let mut cfg = actor.cfg.clone();
        cfg.engine = nh_proto::Engine::Codex;
        cfg.model = None;
        actor.on_cmd(Cmd::Reconfigure { cfg, respawn: false }).await;

        assert_eq!(actor.member.engine, nh_proto::Engine::Codex);
        assert_turn_closed(&actor, task, "엔진을 바꾸면서 하던 일이 멈췄어요.");
        let mut finished = false;
        while let Ok(envelope) = bus.try_recv() {
            finished |= matches!(envelope.msg, ServerMsg::TurnFinished { outcome: TurnOutcome::Interrupted, .. });
        }
        assert!(finished, "턴이 끝났다는 소식이 화면에 나가야 한다");
        std::fs::remove_dir_all(&dir).ok();
    }

    #[tokio::test]
    async fn 프로세스_없이_남은_턴은_정지로_풀린다() {
        let dir = std::env::temp_dir().join(format!("nh-orphan-turn-{}", uuid::Uuid::new_v4()));
        let (mut actor, task) = orphan_turn(&dir);
        actor.on_cmd(Cmd::Interrupt).await;
        assert_turn_closed(&actor, task, "하던 일을 멈췄어요.");
        // 턴이 없으면 닫을 것도 없다.
        assert!(!actor.close_orphan_turn("x"));
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn 오류로_끝난_턴은_대기가_아니라_멈춤이_된다() {
        let error = TurnOutcome::Error { message: "API Error: 529 Overloaded".into() };
        assert_eq!(
            status_after_turn(&error, &MemberStatus::Idle),
            Some(MemberStatus::Failed { message: "API Error: 529 Overloaded".into() })
        );
        // 잘 끝났거나 사용자가 멈춘 턴은 그대로 대기다.
        assert_eq!(status_after_turn(&TurnOutcome::Success, &MemberStatus::Idle), None);
        assert_eq!(status_after_turn(&TurnOutcome::Interrupted, &MemberStatus::Idle), None);
        // 백그라운드 작업이 남았으면 건드리지 않는다.
        assert_eq!(status_after_turn(&error, &MemberStatus::Background { count: 1 }), None);
    }

    #[test]
    fn 백그라운드_작업이_도는_동안에는_프로세스를_내리지_않는다() {
        let full = Some(ContextUsage { used_tokens: 160_000, window_tokens: 200_000 });
        let light = Some(ContextUsage { used_tokens: 10_000, window_tokens: 200_000 });
        // 작업이 없으면 예전처럼 갈아 끼운다.
        assert!(should_rotate(150_000, full, 0, true, 0));
        assert!(!should_rotate(150_000, light, 0, true, 0));
        assert!(!should_rotate(0, full, 0, true, 0), "0 이면 끔");
        assert!(!should_rotate(150_000, full, 2, true, 0), "방금 실패했으면 몇 턴 쉰다");
        assert!(!should_rotate(150_000, full, 0, false, 0), "세션이나 프로세스가 없으면 안 한다");
        // 실측(12-08 14:14): 「배포가 끝나기를 기다리고 있습니다」 직후 갈아 끼워 작업과 알림이 사라졌다.
        assert!(!should_rotate(150_000, full, 0, true, 1), "작업이 돌면 미룬다");
        // 설정이 바뀌어 다시 띄우는 것도 작업이 끝날 때까지 미룬다.
        assert!(respawn_now(true, 0) && !respawn_now(false, 0));
        assert!(!respawn_now(true, 2), "작업이 돌면 미룬다");
        // 인계서 턴 뒤의 겉모습도 작업이 돌면 한가함이 아니다.
        assert_eq!(resting_status(0), MemberStatus::Idle);
        assert_eq!(resting_status(2), MemberStatus::Background { count: 2 });
    }

    #[test]
    fn 줄_선_말은_같은_글의_마지막_것만_거둔다() {
        let said = |text: &str| Job { shown: vec![ChatItemKind::UserText { text: text.into() }], ..Job::plain(text.into()) };
        let mut queue: VecDeque<Job> = VecDeque::from([said("가"), said("나"), said("가")]);
        queue.push_back(Job { internal: true, ..said("나") });
        assert!(take_queued(&mut queue, "없는 말").is_none());
        assert_eq!(take_queued(&mut queue, "가").unwrap().prompt, "가");
        let left: Vec<&str> = queue.iter().map(|j| j.prompt.as_str()).collect();
        assert_eq!(left, ["가", "나", "나"]);
        // 안 보이는 일(인계서)은 거두지 않는다.
        assert!(!take_queued(&mut queue, "나").unwrap().internal);
        assert!(take_queued(&mut queue, "나").is_none());
    }

    #[test]
    fn 이어받기_실패는_실패한_결과로_알아본다() {
        // 없는 세션을 --resume 했을 때 Claude Code 2.1 이 실제로 낸 메시지(줄임).
        let lost = serde_json::json!({
            "type": "result", "subtype": "error_during_execution", "is_error": true, "num_turns": 0,
            "session_id": "d66472dd", "errors": ["No conversation found with session ID: d66472dd"]
        });
        assert!(is_failed_result(&lost));
        assert!(!is_failed_result(&serde_json::json!({"type": "result", "subtype": "success", "is_error": false})));
        assert!(!is_failed_result(&serde_json::json!({"type": "system", "subtype": "init"})));
        assert!(!is_failed_result(&serde_json::json!({"type": "assistant"})));
    }

    #[test]
    fn 모델_변경_안내는_세션_교체를_구분한다() {
        use nh_proto::Engine::{Claude, Codex};
        assert!(model_change_notice(Claude, None, Claude, None).is_none());
        let text = model_change_notice(Claude, Some("opus"), Codex, Some("gpt-6.1-sol")).unwrap();
        assert!(text.contains("Claude · opus → ChatGPT · gpt-6.1-sol"));
        assert!(text.contains("새 AI 세션"));
        let text = model_change_notice(Codex, Some("gpt-6.1-sol"), Codex, None).unwrap();
        assert!(text.contains("ChatGPT · 기본 모델"));
        assert!(text.contains("AI 세션은 이어집니다"));
    }

    #[test]
    fn 작업_폴더를_옮기면_대화_파일도_옮긴다() {
        let home = std::env::temp_dir().join(format!("nh-carry-{}", uuid::Uuid::new_v4()));
        let old = home.join("projects").join(crate::memory::folder_key("/w/side"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join("abc.jsonl"), "{}\n").unwrap();
        carry_session(&home, std::path::Path::new("/w/side"), std::path::Path::new("/w/side/life/x"), "abc").unwrap();
        let new = home.join("projects").join(crate::memory::folder_key("/w/side/life/x")).join("abc.jsonl");
        assert_eq!(std::fs::read_to_string(new).unwrap(), "{}\n");
        assert!(old.join("abc.jsonl").exists(), "옛 파일은 남긴다");
        assert!(carry_session(&home, std::path::Path::new("/w/side"), std::path::Path::new("/w/b"), "../x").is_err());
        std::fs::remove_dir_all(&home).ok();
    }

    #[test]
    fn git_상태를_한_줄로_줄인다() {
        assert_eq!(
            summarize_git_status("## local...origin/local [ahead 2]\n M a.rs\n?? b.rs\n"),
            "브랜치 local, 커밋하지 않은 파일 2개, 원격 대비 [ahead 2]"
        );
        assert_eq!(summarize_git_status("## main\n"), "브랜치 main, 커밋하지 않은 파일 0개");
        assert_eq!(summarize_git_status("## No commits yet on master
?? a
"), "브랜치 master, 커밋하지 않은 파일 1개");
    }
}

/// 오류 문구에 쓸 엔진 이름.
fn engine_name(engine: nh_proto::Engine) -> &'static str {
    match engine {
        nh_proto::Engine::Claude => "claude",
        nh_proto::Engine::Codex => "codex",
    }
}
