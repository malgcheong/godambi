//! 월드 아래의 띠: 구성원 고르기, 상태, 컨텍스트 사용률, 5시간 / 7일 사용량.
//! 지도를 보지 않아도 여기서 다 알 수 있어야 한다.

use std::time::{SystemTime, UNIX_EPOCH};

use gpui_kit::component::{
    Sizable as _,
    button::{Button, ButtonVariants as _},
    h_flex, v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use nh_proto::{Member, RateLimitInfo};

use super::{AppView, style::Palette};
use crate::model::{percent, remaining_label, status_label, status_tone};

/// 구성원 칸의 너비. 사람이 많으면 좁아지고, 적으면 이 너비까지만 넓어진다.
const CHIP_MAX_WIDTH: f32 = 190.0;
const CHIP_MIN_WIDTH: f32 = 88.0;
const USAGE_WIDTH: f32 = 210.0;

/// 가는 막대 게이지. `ratio` 가 없으면 빈 막대.
fn gauge(p: Palette, ratio: Option<f32>) -> impl IntoElement {
    let fill = ratio.map(|r| r.clamp(0.0, 1.0));
    div().flex_1().min_w_0().h_1().rounded_full().bg(p.raised).overflow_hidden().when_some(fill, |this, fill| {
        this.child(div().h_full().w(relative(fill)).rounded_full().bg(p.gauge(fill)))
    })
}

fn gauge_line(p: Palette, label: &'static str, label_width: f32, ratio: Option<f32>) -> impl IntoElement {
    h_flex()
        .gap_2()
        .text_xs()
        .text_color(p.muted_fg)
        .when(!label.is_empty(), |this| this.child(div().flex_none().w(px(label_width)).child(label)))
        .child(gauge(p, ratio))
        .child(div().flex_none().w_9().flex().justify_end().child(ratio.map_or("–".to_string(), percent)))
}

impl AppView {
    pub(super) fn render_strip(&self, p: Palette, handle: Entity<AppView>) -> AnyElement {
        let selected = self.model.selected.as_deref();
        h_flex()
            .size_full()
            .items_stretch()
            .bg(p.panel)
            .border_t_1()
            .border_color(p.border)
            .child(
                h_flex()
                    .id("members")
                    .flex_1()
                    .min_w_0()
                    .overflow_x_scroll()
                    .items_center()
                    .gap_1()
                    .px_2()
                    .children(self.model.members.iter().enumerate().map(|(index, member)| {
                        self.render_chip(p, index, member, selected == Some(member.id.as_str()), handle.clone())
                    }))
                    .when(self.model.members.is_empty(), |this| {
                        this.child(div().px_2().text_sm().text_color(p.muted_fg).child("구성원 없음"))
                    })
                    .when(self.model.is_connected(), |this| {
                        let handle = handle.clone();
                        this.child(div().flex_none().child(Button::new("add-member").ghost().small().label("＋").on_click(
                            move |_, window, cx| handle.update(cx, |this, cx| this.open_editor(None, window, cx)),
                        )))
                    }),
            )
            .when_some(self.model.rate_limit.clone(), |this, info| this.child(render_usage(p, &info)))
            .into_any_element()
    }

    fn render_chip(&self, p: Palette, index: usize, member: &Member, selected: bool, handle: Entity<AppView>) -> AnyElement {
        let tone = p.tone(status_tone(&member.status));
        let ratio = member.context.and_then(|context| context.ratio());
        let waiting = self.model.chat(&member.id).map_or(0, |chat| chat.permissions.len());
        let member_id = member.id.clone();

        v_flex()
            .id(("member", index))
            .flex_1()
            .min_w(px(CHIP_MIN_WIDTH))
            .max_w(px(CHIP_MAX_WIDTH))
            .gap_1()
            .px_2()
            .py_1p5()
            .rounded_md()
            .cursor_pointer()
            .when(selected, |this| this.bg(p.selected))
            .when(!selected, |this| this.hover(|style| style.bg(p.hover)))
            .on_click(move |_, window, cx| {
                handle.update(cx, |this, cx| this.select_member(&member_id, window, cx));
            })
            .child(
                h_flex()
                    .gap_1p5()
                    .child(div().flex_none().size_2().rounded_full().bg(tone))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_sm()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(member.name.clone()),
                    )
                    .when(waiting > 0, |this| {
                        this.child(
                            div()
                                .flex_none()
                                .px_1()
                                .rounded_sm()
                                .bg(p.warn.opacity(0.2))
                                .text_xs()
                                .text_color(p.warn)
                                .child(format!("승인 {waiting}")),
                        )
                    }),
            )
            .child(div().truncate().text_xs().text_color(tone).child(status_label(&member.status)))
            // 칸이 좁아질 수 있어 이름은 붙이지 않는다. 막대와 퍼센트가 컨텍스트 사용률이다.
            .child(gauge_line(p, "", 0.0, ratio))
            .into_any_element()
    }
}

fn render_usage(p: Palette, info: &RateLimitInfo) -> impl IntoElement {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
    let resets = info.resets_at.and_then(|at| remaining_label(at, now));
    // "allowed" 가 아니면 원문을 그대로 보여 준다(한도 도달 등).
    let blocked = (info.status != "allowed").then(|| info.status.clone());
    let note = match (blocked, resets) {
        (Some(status), _) => Some((format!("상태: {status}"), p.warn)),
        (None, Some(left)) => Some((format!("{left} 뒤 초기화"), p.muted_fg)),
        (None, None) => None,
    };
    v_flex()
        .flex_none()
        .w(px(USAGE_WIDTH))
        .justify_center()
        .gap_1()
        .px_3()
        .border_l_1()
        .border_color(p.border)
        .child(gauge_line(p, "5시간", 36.0, info.five_hour))
        .child(gauge_line(p, "7일", 36.0, info.seven_day))
        .when(info.fable.is_some(), |this| this.child(gauge_line(p, "Fable", 36.0, info.fable)))
        .when_some(note, |this, (text, color)| this.child(div().truncate().text_xs().text_color(color).child(text)))
}
