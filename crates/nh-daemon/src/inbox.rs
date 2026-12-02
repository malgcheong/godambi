//! 받은 파일: 화면에서 채팅에 끌어 놓거나 붙여 넣은 파일을 데이터 폴더의 `inbox/<날짜>/` 에 저장한다.
//!
//! 식구들은 입력 칸에 들어간 절대 경로로 그 파일을 읽는다(이미지는 Claude 가 직접 본다).
//! 파일은 이 PC 밖으로 나가지 않는다.

use anyhow::{Result, bail};
use base64::Engine as _;
use std::path::{Path, PathBuf};

/// 파일 하나의 크기 상한. 브라우저는 WebSocket 메시지를 한 프레임으로 보내고(데몬 상한 16MiB),
/// base64 는 4/3 배가 되므로 10MB 로 둔다.
pub const MAX_BYTES: usize = 10 * 1024 * 1024;

pub fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("inbox")
}

/// 파일 이름에서 경로·못 쓰는 글자를 빼고 길이를 줄인다. 비면 `file`.
pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control() && !"<>:\"|?*".contains(*c))
        .map(|c| if c.is_whitespace() { '_' } else { c })
        .collect();
    let cleaned = cleaned.trim_matches(['.', '_', ' ']).to_owned();
    let mut out: String = cleaned.chars().take(80).collect();
    if out.is_empty() {
        out = "file".into();
    }
    out
}

/// base64 로 받은 파일을 `inbox/<날짜>/<시각>_<이름>` 으로 저장하고 절대 경로와 크기를 돌려준다.
/// `stamp` 는 현지 시각 `YYYY-MM-DD_HHMMSS`.
pub fn save(data_dir: &Path, stamp: &str, name: &str, data_b64: &str) -> Result<(PathBuf, u64)> {
    if data_b64.len() > MAX_BYTES / 3 * 4 + 8 {
        bail!("파일이 너무 커요(10MB 까지)");
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_b64.trim())
        .map_err(|_| anyhow::anyhow!("파일 내용을 읽지 못했어요"))?;
    if bytes.is_empty() {
        bail!("빈 파일이에요");
    }
    if bytes.len() > MAX_BYTES {
        bail!("파일이 너무 커요(10MB 까지)");
    }
    let (day, time) = stamp.split_once('_').unwrap_or((stamp, "000000"));
    let folder = dir(data_dir).join(day);
    std::fs::create_dir_all(&folder)?;
    let file = safe_name(name);
    let mut path = folder.join(format!("{time}_{file}"));
    let mut n = 2;
    while path.exists() {
        path = folder.join(format!("{time}_{n}_{file}"));
        n += 1;
    }
    std::fs::write(&path, &bytes)?;
    Ok((path, bytes.len() as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 이름을_다듬는다() {
        assert_eq!(safe_name("..\\..\\Windows\\win.ini"), "win.ini");
        assert_eq!(safe_name("/etc/passwd"), "passwd");
        assert_eq!(safe_name("QA 시트 v3.xlsx"), "QA_시트_v3.xlsx");
        assert_eq!(safe_name("a<b>:c?.png"), "abc.png");
        assert_eq!(safe_name("..."), "file");
        assert_eq!(safe_name(&"가".repeat(200)).chars().count(), 80);
    }

    #[test]
    fn 저장하고_겹치면_번호를_붙인다() {
        let data = std::env::temp_dir().join(format!("nh-inbox-{}", std::process::id()));
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"hello");
        let (a, size) = save(&data, "2026-11-19_123456", "캡처.png", &b64).unwrap();
        assert_eq!(size, 5);
        assert!(a.ends_with("inbox/2026-11-19/123456_캡처.png") || a.ends_with("inbox\\2026-11-19\\123456_캡처.png"));
        let (b, _) = save(&data, "2026-11-19_123456", "캡처.png", &b64).unwrap();
        assert_ne!(a, b);
        assert_eq!(std::fs::read(&b).unwrap(), b"hello");
        assert!(save(&data, "2026-11-19_123456", "x", "!!!").is_err());
        assert!(save(&data, "2026-11-19_123456", "x", "").is_err());
        std::fs::remove_dir_all(&data).ok();
    }
}
