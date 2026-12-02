//! macOS 개인정보 보호 권한(TCC). 앱이 스스로 권한을 켤 수는 없어서, 있는지 보고 설정 화면을 열어 주기만 한다.

use anyhow::{Context as _, Result};

/// 데몬이 「전체 디스크 접근 권한」 을 가졌는지. 이 권한 없이는 읽을 수 없는 TCC 기록 파일을 열어 본다.
/// 여는 것만으로는 권한 창이 뜨지 않는다. macOS 가 아니거나 알 수 없으면 `None`.
pub fn full_disk_access() -> Option<bool> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    let home = std::env::var_os("HOME")?;
    let db = std::path::Path::new(&home).join("Library/Application Support/com.apple.TCC/TCC.db");
    match std::fs::File::open(&db) {
        Ok(_) => Some(true),
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => Some(false),
        Err(_) => None,
    }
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
