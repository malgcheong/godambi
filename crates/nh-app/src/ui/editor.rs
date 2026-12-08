//! 구성원 편집 판. 채팅 판 자리에 뜬다.
//!
//! 이름, 역할, 작업 폴더, 모델, 승인 방식, 생김새, 말풍선 한마디, 성격 글을 고치고
//! 구성원을 더하거나 빼거나 자리 순서를 바꾼다. 저장은 데몬이 하고, 결과는 데몬의 답으로 안다.

use gpui_kit::component::{
    Disableable as _, Sizable as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    input::{Textarea, TextareaState},
    menu::{DropdownMenu as _, PopupMenuItem},
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::*;
use nh_proto::{Approval, BUBBLE_KEYS, ClientMsg, Look, Member, MemberEdit, MemberId};

use super::{AppView, style::Palette};
use crate::model::{DEFAULT_MODEL_LABEL, model_choice_label};

/// 고를 수 있는 머리 모양(데몬에 보내는 이름, 화면에 보이는 이름).
const HAIR_STYLES: [(&str, &str); 7] = [
    ("short", "짧은 머리"),
    ("long", "긴 머리"),
    ("bob", "단발"),
    ("perm", "파마"),
    ("bun", "올림머리"),
    ("spiky", "삐죽 머리"),
    ("baby", "아기 머리"),
];

/// 말풍선 열쇠마다 보일 이름. 순서는 `nh_proto::BUBBLE_KEYS` 와 같다.
const BUBBLE_LABELS: [&str; 8] = ["꺼져 있을 때", "한가할 때", "생각할 때", "답할 때", "읽을 때", "일할 때", "승인 기다릴 때", "실패했을 때"];

/// 새 구성원의 처음 생김새.
fn starter_look() -> Look {
    Look {
        skin: "#f2c9a4".into(),
        hair: "#4a2f1e".into(),
        hair_style: "short".into(),
        top: "#5b86c9".into(),
        bottom: "#424e68".into(),
        shoes: "#4a3b33".into(),
        long_sleeves: true,
        glasses: false,
        height: 1.0,
        props: Vec::new(),
        species: None,
    }
}

pub(crate) struct EditorState {
    /// 고치는 구성원. 없으면 새로 만드는 중이다.
    member_id: Option<MemberId>,
    id: Entity<TextareaState>,
    name: Entity<TextareaState>,
    role: Entity<TextareaState>,
    cwd: Entity<TextareaState>,
    model: Option<String>,
    approval: Approval,
    skin: Entity<TextareaState>,
    hair: Entity<TextareaState>,
    top: Entity<TextareaState>,
    bottom: Entity<TextareaState>,
    shoes: Entity<TextareaState>,
    height: Entity<TextareaState>,
    hair_style: String,
    long_sleeves: bool,
    glasses: bool,
    /// 소품(웹 화면에서 고른다). 여기서는 고치지 않고 그대로 돌려준다.
    props: Vec<String>,
    /// 동물 종류(웹 화면에서 고른다). 그대로 돌려준다.
    species: Option<String>,
    /// `BUBBLE_KEYS` 순서대로.
    bubbles: Vec<Entity<TextareaState>>,
    persona: Entity<TextareaState>,
    /// 데몬에서 받은 성격 글. 다음에 그릴 때 입력 칸에 넣는다.
    pending_persona: Option<String>,
    /// 성격 글을 받았는가. 받기 전에 저장하면 성격 글은 건드리지 않는다.
    persona_ready: bool,
    saving: bool,
    confirm_remove: bool,
    error: Option<String>,
}

fn field(
    value: &str,
    placeholder: &'static str,
    lines: (usize, usize),
    window: &mut Window,
    cx: &mut Context<AppView>,
) -> Entity<TextareaState> {
    let state = cx.new(|cx| {
        TextareaState::new(window, cx)
            .auto_grow(lines.0, lines.1)
            // 한 줄짜리 칸에서는 Enter 가 줄을 바꾸지 않게 한다.
            .submit_on_enter(lines.1 == 1)
            .placeholder(placeholder)
    });
    if !value.is_empty() {
        state.update(cx, |state, cx| state.set_value(value, window, cx));
    }
    state
}

fn value(state: &Entity<TextareaState>, cx: &App) -> String {
    state.read(cx).value().trim().to_string()
}

/// `#rrggbb` 를 색으로. 모양이 다르면 `None`.
fn parse_color(text: &str) -> Option<u32> {
    let hex = text.strip_prefix('#')?;
    (hex.len() == 6).then(|| u32::from_str_radix(hex, 16).ok()).flatten()
}

fn row(p: Palette, label: &'static str, content: impl IntoElement) -> Div {
    h_flex()
        .gap_2()
        .items_start()
        .child(div().flex_none().w(px(96.0)).pt_1p5().text_sm().text_color(p.muted_fg).child(label))
        .child(div().flex_1().min_w_0().child(content))
}

fn section(p: Palette, title: &'static str) -> Div {
    div().pt_3().pb_1().text_sm().font_weight(FontWeight::SEMIBOLD).text_color(p.fg).child(title)
}

impl AppView {
    /// 편집 판을 연다. `member_id` 가 없으면 새 구성원을 만든다.
    pub(super) fn open_editor(&mut self, member_id: Option<&str>, window: &mut Window, cx: &mut Context<Self>) {
        let existing: Option<Member> = member_id.and_then(|id| self.model.member(id).cloned());
        let look = existing.as_ref().and_then(|m| m.look.clone()).unwrap_or_else(starter_look);
        // 새 구성원은 지금 고른 사람과 같은 작업 폴더에서 시작한다.
        let cwd = existing
            .as_ref()
            .map(|m| m.cwd.clone())
            .or_else(|| self.model.selected_member().map(|m| m.cwd.clone()))
            .unwrap_or_default();
        let bubbles = BUBBLE_KEYS
            .iter()
            .map(|key| {
                let text = existing.as_ref().and_then(|m| m.bubbles.get(*key)).cloned().unwrap_or_default();
                field(&text, "비워 두면 기본 표시", (1, 1), window, cx)
            })
            .collect();
        let is_new = existing.is_none();
        let state = EditorState {
            member_id: existing.as_ref().map(|m| m.id.clone()),
            id: field(existing.as_ref().map_or("", |m| &m.id), "영문 소문자, 숫자, -, _", (1, 1), window, cx),
            name: field(existing.as_ref().map_or("", |m| &m.name), "화면에 보일 이름", (1, 1), window, cx),
            role: field(existing.as_ref().map_or("", |m| &m.role), "맡은 일 한 줄", (1, 1), window, cx),
            cwd: field(&cwd, "작업 폴더(절대 경로)", (1, 1), window, cx),
            model: existing.as_ref().and_then(|m| m.model_choice.clone()),
            approval: existing.as_ref().map_or(Approval::Ask, |m| m.approval),
            skin: field(&look.skin, "#rrggbb", (1, 1), window, cx),
            hair: field(&look.hair, "#rrggbb", (1, 1), window, cx),
            top: field(&look.top, "#rrggbb", (1, 1), window, cx),
            bottom: field(&look.bottom, "#rrggbb", (1, 1), window, cx),
            shoes: field(&look.shoes, "#rrggbb", (1, 1), window, cx),
            height: field(&format!("{}", look.height), "어른 1.0, 아이는 0.4 ~ 0.7", (1, 1), window, cx),
            hair_style: look.hair_style,
            long_sleeves: look.long_sleeves,
            glasses: look.glasses,
            props: look.props,
            species: look.species,
            bubbles,
            persona: field(
                "",
                if is_new { "비워 두면 기본 글을 써 줍니다" } else { "성격 글을 불러오는 중" },
                (8, 22),
                window,
                cx,
            ),
            pending_persona: None,
            persona_ready: is_new,
            saving: false,
            confirm_remove: false,
            error: None,
        };
        if let Some(id) = &state.member_id {
            self.net.send(ClientMsg::GetMemberProfile { member_id: id.clone() });
        }
        self.model.error = None;
        self.editor = Some(state);
        cx.notify();
    }

    pub(super) fn close_editor(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.editor = None;
        self.input.update(cx, |input, cx| input.focus(window, cx));
        cx.notify();
    }

    /// 데몬에서 성격 글이 왔다. 저장을 기다리던 중이었다면 저장이 끝난 것이다.
    pub(super) fn on_profile(&mut self, member_id: &str, persona: String, cx: &mut Context<Self>) {
        let Some(editor) = &mut self.editor else { return };
        let editing = editor.member_id.as_deref().map(str::to_owned).unwrap_or_else(|| value(&editor.id, cx));
        if editing != member_id {
            return;
        }
        if editor.saving {
            self.editor = None;
            self.model.select(member_id);
            self.sync_world(cx);
        } else {
            editor.pending_persona = Some(persona);
            editor.persona_ready = true;
        }
        cx.notify();
    }

    /// 데몬이 오류를 알려 왔다. 저장하던 중이었다면 편집 판에 띄운다.
    pub(super) fn on_editor_error(&mut self) {
        if let Some(editor) = &mut self.editor
            && editor.saving
            && let Some(message) = self.model.error.take()
        {
            editor.saving = false;
            editor.error = Some(message);
        }
    }

    fn save_editor(&mut self, cx: &mut Context<Self>) {
        let connected = self.model.is_connected();
        let Some(editor) = &mut self.editor else { return };
        if !connected {
            editor.error = Some("데몬에 붙어 있지 않아 저장할 수 없습니다".into());
            return cx.notify();
        }
        let Ok(height) = value(&editor.height, cx).parse::<f32>() else {
            editor.error = Some("키는 숫자로 적어야 합니다 (예: 1.0)".into());
            return cx.notify();
        };
        let id = editor.member_id.clone().unwrap_or_else(|| value(&editor.id, cx));
        let bubbles = BUBBLE_KEYS
            .iter()
            .zip(&editor.bubbles)
            .map(|(key, state)| ((*key).to_string(), value(state, cx)))
            .filter(|(_, text)| !text.is_empty())
            .collect();
        let persona = value(&editor.persona, cx);
        let member = MemberEdit {
            id,
            name: value(&editor.name, cx),
            role: value(&editor.role, cx),
            cwd: value(&editor.cwd, cx),
            // GPUI 창은 AI 도구를 고르지 않는다. 있던 값을 그대로 둔다.
            engine: None,
            model: editor.model.clone(),
            approval: editor.approval,
            // GPUI 창은 같이 읽을 주제를 고르지 않는다. 있던 값을 그대로 둔다.
            also_read: None,
            look: Some(Look {
                skin: value(&editor.skin, cx),
                hair: value(&editor.hair, cx),
                hair_style: editor.hair_style.clone(),
                top: value(&editor.top, cx),
                bottom: value(&editor.bottom, cx),
                shoes: value(&editor.shoes, cx),
                long_sleeves: editor.long_sleeves,
                glasses: editor.glasses,
                height,
                props: editor.props.clone(),
                species: editor.species.clone(),
            }),
            bubbles,
            // 아직 받지 못한 성격 글을 빈 글로 덮어쓰지 않는다. 새 구성원의 빈 글은 기본 글을 쓰게 둔다.
            persona: (editor.persona_ready && !persona.is_empty()).then_some(persona),
        };
        editor.saving = true;
        editor.error = None;
        editor.confirm_remove = false;
        self.model.error = None;
        self.net.send(ClientMsg::SaveMember { member });
        cx.notify();
    }

    fn remove_editing(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(editor) = &mut self.editor else { return };
        let Some(member_id) = editor.member_id.clone() else { return };
        if !editor.confirm_remove {
            editor.confirm_remove = true;
            return cx.notify();
        }
        self.net.send(ClientMsg::RemoveMember { member_id });
        self.close_editor(window, cx);
    }

    /// 자리 순서를 한 칸 앞(`-1`)이나 뒤(`1`)로 옮긴다.
    fn move_editing(&mut self, step: isize, cx: &mut Context<Self>) {
        let Some(member_id) = self.editor.as_ref().and_then(|e| e.member_id.clone()) else { return };
        let mut ids: Vec<MemberId> = self.model.members.iter().map(|m| m.id.clone()).collect();
        let Some(at) = ids.iter().position(|id| *id == member_id) else { return };
        let Some(to) = at.checked_add_signed(step).filter(|to| *to < ids.len()) else { return };
        ids.swap(at, to);
        self.net.send(ClientMsg::ReorderMembers { ids });
        cx.notify();
    }

    pub(super) fn render_editor(&mut self, p: Palette, window: &mut Window, cx: &mut Context<Self>) -> AnyElement {
        let models = self.model.models.clone();
        let members: Vec<MemberId> = self.model.members.iter().map(|m| m.id.clone()).collect();
        let Some(editor) = &mut self.editor else { return div().into_any_element() };
        if let Some(text) = editor.pending_persona.take() {
            editor.persona.update(cx, |state, cx| state.set_value(&text, window, cx));
        }
        let editor = &*editor;
        let is_new = editor.member_id.is_none();
        let position = editor.member_id.as_ref().and_then(|id| members.iter().position(|m| m == id));
        let view = cx.entity();

        let model_picker = {
            let choice = editor.model.clone();
            let view = view.clone();
            let models = models.clone();
            Button::new("editor-model")
                .outline()
                .small()
                .label(model_choice_label(&models, choice.as_deref()))
                .dropdown_caret(true)
                .dropdown_menu(move |menu, _, _| {
                    let item = |label: String, id: Option<String>| {
                        let view = view.clone();
                        let checked = id == choice;
                        PopupMenuItem::new(label).checked(checked).on_click(move |_, _, cx| {
                            view.update(cx, |this, cx| {
                                if let Some(editor) = &mut this.editor {
                                    editor.model = id.clone();
                                }
                                cx.notify();
                            });
                        })
                    };
                    let mut menu = menu.item(item(DEFAULT_MODEL_LABEL.to_string(), None));
                    for option in &models {
                        menu = menu.item(item(option.label.clone(), Some(option.id.clone())));
                    }
                    if let Some(current) = choice.as_ref().filter(|id| !models.iter().any(|o| &o.id == *id)) {
                        menu = menu.item(item(current.clone(), Some(current.clone())));
                    }
                    menu
                })
        };

        let hair_picker = {
            let current = editor.hair_style.clone();
            let label = HAIR_STYLES.iter().find(|(id, _)| *id == current).map_or(current.clone(), |(_, name)| (*name).to_string());
            let view = view.clone();
            Button::new("editor-hair").outline().small().label(label).dropdown_caret(true).dropdown_menu(move |mut menu, _, _| {
                for (id, name) in HAIR_STYLES {
                    let view = view.clone();
                    menu = menu.item(PopupMenuItem::new(name).checked(id == current).on_click(move |_, _, cx| {
                        view.update(cx, |this, cx| {
                            if let Some(editor) = &mut this.editor {
                                editor.hair_style = id.to_string();
                            }
                            cx.notify();
                        });
                    }));
                }
                menu
            })
        };

        let toggle = |id: &'static str, on: bool, on_label: &'static str, off_label: &'static str, flip: fn(&mut EditorState)| {
            Button::new(id).outline().small().label(if on { on_label } else { off_label }).on_click(cx.listener(
                move |this, _, _, cx| {
                    if let Some(editor) = &mut this.editor {
                        flip(editor);
                    }
                    cx.notify();
                },
            ))
        };
        let color = |label: &'static str, state: &Entity<TextareaState>| {
            let swatch = parse_color(&value(state, cx));
            row(
                p,
                label,
                h_flex()
                    .gap_2()
                    .child(
                        div()
                            .flex_none()
                            .size_6()
                            .rounded_md()
                            .border_1()
                            .border_color(p.border)
                            .when_some(swatch, |this, color| this.bg(rgb(color))),
                    )
                    .child(div().flex_1().min_w_0().child(Textarea::new(state))),
            )
        };

        let approval_button = toggle(
            "editor-approval",
            editor.approval == Approval::Auto,
            "자동으로 허용",
            "화면에서 물어보기",
            |e| e.approval = if e.approval == Approval::Auto { Approval::Ask } else { Approval::Auto },
        );
        let sleeves_button = toggle("editor-sleeves", editor.long_sleeves, "긴소매", "반소매", |e| e.long_sleeves = !e.long_sleeves);
        let glasses_button = toggle("editor-glasses", editor.glasses, "안경 있음", "안경 없음", |e| e.glasses = !e.glasses);

        let mut body = v_flex()
            .gap_2()
            .p_3()
            .when_some(editor.error.clone(), |this, message| {
                this.child(div().p_2().rounded_md().bg(p.danger.opacity(0.12)).text_sm().text_color(p.danger).child(message))
            })
            .child(match &editor.member_id {
                Some(id) => row(p, "id", div().pt_1p5().text_sm().text_color(p.muted_fg).child(id.clone())),
                None => row(p, "id", Textarea::new(&editor.id)),
            })
            .child(row(p, "이름", Textarea::new(&editor.name)))
            .child(row(p, "역할", Textarea::new(&editor.role)))
            .child(row(p, "작업 폴더", Textarea::new(&editor.cwd)))
            .child(row(p, "모델", model_picker))
            .child(row(p, "승인", approval_button))
            .child(section(p, "모습"))
            .child(row(p, "머리 모양", hair_picker))
            .child(color("머리 색", &editor.hair))
            .child(color("피부 색", &editor.skin))
            .child(color("윗옷 색", &editor.top))
            .child(color("아랫옷 색", &editor.bottom))
            .child(color("신발 색", &editor.shoes))
            .child(row(p, "키", Textarea::new(&editor.height)))
            .child(row(p, "옷과 안경", h_flex().gap_2().child(sleeves_button).child(glasses_button)))
            .child(section(p, "말풍선 한마디"));
        for (label, state) in BUBBLE_LABELS.iter().zip(&editor.bubbles) {
            body = body.child(row(p, label, Textarea::new(state)));
        }
        body = body
            .child(section(p, "성격과 규칙"))
            .child(div().text_xs().text_color(p.muted_fg).child(
                "이름, 역할, 모습, 말풍선은 바로 반영됩니다. 작업 폴더, 모델, 승인, 성격 글은 다음 메시지부터 반영됩니다.",
            ))
            .child(Textarea::new(&editor.persona));

        let saving = editor.saving;
        let confirm_remove = editor.confirm_remove;
        let can_move_up = position.is_some_and(|at| at > 0);
        let can_move_down = position.is_some_and(|at| at + 1 < members.len());
        let footer = h_flex()
            .flex_none()
            .gap_2()
            .p_3()
            .border_t_1()
            .border_color(p.border)
            .when(!is_new, |this| {
                this.child(
                    Button::new("editor-remove")
                        .danger()
                        .small()
                        .label(if confirm_remove { "정말 뺍니다" } else { "구성원 빼기" })
                        .disabled(members.len() <= 1)
                        .on_click(cx.listener(|this, _, window, cx| this.remove_editing(window, cx))),
                )
                .child(
                    Button::new("editor-up")
                        .outline()
                        .small()
                        .label("자리 앞으로")
                        .disabled(!can_move_up)
                        .on_click(cx.listener(|this, _, _, cx| this.move_editing(-1, cx))),
                )
                .child(
                    Button::new("editor-down")
                        .outline()
                        .small()
                        .label("자리 뒤로")
                        .disabled(!can_move_down)
                        .on_click(cx.listener(|this, _, _, cx| this.move_editing(1, cx))),
                )
            })
            .child(div().flex_1())
            .child(
                Button::new("editor-cancel")
                    .outline()
                    .label("닫기")
                    .on_click(cx.listener(|this, _, window, cx| this.close_editor(window, cx))),
            )
            .child(
                Button::new("editor-save")
                    .primary()
                    .label("저장")
                    .loading(saving)
                    .disabled(saving)
                    .on_click(cx.listener(|this, _, _, cx| this.save_editor(cx))),
            );

        v_flex()
            .flex_1()
            .min_h_0()
            .child(
                h_flex()
                    .flex_none()
                    .px_3()
                    .py_2()
                    .border_b_1()
                    .border_color(p.border)
                    .child(
                        div()
                            .flex_1()
                            .text_lg()
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(if is_new { "새 구성원" } else { "구성원 편집" }),
                    ),
            )
            .child(div().id("editor-scroll").flex_1().min_h_0().overflow_y_scroll().child(body))
            .child(footer)
            .into_any_element()
    }
}

#[cfg(test)]
mod tests {
    // `super::*` 는 GPUI 의 `test` 매크로까지 끌고 와 `#[test]` 를 가린다. 필요한 것만 가져온다.
    use super::{BUBBLE_LABELS, HAIR_STYLES, parse_color, starter_look};
    use nh_proto::BUBBLE_KEYS;

    #[test]
    fn 색은_샵과_여섯_자리() {
        assert_eq!(parse_color("#ff8800"), Some(0xff8800));
        assert_eq!(parse_color("#FF8800"), Some(0xff8800));
        assert_eq!(parse_color("ff8800"), None);
        assert_eq!(parse_color("#ff880"), None);
        assert_eq!(parse_color("#gg8800"), None);
    }

    #[test]
    fn 말풍선_이름은_열쇠와_짝이_맞는다() {
        assert_eq!(BUBBLE_LABELS.len(), BUBBLE_KEYS.len());
        // 처음 생김새의 머리 모양은 고를 수 있는 것 중 하나다.
        assert!(HAIR_STYLES.iter().any(|(id, _)| *id == starter_look().hair_style));
    }
}
