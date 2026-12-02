//! 고담비 화면. 왼쪽에 월드(2D 지도), 오른쪽에 채팅.
// 배포판에서는 콘솔 창을 띄우지 않는다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod model;
mod net;
mod notify;
mod open_url;
mod titlebar;
mod ui;
mod world;

use gpui_kit::component::{Theme, ThemeMode};
use gpui_kit::*;

pub const WINDOW_TITLE: &str = "고담비";

fn main() {
    gpui_kit::application().with_assets(gpui_kit::assets::Assets).run(|cx: &mut App| {
        gpui_kit::init(cx);
        Theme::change(ThemeMode::Dark, None, cx);

        let bounds = Bounds::centered(None, size(px(1440.0), px(860.0)), cx);
        gpui_kit::open_window(
            WindowOptions {
                window_bounds: Some(WindowBounds::Windowed(bounds)),
                window_min_size: Some(size(px(900.0), px(560.0))),
                titlebar: Some(TitlebarOptions { title: Some(WINDOW_TITLE.into()), ..Default::default() }),
                ..Default::default()
            },
            cx,
            |window, cx| cx.new(|cx| ui::Shell::new(net::daemon_url(), window, cx)),
        )
        .expect("창을 열지 못함");
        // 창 하나짜리 앱: 창을 닫으면 끝낸다.
        cx.on_window_closed(|cx, _| {
            if cx.windows().is_empty() {
                cx.quit();
            }
        })
        .detach();
        cx.activate(true);
    });
}
