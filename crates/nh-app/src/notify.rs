//! 창이 뒤에 있을 때 알린다: 작업 표시줄 단추를 깜빡이고 Windows 알림을 띄운다.
//!
//! 알림은 Windows PowerShell 의 WinRT 알림을 빌려 띄운다(설치형 앱이 아니어도 되고, 따로 라이브러리를 들이지 않는다).
//! 글은 환경변수로 넘기고 스크립트 안에서 글자 노드로 넣는다. 그래서 따옴표나 꺾쇠가 섞여도 스크립트나 XML 이 깨지지 않는다.

/// PowerShell 이 알림을 띄우는 스크립트. 제목은 `NH_TITLE`, 본문은 `NH_BODY`.
#[cfg(windows)]
const SCRIPT: &str = "$ErrorActionPreference='Stop';\
[void][Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime];\
$x=[Windows.Data.Xml.Dom.XmlDocument,Windows.Data.Xml.Dom.XmlDocument,ContentType=WindowsRuntime]::new();\
$x.LoadXml('<toast><visual><binding template=\"ToastGeneric\"><text/><text/></binding></visual></toast>');\
$n=$x.GetElementsByTagName('text');\
[void]$n.Item(0).AppendChild($x.CreateTextNode($env:NH_TITLE));\
[void]$n.Item(1).AppendChild($x.CreateTextNode($env:NH_BODY));\
$app='{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe';\
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))";

/// 글을 알림에 맞게 자른다.
fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// 이 프로세스의 창(제목이 `title`)을 찾는다. 남의 창이면 없다고 본다.
#[cfg(windows)]
fn own_window(title: &str) -> Option<isize> {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn FindWindowW(class: *const u16, title: *const u16) -> isize;
        fn GetWindowThreadProcessId(hwnd: isize, pid: *mut u32) -> u32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcessId() -> u32;
    }
    let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: 넘기는 포인터는 이 함수 안에서 살아 있는 값을 가리킨다.
    unsafe {
        let hwnd = FindWindowW(std::ptr::null(), wide.as_ptr());
        if hwnd == 0 {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        (pid == GetCurrentProcessId()).then_some(hwnd)
    }
}

/// 창이 맨 앞에 있지 않으면 작업 표시줄 단추를 깜빡이고 알림을 띄운다. 맨 앞이면 아무것도 하지 않는다
/// (화면 안의 알림이 이미 보인다). 알림을 띄웠으면 참.
#[cfg(windows)]
pub fn notify(window_title: &str, title: &str, body: &str) -> bool {
    #[repr(C)]
    struct FlashInfo {
        size: u32,
        hwnd: isize,
        flags: u32,
        count: u32,
        timeout: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
        fn FlashWindowEx(info: *const FlashInfo) -> i32;
    }
    const FLASHW_TRAY: u32 = 0x2;
    const FLASHW_TIMERNOFG: u32 = 0xC;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let Some(hwnd) = own_window(window_title) else { return false };
    // SAFETY: 창 손잡이는 이 프로세스의 것이고, 구조체는 호출 동안 살아 있다.
    unsafe {
        if GetForegroundWindow() == hwnd {
            return false;
        }
        let info = FlashInfo {
            size: std::mem::size_of::<FlashInfo>() as u32,
            hwnd,
            flags: FLASHW_TRAY | FLASHW_TIMERNOFG,
            count: 0,
            timeout: 0,
        };
        FlashWindowEx(&info);
    }
    use std::os::windows::process::CommandExt as _;
    let spawned = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT])
        .env("NH_TITLE", clip(title, 60))
        .env("NH_BODY", clip(body, 180))
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn();
    match spawned {
        // 기다리지 않는다. 끝난 프로세스는 따로 거두는 쪽이 없어도 OS 가 정리한다.
        Ok(_) => true,
        Err(e) => {
            eprintln!("알림을 띄우지 못했어요: {e}");
            false
        }
    }
}

#[cfg(not(windows))]
pub fn notify(_window_title: &str, _title: &str, _body: &str) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 긴_글은_자른다() {
        assert_eq!(clip("  짧다 ", 10), "짧다");
        assert_eq!(clip("가나다라마", 3), "가나다…");
        assert_eq!(clip("가나다", 3), "가나다");
    }
}
