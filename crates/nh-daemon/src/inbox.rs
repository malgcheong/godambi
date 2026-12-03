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

/// 받은 파일을 어느 세션에 붙였는지 적어 두는 파일(받은 파일 폴더 바로 아래, 한 줄에 하나).
/// 숨은 파일이라 파일 화면 목록에는 나오지 않는다.
const ORIGINS_FILE: &str = ".origins.jsonl";

/// 받은 파일 하나를 붙인 세션.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    pub member_id: String,
    /// 붙일 때의 세션 이름(세션이 닫히거나 이름이 바뀌어도 남는다).
    pub name: String,
}

/// 받은 파일(받은 파일 폴더 기준 경로, `/` 로 구분) → 붙인 세션. 같은 파일이 두 번 적혔으면 처음 것.
pub fn origins(data_dir: &Path) -> std::collections::HashMap<String, Origin> {
    let mut out = std::collections::HashMap::new();
    let Ok(text) = std::fs::read_to_string(dir(data_dir).join(ORIGINS_FILE)) else { return out };
    for line in text.lines() {
        let Ok(row) = serde_json::from_str::<serde_json::Value>(line) else { continue };
        let (Some(file), Some(member), Some(name)) = (row["file"].as_str(), row["member"].as_str(), row["name"].as_str()) else {
            continue;
        };
        out.entry(file.to_owned()).or_insert_with(|| Origin { member_id: member.to_owned(), name: name.to_owned() });
    }
    out
}

/// 세션에 보낸 말 `text` 에 든 받은 파일 경로를 찾아 「이 세션에 붙였다」 고 적는다. 새로 적은 개수를 돌려준다.
/// 화면은 올린 파일의 절대 경로를 입력 칸에 붙여 보내므로, 보낸 말에서 경로를 찾으면 어디에 붙였는지 안다
/// (「시키기」 처럼 올릴 때는 받을 세션이 정해지지 않은 경우에도 맞다). 이미 적힌 파일은 그대로 둔다.
pub fn note_origins(data_dir: &Path, text: &str, member_id: &str, member_name: &str) -> usize {
    let root = dir(data_dir);
    let prefix = format!("{}/", root.display().to_string().replace('\\', "/"));
    let text = text.replace('\\', "/");
    if !text.contains(&prefix) {
        return 0;
    }
    let known = origins(data_dir);
    let mut lines = String::new();
    let mut seen = std::collections::HashSet::new();
    for (at, _) in text.match_indices(&prefix) {
        let rest = &text[at + prefix.len()..];
        let mut rel = rest.split(char::is_whitespace).next().unwrap_or("");
        // 경로 뒤에 붙은 문장부호(「…png)」「…png.」)는 그 파일이 없을 때만 하나씩 뗀다.
        while !rel.is_empty() && !root.join(rel).is_file() {
            match rel.char_indices().next_back() {
                Some((cut, c)) if ")]}'\"`.,;:>".contains(c) => rel = &rel[..cut],
                _ => rel = "",
            }
        }
        if rel.is_empty() || rel.split('/').any(|part| part == ".." || part.starts_with('.')) || rel.starts_with('_') {
            continue;
        }
        if known.contains_key(rel) || !seen.insert(rel.to_owned()) {
            continue;
        }
        lines.push_str(&serde_json::json!({ "file": rel, "member": member_id, "name": member_name }).to_string());
        lines.push('\n');
    }
    if lines.is_empty() {
        return 0;
    }
    use std::io::Write as _;
    let written = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(root.join(ORIGINS_FILE))
        .and_then(|mut file| file.write_all(lines.as_bytes()));
    match written {
        Ok(()) => seen.len(),
        Err(e) => {
            tracing::warn!("받은 파일을 붙인 세션을 적지 못했어요: {e}");
            0
        }
    }
}

/// 받은 파일 수(날짜 폴더 안의 파일. 숨은 것과 `_` 로 시작하는 폴더(지운 것)는 뺀다).
pub fn count(data_dir: &Path) -> u32 {
    let visible = |entry: &std::fs::DirEntry| !entry.file_name().to_string_lossy().starts_with(['.', '_']);
    let Ok(days) = std::fs::read_dir(dir(data_dir)) else { return 0 };
    let mut n = 0usize;
    for day in days.flatten().filter(visible) {
        match std::fs::read_dir(day.path()) {
            Ok(files) => n += files.flatten().filter(visible).count(),
            // 날짜 폴더 밖에 바로 놓인 파일.
            Err(_) => n += 1,
        }
    }
    u32::try_from(n).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 보낸_말에서_받은_파일을_찾아_붙인_세션을_적는다() {
        let data = std::env::temp_dir().join(format!("nh-inbox-origin-{}", uuid::Uuid::new_v4()));
        let b64 = base64::engine::general_purpose::STANDARD.encode(b"x");
        let (a, _) = save(&data, "2026-12-03_163157", "image.png", &b64).unwrap();
        let (b, _) = save(&data, "2026-12-03_163200", "캡처(1).png", &b64).unwrap();
        let (c, _) = save(&data, "2026-12-04_090000", "c.txt", &b64).unwrap();
        assert_eq!(count(&data), 3);
        assert!(origins(&data).is_empty());

        let said = format!("아래 고쳐줘\n\n첨부(사진 1): {}\n(참고: {})", a.display(), b.display());
        assert_eq!(note_origins(&data, &said, "s48", "고담비 노트·파일"), 2, "뒤에 붙은 닫는 괄호는 뗀다");
        // 같은 파일을 다른 세션에 다시 보내도 처음 붙인 곳이 남는다. 없는 파일·폴더 밖은 적지 않는다.
        let again = format!("{} 그리고 {}/2026-12-03/없음.png {}/../config.toml", a.display(), dir(&data).display(), dir(&data).display());
        assert_eq!(note_origins(&data, &again, "s1", "다른 세션"), 0);
        assert_eq!(note_origins(&data, "경로 없는 말", "s1", "다른 세션"), 0);

        let map = origins(&data);
        assert_eq!(map.len(), 2);
        assert_eq!(map["2026-12-03/163157_image.png"], Origin { member_id: "s48".into(), name: "고담비 노트·파일".into() });
        assert_eq!(map["2026-12-03/163200_캡처(1).png"].member_id, "s48");
        assert!(!map.contains_key("2026-12-04/090000_c.txt"));
        assert_eq!(count(&data), 3, "기록 파일은 세지 않는다");
        let _ = c;
        std::fs::remove_dir_all(&data).ok();
    }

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
