//! macOS 개인정보 보호 권한(TCC). 앱이 스스로 권한을 켤 수는 없어서, 있는지 보고 설정 화면을 열어 주기만 한다.

use anyhow::{Context as _, Result};

/// 데몬이 「전체 디스크 접근 권한」 을 가졌는지. 이 권한 없이는 읽을 수 없는 TCC 기록 파일을 열어 본다.
/// 여는 것만으로는 권한 창이 뜨지 않는다. macOS 가 아니거나 알 수 없으면 `None`.
pub fn full_disk_access() -> Option<bool> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    // 사용자 쪽 기록 파일이 없는 macOS 가 있다(27.2 에서 확인, 2026-12-05). 그때는 시스템 쪽 파일로 본다.
    let user = std::env::var_os("HOME").map(|home| std::path::Path::new(&home).join("Library/Application Support/com.apple.TCC/TCC.db"));
    let system = std::path::PathBuf::from("/Library/Application Support/com.apple.TCC/TCC.db");
    for db in user.into_iter().chain([system]) {
        match std::fs::File::open(&db) {
            Ok(_) => return Some(true),
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => return Some(false),
            Err(_) => {}
        }
    }
    None
}

/// 권한 목록에 더할 데몬 실행 파일 경로.
pub fn daemon_exe() -> Option<String> {
    std::env::current_exe().ok().map(|p| p.display().to_string())
}

/// 데몬 컴퓨터에서 시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한 화면을 연다.
pub fn open_disk_access_settings() -> Result<()> {
    if !cfg!(target_os = "macos") {
        anyhow::bail!("이 설정은 macOS 에만 있어요");
    }
    std::process::Command::new("open")
        .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
        .spawn()
        .context("시스템 설정을 열지 못했어요")?;
    Ok(())
}

// ---- 권한 한꺼번에 보기·받기 ---------------------------------------------------
//
// 세션(에이전트)은 데몬의 자식이라, macOS 는 세션이 하는 일을 데몬(앱 묶음 안이면 「고담비」 앱)의 권한으로 본다.
// 그래서 데몬이 자기 권한을 보고, 없는 것은 허용 창을 띄우거나 시스템 설정의 그 칸을 열어 준다.
// 화면 기록·손쉬운 사용은 한 프로세스 안에서 처음 물은 답이 남아, 켠 뒤에도 꺼짐으로 보인다.
// 그래서 물을 때마다 자기 자신을 새 프로세스로 띄워([`PROBE_ARG`]) 묻는다.

use nh_proto::{MacPermission, MacPermissions};
use std::path::Path;

/// 데몬이 자기 자신을 권한 확인용으로 띄울 때의 첫 인자.
pub const PROBE_ARG: &str = "privacy-probe";
/// 폴더 허용 창을 한 번 띄운 적이 있다는 표시. 있어야 폴더를 건드려 본다(없는데 건드리면 물은 적 없는 창이 뜬다).
const FOLDERS_ASKED: &str = "privacy-folders-asked";
const FOLDERS: [&str; 3] = ["Documents", "Desktop", "Downloads"];

#[cfg(target_os = "macos")]
mod sys {
    use std::ffi::c_void;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGPreflightScreenCaptureAccess() -> bool;
        fn CGRequestScreenCaptureAccess() -> bool;
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        static kAXTrustedCheckOptionPrompt: *const c_void;
        fn AXIsProcessTrusted() -> bool;
        fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
    }

    #[repr(C)]
    struct Opaque {
        _private: [u8; 0],
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        static kCFBooleanTrue: *const c_void;
        static kCFTypeDictionaryKeyCallBacks: Opaque;
        static kCFTypeDictionaryValueCallBacks: Opaque;
        fn CFDictionaryCreate(
            allocator: *const c_void,
            keys: *const *const c_void,
            values: *const *const c_void,
            count: isize,
            key_callbacks: *const Opaque,
            value_callbacks: *const Opaque,
        ) -> *const c_void;
        fn CFRelease(object: *const c_void);
    }

    pub fn screen() -> bool {
        // SAFETY: 인자 없는 시스템 함수다.
        unsafe { CGPreflightScreenCaptureAccess() }
    }

    /// 처음이면 macOS 의 안내 창이 뜨고, 시스템 설정의 화면 기록 목록에 이름이 올라간다.
    pub fn request_screen() -> bool {
        // SAFETY: 인자 없는 시스템 함수다.
        unsafe { CGRequestScreenCaptureAccess() }
    }

    pub fn accessibility() -> bool {
        // SAFETY: 인자 없는 시스템 함수다.
        unsafe { AXIsProcessTrusted() }
    }

    /// 꺼져 있으면 macOS 의 안내 창이 뜨고, 손쉬운 사용 목록에 이름이 올라간다.
    pub fn request_accessibility() -> bool {
        // SAFETY: 키·값은 시스템이 준 상수이고, 만든 사전은 쓰고 바로 놓는다.
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let options = CFDictionaryCreate(
                std::ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            );
            let trusted = AXIsProcessTrustedWithOptions(options);
            if !options.is_null() {
                CFRelease(options);
            }
            trusted
        }
    }
}

/// `godambi-daemon privacy-probe [screen|accessibility]`: 권한을 보고(인자가 있으면 먼저 그 권한을 청하고)
/// `screen=1 accessibility=0` 한 줄을 찍는다.
pub fn run_probe(request: Option<&str>) {
    #[cfg(target_os = "macos")]
    {
        match request {
            Some("screen") => drop(sys::request_screen()),
            Some("accessibility") => drop(sys::request_accessibility()),
            _ => {}
        }
        println!("screen={} accessibility={}", u8::from(sys::screen()), u8::from(sys::accessibility()));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = request;
        println!("unsupported");
    }
}

/// [`run_probe`] 가 찍은 줄에서 (화면 기록, 손쉬운 사용)을 읽는다.
fn parse_probe(line: &str) -> (Option<bool>, Option<bool>) {
    let value = |key: &str| {
        line.split_whitespace().find_map(|part| part.strip_prefix(key)?.strip_prefix('=')).and_then(|v| match v {
            "1" => Some(true),
            "0" => Some(false),
            _ => None,
        })
    };
    (value("screen"), value("accessibility"))
}

fn probe(request: Option<&str>) -> (Option<bool>, Option<bool>) {
    // 시험에서는 「자기 자신」 이 시험 실행 파일이라 띄우지 않는다.
    if cfg!(test) {
        return (None, None);
    }
    let Ok(exe) = std::env::current_exe() else { return (None, None) };
    let mut command = std::process::Command::new(exe);
    command.arg(PROBE_ARG);
    if let Some(what) = request {
        command.arg(what);
    }
    match command.stdin(std::process::Stdio::null()).output() {
        Ok(out) => parse_probe(&String::from_utf8_lossy(&out.stdout)),
        Err(e) => {
            tracing::warn!("권한을 확인하지 못했어요: {e}");
            (None, None)
        }
    }
}

/// 폴더 세 곳을 열어 본다. 허용한 적이 없으면 여기서 macOS 허용 창이 뜨고, 답할 때까지 멈춘다.
fn folders_readable() -> Option<bool> {
    let home = std::env::var_os("HOME")?;
    let mut all = true;
    for name in FOLDERS {
        match std::fs::read_dir(Path::new(&home).join(name)) {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => all = false,
            // 폴더가 없으면 막힌 것이 아니다.
            Err(_) => {}
        }
    }
    Some(all)
}

/// 지금 권한 상태. 권한 창을 띄우지 않는 것만 본다. macOS 가 아니면 `None`.
pub fn permissions(data_dir: &Path) -> Option<MacPermissions> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let full_disk = full_disk_access();
    let folders = if full_disk == Some(true) {
        Some(true)
    } else if data_dir.join(FOLDERS_ASKED).exists() {
        folders_readable()
    } else {
        None
    };
    let (screen, accessibility) = probe(None);
    let in_app = daemon_exe().is_some_and(|exe| exe.contains(".app/Contents/MacOS/"));
    Some(MacPermissions { folders, full_disk, screen, accessibility, in_app })
}

fn open_privacy_pane(anchor: &str) -> Result<()> {
    std::process::Command::new("open")
        .arg(format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"))
        .spawn()
        .context("시스템 설정을 열지 못했어요")?;
    Ok(())
}

/// 권한 하나를 받아 낸다. 폴더는 허용 창에 답할 때까지 돌아오지 않으니 막혀도 되는 곳에서 부른다.
pub fn request(data_dir: &Path, what: MacPermission) -> Result<()> {
    if !cfg!(target_os = "macos") {
        anyhow::bail!("이 설정은 macOS 에만 있어요");
    }
    match what {
        MacPermission::Folders => {
            // 표시를 먼저 남긴다: 창이 떠 있는 동안 다른 화면이 상태를 물어도 같은 답을 기다리면 된다.
            std::fs::write(data_dir.join(FOLDERS_ASKED), "").context("폴더 권한 표시를 남기지 못했어요")?;
            folders_readable();
            Ok(())
        }
        MacPermission::FullDisk => open_disk_access_settings(),
        MacPermission::Screen => {
            probe(Some("screen"));
            open_privacy_pane("Privacy_ScreenCapture")
        }
        MacPermission::Accessibility => {
            probe(Some("accessibility"));
            open_privacy_pane("Privacy_Accessibility")
        }
        MacPermission::Automation => open_privacy_pane("Privacy_Automation"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 확인_줄에서_권한을_읽는다() {
        assert_eq!(parse_probe("screen=1 accessibility=0\n"), (Some(true), Some(false)));
        assert_eq!(parse_probe("screen=0 accessibility=1"), (Some(false), Some(true)));
        // 옛 판이나 다른 OS 가 찍은 줄은 모르는 것으로 친다.
        assert_eq!(parse_probe("unsupported"), (None, None));
        assert_eq!(parse_probe(""), (None, None));
    }

    #[test]
    fn 폴더는_물어본_적이_없으면_건드리지_않는다() {
        if !cfg!(target_os = "macos") {
            assert_eq!(permissions(Path::new("/nonexistent")), None);
            return;
        }
        let dir = std::env::temp_dir().join(format!("nh-privacy-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let found = permissions(&dir).expect("macOS 에서는 값이 있다");
        // 전체 디스크 접근이 있으면 폴더도 열린 것이고, 없으면 아직 모르는 것이다.
        assert_eq!(found.folders, (found.full_disk == Some(true)).then_some(true));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
