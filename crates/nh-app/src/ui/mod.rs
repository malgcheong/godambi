//! 창의 뿌리 뷰. 모델을 쥐고, 소켓에서 온 일을 모델에 넣고, 그 결과로 화면 상태를 맞춘다.

mod chat;
mod editor;
mod shell;
mod strip;
mod style;
mod web_world;
mod world_view;

pub use shell::Shell;

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

use futures_util::StreamExt as _;
use gpui_kit::component::{
    h_flex,
    input::{InputEvent, TextareaState},
    message_scroller::MessageScrollerState,
    text::TextViewState,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use nh_proto::{ClientMsg, ItemId, MemberId, PermissionDecision};

use crate::{
    model::{ConnState, Effect, Entry, EntryBody, Model},
    net::{self, NetEvent, NetHandle},
    world::sim::{ActorInput, last_nonempty_line},
};
use style::Palette;
use web_world::WebWorld;
use world_view::{WorldEvent, WorldView};

/// 채팅이 이야기하는 월드. 기본은 웹(3D), `NH_WORLD=pixel` 이면 픽셀 지도.
#[derive(Clone)]
pub(crate) enum WorldLink {
    Pixel(Entity<WorldView>),
    Web(Entity<WebWorld>),
}

/// 검증용 환경변수: 뜨자마자 편집 판을 열 구성원의 id, 또는 `new`.
const OPEN_EDITOR_ENV: &str = "NH_OPEN_EDITOR";

/// 조합 중에 Enter 가 먼저 들어왔을 때, IME 가 글자를 확정하기를 기다리는 시간.
const IME_COMMIT_WAIT: Duration = Duration::from_millis(60);

/// 구성원 한 명의 화면 쪽 상태. 내용은 모델에 있고 여기는 스크롤과 펼침만 든다.
pub(crate) struct Pane {
    scroller: Entity<MessageScrollerState>,
    /// 지금 쓰고 있는 답변. 조각이 오면 여기에만 덧붙인다.
    stream: Entity<TextViewState>,
    /// 펼쳐 둔 툴 카드.
    expanded: HashSet<ItemId>,
}

/// 가상 목록 한 줄에 그릴 것.
pub(crate) enum RowData {
    Entry { entry: Entry, expanded: bool },
    Stream(Entity<TextViewState>),
    Missing,
}

pub struct AppView {
    model: Model,
    net: NetHandle,
    url: SharedString,
    input: Entity<TextareaState>,
    panes: HashMap<MemberId, Pane>,
    /// 답을 보냈고 처리 통보를 기다리는 승인 요청.
    resolving: HashSet<String>,
    /// 열려 있는 구성원 편집 판. 열려 있으면 채팅 판 자리에 뜬다.
    editor: Option<editor::EditorState>,
    world: WorldLink,
    /// 월드에 마지막으로 넘긴 모습. 달라졌을 때만 다시 넘긴다.
    world_state: (Vec<ActorInput>, Option<MemberId>),
    _subscriptions: Vec<Subscription>,
    _net_task: Task<()>,
}

impl AppView {
    pub(crate) fn new(url: String, world: WorldLink, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let (net, mut events) = net::start(url.clone()).expect("연결 스레드를 띄우지 못함");

        let input = cx.new(|cx| {
            TextareaState::new(window, cx)
                .auto_grow(1, 8)
                .submit_on_enter(true)
                .placeholder("메시지 입력 · Enter 전송 · Shift+Enter 줄바꿈")
        });
        input.update(cx, |input, cx| input.focus(window, cx));
        let world_subscription = match &world {
            WorldLink::Pixel(view) => cx.subscribe_in(view, window, Self::on_world_event),
            WorldLink::Web(view) => cx.subscribe_in(view, window, Self::on_world_event),
        };
        let subscriptions = vec![cx.subscribe_in(&input, window, Self::on_input_event), world_subscription];

        let net_task = cx.spawn(async move |this, cx| {
            while let Some(first) = events.next().await {
                // 한꺼번에 밀려온 것은 한 번에 반영해 화면을 한 번만 다시 그린다.
                let mut batch = vec![first];
                while let Ok(event) = events.try_recv() {
                    batch.push(event);
                }
                if this.update(cx, |this, cx| this.on_net_events(batch, cx)).is_err() {
                    break;
                }
            }
        });

        // 검증용: NH_OPEN_EDITOR=<구성원 id|new> 를 주면 구성원 목록을 받은 뒤 편집 판을 연다.
        if let Ok(target) = std::env::var(OPEN_EDITOR_ENV) {
            cx.spawn_in(window, async move |this, cx| {
                loop {
                    cx.background_executor().timer(Duration::from_millis(300)).await;
                    let opened = this.update_in(cx, |this, window, cx| {
                        if this.model.members.is_empty() {
                            return false;
                        }
                        this.open_editor((target != "new").then_some(target.as_str()), window, cx);
                        true
                    });
                    if !matches!(opened, Ok(false)) {
                        break;
                    }
                }
            })
            .detach();
        }

        Self {
            model: Model::new(),
            net,
            url: url.into(),
            input,
            panes: HashMap::new(),
            resolving: HashSet::new(),
            editor: None,
            world,
            world_state: (Vec::new(), None),
            _subscriptions: subscriptions,
            _net_task: net_task,
        }
    }

    fn on_net_events(&mut self, events: Vec<NetEvent>, cx: &mut Context<Self>) {
        for event in events {
            match event {
                NetEvent::Connected => {
                    self.model.on_connected();
                    // 월드 페이지를 못 띄운 상태였다면 지금 다시 해 본다.
                    if let WorldLink::Web(web) = &self.world {
                        web.update(cx, |web, cx| web.daemon_connected(cx));
                    }
                }
                NetEvent::Disconnected { reason } => {
                    self.model.on_disconnected(reason);
                    self.resolving.clear();
                }
                NetEvent::Msg(msg) => {
                    for effect in self.model.apply(msg) {
                        self.apply_effect(effect, cx);
                    }
                }
            }
        }
        self.on_editor_error();
        self.sync_world(cx);
        cx.notify();
    }

    /// 월드에서 아바타를 눌렀다.
    fn on_world_event<V>(&mut self, _: &Entity<V>, event: &WorldEvent, window: &mut Window, cx: &mut Context<Self>) {
        let WorldEvent::Selected(member_id) = event;
        if self.model.selected.as_deref() != Some(member_id.as_str()) {
            self.select_member(member_id, window, cx);
        }
    }

    /// 월드가 그릴 구성원 모습을 모델에서 뽑아 넘긴다.
    fn sync_world(&mut self, cx: &mut Context<Self>) {
        let world = match &self.world {
            WorldLink::Pixel(world) => world.clone(),
            // 웹 월드는 구성원 상태를 데몬에서 직접 받는다. 고른 구성원만 알려 주면 된다.
            WorldLink::Web(web) => {
                let selected = self.model.selected.clone();
                web.update(cx, |web, cx| web.set_selected(selected, cx));
                return;
            }
        };
        let inputs: Vec<ActorInput> = self
            .model
            .members
            .iter()
            .map(|member| {
                let chat = self.model.chat(&member.id);
                let stream_line =
                    chat.map(|chat| last_nonempty_line(&chat.streaming).to_string()).unwrap_or_default();
                // 툴을 쓰는 중이면 가장 최근 툴 호출의 요약을 말풍선에 붙인다.
                let tool_summary = match (&member.status, chat) {
                    (nh_proto::MemberStatus::UsingTool { tool }, Some(chat)) => chat
                        .entries
                        .iter()
                        .rev()
                        .find_map(|entry| match &entry.body {
                            EntryBody::Tool(call) => Some(call),
                            _ => None,
                        })
                        .filter(|call| &*call.name == tool.as_str())
                        .map(|call| call.summary.to_string())
                        .unwrap_or_default(),
                    _ => String::new(),
                };
                ActorInput {
                    id: member.id.clone(),
                    name: member.name.clone(),
                    status: member.status.clone(),
                    stream_line,
                    tool_summary,
                }
            })
            .collect();
        let state = (inputs, self.model.selected.clone());
        if state != self.world_state {
            self.world_state = state.clone();
            world.update(cx, |world, _| world.set_state(state.0, state.1));
        }
    }

    fn apply_effect(&mut self, effect: Effect, cx: &mut Context<Self>) {
        match effect {
            Effect::Send(msg) => self.net.send(msg),
            Effect::AllReset => {
                self.panes.clear();
                self.resolving.clear();
            }
            Effect::ChatReset(member_id) => {
                let Some(chat) = self.model.chat(&member_id) else {
                    return;
                };
                let rows = chat.row_count();
                let streaming = chat.streaming.clone();
                let pane = self.pane(&member_id, cx);
                pane.expanded.clear();
                pane.scroller.update(cx, |scroller, cx| scroller.reset(rows, cx));
                pane.stream.update(cx, |stream, cx| stream.set_text(&streaming, cx));
            }
            Effect::RowsChanged { member_id, changed } => {
                let rows = self.model.chat(&member_id).map_or(0, |chat| chat.row_count());
                let pane = self.pane(&member_id, cx);
                pane.scroller.update(cx, |scroller, cx| {
                    let have = scroller.item_count();
                    if rows > have {
                        scroller.append(rows - have, cx);
                    } else if rows < have {
                        scroller.splice(rows..have, 0, cx);
                    }
                    // 바뀐 줄부터 끝까지는 내용이 밀렸을 수 있다. 보통은 마지막 한두 줄이다.
                    let from = changed.unwrap_or(rows.saturating_sub(1)).min(rows);
                    if from < rows {
                        scroller.remeasure_items(from..rows, cx);
                    }
                });
            }
            Effect::StreamAppended { member_id, text } => {
                let pane = self.pane(&member_id, cx);
                pane.stream.update(cx, |stream, cx| stream.push_str(&text, cx));
            }
            Effect::StreamCleared(member_id) => {
                let pane = self.pane(&member_id, cx);
                pane.stream.update(cx, |stream, cx| stream.set_text("", cx));
            }
            Effect::Profile { member_id, persona } => self.on_profile(&member_id, persona, cx),
        }
    }

    /// 구성원의 화면 상태. 없으면 지금 모델에 맞춰 만든다.
    fn pane(&mut self, member_id: &str, cx: &mut Context<Self>) -> &mut Pane {
        if !self.panes.contains_key(member_id) {
            let (rows, streaming) = self
                .model
                .chat(member_id)
                .map_or((0, String::new()), |chat| (chat.row_count(), chat.streaming.clone()));
            let pane = Pane {
                scroller: cx.new(|cx| MessageScrollerState::new(rows, cx)),
                stream: cx.new(|cx| TextViewState::markdown(&streaming, cx)),
                expanded: HashSet::new(),
            };
            self.panes.insert(member_id.to_string(), pane);
        }
        self.panes.get_mut(member_id).expect("방금 넣었다")
    }

    pub(crate) fn row_data(&self, member_id: &str, index: usize) -> RowData {
        let (Some(chat), Some(pane)) = (self.model.chat(member_id), self.panes.get(member_id)) else {
            return RowData::Missing;
        };
        match chat.entries.get(index) {
            Some(entry) => RowData::Entry { entry: entry.clone(), expanded: pane.expanded.contains(&entry.id) },
            None if index == chat.entries.len() && !chat.streaming.is_empty() => {
                RowData::Stream(pane.stream.clone())
            }
            None => RowData::Missing,
        }
    }

    pub(crate) fn toggle_tool(&mut self, member_id: &str, item_id: ItemId, cx: &mut Context<Self>) {
        let Some(pane) = self.panes.get_mut(member_id) else {
            return;
        };
        if !pane.expanded.remove(&item_id) {
            pane.expanded.insert(item_id);
        }
        let index = self
            .model
            .chat(member_id)
            .and_then(|chat| chat.entries.binary_search_by_key(&item_id, |e| e.id).ok());
        if let Some(index) = index {
            pane.scroller.update(cx, |scroller, cx| {
                scroller.remeasure_items(index..index + 1, cx);
            });
        }
        cx.notify();
    }

    pub(super) fn select_member(&mut self, member_id: &str, window: &mut Window, cx: &mut Context<Self>) {
        self.model.select(member_id);
        self.sync_world(cx);
        self.input.update(cx, |input, cx| input.focus(window, cx));
        cx.notify();
    }

    fn on_input_event(
        &mut self,
        input: &Entity<TextareaState>,
        event: &InputEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        // Shift+Enter 는 입력기가 줄바꿈으로 처리했다.
        let InputEvent::PressEnter { shift: false, .. } = event else {
            return;
        };
        let composing = input.update(cx, |input, cx| input.marked_text_range(window, cx).is_some());
        if !composing {
            self.send(window, cx);
            return;
        }
        // 한글 조합 중: 마지막 글자가 확정된 다음에 보낸다.
        cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(IME_COMMIT_WAIT).await;
            let _ = this.update_in(cx, |this, window, cx| this.send(window, cx));
        })
        .detach();
    }

    fn send(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(member_id) = self.model.selected.clone() else {
            return;
        };
        if !self.model.is_connected() {
            return;
        }
        let text = self.input.read(cx).value().trim().to_string();
        if text.is_empty() {
            return;
        }
        self.net.send(ClientMsg::SendMessage { member_id: member_id.clone(), text, new_task: false });
        self.input.update(cx, |input, cx| input.set_value("", window, cx));
        // 내가 보냈으면 맨 아래로 내려가 답을 따라간다.
        if let Some(pane) = self.panes.get(&member_id) {
            pane.scroller.update(cx, |scroller, cx| scroller.scroll_to_end(cx));
        }
        cx.notify();
    }

    fn interrupt(&mut self, cx: &mut Context<Self>) {
        if let Some(member_id) = self.model.selected.clone() {
            self.net.send(ClientMsg::Interrupt { member_id });
            cx.notify();
        }
    }

    /// 다음 턴부터 쓸 모델을 바꾼다. 턴이 도는 중이어도 보낸다(데몬이 다음 턴에 적용한다).
    pub(super) fn set_model(&mut self, member_id: &str, model: Option<String>, window: &mut Window, cx: &mut Context<Self>) {
        if self.model.is_connected() {
            self.net.send(ClientMsg::SetModel { member_id: member_id.to_string(), model });
        }
        // 메뉴가 닫힌 뒤에도 바로 이어서 칠 수 있게 입력 칸으로 돌아간다.
        self.input.update(cx, |input, cx| input.focus(window, cx));
        cx.notify();
    }

    fn resolve_permission(&mut self, member_id: &str, request_id: &str, allow: bool, cx: &mut Context<Self>) {
        if !self.model.is_connected() || !self.resolving.insert(request_id.to_string()) {
            return;
        }
        let decision = if allow {
            PermissionDecision::Allow
        } else {
            PermissionDecision::Deny { message: "사용자가 거절했습니다".into() }
        };
        self.net.send(ClientMsg::ResolvePermission {
            member_id: member_id.to_string(),
            request_id: request_id.to_string(),
            decision,
        });
        cx.notify();
    }

    fn render_banners(&self, p: Palette, cx: &mut Context<Self>) -> impl IntoElement {
        let offline = match &self.model.conn {
            ConnState::Connected => None,
            ConnState::Connecting => Some(format!("데몬에 연결하는 중 · {}", self.url)),
            ConnState::Disconnected { reason } => {
                Some(format!("데몬과 연결이 끊겼습니다. 다시 연결하는 중 · {} · {reason}", self.url))
            }
        };
        v_flex()
            .flex_none()
            .when_some(offline, |this, text| {
                this.child(
                    h_flex()
                        .gap_2()
                        .px_3()
                        .py_1p5()
                        .bg(p.warn.opacity(0.18))
                        .border_b_1()
                        .border_color(p.warn.opacity(0.5))
                        .text_sm()
                        .child(div().flex_none().size_2().rounded_full().bg(p.warn))
                        .child(div().flex_1().min_w_0().truncate().child(text)),
                )
            })
            .when_some(self.model.error.clone(), |this, text| {
                this.child(
                    h_flex()
                        .id("error-banner")
                        .gap_2()
                        .px_3()
                        .py_1p5()
                        .bg(p.danger.opacity(0.18))
                        .border_b_1()
                        .border_color(p.danger.opacity(0.5))
                        .text_sm()
                        .cursor_pointer()
                        .on_click(cx.listener(|this, _, _, cx| {
                            this.model.error = None;
                            cx.notify();
                        }))
                        .child(div().flex_1().min_w_0().child(text))
                        .child(div().flex_none().text_color(p.muted_fg).child("닫기")),
                )
            })
    }
}

impl Render for AppView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        v_flex()
            .size_full()
            .bg(p.bg)
            .text_color(p.fg)
            .border_l_1()
            .border_color(p.border)
            .child(self.render_banners(p, cx))
            .map(|this| match self.editor.is_some() {
                true => this.child(self.render_editor(p, window, cx)),
                false => this.child(self.render_chat(p, window, cx)),
            })
    }
}
