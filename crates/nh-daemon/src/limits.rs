//! 구독 한도(Claude·ChatGPT)의 마지막 값을 파일에 남긴다.
//!
//! 한도 값은 세션이 대화할 때만 새로 온다. 메모리에만 두면 데몬을 다시 켤 때마다 사용량 칸이 비어,
//! 그 도구로 한 번 대화하기 전까지 아무것도 안 보인다. 그래서 받을 때마다 적어 두고 켤 때 읽는다.

use std::path::{Path, PathBuf};

use nh_proto::{CodexRateLimits, RateLimitInfo};
use serde::{Deserialize, Serialize};

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Saved {
    #[serde(default)]
    pub claude: Option<RateLimitInfo>,
    #[serde(default)]
    pub codex: Option<CodexRateLimits>,
}

fn path(data_dir: &Path) -> PathBuf {
    data_dir.join("rate-limits.json")
}

/// 없거나 망가졌으면 빈 값. 한도 표시가 없다고 데몬이 못 뜨면 안 된다.
pub fn load(data_dir: &Path) -> Saved {
    let Ok(text) = std::fs::read_to_string(path(data_dir)) else { return Saved::default() };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        tracing::warn!("rate-limits.json 을 읽지 못했어요(무시해요): {e}");
        Saved::default()
    })
}

pub fn save(data_dir: &Path, saved: &Saved) {
    let result = serde_json::to_string_pretty(saved)
        .map_err(anyhow::Error::from)
        .and_then(|text| crate::roster::write_atomic(&path(data_dir), &text));
    if let Err(e) = result {
        tracing::warn!("한도 값을 파일에 남기지 못했어요: {e:#}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 남긴_한도는_다시_읽힌다() {
        let dir = std::env::temp_dir().join(format!("nh-limits-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(load(&dir), Saved::default());
        let saved = Saved {
            claude: Some(RateLimitInfo {
                status: "allowed".into(),
                five_hour: Some(0.41),
                seven_day: Some(0.7),
                resets_at: None,
                limit_type: None,
                five_hour_resets_at: Some(1_795_081_800),
                seven_day_resets_at: None,
                fable: Some(0.93),
                fable_resets_at: Some(1_795_316_400),
                updated_at: Some(1_795_070_000),
            }),
            codex: None,
        };
        save(&dir, &saved);
        assert_eq!(load(&dir), saved);
        std::fs::write(path(&dir), "망가진 글").unwrap();
        assert_eq!(load(&dir), Saved::default());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
