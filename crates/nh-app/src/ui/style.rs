//! 화면 색. 바탕은 컴포넌트 테마를 따르고, 상태 색만 따로 고정한다.

use gpui_kit::component::ActiveTheme as _;
use gpui_kit::{App, Hsla, rgb};
use nh_proto::NoticeLevel;

use crate::model::StatusTone;

#[derive(Clone, Copy)]
pub struct Palette {
    pub bg: Hsla,
    pub panel: Hsla,
    pub border: Hsla,
    pub fg: Hsla,
    pub muted_fg: Hsla,
    /// 카드, 게이지 바탕처럼 살짝 뜬 면.
    pub raised: Hsla,
    pub hover: Hsla,
    pub selected: Hsla,
    pub user_bubble: Hsla,
    pub user_fg: Hsla,
    pub ok: Hsla,
    pub working: Hsla,
    pub warn: Hsla,
    pub danger: Hsla,
    pub off: Hsla,
}

impl Palette {
    pub fn of(cx: &App) -> Self {
        let theme = cx.theme();
        Self {
            bg: theme.background,
            panel: theme.sidebar,
            border: theme.border,
            fg: theme.foreground,
            muted_fg: theme.muted_foreground,
            raised: theme.muted,
            hover: theme.muted.opacity(0.6),
            selected: theme.muted,
            user_bubble: rgb(0x2b5fd9).into(),
            user_fg: rgb(0xffffff).into(),
            ok: rgb(0x3fb950).into(),
            working: rgb(0x58a6ff).into(),
            warn: rgb(0xe3a008).into(),
            danger: rgb(0xf85149).into(),
            off: rgb(0x6e7681).into(),
        }
    }

    pub fn tone(&self, tone: StatusTone) -> Hsla {
        match tone {
            StatusTone::Off => self.off,
            StatusTone::Ready => self.ok,
            StatusTone::Working => self.working,
            StatusTone::Attention => self.warn,
            StatusTone::Failed => self.danger,
        }
    }

    pub fn notice(&self, level: NoticeLevel) -> Hsla {
        match level {
            NoticeLevel::Info => self.muted_fg,
            NoticeLevel::Warning => self.warn,
            NoticeLevel::Error => self.danger,
        }
    }

    /// 사용률에 따라 게이지 색을 바꾼다.
    pub fn gauge(&self, ratio: f32) -> Hsla {
        if ratio >= 0.9 {
            self.danger
        } else if ratio >= 0.7 {
            self.warn
        } else {
            self.working
        }
    }
}
