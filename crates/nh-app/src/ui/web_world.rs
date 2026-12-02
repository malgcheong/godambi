//! 웹 월드: 데몬이 내주는 three.js 디오라마를 창 안의 자식 WebView 로 띄운다.
//!
//! WebView 는 GPUI 가 그리는 것이 아니라 창 위에 얹힌 네이티브 창이다. 그래서
//! - 이 판 위에는 GPUI 요소를 겹쳐 그릴 수 없고,
//! - 글쇠 입력을 가져갈 수 있어, 판 밖을 누르면 창으로 초점을 돌려준다(gpui-webview 가 한다).

use std::{path::PathBuf, time::Duration};

use futures_channel::mpsc::{UnboundedSender, unbounded};
use futures_util::StreamExt as _;
use gpui_kit::component::ActiveTheme as _;
use gpui_kit::*;
use gpui_webview::WebView;

use super::world_view::WorldEvent;
use crate::world::web::{self, HostMessage, WebTarget};

/// 페이지가 뜨기 전까지 보이는 바탕색. 앱 바탕과 맞춰 흰 화면이 번쩍이지 않게 한다.
const PANEL_BG: (u8, u8, u8) = (0x14, 0x16, 0x1f);
/// 페이지가 뜬 직후에는 구성원 목록을 아직 못 받았을 수 있다. 선택을 몇 번 더 알려 준다.
const RESELECT_AFTER: [Duration; 3] = [Duration::from_secs(1), Duration::from_secs(3), Duration::from_secs(6)];
/// 검증용: 1 이면 주고받은 선택과 페이지 상태를 표준 오류에 적는다.
const LOG_ENV: &str = "NH_WORLD_LOG";
/// 검증용: 이 파일의 내용이 바뀔 때마다 페이지에서 실행한다. `//focus` 로 시작하면 WebView 에 초점도 준다.
const EVAL_ENV: &str = "NH_WORLD_EVAL";

enum Stage {
    /// 페이지가 있는지 물어보는 중.
    Checking,
    /// WebView 를 보이고 있다. `ready` 는 페이지가 다 떴다고 알려 왔는가.
    Showing { ready: bool },
    Unavailable(String),
}

pub struct WebWorld {
    target: Option<WebTarget>,
    window: AnyWindowHandle,
    webview: Option<Entity<WebView>>,
    stage: Stage,
    selected: Option<String>,
    ipc_tx: UnboundedSender<String>,
    log: bool,
    _tasks: Vec<Task<()>>,
}

impl EventEmitter<WorldEvent> for WebWorld {}

impl WebWorld {
    pub fn new(ws_url: &str, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (ipc_tx, mut ipc_rx) = unbounded::<String>();
        let mut tasks = vec![cx.spawn(async move |this, cx| {
            while let Some(body) = ipc_rx.next().await {
                if this.update(cx, |this, cx| this.on_ipc(&body, cx)).is_err() {
                    break;
                }
            }
        })];
        if let Some(path) = std::env::var_os(EVAL_ENV).filter(|v| !v.is_empty()).map(PathBuf::from) {
            tasks.push(cx.spawn(async move |this, cx| {
                let mut last = String::new();
                loop {
                    cx.background_executor().timer(Duration::from_millis(400)).await;
                    let script = std::fs::read_to_string(&path).unwrap_or_default();
                    if script == last {
                        continue;
                    }
                    last.clone_from(&script);
                    if this.update(cx, |this, cx| this.run_debug_script(&script, cx)).is_err() {
                        break;
                    }
                }
            }));
        }

        let mut this = Self {
            target: web::web_target(ws_url),
            window: window.window_handle(),
            webview: None,
            stage: Stage::Checking,
            selected: None,
            ipc_tx,
            log: std::env::var(LOG_ENV).is_ok_and(|v| v == "1"),
            _tasks: tasks,
        };
        this.check(cx);
        this
    }

    fn log(&self, text: impl FnOnce() -> String) {
        if self.log {
            eprintln!("[nh-app] web: {}", text());
        }
    }

    /// 데몬에 (다시) 붙었다. 페이지를 못 띄운 상태였다면 다시 해 본다.
    pub fn daemon_connected(&mut self, cx: &mut Context<Self>) {
        if matches!(self.stage, Stage::Unavailable(_)) {
            self.check(cx);
        }
    }

    /// 페이지가 있는지 물어보고, 있으면 WebView 를 띄운다.
    fn check(&mut self, cx: &mut Context<Self>) {
        let Some(target) = self.target.clone() else {
            self.fail("이 데몬 주소로는 월드 페이지를 받을 수 없습니다 (ws:// 주소만 됩니다)".into(), cx);
            return;
        };
        self.stage = Stage::Checking;
        cx.notify();
        let window = self.window;
        cx.spawn(async move |this, cx| {
            let result = cx.background_executor().spawn(async move { web::probe(&target) }).await;
            let _ = window.update(cx, |_, window, cx| {
                let _ = this.update(cx, |this, cx| match result {
                    Ok(()) => this.show(window, cx),
                    Err(err) => this.fail(err.message(), cx),
                });
            });
        })
        .detach();
    }

    fn fail(&mut self, message: String, cx: &mut Context<Self>) {
        self.log(|| format!("unavailable: {message}"));
        if let Some(webview) = &self.webview {
            webview.update(cx, |webview, _| webview.hide());
        }
        self.stage = Stage::Unavailable(message);
        cx.notify();
    }

    fn show(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(target) = self.target.clone() else {
            return;
        };
        match &self.webview {
            Some(webview) => webview.update(cx, |webview, _| {
                webview.load_url(&target.page_url);
                webview.show();
            }),
            None => {
                let ipc_tx = self.ipc_tx.clone();
                let log = self.log;
                let builder = wry::WebViewBuilder::new()
                    .with_url(&target.page_url)
                    .with_background_color((PANEL_BG.0, PANEL_BG.1, PANEL_BG.2, 255))
                    // 뜨자마자 글쇠 입력을 가져가지 않게 한다. 입력은 채팅 칸에 있어야 한다.
                    .with_focused(false)
                    .with_initialization_script(web::INIT_SCRIPT)
                    .with_ipc_handler(move |request| {
                        let _ = ipc_tx.unbounded_send(request.into_body());
                    })
                    // 페이지 속 링크는 새 창을 열어 달라고 한다. 받아 주지 않으면 눌러도 아무 일이 없다.
                    // 앱 안에 창을 띄우지 않고 주소만 기본 브라우저로 넘긴다.
                    .with_new_window_req_handler(move |url, _features| {
                        let opened = crate::open_url::open(&url);
                        if log {
                            eprintln!("[nh-app] web: open link opened={opened} {url}");
                        }
                        wry::NewWindowResponse::Deny
                    });
                match WebView::build(builder, window, cx) {
                    Ok(webview) => self.webview = Some(cx.new(|_| webview)),
                    Err(err) => {
                        self.fail(format!("WebView 를 만들지 못했습니다 · {err}"), cx);
                        return;
                    }
                }
            }
        }
        self.log(|| format!("loading {}", target.page_url));
        self.stage = Stage::Showing { ready: false };
        cx.notify();
    }

    /// 채팅 쪽에서 고른 구성원이 바뀌었다.
    pub fn set_selected(&mut self, selected: Option<String>, cx: &mut Context<Self>) {
        if self.selected != selected {
            self.selected = selected;
            self.push_selection(cx);
        }
    }

    fn push_selection(&self, cx: &App) {
        if let (Stage::Showing { ready: true }, Some(webview)) = (&self.stage, &self.webview) {
            self.log(|| format!("select -> page {:?}", self.selected));
            let _ = webview.read(cx).evaluate_script(&web::select_script(self.selected.as_deref()));
        }
    }

    fn on_ipc(&mut self, body: &str, cx: &mut Context<Self>) {
        match web::parse_host_message(body) {
            Some(HostMessage::Select { member_id }) => {
                self.log(|| format!("select <- page {member_id:?}"));
                if self.selected == member_id {
                    return;
                }
                // 페이지에서 선택을 풀어도 채팅은 그대로 둔다. 다만 기억해 두어야
                // 같은 구성원을 띠에서 다시 고를 때 페이지에 다시 알릴 수 있다.
                self.selected.clone_from(&member_id);
                if let Some(member_id) = member_id {
                    cx.emit(WorldEvent::Selected(member_id));
                }
            }
            Some(HostMessage::Ready { canvas, width, height }) => {
                self.log(|| format!("ready canvas={canvas} {width}x{height}"));
                if let Stage::Showing { ready } = &mut self.stage {
                    *ready = true;
                }
                self.push_selection(cx);
                cx.spawn(async move |this, cx| {
                    let mut waited = Duration::ZERO;
                    for at in RESELECT_AFTER {
                        cx.background_executor().timer(at - waited).await;
                        waited = at;
                        if this.update(cx, |this, cx| this.push_selection(cx)).is_err() {
                            break;
                        }
                    }
                })
                .detach();
                cx.notify();
            }
            Some(HostMessage::TitleColor { color }) => {
                if let Some((r, g, b)) = crate::titlebar::parse_hex(&color) {
                    crate::titlebar::set_color(crate::WINDOW_TITLE, r, g, b);
                }
            }
            Some(HostMessage::Notify { title, body }) => {
                let shown = crate::notify::notify(crate::WINDOW_TITLE, &title, &body);
                self.log(|| format!("notify shown={shown} {title}"));
            }
            None => self.log(|| format!("unknown ipc: {body}")),
        }
    }

    fn run_debug_script(&mut self, script: &str, cx: &mut Context<Self>) {
        let Some(webview) = &self.webview else {
            return;
        };
        if script.trim().is_empty() {
            return;
        }
        let webview = webview.read(cx);
        if script.starts_with("//focus") {
            let _ = webview.focus();
        }
        self.log(|| format!("eval {} bytes", script.len()));
        let _ = webview.evaluate_script(script);
    }
}

impl Render for WebWorld {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let bg = rgb(((PANEL_BG.0 as u32) << 16) | ((PANEL_BG.1 as u32) << 8) | PANEL_BG.2 as u32);
        let message = match &self.stage {
            Stage::Showing { .. } => None,
            Stage::Checking => Some("월드를 불러오는 중".to_string()),
            Stage::Unavailable(message) => Some(message.clone()),
        };
        match (message, &self.webview) {
            (None, Some(webview)) => div().size_full().bg(bg).child(webview.clone()).into_any_element(),
            (message, _) => div()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .p_6()
                .bg(bg)
                .text_sm()
                .text_color(cx.theme().muted_foreground)
                .child(message.unwrap_or_default())
                .into_any_element(),
        }
    }
}
