//! 아이폰 앱 알림: 승인 대기·답 기다림·끝남·멈춤이 생기면 짝지은 아이폰에 푸시를 보낸다.
//!
//! 누구에게 보낼지는 이 데몬만 안다. 아이폰 앱이 짝을 지을 때 중계기에서 받은 「보내도 되는 표」를
//! 넘겨주면(`RegisterPushDevice`) 데이터 폴더의 `push-devices.json` 에만 적는다.
//! 보낼 때는 표와 알림 종류, 세션 이름만 중계기(`config.toml` 의 `push_relay`)로 보낸다.
//! 명령 원문·대화 내용은 보내지 않는다. 중계기는 아무것도 저장하지 않고 Apple 푸시로 넘긴다
//! (`services/push-relay`).
//!
//! HTTPS 는 운영체제의 `curl` 로 보낸다(macOS·Windows 10 이상·리눅스에 기본으로 있다).
//! 표는 명령줄이 아니라 표준 입력으로 넘겨 다른 프로세스 목록에 보이지 않게 한다.

use crate::member::Shared;
use anyhow::{Context as _, Result, bail};
use nh_proto::{MemberStatus, PushDevice, ServerMsg, TaskInfo};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{io::AsyncWriteExt as _, process::Command};

const FILE: &str = "push-devices.json";
const SEND_TIMEOUT: Duration = Duration::from_secs(15);
/// 기기 이름과 표의 길이 한도(화면이 보낸 값을 그대로 믿지 않는다).
const MAX_NAME: usize = 40;
const MAX_TICKET: usize = 1024;

/// 파일 하나를 여러 곳에서 동시에 고치지 않게 잠근다.
static FILE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Device {
    id: String,
    name: String,
    ticket: String,
    added_ms: i64,
}

/// 중계기 주소는 HTTPS 만 받는다. 이 컴퓨터 안의 개발용 중계기(`wrangler dev`)는 예외.
pub fn relay_ok(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:")
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join(FILE)
}

fn load(data_dir: &Path) -> Vec<Device> {
    match std::fs::read_to_string(path(data_dir)) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|e| {
            tracing::warn!("{FILE} 를 읽지 못했어요: {e}");
            Vec::new()
        }),
        Err(_) => Vec::new(),
    }
}

fn save(data_dir: &Path, devices: &[Device]) -> Result<()> {
    let file = path(data_dir);
    let tmp = file.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(devices)?).with_context(|| format!("{} 파일을 쓸 수 없어요", tmp.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        // 표는 이 기기로 알림을 보낼 수 있는 열쇠라 나만 읽게 한다.
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600))?;
    }
    std::fs::rename(&tmp, &file).with_context(|| format!("{} 파일을 쓸 수 없어요", file.display()))?;
    Ok(())
}

fn public(devices: &[Device]) -> Vec<PushDevice> {
    devices.iter().map(|d| PushDevice { id: d.id.clone(), name: d.name.clone(), added_ms: d.added_ms }).collect()
}

pub fn devices(data_dir: &Path) -> Vec<PushDevice> {
    public(&load(data_dir))
}

/// 기기를 등록하고 번호를 준다. 같은 표면 이름만 바꾼다.
pub fn register(data_dir: &Path, name: &str, ticket: &str) -> Result<String> {
    let ticket = ticket.trim();
    if ticket.is_empty() || ticket.len() > MAX_TICKET || !ticket.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b)) {
        bail!("알림 토큰 형식이 올바르지 않아요");
    }
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME).collect();
    let name = if name.is_empty() { "아이폰".to_owned() } else { name };
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut list = load(data_dir);
    let id = if let Some(found) = list.iter_mut().find(|d| d.ticket == ticket) {
        found.name = name;
        found.id.clone()
    } else {
        let id = uuid::Uuid::new_v4().simple().to_string()[..12].to_owned();
        list.push(Device { id: id.clone(), name, ticket: ticket.to_owned(), added_ms: crate::store::now_ms() });
        id
    };
    save(data_dir, &list)?;
    Ok(id)
}

/// 지웠으면 참.
pub fn remove(data_dir: &Path, id: &str) -> Result<bool> {
    let _guard = FILE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut list = load(data_dir);
    let before = list.len();
    list.retain(|d| d.id != id);
    if list.len() == before {
        return Ok(false);
    }
    save(data_dir, &list)?;
    Ok(true)
}

/// 화면에 보낼 기기 목록.
pub fn snapshot(shared: &Shared) -> ServerMsg {
    ServerMsg::PushDevices { devices: devices(&shared.data_dir), relay: shared.push_relay.is_some() }
}

// ---- 무엇을 알릴지 ----

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Permission,
    Ask,
    Done,
    Failed,
    Test,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Kind::Permission => "permission",
            Kind::Ask => "ask",
            Kind::Done => "done",
            Kind::Failed => "failed",
            Kind::Test => "test",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alert {
    pub kind: Kind,
    pub member: String,
    pub member_id: String,
    /// 같은 일의 알림을 하나로 묶는 값(승인 요청 번호, 업무 번호).
    pub request_id: Option<String>,
}

/// 보고 끝에 「정할 것」 제목이 있으면 사용자의 답을 기다리는 것이다(웹 화면 `asksUser` 와 같은 규칙).
fn asks_user(result: &str) -> bool {
    result.lines().any(|line| {
        let hashes = line.chars().take_while(|&c| c == '#').count();
        if !(1..=4).contains(&hashes) {
            return false;
        }
        let rest = line[hashes..].trim_start();
        if rest.starts_with("정할 것") {
            return true;
        }
        // 「청우가 정할 것」 처럼 앞에 「OO가/이 」 가 붙은 것.
        match rest.split_once(char::is_whitespace) {
            Some((who, after)) => (who.ends_with('가') || who.ends_with('이')) && after.trim_start().starts_with("정할 것"),
            None => false,
        }
    })
}

/// 데몬이 화면에 보내는 소식을 보고 알릴 것을 고른다. 같은 업무는 한 번만 알린다.
#[derive(Default)]
pub struct Watch {
    told_tasks: HashSet<i64>,
}

impl Watch {
    pub fn pick(&mut self, msg: &ServerMsg, members: &[nh_proto::Member]) -> Option<Alert> {
        let name_of = |id: &str| members.iter().find(|m| m.id == id).map(|m| m.name.clone()).unwrap_or_else(|| "세션".to_owned());
        match msg {
            ServerMsg::PermissionRequested { request } => Some(Alert {
                kind: Kind::Permission,
                member: name_of(&request.member_id),
                member_id: request.member_id.clone(),
                request_id: Some(request.request_id.clone()),
            }),
            ServerMsg::TaskUpdated { task } => self.pick_task(task, members, name_of(&task.to)),
            _ => None,
        }
    }

    fn pick_task(&mut self, task: &TaskInfo, members: &[nh_proto::Member], name: String) -> Option<Alert> {
        // 사용자가 직접 시킨 일만, 사용자가 멈춘 일은 빼고(웹 화면과 같은 규칙).
        if task.from.is_some() || task.status == "open" || task.result.as_deref() == Some("중단됐어요.") {
            return None;
        }
        let ok = task.status == "done";
        // 뒤에서 아직 일하는 중이면 정말 끝났을 때 다시 온다.
        let background = members.iter().any(|m| m.id == task.to && matches!(m.status, MemberStatus::Background { .. }));
        if ok && background {
            return None;
        }
        if !self.told_tasks.insert(task.id) {
            return None;
        }
        let kind = match (ok, task.result.as_deref().is_some_and(asks_user)) {
            (true, true) => Kind::Ask,
            (true, false) => Kind::Done,
            (false, _) => Kind::Failed,
        };
        Some(Alert { kind, member: name, member_id: task.to.clone(), request_id: Some(format!("task-{}", task.id)) })
    }
}

// ---- 보내기 ----

#[derive(Debug, PartialEq, Eq)]
pub enum Sent {
    Ok,
    /// 중계기가 「이 기기는 없어졌다」(앱 삭제 등)고 했다. 짝을 지운다.
    Gone,
}

async fn send(relay: &str, ticket: &str, alert: &Alert) -> Result<Sent> {
    let url = format!("{}/v1/push", relay.trim_end_matches('/'));
    let body = serde_json::json!({
        "ticket": ticket,
        "kind": alert.kind.as_str(),
        "member": alert.member,
        "memberId": alert.member_id,
        "requestId": alert.request_id,
    });
    let mut child = Command::new("curl")
        .args(["-sS", "-o", if cfg!(windows) { "NUL" } else { "/dev/null" }, "-w", "%{http_code}", "--max-time", "12", "-X", "POST"])
        .args(["-H", "content-type: application/json", "--data-binary", "@-", &url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .context("curl을 실행하지 못했어요")?;
    let mut stdin = child.stdin.take().context("curl 입력")?;
    stdin.write_all(body.to_string().as_bytes()).await?;
    drop(stdin);
    let out = tokio::time::timeout(SEND_TIMEOUT, child.wait_with_output()).await.context("알림 서버가 응답하지 않아요")??;
    let code = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    match code.as_str() {
        "200" => Ok(Sent::Ok),
        "410" => Ok(Sent::Gone),
        _ => bail!("알림 서버 응답 {code} {}", String::from_utf8_lossy(&out.stderr).trim()),
    }
}

/// 등록한 모든 기기에 보낸다. 없어진 기기는 지운다.
async fn deliver(shared: &Shared, relay: &str, alert: &Alert) {
    for device in load(&shared.data_dir) {
        match send(relay, &device.ticket, alert).await {
            Ok(Sent::Ok) => tracing::debug!(device = %device.id, kind = alert.kind.as_str(), "알림 보냄"),
            Ok(Sent::Gone) => {
                tracing::info!(device = %device.id, "기기가 알림을 더 받지 않아 짝을 지워요");
                if remove(&shared.data_dir, &device.id).unwrap_or(false) {
                    shared.broadcast(snapshot(shared));
                }
            }
            Err(e) => tracing::warn!(device = %device.id, "알림을 보내지 못했어요: {e:#}"),
        }
    }
}

/// 한 기기에 시험 알림을 보낸다.
pub async fn test(shared: &Shared, id: &str) -> Result<()> {
    let Some(relay) = shared.push_relay.as_deref() else { bail!("config.toml에 push_relay(알림 서버 주소)가 없어요") };
    let Some(device) = load(&shared.data_dir).into_iter().find(|d| d.id == id) else { bail!("그런 기기가 없어요") };
    let alert = Alert { kind: Kind::Test, member: "고담비".to_owned(), member_id: String::new(), request_id: None };
    match send(relay, &device.ticket, &alert).await? {
        Sent::Ok => Ok(()),
        Sent::Gone => {
            remove(&shared.data_dir, id)?;
            shared.broadcast(snapshot(shared));
            bail!("이 기기는 알림을 더 받지 않아요(앱을 삭제했을 수 있어요). 기기 등록을 해제했어요")
        }
    }
}

/// 데몬이 도는 동안 소식을 지켜보다 알릴 것이 생기면 보낸다. 중계기 주소가 없으면 아무것도 하지 않는다.
pub async fn run(shared: Arc<Shared>) {
    let Some(relay) = shared.push_relay.clone() else { return };
    let mut bus = shared.bus.subscribe();
    let mut watch = Watch::default();
    loop {
        let envelope = match bus.recv().await {
            Ok(envelope) => envelope,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                tracing::warn!("알림: 소식 {n}개를 놓쳤어요");
                continue;
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
        };
        if envelope.to.is_some() {
            continue;
        }
        if let Some(alert) = watch.pick(&envelope.msg, &shared.members()) {
            if load(&shared.data_dir).is_empty() {
                continue;
            }
            let shared = shared.clone();
            let relay = relay.clone();
            tokio::spawn(async move { deliver(&shared, &relay, &alert).await });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: i64, status: &str, result: Option<&str>) -> TaskInfo {
        serde_json::from_value(serde_json::json!({
            "id": id, "from": null, "to": "m1", "text": "일", "status": status, "result": result,
            "worktree": null, "origin": "user", "parent": null, "tools": 0, "created_ms": 0, "ended_ms": 1
        }))
        .unwrap()
    }

    #[test]
    fn asks_user_matches_web_rule() {
        assert!(asks_user("보고\n## 정할 것\n- 무엇"));
        assert!(asks_user("## 청우가 정할 것"));
        assert!(asks_user("#### 정할 것"));
        assert!(!asks_user("##### 정할 것"));
        assert!(!asks_user("정할 것 없음"));
        assert!(!asks_user("## 다음 할 일"));
    }

    #[test]
    fn picks_each_finished_user_task_once() {
        let mut watch = Watch::default();
        let members = [];
        let done = ServerMsg::TaskUpdated { task: task(7, "done", Some("끝")) };
        let alert = watch.pick(&done, &members).unwrap();
        assert_eq!(alert.kind, Kind::Done);
        assert_eq!(alert.request_id.as_deref(), Some("task-7"));
        assert_eq!(watch.pick(&done, &members), None, "같은 업무는 한 번만");

        let ask = ServerMsg::TaskUpdated { task: task(8, "done", Some("## 정할 것\n- a")) };
        assert_eq!(watch.pick(&ask, &members).unwrap().kind, Kind::Ask);
        let failed = ServerMsg::TaskUpdated { task: task(9, "failed", Some("오류")) };
        assert_eq!(watch.pick(&failed, &members).unwrap().kind, Kind::Failed);

        assert_eq!(watch.pick(&ServerMsg::TaskUpdated { task: task(10, "open", None) }, &members), None);
        assert_eq!(watch.pick(&ServerMsg::TaskUpdated { task: task(11, "failed", Some("중단됐어요.")) }, &members), None);
        let mut handed = task(12, "done", Some("끝"));
        handed.from = Some("m0".to_owned());
        assert_eq!(watch.pick(&ServerMsg::TaskUpdated { task: handed }, &members), None, "넘긴 일은 알리지 않음");
    }

    #[test]
    fn registry_dedupes_ticket_and_hides_it() {
        let dir = std::env::temp_dir().join(format!("nh-push-{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = register(&dir, " 청우 아이폰\n", "abc.DEF-1_2").unwrap();
        let again = register(&dir, "새 이름", "abc.DEF-1_2").unwrap();
        assert_eq!(a, again);
        let list = devices(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "새 이름");
        assert!(register(&dir, "x", "bad ticket!").is_err());
        assert!(!serde_json::to_string(&list).unwrap().contains("abc.DEF"), "표는 화면으로 나가지 않음");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(std::fs::metadata(path(&dir)).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert!(remove(&dir, &a).unwrap());
        assert!(!remove(&dir, &a).unwrap());
        assert!(devices(&dir).is_empty());
        std::fs::remove_dir_all(&dir).ok();
    }
}
