//! 월드(2D 지도) 쪽 로직. 여기는 GPUI 를 모른다: 지도와 스프라이트를 읽고,
//! 구성원 상태를 자리와 동작으로 바꾸고, 길을 찾고, 화면 배수를 계산한다.
//! 그리는 일은 `ui::world_view` 가 한다.

pub mod assets;
pub mod layout;
pub mod map;
pub mod path;
pub mod sheet;
pub mod sim;
pub mod web;

/// 바라보는 방향.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash)]
pub enum Dir {
    #[default]
    Down,
    Up,
    Left,
    Right,
}

impl Dir {
    pub fn parse(text: &str) -> Option<Self> {
        match text.trim().to_ascii_lowercase().as_str() {
            "down" => Some(Self::Down),
            "up" => Some(Self::Up),
            "left" => Some(Self::Left),
            "right" => Some(Self::Right),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Down => "down",
            Self::Up => "up",
            Self::Left => "left",
            Self::Right => "right",
        }
    }

    /// 움직인 양에서 방향을 고른다. 더 많이 움직인 축을 따른다.
    pub fn from_delta(dx: f32, dy: f32) -> Option<Self> {
        if dx == 0.0 && dy == 0.0 {
            None
        } else if dx.abs() > dy.abs() {
            Some(if dx > 0.0 { Self::Right } else { Self::Left })
        } else {
            Some(if dy > 0.0 { Self::Down } else { Self::Up })
        }
    }
}
