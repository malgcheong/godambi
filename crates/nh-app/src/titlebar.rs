//! 창 제목 줄의 색을 방의 배경색에 맞춘다.
//!
//! 제목 줄은 Windows 가 그린다. Windows 11 은 창마다 제목 줄의 바탕색, 글자색, 테두리색을
//! 정할 수 있게 해 준다(`DwmSetWindowAttribute`). 그보다 옛 Windows 에서는 호출이 실패할 뿐이라
//! 그대로 둔다.

/// `#rrggbb` 를 읽는다.
pub fn parse_hex(color: &str) -> Option<(u8, u8, u8)> {
    let hex = color.strip_prefix('#')?;
    if hex.len() != 6 || !hex.is_ascii() {
        return None;
    }
    let part = |at: usize| u8::from_str_radix(&hex[at..at + 2], 16).ok();
    Some((part(0)?, part(2)?, part(4)?))
}

/// 이 색 위에 올릴 글자는 어두워야 하는가.
pub fn wants_dark_text(r: u8, g: u8, b: u8) -> bool {
    f32::from(r) * 0.299 + f32::from(g) * 0.587 + f32::from(b) * 0.114 > 150.0
}

/// 이 프로세스의 창(제목이 `title`)의 제목 줄을 이 색으로 바꾼다.
#[cfg(windows)]
pub fn set_color(title: &str, r: u8, g: u8, b: u8) {
    use std::ffi::c_void;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcessId() -> u32;
    }
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmSetWindowAttribute(hwnd: isize, attribute: u32, value: *const c_void, size: u32) -> i32;
    }
    const DWMWA_BORDER_COLOR: u32 = 34;
    const DWMWA_CAPTION_COLOR: u32 = 35;
    const DWMWA_TEXT_COLOR: u32 = 36;

    let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    // COLORREF 는 0x00BBGGRR 순서다.
    let caption = u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16);
    let text: u32 = if wants_dark_text(r, g, b) { 0x0030_252b } else { 0x00ff_f3ef };
    // SAFETY: 넘기는 포인터는 모두 이 함수 안에서 살아 있는 값을 가리키고, 창 손잡이는 0 인지 확인한 뒤에만 쓴다.
    unsafe {
        let hwnd = FindWindowW(std::ptr::null(), wide.as_ptr());
        if hwnd == 0 {
            return;
        }
        // 같은 제목의 남의 창을 건드리지 않는다.
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != GetCurrentProcessId() {
            return;
        }
        for (attribute, value) in [(DWMWA_CAPTION_COLOR, caption), (DWMWA_BORDER_COLOR, caption), (DWMWA_TEXT_COLOR, text)] {
            DwmSetWindowAttribute(hwnd, attribute, std::ptr::from_ref(&value).cast(), 4);
        }
    }
}

#[cfg(not(windows))]
pub fn set_color(_title: &str, _r: u8, _g: u8, _b: u8) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 색_글자를_읽는다() {
        assert_eq!(parse_hex("#cfdcd6"), Some((0xcf, 0xdc, 0xd6)));
        assert_eq!(parse_hex("#000000"), Some((0, 0, 0)));
        assert_eq!(parse_hex("cfdcd6"), None);
        assert_eq!(parse_hex("#cfd"), None);
        assert_eq!(parse_hex("#gggggg"), None);
        assert_eq!(parse_hex("#가나"), None);
    }

    #[test]
    fn 밝은_바탕에는_어두운_글자() {
        assert!(wants_dark_text(0xcf, 0xdc, 0xd6));
        assert!(!wants_dark_text(0x0a, 0x08, 0x2a));
    }
}
