//! 고른 구성원의 채팅 판: 머리말, 대화 목록, 승인 카드, 입력.

use gpui_kit::component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::Textarea,
    menu::{DropdownMenu as _, PopupMenuItem},
    message_scroller::MessageScroller,
    text::TextView,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use nh_proto::{ItemId, Member, MemberStatus};

use super::{AppView, RowData, style::Palette};
use crate::model::{
    DEFAULT_MODEL_LABEL, Entry, EntryBody, Permission, ToolEntry, is_busy, model_change_pending, model_choice_label,
    status_label, status_tone, turn_label,
};

/// 펼친 카드에 보여 줄 결과 글자 수 상한. 넘으면 앞부분만 보인다.
const RESULT_PREVIEW_CHARS: usize = 6000;

/// 글을 코드 블록으로 감싼다. 글 안의 백틱 줄보다 긴 울타리를 쓴다.
fn code_block(lang: &str, text: &str) -> SharedString {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat(longest.max(2) + 1);
    format!("{fence}{lang}\n{text}\n{fence}").into()
}

fn preview(text: &str) -> (&str, bool) {
    match text.char_indices().nth(RESULT_PREVIEW_CHARS) {
        Some((end, _)) => (&text[..end], true),
        None => (text, false),
    }
}

fn centered_note(p: Palette, text: &'static str) -> Div {
    div().size_full().flex().items_center().justify_center().text_color(p.muted_fg).child(text)
}

fn status_pill(p: Palette, status: &MemberStatus) -> impl IntoElement {
    let tone = p.tone(status_tone(status));
    h_flex()
        .flex_none()
        .gap_1p5()
        .px_2()
        .py_0p5()
        .rounded_full()
        .bg(tone.opacity(0.15))
        .text_sm()
        .text_color(tone)
        .child(div().size_2().rounded_full().bg(tone))
        .child(status_label(status))
}

impl AppView {
    pub(super) fn render_chat(&mut self, p: Palette, _window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let Some(member) = self.model.selected_member().cloned() else {
            let note = if self.model.is_connected() { "구성원이 없습니다" } else { "데몬을 기다리는 중" };
            return centered_note(p, note).flex_1().into_any_element();
        };
        let busy = is_busy(&member.status);
        let connected = self.model.is_connected();
        let chat = self.model.chat(&member.id);
        let loaded = chat.is_some_and(|chat| chat.loaded);
        let rows = chat.map_or(0, |chat| chat.row_count());
        let permissions: Vec<Permission> = chat.map(|chat| chat.permissions.clone()).unwrap_or_default();
        let last_turn = chat.and_then(|chat| chat.last_turn.as_ref()).map(turn_label);

        let body = if !loaded {
            centered_note(p, "기록을 불러오는 중").into_any_element()
        } else if rows == 0 {
            centered_note(p, "아직 대화가 없습니다").into_any_element()
        } else {
            let scroller = self.pane(&member.id, cx).scroller.clone();
            let view = cx.entity();
            let member_id = member.id.clone();
            MessageScroller::new(
                ElementId::Name(format!("chat-{}", member.id).into()),
                scroller,
                move |index, _window, cx| render_row(&view, &member_id, index, cx),
            )
            .with_jump_button_label("맨 아래로")
            .with_row_style(StyleRefinement::default().pb_3())
            .into_any_element()
        };

        v_flex()
            .flex_1()
            .min_h_0()
            .child(render_header(p, &member, last_turn, self.render_model_picker(&member, cx), self.render_edit_button(&member, cx)))
            .child(div().flex_1().min_h_0().child(body))
            .when(!permissions.is_empty(), |this| {
                this.child(v_flex().flex_none().gap_2().px_3().pt_2().children(
                    permissions.iter().map(|permission| self.render_permission(p, &member.id, permission, cx)),
                ))
            })
            .child(
                h_flex()
                    .flex_none()
                    .items_end()
                    .gap_2()
                    .p_3()
                    .child(div().flex_1().min_w_0().child(Textarea::new(&self.input)))
                    .when(busy, |this| {
                        this.child(
                            Button::new("interrupt")
                                .danger()
                                .label("중단")
                                .disabled(!connected)
                                .on_click(cx.listener(|this, _, _, cx| this.interrupt(cx))),
                        )
                    })
                    .child(
                        Button::new("send")
                            .primary()
                            .label("전송")
                            .disabled(!connected)
                            .on_click(cx.listener(|this, _, window, cx| this.send(window, cx))),
                    ),
            )
            .into_any_element()
    }

    /// 머리말의 "편집" 단추. 구성원 편집 판을 연다.
    fn render_edit_button(&self, member: &Member, cx: &mut Context<Self>) -> AnyElement {
        let member_id = member.id.clone();
        Button::new("edit-member")
            .ghost()
            .xsmall()
            .label("편집")
            .on_click(cx.listener(move |this, _, window, cx| this.open_editor(Some(&member_id), window, cx)))
            .into_any_element()
    }

    /// 머리말의 모델 고르기. 누르면 "기본값"과 데몬이 준 목록이 뜬다.
    fn render_model_picker(&self, member: &Member, cx: &mut Context<Self>) -> AnyElement {
        let models = self.model.models.clone();
        let choice = member.model_choice.clone();
        let label = model_choice_label(&models, choice.as_deref());
        let view = cx.entity();
        let member_id = member.id.clone();

        Button::new("model-picker")
            .ghost()
            .xsmall()
            .label(label)
            .dropdown_caret(true)
            .dropdown_menu(move |menu, _, _| {
                let item = |label: String, id: Option<String>| {
                    let view = view.clone();
                    let member_id = member_id.clone();
                    let checked = id == choice;
                    PopupMenuItem::new(label).checked(checked).on_click(move |_, window, cx| {
                        view.update(cx, |this, cx| this.set_model(&member_id, id.clone(), window, cx));
                    })
                };
                let mut menu = menu.item(item(DEFAULT_MODEL_LABEL.to_string(), None));
                for option in &models {
                    menu = menu.item(item(option.label.clone(), Some(option.id.clone())));
                }
                // 목록에 없는 모델을 쓰고 있으면 그것도 보여 준다(설정 파일에서 온 값일 수 있다).
                if let Some(current) = choice.as_ref().filter(|id| !models.iter().any(|option| &option.id == *id)) {
                    menu = menu.item(item(current.clone(), Some(current.clone())));
                }
                menu
            })
            .into_any_element()
    }

    fn render_permission(
        &self,
        p: Palette,
        member_id: &str,
        permission: &Permission,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let sent = self.resolving.contains(&permission.request_id);
        let connected = self.model.is_connected();
        let on_answer = |allow: bool| {
            let member_id = member_id.to_string();
            let request_id = permission.request_id.clone();
            cx.listener(move |this, _, _, cx| this.resolve_permission(&member_id, &request_id, allow, cx))
        };
        let allow = on_answer(true);
        let deny = on_answer(false);
        let key = SharedString::from(permission.request_id.clone());

        v_flex()
            .gap_2()
            .p_3()
            .rounded_lg()
            .border_1()
            .border_color(p.warn)
            .bg(p.warn.opacity(0.1))
            .child(
                h_flex()
                    .gap_2()
                    .child(div().flex_none().size_2().rounded_full().bg(p.warn))
                    .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).text_color(p.warn).child("승인 요청"))
                    .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child(SharedString::from(permission.tool_name.clone())))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .truncate()
                            .text_color(p.muted_fg)
                            .child(SharedString::from(permission.summary.clone())),
                    ),
            )
            .child(
                div()
                    .id(ElementId::from((key.clone(), 0usize)))
                    .max_h_40()
                    .overflow_y_scroll()
                    .child(TextView::markdown(ElementId::from((key.clone(), 1usize)), code_block("json", &permission.input))),
            )
            .child(
                h_flex()
                    .gap_2()
                    .justify_end()
                    .child(
                        Button::new(ElementId::from((key.clone(), 2usize)))
                            .outline()
                            .label("거절")
                            .disabled(sent || !connected)
                            .on_click(deny),
                    )
                    .child(
                        Button::new(ElementId::from((key, 3usize)))
                            .primary()
                            .label("허용")
                            .loading(sent)
                            .disabled(sent || !connected)
                            .on_click(allow),
                    ),
            )
            .into_any_element()
    }
}

fn render_header(
    p: Palette,
    member: &Member,
    last_turn: Option<String>,
    picker: AnyElement,
    edit: AnyElement,
) -> impl IntoElement {
    let mut details = Vec::new();
    if let Some(model) = &member.model {
        details.push(format!("최근 응답 {model}"));
    }
    details.push(member.cwd.clone());
    if let Some(last_turn) = last_turn {
        details.push(last_turn);
    }
    let failure = match &member.status {
        MemberStatus::Failed { message } => Some(message.clone()),
        _ => None,
    };

    v_flex()
        .flex_none()
        .gap_0p5()
        .px_3()
        .py_2()
        .border_b_1()
        .border_color(p.border)
        .child(
            h_flex()
                .gap_2()
                .child(div().flex_none().text_lg().font_weight(FontWeight::SEMIBOLD).child(member.name.clone()))
                .child(div().flex_1().min_w_0().truncate().text_color(p.muted_fg).child(member.role.clone()))
                .child(div().flex_none().child(edit))
                .child(status_pill(p, &member.status)),
        )
        .child(
            h_flex()
                .gap_1p5()
                .text_xs()
                .text_color(p.muted_fg)
                .child(div().flex_none().child("모델"))
                .child(div().flex_none().child(picker))
                // 고른 모델이 마지막으로 답한 모델과 다르면 아직 적용 전이다.
                .when(model_change_pending(member), |this| {
                    this.child(div().flex_none().text_color(p.warn).child("다음 메시지부터"))
                })
                .child(div().flex_1().min_w_0().truncate().child(details.join(" · "))),
        )
        .when_some(failure, |this, message| this.child(div().text_sm().text_color(p.danger).child(message)))
}

/// 가상 목록이 보이는 줄마다 부른다. 뷰를 잠깐 읽어 그 줄에 필요한 것만 꺼낸다.
fn render_row(view: &Entity<AppView>, member_id: &str, index: usize, cx: &mut App) -> AnyElement {
    let p = Palette::of(cx);
    match view.read(cx).row_data(member_id, index) {
        RowData::Entry { entry, expanded } => {
            // 넘긴 일 카드에는 사람 이름이 들어간다. 그 줄에서만 이름을 찾아 둔다.
            let names = match &entry.body {
                EntryBody::Handoff { from, to, .. } => {
                    let model = &view.read(cx).model;
                    let from = from.as_ref().map_or_else(|| "사용자".to_string(), |id| model.member_name(id));
                    Some((from, model.member_name(to)))
                }
                _ => None,
            };
            render_entry(p, view, member_id, entry, expanded, names)
        }
        RowData::Stream(stream) => div().w_full().child(TextView::new(&stream)).into_any_element(),
        RowData::Missing => div().into_any_element(),
    }
}

fn render_entry(
    p: Palette,
    view: &Entity<AppView>,
    member_id: &str,
    entry: Entry,
    expanded: bool,
    names: Option<(String, String)>,
) -> AnyElement {
    let id = entry.id;
    match entry.body {
        EntryBody::User { text } => h_flex()
            .w_full()
            .justify_end()
            .child(
                div()
                    .max_w(relative(0.8))
                    .px_3()
                    .py_2()
                    .rounded_xl()
                    .bg(p.user_bubble)
                    .text_color(p.user_fg)
                    .child(SharedString::from(text)),
            )
            .into_any_element(),
        EntryBody::Assistant { text } => div()
            .w_full()
            .child(TextView::markdown(("answer", id as u64), SharedString::from(text)))
            .into_any_element(),
        EntryBody::Notice { level, text } => {
            let color = p.notice(level);
            h_flex()
                .w_full()
                .justify_center()
                .child(
                    div()
                        .max_w(relative(0.9))
                        .px_2p5()
                        .py_0p5()
                        .rounded_full()
                        .bg(color.opacity(0.12))
                        .text_xs()
                        .text_color(color)
                        .child(SharedString::from(text)),
                )
                .into_any_element()
        }
        EntryBody::Tool(tool) => render_tool(p, view, member_id, id, tool, expanded),
        EntryBody::Handoff { task_id, text, result, .. } => {
            let (from, to) = names.unwrap_or_default();
            let (shown, clipped) = preview(&text);
            let color = if result { p.ok } else { p.working };
            let kind = if result { "돌아온 결과" } else { "맡긴 일" };
            v_flex()
                .w_full()
                .gap_1()
                .px_3()
                .py_2()
                .rounded_lg()
                .border_1()
                .border_color(color.opacity(0.6))
                .bg(color.opacity(0.08))
                .child(
                    h_flex()
                        .gap_2()
                        .text_sm()
                        .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).text_color(color).child(kind))
                        .child(div().flex_1().min_w_0().truncate().child(format!("{from} → {to}")))
                        .child(div().flex_none().text_xs().text_color(p.muted_fg).child(format!("업무 #{task_id}"))),
                )
                .child(TextView::markdown(("handoff", id as u64), SharedString::from(shown.to_string())))
                .when(clipped, |this| this.child(div().text_xs().text_color(p.muted_fg).child("일부만 표시")))
                .into_any_element()
        }
    }
}

fn render_tool(
    p: Palette,
    view: &Entity<AppView>,
    member_id: &str,
    id: ItemId,
    tool: ToolEntry,
    expanded: bool,
) -> AnyElement {
    let (state_color, state_label) = match &tool.result {
        None => (p.working, "실행 중"),
        Some(result) if result.is_error => (p.danger, "오류"),
        Some(_) => (p.ok, "완료"),
    };
    let is_error = tool.result.as_ref().is_some_and(|result| result.is_error);
    let view = view.clone();
    let member_id = member_id.to_string();

    v_flex()
        .w_full()
        .rounded_lg()
        .border_1()
        .border_color(if is_error { p.danger.opacity(0.6) } else { p.border })
        .bg(p.raised.opacity(0.35))
        .overflow_hidden()
        .child(
            h_flex()
                .id(("tool-head", id as u64))
                .gap_2()
                .px_3()
                .py_1p5()
                .cursor_pointer()
                .hover(|style| style.bg(p.hover))
                .on_click(move |_, _, cx| view.update(cx, |this, cx| this.toggle_tool(&member_id, id, cx)))
                .child(div().flex_none().w_3().text_color(p.muted_fg).child(if expanded { "▾" } else { "▸" }))
                .child(div().flex_none().font_weight(FontWeight::SEMIBOLD).child(SharedString::from(tool.name.clone())))
                .child(
                    div()
                        .flex_1()
                        .min_w_0()
                        .truncate()
                        .text_sm()
                        .text_color(p.muted_fg)
                        .child(SharedString::from(tool.summary.clone())),
                )
                .child(
                    h_flex()
                        .flex_none()
                        .gap_1p5()
                        .text_xs()
                        .text_color(state_color)
                        .child(div().size_2().rounded_full().bg(state_color))
                        .child(state_label),
                ),
        )
        .when(expanded, |this| {
            this.child(
                v_flex()
                    .gap_1()
                    .px_3()
                    .pb_3()
                    .pt_1()
                    .border_t_1()
                    .border_color(p.border)
                    .child(div().text_xs().text_color(p.muted_fg).child("입력"))
                    .child(TextView::markdown(("tool-input", id as u64), code_block("json", &tool.input)))
                    .map(|this| match &tool.result {
                        None => this.child(div().text_xs().text_color(p.working).child("결과를 기다리는 중")),
                        Some(result) => {
                            let (shown, clipped) = preview(&result.text);
                            let mut label = String::from(if result.is_error { "결과 (오류)" } else { "결과" });
                            if result.truncated || clipped {
                                label.push_str(" · 일부만 표시");
                            }
                            this.child(
                                div()
                                    .text_xs()
                                    .text_color(if result.is_error { p.danger } else { p.muted_fg })
                                    .child(label),
                            )
                            .child(TextView::markdown(("tool-result", id as u64), code_block("", shown)))
                        }
                    }),
            )
        })
        .into_any_element()
}

#[cfg(test)]
mod tests {
    // `super::*` 는 GPUI 의 `test` 매크로까지 끌고 와 `#[test]` 를 가린다. 필요한 것만 가져온다.
    use super::{RESULT_PREVIEW_CHARS, code_block, preview};

    #[test]
    fn 코드_울타리는_본문의_백틱보다_길다() {
        assert_eq!(code_block("json", "{}").as_ref(), "```json\n{}\n```");
        let wrapped = code_block("", "앞\n```rust\nfn x() {}\n```\n뒤");
        assert!(wrapped.starts_with("````\n"));
        assert!(wrapped.ends_with("\n````"));
    }

    #[test]
    fn 긴_결과는_글자_경계에서_자른다() {
        let short = "가나다";
        assert_eq!(preview(short), (short, false));
        let long = "한".repeat(RESULT_PREVIEW_CHARS + 10);
        let (shown, clipped) = preview(&long);
        assert!(clipped);
        assert_eq!(shown.chars().count(), RESULT_PREVIEW_CHARS);
    }
}
