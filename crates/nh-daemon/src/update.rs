//! 고담비 스스로 올리기(자동 업데이트).
//!
//! 데몬이 릴리스에서 새 판을 찾아 받아 두고, 일하는 세션이 없을 때 바꿔 끼운 뒤 다시 켠다.
//! 데몬은 맥·윈도우·리눅스에 같은 코드로 도니, 확인·알림·「쉴 때만」 규칙이 여기 한 곳에 있다.
//!
//! 깔린 방식마다 바꿔 끼우는 법만 다르다.
//! - 고담비.app(macOS): `.dmg` 를 받아 안의 앱을 꺼낸다. Apple 서명이 지금 앱과 같은 팀인지, 공증됐는지 본 뒤에만 쓴다.
//! - 묶음(install.sh·install.ps1 로 푼 폴더): `.tar.gz`/`.zip` 을 받아 릴리스의 `SHA256SUMS.txt` 와 맞춰 본다.
//! - 소스에서 빌드해 띄운 데몬: 아무것도 하지 않는다.
//!
//! 바꿔 끼우기는 데몬이 죽어야 할 수 있어서, 스크립트를 써 놓고 떼어 띄운다(`updates/apply.*`).
//! 스크립트는 데몬을 내리고, 옛 것을 옆으로 치우고, 새 것을 놓고, 다시 띄운다. 안 뜨면 옛 것으로 되돌린다.
//! 올리다 실패한 판은 `update.json` 에 적어 두고 스스로는 다시 시도하지 않는다(되돌리기 → 다시 올리기를 되풀이하지 않게).
//!
//! HTTPS 는 운영체제의 `curl` 로 받는다(push.rs 와 같다).

use crate::member::Shared;
use anyhow::{Context as _, Result, bail};
use nh_proto::{MemberStatus, ServerMsg, UpdateActionKind, UpdateInfo};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicI64, Ordering},
    },
    time::Duration,
};
use tokio::{process::Command, sync::Notify};

const DEFAULT_RELEASES: &str = "https://github.com/malgcheong/godambi/releases";
/// 켜고 나서 처음 확인하기까지.
const FIRST_CHECK: Duration = Duration::from_secs(60);
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const TICK: Duration = Duration::from_secs(15);
/// 스스로 바꿔 끼우려면 사용자가 마지막으로 무언가 시킨 뒤 이만큼 조용해야 한다.
const QUIET: Duration = Duration::from_secs(10 * 60);
/// 스스로 바꿔 끼우기 전에 「모두 쉼」 을 연달아 본 횟수.
const QUIET_TICKS: u32 = 2;
const CHECK_TIMEOUT: &str = "20";
const DOWNLOAD_TIMEOUT: &str = "900";

/// 이 실행 파일에 맞는 묶음 이름의 꼬리(cargo 타깃).
const TARGET: Option<&str> = if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    Some("aarch64-apple-darwin")
} else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
    Some("x86_64-apple-darwin")
} else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    Some("x86_64-unknown-linux-gnu")
} else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
    Some("x86_64-pc-windows-msvc")
} else {
    None
};

/// 깔린 방식.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Install {
    /// 고담비.app 안의 데몬. `app` 은 묶음 폴더.
    MacApp { app: PathBuf },
    /// 릴리스 묶음을 푼 폴더(run.sh·run.ps1 이 있는 곳).
    Bundle { home: PathBuf },
    /// 스스로 올릴 수 없다. 까닭이 있으면 화면에 보인다.
    None { why: Option<String> },
}

/// `update.json`: 다시 켜도 남아야 하는 것.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Saved {
    /// 받아 둔 새 판을 모두 쉴 때 알아서 바꿔 끼울지.
    #[serde(default = "yes")]
    auto: bool,
    /// 바꿔 끼우기를 시작한 판. 다시 떴을 때 이 판이면 성공, 아니면 실패다.
    #[serde(default)]
    attempted: Option<String>,
    /// 그때 돌던 판.
    #[serde(default)]
    attempted_from: Option<String>,
    /// 올리다 실패한 판. 스스로는 다시 시도하지 않는다(사용자가 누르면 한다).
    #[serde(default)]
    skip: Option<String>,
}

fn yes() -> bool {
    true
}

impl Default for Saved {
    fn default() -> Self {
        Self { auto: true, attempted: None, attempted_from: None, skip: None }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Checking,
    Available,
    Downloading,
    Ready,
    Waiting,
    Applying,
    Failed,
}

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Checking => "checking",
            Phase::Available => "available",
            Phase::Downloading => "downloading",
            Phase::Ready => "ready",
            Phase::Waiting => "waiting",
            Phase::Applying => "applying",
            Phase::Failed => "failed",
        }
    }
}

struct State {
    install: Install,
    current: Option<String>,
    releases: String,
    data_dir: PathBuf,
    saved: Saved,
    phase: Phase,
    latest: Option<String>,
    checked_ms: Option<i64>,
    busy: u32,
    updated_from: Option<String>,
    message: Option<String>,
    /// 받아서 검사까지 끝낸 새 판과 그것이 놓인 곳.
    staged: Option<(String, PathBuf)>,
    want_check: bool,
    want_apply: bool,
    quiet_ticks: u32,
}

static STATE: LazyLock<Mutex<Option<State>>> = LazyLock::new(Default::default);
static WAKE: LazyLock<Notify> = LazyLock::new(Notify::new);
/// 사용자가 마지막으로 무언가 시킨 시각(ms). 켠 직후에는 켠 시각.
static LAST_ACTIVITY: AtomicI64 = AtomicI64::new(0);

fn state() -> std::sync::MutexGuard<'static, Option<State>> {
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn now_ms() -> i64 {
    crate::store::now_ms()
}

/// 사용자가 무언가 시켰다(server.rs 가 부른다). 그 뒤 한동안은 스스로 다시 켜지 않는다.
pub fn touch() {
    LAST_ACTIVITY.store(now_ms(), Ordering::Relaxed);
}

fn quiet_for() -> Duration {
    std::env::var("GODAMBI_UPDATE_QUIET_SECS")
        .ok()
        .and_then(|v| v.parse().ok())
        .map(Duration::from_secs)
        .unwrap_or(QUIET)
}

fn saved_path(data_dir: &Path) -> PathBuf {
    data_dir.join("update.json")
}

fn updates_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("updates")
}

fn load_saved(data_dir: &Path) -> Saved {
    let Ok(text) = std::fs::read_to_string(saved_path(data_dir)) else { return Saved::default() };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        tracing::warn!("update.json 을 읽지 못했어요(무시해요): {e}");
        Saved::default()
    })
}

fn store_saved(data_dir: &Path, saved: &Saved) {
    let result = serde_json::to_string_pretty(saved)
        .map_err(anyhow::Error::from)
        .and_then(|text| crate::roster::write_atomic(&saved_path(data_dir), &text));
    if let Err(e) = result {
        tracing::warn!("update.json 을 쓰지 못했어요: {e:#}");
    }
}

// --- 깔린 방식과 지금 판 ------------------------------------------------------------

/// 이름표로 쓸 수 있는 글자만(경로와 명령 인자에 들어간다).
fn valid_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 40
        && !tag.starts_with(['-', '.'])
        && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

fn read_tag(path: &Path) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let tag = text.trim();
    valid_tag(tag).then(|| tag.to_owned())
}

/// 데몬 실행 파일의 자리로 깔린 방식과 지금 판을 안다.
/// 판 이름은 묶음을 만들 때 넣은 `VERSION` 파일에서 읽는다(Cargo 버전은 릴리스 이름표와 따로 논다).
pub fn detect(exe: &Path) -> (Install, Option<String>) {
    let none = |why: Option<&str>| (Install::None { why: why.map(str::to_owned) }, None);
    let Some(dir) = exe.parent() else { return none(None) };

    // 고담비.app/Contents/MacOS/godambi-daemon
    if cfg!(target_os = "macos") && dir.ends_with("Contents/MacOS") {
        let Some(app) = dir.parent().and_then(Path::parent) else { return none(None) };
        if app.extension().is_some_and(|e| e == "app") {
            let Some(tag) = read_tag(&dir.parent().unwrap_or(dir).join("Resources").join("VERSION")) else {
                return none(None);
            };
            if app.components().any(|c| c.as_os_str() == "AppTranslocation") {
                let why = "앱을 「응용 프로그램」 폴더로 옮기면 자동으로 업데이트할 수 있어요.";
                return (Install::None { why: Some(why.into()) }, Some(tag));
            }
            return (Install::MacApp { app: app.to_owned() }, Some(tag));
        }
    }

    // 묶음: run.sh 옆(macOS·Linux), 또는 run.ps1 이 실행 파일을 복사해 둔 dist\ 의 위(Windows).
    let home = if cfg!(windows) {
        match dir.parent() {
            Some(home) if dir.ends_with("dist") && home.join("run.ps1").is_file() => home,
            _ => return none(None),
        }
    } else if dir.join("run.sh").is_file() {
        dir
    } else {
        return none(None);
    };
    // 저장소에서 띄운 것은 묶음이 아니다.
    if home.join("Cargo.toml").exists() {
        return none(None);
    }
    let Some(tag) = read_tag(&home.join("VERSION")) else { return none(None) };
    if TARGET.is_none() {
        return (Install::None { why: Some("이 컴퓨터용 설치 파일이 릴리스에 없어요.".into()) }, Some(tag));
    }
    (Install::Bundle { home: home.to_owned() }, Some(tag))
}

/// 받을 파일 이름.
fn asset_name(install: &Install, tag: &str) -> Option<String> {
    match install {
        Install::MacApp { .. } => {
            let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x86_64" };
            Some(format!("godambi-{tag}-macos-{arch}.dmg"))
        }
        Install::Bundle { .. } => {
            let ext = if cfg!(windows) { "zip" } else { "tar.gz" };
            Some(format!("godambi-{tag}-{}.{ext}", TARGET?))
        }
        Install::None { .. } => None,
    }
}

/// `v0.2.10` → [0, 2, 10]. 숫자 뒤에 붙은 글(`-rc1`)은 버린다.
fn numbers(tag: &str) -> Vec<u64> {
    tag.trim_start_matches(['v', 'V'])
        .split('.')
        .map(|part| part.chars().take_while(char::is_ascii_digit).collect::<String>().parse().unwrap_or(0))
        .collect()
}

/// `latest` 가 `current` 보다 새 판인가.
fn newer(latest: &str, current: &str) -> bool {
    let (mut a, mut b) = (numbers(latest), numbers(current));
    let len = a.len().max(b.len());
    a.resize(len, 0);
    b.resize(len, 0);
    a > b
}

// --- 바깥 명령 -------------------------------------------------------------------

async fn exec(program: &str, args: &[&str], timeout: Duration) -> Result<std::process::Output> {
    let child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .with_context(|| format!("{program} 명령을 실행하지 못했어요"))?;
    tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .with_context(|| format!("{program} 명령이 끝나지 않아요"))?
        .with_context(|| format!("{program} 실행 실패"))
}

async fn run_ok(program: &str, args: &[&str], timeout: Duration) -> Result<String> {
    let out = exec(program, args, timeout).await?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let err = err.trim();
        let tail: String = err.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect();
        bail!("{program} 실패({}) {tail}", out.status);
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn curl() -> &'static str {
    if cfg!(windows) { "curl.exe" } else { "curl" }
}

/// 릴리스의 최신 이름표. `/releases/latest` 는 `/releases/tag/<이름표>` 로 넘겨 준다(install.sh 와 같은 방법).
async fn latest_tag(releases: &str) -> Result<String> {
    let url = format!("{releases}/latest");
    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
    let out = run_ok(
        curl(),
        &["-fsSL", "-o", null, "-w", "%{url_effective}", "--max-time", CHECK_TIMEOUT, &url],
        Duration::from_secs(30),
    )
    .await?;
    let landed = out.trim();
    let tag = landed.rsplit_once("/tag/").map(|(_, tag)| tag).context("공개된 릴리스가 아직 없어요")?;
    let tag = tag.trim_end_matches('/');
    if !valid_tag(tag) {
        bail!("릴리스 버전을 읽지 못했어요: {tag}");
    }
    Ok(tag.to_owned())
}

async fn download(url: &str, dest: &Path) -> Result<()> {
    let dest = dest.to_str().context("경로")?;
    run_ok(curl(), &["-fsSL", "--max-time", DOWNLOAD_TIMEOUT, "-o", dest, url], Duration::from_secs(920))
        .await
        .with_context(|| format!("받지 못했어요: {url}"))?;
    Ok(())
}

fn sha256(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path).with_context(|| format!("{} 열기 실패", path.display()))?;
    let mut hasher = Sha256::new();
    std::io::copy(&mut file, &mut hasher)?;
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// `SHA256SUMS.txt` 에서 그 파일의 값을 찾는다(`<값>  <이름>` 이나 `<값> *<이름>`).
fn sum_for(sums: &str, file: &str) -> Option<String> {
    sums.lines().find_map(|line| {
        let mut parts = line.split_whitespace();
        let hash = parts.next()?;
        let name = parts.next()?.trim_start_matches('*');
        (name == file && hash.len() == 64).then(|| hash.to_ascii_lowercase())
    })
}

// --- 받아서 검사하기 ----------------------------------------------------------------

/// 새 판을 받아 검사하고 놓을 곳을 돌려준다.
async fn stage(install: &Install, releases: &str, data_dir: &Path, tag: &str) -> Result<PathBuf> {
    let file = asset_name(install, tag).context("이 컴퓨터용 설치 파일이 없어요")?;
    let dir = updates_dir(data_dir);
    let _ = tokio::fs::remove_dir_all(&dir).await;
    tokio::fs::create_dir_all(&dir).await.with_context(|| format!("{} 폴더를 만들지 못했어요", dir.display()))?;
    let package = dir.join(&file);
    download(&format!("{releases}/download/{tag}/{file}"), &package).await?;

    // 릴리스의 체크섬과 맞춰 본다. 맥 앱은 목록에 없어도 된다(아래에서 Apple 서명으로 검사한다).
    let sums_path = dir.join("SHA256SUMS.txt");
    let sums = match download(&format!("{releases}/download/{tag}/SHA256SUMS.txt"), &sums_path).await {
        Ok(()) => tokio::fs::read_to_string(&sums_path).await.ok(),
        Err(_) => None,
    };
    let want = sums.as_deref().and_then(|sums| sum_for(sums, &file));
    match (&want, install) {
        (Some(want), _) => {
            let package = package.clone();
            let got = tokio::task::spawn_blocking(move || sha256(&package)).await??;
            if *want != got {
                bail!("받은 파일이 릴리스의 체크섬과 달라요");
            }
        }
        (None, Install::MacApp { .. }) => {}
        (None, _) => bail!("릴리스의 SHA256SUMS.txt에 {file} 파일이 없어 확인할 수 없어요"),
    }

    let out = dir.join("stage");
    tokio::fs::create_dir_all(&out).await?;
    let staged = match install {
        #[cfg(target_os = "macos")]
        Install::MacApp { app } => stage_mac_app(app, &dir, &package, &out).await?,
        #[cfg(not(target_os = "macos"))]
        Install::MacApp { .. } => bail!("여기서는 자동으로 업데이트할 수 없어요"),
        Install::Bundle { .. } => stage_bundle(&package, &out, &file).await?,
        Install::None { .. } => bail!("여기서는 자동으로 업데이트할 수 없어요"),
    };
    let _ = tokio::fs::remove_file(&package).await;
    Ok(staged)
}

async fn stage_bundle(package: &Path, out: &Path, file: &str) -> Result<PathBuf> {
    let (package_s, out_s) = (package.to_str().context("경로")?, out.to_str().context("경로")?);
    // Windows 10 이상의 tar(bsdtar)는 zip 도 푼다.
    let flag = if cfg!(windows) { "-xf" } else { "-xzf" };
    run_ok("tar", &[flag, package_s, "-C", out_s], Duration::from_secs(300)).await.context("설치 파일의 압축을 풀지 못했어요")?;
    let name = file.trim_end_matches(".tar.gz").trim_end_matches(".zip");
    let staged = out.join(name);
    let exe = if cfg!(windows) { "godambi-daemon.exe" } else { "godambi-daemon" };
    let runner = if cfg!(windows) { "run.ps1" } else { "run.sh" };
    if !staged.join(exe).is_file() || !staged.join(runner).is_file() {
        bail!("설치 파일 내용이 예상과 달라요 ({file})");
    }
    Ok(staged)
}

#[cfg(target_os = "macos")]
/// `codesign -dv` 가 알려 주는 (팀, 식별자). 서명이 없거나 임시 서명이면 팀이 없다.
async fn signature(path: &Path) -> Result<(Option<String>, Option<String>)> {
    let out = exec("/usr/bin/codesign", &["-dv", "--verbose=2", path.to_str().context("경로")?], Duration::from_secs(30)).await?;
    let text = String::from_utf8_lossy(&out.stderr);
    let field = |key: &str| {
        text.lines().find_map(|line| line.strip_prefix(key)).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty() && v != "not set")
    };
    Ok((field("TeamIdentifier="), field("Identifier=")))
}

#[cfg(target_os = "macos")]
async fn stage_mac_app(current: &Path, dir: &Path, package: &Path, out: &Path) -> Result<PathBuf> {
    let (team, ident) = signature(current).await?;
    let team = team.context("지금 앱이 Apple 개발자 서명이 없는 버전이라 자동으로 업데이트할 수 없어요")?;

    let mount = dir.join("mnt");
    tokio::fs::create_dir_all(&mount).await?;
    let (mount_s, package_s) = (mount.to_str().context("경로")?, package.to_str().context("경로")?);
    run_ok(
        "/usr/bin/hdiutil",
        &["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mount_s, package_s],
        Duration::from_secs(120),
    )
    .await
    .context("설치 파일을 열지 못했어요")?;
    let copied = async {
        let mut found = None;
        let mut entries = tokio::fs::read_dir(&mount).await?;
        while let Some(entry) = entries.next_entry().await? {
            let path = entry.path();
            if path.extension().is_some_and(|e| e == "app") && !entry.file_type().await?.is_symlink() {
                found = Some(path);
                break;
            }
        }
        let source = found.context("설치 파일 안에 앱이 없어요")?;
        let staged = out.join(source.file_name().context("앱 이름")?);
        run_ok("/usr/bin/ditto", &[source.to_str().context("경로")?, staged.to_str().context("경로")?], Duration::from_secs(300))
            .await
            .context("앱을 꺼내지 못했어요")?;
        anyhow::Ok(staged)
    }
    .await;
    let _ = exec("/usr/bin/hdiutil", &["detach", "-force", mount_s], Duration::from_secs(60)).await;
    let staged = copied?;

    // 지금 앱과 같은 개발자가 서명했고, 서명이 온전하고, Apple 공증을 받았을 때만 쓴다.
    let staged_s = staged.to_str().context("경로")?;
    run_ok("/usr/bin/codesign", &["--verify", "--deep", "--strict", staged_s], Duration::from_secs(120))
        .await
        .context("새 앱의 서명이 온전하지 않아요")?;
    let (new_team, new_ident) = signature(&staged).await?;
    if new_team.as_deref() != Some(team.as_str()) || new_ident != ident {
        bail!("새 앱의 서명이 지금 앱과 달라요");
    }
    run_ok("/usr/sbin/spctl", &["--assess", "--type", "execute", staged_s], Duration::from_secs(120))
        .await
        .context("새 앱이 Apple 공증을 통과하지 못했어요")?;
    if read_tag(&staged.join("Contents/Resources/VERSION")).is_none() {
        bail!("새 앱에 버전 정보가 없어요");
    }
    Ok(staged)
}

// --- 바꿔 끼우기 -------------------------------------------------------------------

/// 묶음(macOS·Linux): 데몬을 내리고 폴더를 바꾼 뒤 run.sh 로 다시 띄운다. 안 뜨면 옛 폴더로 되돌린다.
#[cfg(unix)]
const APPLY_BUNDLE_SH: &str = r#"#!/bin/bash
# 고담비 데몬이 써 놓고 띄운다(update.rs). 인자: <묶음 폴더> <새 묶음> <판> <포트> <데몬 pid> [데몬 인자...]
set -u
home="$1"; stage="$2"; version="$3"; port="$4"; pid="$5"; shift 5
work="$(dirname "$(dirname "$stage")")"
url="http://127.0.0.1:$port/"
say() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
up() { curl -fsS -o /dev/null --max-time 2 "$url" 2>/dev/null; }
wait_up() { for _ in $(seq 1 60); do up && return 0; sleep 0.5; done; return 1; }
stop() {
  kill "$1" 2>/dev/null
  for _ in $(seq 1 50); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.2; done
  kill -9 "$1" 2>/dev/null; sleep 0.5
}
start() { "$home/run.sh" --no-open -- "$@"; }

say "시작: $home → $version (데몬 $pid)"
stop "$pid"
old="$home.old.$$"
[ -d "$home/logs" ] && mv "$home/logs" "$stage/logs"
if ! mv "$home" "$old"; then
  say "이전 버전을 옮기지 못했어요. 그대로 다시 시작해요."
  [ -d "$stage/logs" ] && mv "$stage/logs" "$home/logs"
  start "$@"; exit 1
fi
if mv "$stage" "$home"; then
  printf '%s\n' "$version" >"$home/VERSION"
  if start "$@" && wait_up; then
    rm -rf "$old"
    say "끝: $version 버전으로 업데이트했어요."
    exit 0
  fi
  say "새 버전이 실행되지 않아요. 이전 버전으로 되돌려요."
  for p in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null); do stop "$p"; done
  rm -rf "$work/failed"
  [ -d "$home/logs" ] && mv "$home/logs" "$old/logs"
  mv "$home" "$work/failed"
else
  say "새 버전을 설치하지 못했어요. 이전 버전으로 되돌려요."
  [ -d "$stage/logs" ] && mv "$stage/logs" "$old/logs"
fi
mv "$old" "$home"
start "$@"
wait_up && say "이전 버전으로 다시 시작했어요." || say "이전 버전도 실행되지 않아요."
exit 1
"#;

/// 고담비.app: 창과 데몬을 내리고 앱을 바꾼 뒤 다시 연다. 안 뜨면 옛 앱으로 되돌린다.
#[cfg(unix)]
const APPLY_MAC_APP_SH: &str = r#"#!/bin/bash
# 고담비 데몬이 써 놓고 띄운다(update.rs). 인자: <앱> <새 앱> <포트> <데몬 pid>
set -u
app="$1"; stage="$2"; port="$3"; pid="$4"
work="$(dirname "$(dirname "$stage")")"
url="http://127.0.0.1:$port/"
say() { printf '%s %s\n' "$(date '+%F %T')" "$*"; }
up() { curl -fsS -o /dev/null --max-time 2 "$url" 2>/dev/null; }
wait_up() { for _ in $(seq 1 80); do up && return 0; sleep 0.5; done; return 1; }
stop() {
  kill "$1" 2>/dev/null
  for _ in $(seq 1 50); do kill -0 "$1" 2>/dev/null || return 0; sleep 0.2; done
  kill -9 "$1" 2>/dev/null; sleep 0.5
}
# 이 앱의 창 프로세스(다른 자리에 깔린 고담비는 건드리지 않는다).
# 한글 경로는 ps 가 풀어 쓴 자모로 내놓아 글자로 견주면 어긋난다. 같은 파일인지(-ef)로 견준다.
windows() {
  for p in $(pgrep -x godambi-app); do
    exe="$(LC_ALL=en_US.UTF-8 ps -o comm= -p "$p" 2>/dev/null)"
    [ -n "$exe" ] && [ "$exe" -ef "$app/Contents/MacOS/godambi-app" ] && echo "$p"
  done
}
had_window=0
[ -n "$(windows)" ] && had_window=1
# 창이 떠 있었으면 창으로, 아니면 데몬만 다시 띄운다.
start() {
  if [ "$had_window" = 1 ]; then /usr/bin/open "$app"
  else GODAMBI_NO_OPEN=1 "$app/Contents/MacOS/godambi" >/dev/null
  fi
}
stop_all() {
  for p in $(windows); do stop "$p"; done
  for p in $(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null); do stop "$p"; done
}

say "시작: $app (데몬 $pid, 창 $had_window)"
for p in $(windows); do stop "$p"; done
stop "$pid"
old="$work/old.app"
rm -rf "$old"
if ! mv "$app" "$old"; then
  say "이전 앱을 옮기지 못했어요. 그대로 다시 시작해요."
  start; exit 1
fi
if mv "$stage" "$app"; then
  if start && wait_up; then
    rm -rf "$old"
    say "끝: 새 앱으로 업데이트했어요."
    exit 0
  fi
  say "새 앱이 실행되지 않아요. 이전 앱으로 되돌려요."
  stop_all
  rm -rf "$work/failed.app"
  mv "$app" "$work/failed.app"
else
  say "새 앱을 설치하지 못했어요. 이전 앱으로 되돌려요."
fi
mv "$old" "$app"
start
wait_up && say "이전 앱으로 다시 시작했어요." || say "이전 앱도 실행되지 않아요."
exit 1
"#;

/// 묶음(Windows): 창과 데몬을 내리고 dist\ 밖의 파일을 바꾼 뒤 run.ps1 로 다시 띄운다(install.ps1 과 같은 방법).
/// 안 되면 옛 파일로 되돌린다.
#[cfg(windows)]
const APPLY_BUNDLE_PS1: &str = r#"# 고담비 데몬이 써 놓고 띄운다(update.rs).
param([string]$HomeDir, [string]$Stage, [string]$Version, [int]$DaemonPid, [string]$Log)
$ErrorActionPreference = 'Stop'
function Say([string]$text) { Add-Content -Path $Log -Value ("{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $text) -Encoding UTF8 }
function Start-Godambi {
    $ps = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path $ps)) { $ps = 'powershell.exe' }
    & $ps -NoProfile -ExecutionPolicy Bypass -File (Join-Path $HomeDir 'run.ps1')
}
function Test-Daemon {
    for ($i = 0; $i -lt 30; $i++) {
        if (Get-Process godambi-daemon -ErrorAction SilentlyContinue) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}
Say "시작: $HomeDir → $Version (데몬 $DaemonPid)"
Get-Process godambi-app -ErrorAction SilentlyContinue | Stop-Process -Force -Confirm:$false
Stop-Process -Id $DaemonPid -Force -Confirm:$false -ErrorAction SilentlyContinue
Get-Process godambi-daemon -ErrorAction SilentlyContinue | Stop-Process -Force -Confirm:$false
Start-Sleep -Milliseconds 700
$old = Join-Path (Split-Path $Stage -Parent) 'old'
if (Test-Path $old) { Remove-Item -Recurse -Force $old }
New-Item -ItemType Directory -Force $old | Out-Null
$ok = $false
try {
    # run.ps1 은 실행 파일을 dist\ 로 복사해 띄운다. dist\ (돌던 실행 파일과 로그)는 그대로 둔다.
    Get-ChildItem -Force $HomeDir | Where-Object { $_.Name -ne 'dist' } | Move-Item -Destination $old -Force
    Copy-Item -Path (Join-Path $Stage '*') -Destination $HomeDir -Recurse -Force
    Set-Content -Path (Join-Path $HomeDir 'VERSION') -Value $Version -Encoding ASCII
    Start-Godambi
    $ok = Test-Daemon
} catch {
    Say "업데이트 설치 실패: $_"
}
if ($ok) {
    Remove-Item -Recurse -Force $old -ErrorAction SilentlyContinue
    Say "끝: $Version 버전으로 업데이트했어요."
    exit 0
}
Say '새 버전이 실행되지 않아요. 이전 버전으로 되돌려요.'
try {
    Get-Process godambi-app, godambi-daemon -ErrorAction SilentlyContinue | Stop-Process -Force -Confirm:$false
    Start-Sleep -Milliseconds 700
    Get-ChildItem -Force $HomeDir | Where-Object { $_.Name -ne 'dist' } | Remove-Item -Recurse -Force
    Get-ChildItem -Force $old | Move-Item -Destination $HomeDir -Force
    Start-Godambi
    if (Test-Daemon) { Say '이전 버전으로 다시 시작했어요.' } else { Say '이전 버전도 실행되지 않아요.' }
} catch {
    Say "되돌리기 실패: $_"
}
exit 1
"#;

/// 바꿔 끼우는 스크립트를 써 놓고 떼어 띄운다. 스크립트가 이 데몬을 내린다.
fn spawn_apply(install: &Install, data_dir: &Path, staged: &Path, tag: &str, port: u16) -> Result<()> {
    let dir = updates_dir(data_dir);
    let log_path = dir.join("apply.log");
    let pid = std::process::id().to_string();
    let port = port.to_string();
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt as _;
        let (text, args): (&str, Vec<std::ffi::OsString>) = match install {
            Install::MacApp { app } => (APPLY_MAC_APP_SH, vec![app.into(), staged.into(), port.into(), pid.into()]),
            Install::Bundle { home } => {
                let mut args: Vec<std::ffi::OsString> = vec![home.into(), staged.into(), tag.into(), port.into(), pid.into()];
                // 다시 띄울 때 지금 데몬이 받은 인자(--port, --data-dir …)를 그대로 넘긴다.
                args.extend(std::env::args_os().skip(1));
                (APPLY_BUNDLE_SH, args)
            }
            Install::None { .. } => bail!("여기서는 자동으로 업데이트할 수 없어요"),
        };
        let script = dir.join("apply.sh");
        std::fs::write(&script, text).with_context(|| format!("{} 쓰기 실패", script.display()))?;
        let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)?;
        std::process::Command::new("/bin/bash")
            .arg(&script)
            .args(args)
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            // 데몬과 다른 프로세스 그룹: 데몬이 내려가도 끝까지 돈다.
            .process_group(0)
            .spawn()
            .context("업데이트 스크립트를 실행하지 못했어요")?;
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt as _;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let Install::Bundle { home } = install else { bail!("여기서는 자동으로 업데이트할 수 없어요") };
        let _ = port;
        let script = dir.join("apply.ps1");
        // PowerShell 5 는 BOM 이 없으면 한글을 못 읽는다.
        let mut text = String::from("\u{feff}");
        text.push_str(APPLY_BUNDLE_PS1);
        std::fs::write(&script, text).with_context(|| format!("{} 쓰기 실패", script.display()))?;
        std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"])
            .arg(&script)
            .arg("-HomeDir")
            .arg(home)
            .arg("-Stage")
            .arg(staged)
            .args(["-Version", tag, "-DaemonPid", &pid, "-Log"])
            .arg(&log_path)
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW)
            .spawn()
            .context("업데이트 스크립트를 실행하지 못했어요")?;
    }
    Ok(())
}

// --- 상태 ----------------------------------------------------------------------

fn info_of(st: &State) -> UpdateInfo {
    let (install, off_why) = match &st.install {
        Install::MacApp { .. } => ("mac_app", None),
        Install::Bundle { .. } => ("bundle", None),
        Install::None { why } => ("none", why.clone()),
    };
    let off = matches!(st.install, Install::None { .. });
    UpdateInfo {
        current: st.current.clone(),
        install: install.into(),
        latest: st.latest.clone(),
        state: if off { "off".into() } else { st.phase.name().into() },
        auto: st.saved.auto,
        checked_ms: st.checked_ms,
        busy: st.busy,
        updated_from: st.updated_from.clone(),
        message: if off { off_why } else { st.message.clone() },
        notes_url: st.latest.as_ref().map(|tag| format!("{}/tag/{tag}", st.releases)),
    }
}

/// 지금 상태(새로 연 화면에 보낸다).
pub fn info() -> UpdateInfo {
    match state().as_ref() {
        Some(st) => info_of(st),
        None => UpdateInfo { install: "none".into(), state: "off".into(), ..Default::default() },
    }
}

fn broadcast(shared: &Shared) {
    shared.broadcast(ServerMsg::Update { info: info() });
}

/// 상태를 고치고 모든 화면에 알린다.
fn change(shared: &Shared, edit: impl FnOnce(&mut State)) {
    if let Some(st) = state().as_mut() {
        edit(st);
    }
    broadcast(shared);
}

/// 데몬을 켤 때 한 번: 깔린 방식을 알아보고, 지난번 바꿔 끼우기가 어떻게 됐는지 본다.
pub fn init(data_dir: &Path) {
    touch();
    let (install, current) = match std::env::current_exe() {
        Ok(exe) => detect(&exe),
        Err(_) => (Install::None { why: None }, None),
    };
    let releases = std::env::var("GODAMBI_RELEASE_URL")
        .ok()
        .map(|url| url.trim().trim_end_matches('/').to_owned())
        .filter(|url| url.starts_with("https://") || url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:"))
        .unwrap_or_else(|| DEFAULT_RELEASES.to_owned());
    let mut saved = load_saved(data_dir);
    let mut st = State {
        install,
        current,
        releases,
        data_dir: data_dir.to_owned(),
        saved: saved.clone(),
        phase: Phase::Idle,
        latest: None,
        checked_ms: None,
        busy: 0,
        updated_from: None,
        message: None,
        staged: None,
        want_check: false,
        want_apply: false,
        quiet_ticks: 0,
    };
    if let Some(attempted) = saved.attempted.take() {
        if st.current.as_deref() == Some(attempted.as_str()) {
            tracing::info!(from = ?saved.attempted_from, to = %attempted, "새 판으로 올라왔어요");
            st.updated_from = saved.attempted_from.take();
            saved.skip = None;
            // `updates/` 는 지우지 않는다: 바꿔 끼우는 스크립트가 아직 거기서 돌며 옛 것을 치우고 기록을 남긴다.
        } else {
            let log = updates_dir(data_dir).join("apply.log");
            tracing::warn!(to = %attempted, log = %log.display(), "새 판으로 올리지 못했어요");
            st.phase = Phase::Failed;
            st.latest = Some(attempted.clone());
            st.message = Some(format!("{attempted} 버전으로 업데이트하지 못해 이전 버전 그대로예요. 기록: {}", log.display()));
            saved.skip = Some(attempted);
            saved.attempted_from = None;
        }
        store_saved(data_dir, &saved);
        st.saved = saved;
    }
    tracing::info!(install = ?st.install, current = ?st.current, "업데이트");
    *state() = Some(st);
}

/// 일하는 세션 수(승인을 기다리는 것과 백그라운드 작업 포함)와 돌고 있는 깔기·로그인.
fn busy(shared: &Shared) -> u32 {
    let members = shared
        .members()
        .iter()
        .filter(|m| !matches!(m.status, MemberStatus::Idle | MemberStatus::Offline | MemberStatus::Failed { .. }))
        .count();
    let jobs = crate::connect_job::snapshot().iter().filter(|job| job.state == "running").count();
    (members + jobs) as u32
}

/// 화면에서 누른 일.
pub fn act(shared: &Shared, action: UpdateActionKind) -> Result<()> {
    {
        let mut guard = state();
        let st = guard.as_mut().context("업데이트를 쓸 수 없어요")?;
        if matches!(st.install, Install::None { .. }) {
            bail!("여기서는 자동으로 업데이트할 수 없어요");
        }
        match action {
            UpdateActionKind::Check => st.want_check = true,
            UpdateActionKind::Apply => {
                if !matches!(st.phase, Phase::Available | Phase::Ready | Phase::Waiting | Phase::Failed | Phase::Downloading) {
                    bail!("업데이트할 새 버전이 없어요");
                }
                if st.phase == Phase::Failed {
                    // 실패한 판을 사람이 다시 시키면 처음부터 다시 받는다.
                    st.phase = Phase::Available;
                    st.staged = None;
                    st.message = None;
                }
                st.want_apply = true;
            }
            UpdateActionKind::Cancel => {
                st.want_apply = false;
                if st.phase == Phase::Waiting {
                    st.phase = Phase::Ready;
                    st.busy = 0;
                }
            }
        }
    }
    broadcast(shared);
    WAKE.notify_one();
    Ok(())
}

pub fn set_auto(shared: &Shared, on: bool) {
    change(shared, |st| {
        st.saved.auto = on;
        st.quiet_ticks = 0;
        store_saved(&st.data_dir, &st.saved);
    });
    WAKE.notify_one();
}

/// 데몬과 함께 도는 작업: 때가 되면 확인하고, 받아 두고, 쉴 때 바꿔 끼운다.
pub async fn run(shared: Arc<Shared>) {
    if state().as_ref().is_none_or(|st| matches!(st.install, Install::None { .. })) {
        return;
    }
    let mut next_check = tokio::time::Instant::now() + FIRST_CHECK;
    loop {
        tokio::select! {
            _ = tokio::time::sleep(TICK) => {}
            _ = WAKE.notified() => {}
        }
        step(&shared, &mut next_check).await;
    }
}

async fn step(shared: &Arc<Shared>, next_check: &mut tokio::time::Instant) {
    // 1. 새 판 확인.
    let (asked, phase, releases, current) = {
        let mut guard = state();
        let Some(st) = guard.as_mut() else { return };
        (std::mem::take(&mut st.want_check), st.phase, st.releases.clone(), st.current.clone())
    };
    if phase == Phase::Applying {
        return;
    }
    let due = tokio::time::Instant::now() >= *next_check;
    if (asked || due) && phase != Phase::Downloading {
        *next_check = tokio::time::Instant::now() + CHECK_EVERY;
        if matches!(phase, Phase::Idle | Phase::Failed) {
            change(shared, |st| st.phase = Phase::Checking);
        }
        let found = latest_tag(&releases).await;
        change(shared, |st| {
            if st.phase == Phase::Checking {
                st.phase = phase;
            }
            match found {
                Ok(tag) => {
                    st.checked_ms = Some(now_ms());
                    let is_new = current.as_deref().is_some_and(|current| newer(&tag, current));
                    if !is_new {
                        st.phase = Phase::Idle;
                        st.message = None;
                        st.staged = None;
                        st.want_apply = false;
                    } else if st.staged.as_ref().is_some_and(|(staged, _)| *staged == tag) {
                        // 이미 받아 둔 판 그대로다.
                    } else if st.phase == Phase::Failed && st.saved.skip.as_deref() == Some(tag.as_str()) {
                        // 바꿔 끼우다 실패한 판 그대로다. 까닭을 남겨 두고 사람이 다시 시키기를 기다린다.
                    } else {
                        // 새 판이 나왔거나, 지난번에 받다가 실패했다(다시 받아 본다).
                        st.phase = Phase::Available;
                        st.message = None;
                        st.staged = None;
                    }
                    st.latest = Some(tag);
                }
                Err(e) => {
                    tracing::debug!("새 판 확인: {e:#}");
                    if asked {
                        st.message = Some(format!("새 버전을 확인하지 못했어요. {e:#}"));
                    }
                }
            }
        });
    }

    // 2. 받아 두기: 알아서 올리기가 켜져 있거나 사용자가 올리라고 했을 때.
    let job = {
        let guard = state();
        let Some(st) = guard.as_ref() else { return };
        let tag = st.latest.clone();
        let skipped = tag.is_some() && st.saved.skip == tag;
        (st.phase == Phase::Available && (st.want_apply || (st.saved.auto && !skipped)))
            .then(|| (st.install.clone(), st.releases.clone(), st.data_dir.clone(), tag))
    };
    if let Some((install, releases, data_dir, Some(tag))) = job {
        change(shared, |st| st.phase = Phase::Downloading);
        tracing::info!(%tag, "새 판을 받아요");
        let result = stage(&install, &releases, &data_dir, &tag).await;
        change(shared, |st| match result {
            Ok(path) => {
                tracing::info!(%tag, path = %path.display(), "새 판을 받아 두었어요");
                st.staged = Some((tag, path));
                st.phase = Phase::Ready;
                st.quiet_ticks = 0;
            }
            Err(e) => {
                tracing::warn!("새 판 받기: {e:#}");
                st.phase = Phase::Failed;
                st.want_apply = false;
                st.message = Some(format!("{e:#}"));
            }
        });
    }

    // 3. 바꿔 끼우기: 일하는 세션이 없을 때만.
    let working = busy(shared);
    let go = {
        let mut guard = state();
        let Some(st) = guard.as_mut() else { return };
        if !matches!(st.phase, Phase::Ready | Phase::Waiting) {
            return;
        }
        let Some((tag, path)) = st.staged.clone() else { return };
        let go = if st.want_apply {
            working == 0
        } else if st.saved.auto && st.saved.skip.as_deref() != Some(tag.as_str()) {
            let quiet = now_ms() - LAST_ACTIVITY.load(Ordering::Relaxed) >= quiet_for().as_millis() as i64;
            st.quiet_ticks = if working == 0 && quiet { st.quiet_ticks + 1 } else { 0 };
            st.quiet_ticks >= QUIET_TICKS
        } else {
            false
        };
        go.then(|| (st.install.clone(), st.data_dir.clone(), tag, path))
    };
    let Some((install, data_dir, tag, path)) = go else {
        // 사용자가 올리라고 했는데 일하는 세션이 있으면 몇이 남았는지 보인다.
        let mut changed = false;
        if let Some(st) = state().as_mut() {
            if st.want_apply && (st.phase != Phase::Waiting || st.busy != working) {
                st.phase = Phase::Waiting;
                st.busy = working;
                changed = true;
            }
        }
        if changed {
            broadcast(shared);
        }
        return;
    };
    tracing::info!(%tag, "새 판으로 바꿔 끼워요. 데몬이 곧 다시 켜져요");
    change(shared, |st| {
        st.phase = Phase::Applying;
        st.busy = 0;
        st.saved.attempted = Some(tag.clone());
        st.saved.attempted_from = st.current.clone();
        store_saved(&st.data_dir, &st.saved);
    });
    // 화면이 「다시 켜는 중」 을 받을 틈을 준다.
    tokio::time::sleep(Duration::from_millis(800)).await;
    let failed = match spawn_apply(&install, &data_dir, &path, &tag, shared.port) {
        Ok(()) => {
            // 스크립트가 이 데몬을 내린다. 한참 지나도 살아 있으면 실패한 것이다.
            tokio::time::sleep(Duration::from_secs(120)).await;
            "업데이트 스크립트가 고담비를 종료하지 못했어요".to_owned()
        }
        Err(e) => format!("{e:#}"),
    };
    tracing::warn!("새 판으로 바꿔 끼우기: {failed}");
    change(shared, |st| {
        st.phase = Phase::Failed;
        st.want_apply = false;
        st.message = Some(failed);
        st.saved.skip = st.saved.attempted.take();
        st.saved.attempted_from = None;
        store_saved(&st.data_dir, &st.saved);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 새_판인지_숫자로_견준다() {
        assert!(newer("v0.2.10", "v0.2.9"));
        assert!(newer("v0.3", "v0.2.9"));
        assert!(newer("v1.0.0", "0.9.9"));
        assert!(!newer("v0.2.2", "v0.2.2"));
        assert!(!newer("v0.2.1", "v0.2.2"));
        assert!(!newer("v0.2", "v0.2.0"));
        // 뒤에 붙은 글은 보지 않는다: 같은 숫자면 새 판이 아니다.
        assert!(!newer("v0.2.2-rc1", "v0.2.2"));
    }

    #[test]
    fn 이름표는_안전한_글자만() {
        assert!(valid_tag("v0.2.3"));
        assert!(valid_tag("v1.0.0-rc_1"));
        for bad in ["", "-rf", "..", "v1/../x", "v1 2", "v1;rm", "v1\n", &"v".repeat(41)] {
            assert!(!valid_tag(bad), "{bad:?}");
        }
    }

    #[test]
    fn 체크섬_목록에서_그_파일을_찾는다() {
        let a = "a".repeat(64);
        let b = "B".repeat(64);
        let sums = format!("{a}  godambi-v1-x.tar.gz\n{b} *godambi-v1-y.zip\nshort  z\n");
        assert_eq!(sum_for(&sums, "godambi-v1-x.tar.gz"), Some(a));
        assert_eq!(sum_for(&sums, "godambi-v1-y.zip"), Some("b".repeat(64)));
        assert_eq!(sum_for(&sums, "z"), None);
        assert_eq!(sum_for(&sums, "none"), None);
    }

    #[test]
    fn 파일의_sha256() {
        let path = std::env::temp_dir().join(format!("nh-update-sha-{}", std::process::id()));
        std::fs::write(&path, b"abc").unwrap();
        assert_eq!(sha256(&path).unwrap(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        let _ = std::fs::remove_file(&path);
    }

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nh-update-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[cfg(unix)]
    #[test]
    fn 묶음을_푼_폴더는_스스로_올릴_수_있다() {
        let home = temp("bundle");
        std::fs::write(home.join("run.sh"), "").unwrap();
        let exe = home.join("godambi-daemon");
        // VERSION 이 없으면(옛 묶음) 못 올린다.
        assert_eq!(detect(&exe), (Install::None { why: None }, None));
        std::fs::write(home.join("VERSION"), "v0.2.2\n").unwrap();
        let (install, current) = detect(&exe);
        assert_eq!(current.as_deref(), Some("v0.2.2"));
        if TARGET.is_some() {
            assert_eq!(install, Install::Bundle { home: home.clone() });
            assert!(asset_name(&install, "v0.2.3").unwrap().starts_with("godambi-v0.2.3-"));
        }
        // 저장소에서 띄운 것은 건드리지 않는다.
        std::fs::write(home.join("Cargo.toml"), "").unwrap();
        assert_eq!(detect(&exe), (Install::None { why: None }, None));
        let _ = std::fs::remove_dir_all(&home);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn 앱_묶음_안의_데몬은_앱을_올린다() {
        let root = temp("app");
        let app = root.join("고담비.app");
        let bin = app.join("Contents/MacOS");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::create_dir_all(app.join("Contents/Resources")).unwrap();
        let exe = bin.join("godambi-daemon");
        assert_eq!(detect(&exe), (Install::None { why: None }, None));
        std::fs::write(app.join("Contents/Resources/VERSION"), "v0.2.2").unwrap();
        let (install, current) = detect(&exe);
        assert_eq!(install, Install::MacApp { app: app.clone() });
        assert_eq!(current.as_deref(), Some("v0.2.2"));
        let file = asset_name(&install, "v0.2.3").unwrap();
        assert!(file.starts_with("godambi-v0.2.3-macos-") && file.ends_with(".dmg"), "{file}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn 남긴_설정은_옛_파일도_읽는다() {
        let saved: Saved = serde_json::from_str("{}").unwrap();
        assert_eq!(saved, Saved::default());
        assert!(saved.auto);
        let saved: Saved = serde_json::from_str(r#"{"auto":false,"skip":"v0.2.3"}"#).unwrap();
        assert!(!saved.auto);
        assert_eq!(saved.skip.as_deref(), Some("v0.2.3"));
    }
}
