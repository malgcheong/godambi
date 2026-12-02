//! 창의 뿌리.
//!
//! 기본은 창 전체에 웹 화면 하나만 띄운다. 방, 채팅, 구성원, 편집이 모두 그 페이지 안에 있다.
//! `NH_UI=classic` 이면 예전처럼 월드, 구성원 띠, 채팅을 GPUI 로 나란히 놓는다.
//!
//! 월드는 매 프레임 다시 그린다. 띠와 채팅은 `cached` 로 올려, 월드가 다시 그려져도
//! 자기 내용이 바뀌지 않았으면 다시 만들지 않게 한다.

use gpui_kit::component::{h_flex, v_flex};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;

use super::{AppView, WorldLink, style::Palette, web_world::WebWorld, world_view::WorldView};

/// `pixel` 이면 예전 픽셀 지도를 쓴다. 기본은 웹(3D) 월드.
const WORLD_ENV: &str = "NH_WORLD";

/// `classic` 이면 예전 GPUI 화면(월드 옆에 채팅과 띠)을 쓴다. 기본은 창 전체가 웹 화면이다.
const UI_ENV: &str = "NH_UI";

/// 채팅 판 너비(논리 픽셀).
const CHAT_WIDTH: f32 = 520.0;
/// 구성원 띠 높이(논리 픽셀).
pub(super) const STRIP_HEIGHT: f32 = 84.0;

pub struct Shell {
    /// 창 전체를 웹 화면에 내주는가.
    full_web: bool,
    world: WorldLink,
    app: Entity<AppView>,
    strip: Entity<MemberStrip>,
}

impl Shell {
    pub fn new(url: String, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let world = if std::env::var(WORLD_ENV).is_ok_and(|kind| kind.trim().eq_ignore_ascii_case("pixel")) {
            WorldLink::Pixel(cx.new(WorldView::new))
        } else {
            WorldLink::Web(cx.new(|cx| WebWorld::new(&url, window, cx)))
        };
        let app = cx.new(|cx| AppView::new(url, world.clone(), window, cx));
        let strip = cx.new(|cx| MemberStrip::new(app.clone(), cx));
        let classic = std::env::var(UI_ENV).is_ok_and(|kind| kind.trim().eq_ignore_ascii_case("classic"));
        let full_web = !classic && matches!(world, WorldLink::Web(_));
        Self { full_web, world, app, strip }
    }
}

impl Render for Shell {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        if let (true, WorldLink::Web(world)) = (self.full_web, &self.world) {
            return div().size_full().bg(p.bg).child(world.clone()).into_any_element();
        }
        h_flex()
            .size_full()
            .items_stretch()
            .bg(p.bg)
            .text_color(p.fg)
            .child(
                v_flex()
                    .flex_1()
                    .min_w_0()
                    .h_full()
                    .child(div().flex_1().min_h_0().w_full().map(|this| match &self.world {
                        WorldLink::Pixel(world) => this.child(world.clone()),
                        WorldLink::Web(world) => this.child(world.clone()),
                    }))
                    .child(
                        self.strip
                            .clone()
                            .cached(StyleRefinement::default().flex_none().w_full().h(px(STRIP_HEIGHT))),
                    ),
            )
            .child(self.app.clone().cached(StyleRefinement::default().flex_none().w(px(CHAT_WIDTH)).h_full()))
            .into_any_element()
    }
}

/// 월드 아래의 구성원 띠. 내용은 채팅 뷰의 모델에서 읽는다.
pub struct MemberStrip {
    app: Entity<AppView>,
    _subscription: Subscription,
}

impl MemberStrip {
    fn new(app: Entity<AppView>, cx: &mut Context<Self>) -> Self {
        // 모델이 바뀌면 띠도 다시 그린다.
        let subscription = cx.observe(&app, |_, _, cx| cx.notify());
        Self { app, _subscription: subscription }
    }
}

impl Render for MemberStrip {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = Palette::of(cx);
        let app = self.app.clone();
        self.app.read(cx).render_strip(p, app)
    }
}
