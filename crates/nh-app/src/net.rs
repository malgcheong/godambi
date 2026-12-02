//! 데몬과의 WebSocket 연결.
//!
//! GPUI 실행기와 섞지 않으려고 전용 스레드에 tokio 런타임을 하나 띄운다.
//! 화면과는 채널 둘로만 이야기한다: 화면 → 소켓은 tokio 채널, 소켓 → 화면은
//! 어느 실행기에서나 기다릴 수 있는 futures 채널.

use std::time::Duration;

use futures_channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use futures_util::{SinkExt as _, StreamExt as _};
use nh_proto::{ClientMsg, ServerMsg};
use tokio::sync::mpsc as tokio_mpsc;
use tokio_tungstenite::tungstenite::Message;

/// 환경 변수로 데몬 주소를 바꿀 수 있다.
pub const URL_ENV: &str = "NH_DAEMON_URL";

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

pub fn daemon_url() -> String {
    std::env::var(URL_ENV)
        .ok()
        .filter(|url| !url.trim().is_empty())
        .unwrap_or_else(|| format!("ws://127.0.0.1:{}", nh_proto::DEFAULT_PORT))
}

#[derive(Debug)]
pub enum NetEvent {
    /// 소켓이 열렸다. 곧 `Hello` 가 온다.
    Connected,
    /// 끊겼거나 붙지 못했다. 알아서 다시 시도한다.
    Disconnected { reason: String },
    Msg(ServerMsg),
}

/// 화면이 쥐는 송신 손잡이.
#[derive(Clone)]
pub struct NetHandle {
    tx: tokio_mpsc::UnboundedSender<ClientMsg>,
}

impl NetHandle {
    /// 끊겨 있으면 버려진다(다시 붙을 때 쌓인 명령은 비운다).
    pub fn send(&self, msg: ClientMsg) {
        let _ = self.tx.send(msg);
    }
}

/// 연결 스레드를 띄운다. 받는 쪽 채널을 버리면 스레드도 끝난다.
pub fn start(url: String) -> anyhow::Result<(NetHandle, UnboundedReceiver<NetEvent>)> {
    let (out_tx, out_rx) = tokio_mpsc::unbounded_channel();
    let (ev_tx, ev_rx) = unbounded();
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    std::thread::Builder::new()
        .name("nh-net".into())
        .spawn(move || runtime.block_on(run(url, out_rx, ev_tx)))?;
    Ok((NetHandle { tx: out_tx }, ev_rx))
}

/// 다시 붙기 전 기다리는 시간. 0.5초에서 시작해 두 배씩, 5초까지.
#[derive(Debug)]
pub struct Backoff {
    next: Duration,
}

impl Backoff {
    const FIRST: Duration = Duration::from_millis(500);
    const MAX: Duration = Duration::from_secs(5);

    pub fn new() -> Self {
        Self { next: Self::FIRST }
    }

    pub fn reset(&mut self) {
        self.next = Self::FIRST;
    }

    pub fn next_delay(&mut self) -> Duration {
        let delay = self.next;
        self.next = (self.next * 2).min(Self::MAX);
        delay
    }
}

enum SessionEnd {
    /// 화면이 사라졌다. 스레드를 끝낸다.
    UiGone,
    Closed(String),
}

async fn run(
    url: String,
    mut out_rx: tokio_mpsc::UnboundedReceiver<ClientMsg>,
    ev_tx: UnboundedSender<NetEvent>,
) {
    let mut backoff = Backoff::new();
    loop {
        let attempt = tokio::time::timeout(CONNECT_TIMEOUT, tokio_tungstenite::connect_async(url.as_str())).await;
        let reason = match attempt {
            Ok(Ok((socket, _))) => {
                backoff.reset();
                // 끊긴 동안 눌린 명령은 지금 상태와 맞지 않을 수 있다. 버린다.
                while out_rx.try_recv().is_ok() {}
                if ev_tx.unbounded_send(NetEvent::Connected).is_err() {
                    return;
                }
                match session(socket, &mut out_rx, &ev_tx).await {
                    SessionEnd::UiGone => return,
                    SessionEnd::Closed(reason) => reason,
                }
            }
            Ok(Err(err)) => err.to_string(),
            Err(_) => "응답 없음".to_string(),
        };
        if ev_tx.unbounded_send(NetEvent::Disconnected { reason }).is_err() {
            return;
        }
        tokio::time::sleep(backoff.next_delay()).await;
    }
}

async fn session<S>(
    socket: tokio_tungstenite::WebSocketStream<S>,
    out_rx: &mut tokio_mpsc::UnboundedReceiver<ClientMsg>,
    ev_tx: &UnboundedSender<NetEvent>,
) -> SessionEnd
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let (mut write, mut read) = socket.split();
    loop {
        tokio::select! {
            incoming = read.next() => match incoming {
                Some(Ok(Message::Text(text))) => match serde_json::from_str::<ServerMsg>(text.as_str()) {
                    Ok(msg) => {
                        if ev_tx.unbounded_send(NetEvent::Msg(msg)).is_err() {
                            return SessionEnd::UiGone;
                        }
                    }
                    // 모르는 메시지 하나 때문에 연결을 버리지는 않는다.
                    Err(err) => eprintln!("[nh-app] 해석하지 못한 메시지: {err}"),
                },
                Some(Ok(Message::Close(_))) | None => {
                    return SessionEnd::Closed("데몬이 연결을 닫았습니다".to_string());
                }
                // 핑에는 라이브러리가 알아서 답한다.
                Some(Ok(_)) => {}
                Some(Err(err)) => return SessionEnd::Closed(err.to_string()),
            },
            outgoing = out_rx.recv() => match outgoing {
                Some(msg) => {
                    let json = match serde_json::to_string(&msg) {
                        Ok(json) => json,
                        Err(err) => {
                            eprintln!("[nh-app] 보낼 메시지를 만들지 못함: {err}");
                            continue;
                        }
                    };
                    if let Err(err) = write.send(Message::text(json)).await {
                        return SessionEnd::Closed(err.to_string());
                    }
                }
                None => return SessionEnd::UiGone,
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 다시_붙는_간격은_두_배씩_늘다_멈춘다() {
        let mut backoff = Backoff::new();
        let delays: Vec<u64> = (0..6).map(|_| backoff.next_delay().as_millis() as u64).collect();
        assert_eq!(delays, vec![500, 1000, 2000, 4000, 5000, 5000]);
        backoff.reset();
        assert_eq!(backoff.next_delay(), Duration::from_millis(500));
    }
}
