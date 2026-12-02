//! 페이지 속 바깥 링크를 컴퓨터의 기본 브라우저로 연다.
//!
//! 페이지는 링크를 누르면 새 창을 열어 달라고 한다(`window.open`). 창 안의 WebView 는
//! 그 요청을 받아 주는 쪽이 없으면 그냥 버리므로, 눌러도 아무 일이 없다. 그래서 요청을
//! 받아 주소만 기본 브라우저로 넘긴다. 앱 안에 새 창을 띄우지는 않는다.

/// 브라우저로 넘겨도 되는 주소인가. 웹 주소(http·https)만 넘긴다.
/// 그 밖의 것(`file:`, `javascript:`, 프로그램을 띄우는 주소)은 열지 않는다.
pub fn is_web_url(url: &str) -> bool {
    let lower = url.get(..8).unwrap_or(url).to_ascii_lowercase();
    (lower.starts_with("http://") || lower.starts_with("https://")) && !url.chars().any(char::is_control)
}

/// 주소를 기본 브라우저로 연다. 웹 주소가 아니거나 열지 못하면 `false`.
pub fn open(url: &str) -> bool {
    is_web_url(url) && open_in_browser(url)
}

#[cfg(windows)]
fn open_in_browser(url: &str) -> bool {
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show: i32,
        ) -> isize;
    }
    const SW_SHOWNORMAL: i32 = 1;
    let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (operation, file) = (wide("open"), wide(url));
    // 셸을 거치지 않으므로 주소 속 `&` 같은 글자가 명령으로 읽히지 않는다. 32 보다 크면 성공이다.
    let result = unsafe {
        ShellExecuteW(0, operation.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL)
    };
    result > 32
}

#[cfg(not(windows))]
fn open_in_browser(url: &str) -> bool {
    let program = if cfg!(target_os = "macos") { "open" } else { "xdg-open" };
    std::process::Command::new(program)
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 웹_주소만_브라우저로_넘긴다() {
        assert!(is_web_url("https://example.com/a?b=1&c=2#d"));
        assert!(is_web_url("http://127.0.0.1:47610/"));
        assert!(is_web_url("HTTPS://Example.com"));
        assert!(is_web_url("https://ko.wikipedia.org/wiki/수달"));

        assert!(!is_web_url(""));
        assert!(!is_web_url("file:///C:/Windows/System32/calc.exe"));
        assert!(!is_web_url("javascript:alert(1)"));
        assert!(!is_web_url("ms-settings:"));
        assert!(!is_web_url("C:\\Windows\\System32\\calc.exe"));
        assert!(!is_web_url("about:blank"));
        assert!(!is_web_url("https://example.com/\nfoo"));
        assert!(!open("calc.exe"));
    }
}
