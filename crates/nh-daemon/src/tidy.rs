//! worktree 정리: 세션이 만든 git worktree 중 오래 안 쓴 것을 지워 디스크를 비운다.
//!
//! 세션은 저장소를 고칠 때마다 `git worktree add` 로 따로 뜨고(router 의 지침), 일을 넘길 때 `--repo` 를 주면 데몬도 하나씩
//! 만든다(team::make_worktree). 하나하나는 작아도 빌드 결과(`target`, `dist`)나 `node_modules` 가 쌓이면 수백 MB 씩 된다.
//!
//! 지우는 것은 worktree **폴더**뿐이다. 브랜치와 커밋은 원본 저장소에 그대로 남으니 `git worktree add <경로> <브랜치>` 로
//! 언제든 다시 띄울 수 있다. 그래서 아래를 모두 만족할 때만 지운다.
//!   - 세션의 명령 기록(`worktree add`)이나 넘긴 일에 나온 경로이고, git 이 그 폴더를 연결된 worktree 로 안다(사용자가 손으로
//!     만든 worktree 는 건드리지 않는다).
//!   - 커밋하지 않은 변경이 없다. 추적하지 않는 파일이 하나라도 있으면 두고, 바로가기(심볼릭 링크·정션)만 예외로 친다.
//!   - `.gitignore` 에 걸린 파일은 빌드 결과·패키지·캐시([`DISPOSABLE_DIRS`])만 있다. 커밋 금지로 둔 모델 파일(GLB)이나
//!     `.env` 처럼 그 폴더에만 있을 수 있는 것이 있으면 둔다.
//!   - HEAD 커밋이 어떤 브랜치·태그에서 닿는다(떨어진 HEAD 에서만 있는 커밋을 잃지 않게).
//!   - [`Config::worktree_idle_hours`](crate::config::Config) 동안 git 으로 무엇을 하지도(커밋·체크아웃·add),
//!     세션의 툴 입력에 폴더 이름이 나오지도 않았다.
//!   - `git worktree lock` 으로 잠겨 있지 않고, 어느 구성원의 작업 폴더도 그 안에 있지 않다.
//!
//! 지울 때는 먼저 폴더 안의 바로가기를 모두 끊고(따라 들어가지 않는다) 다시 깨끗한지 본 뒤 `git worktree remove` 를
//! `--force` 없이 부른다. 예전에 worktree 를 지우다가 바로가기를 따라가 원본 저장소의 `node_modules` 가 지워진 일이 있었다.

use crate::{fold, member::Shared, store::now_ms};
use anyhow::{bail, Context as _, Result};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};

/// 이만큼마다 살핀다. 데몬이 뜬 직후에는 [`FIRST_DELAY`] 를 기다린다.
const TICK: Duration = Duration::from_secs(30 * 60);
const FIRST_DELAY: Duration = Duration::from_secs(5 * 60);
const GIT_TIMEOUT: Duration = Duration::from_secs(30);
/// git 이 [`GIT_TIMEOUT`] 안에 끝나지 않았을 때 오류 글에 들어가는 말.
pub const TIMEOUT_MARK: &str = "안에 끝나지 않았어요";

pub async fn run(shared: Arc<Shared>, idle_hours: u64) {
    if idle_hours == 0 {
        tracing::info!("worktree 정리를 끕니다(worktree_idle_hours = 0)");
        return;
    }
    let idle = Duration::from_secs(idle_hours * 3600);
    let mut ticker = tokio::time::interval_at(tokio::time::Instant::now() + FIRST_DELAY, TICK);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        ticker.tick().await;
        if let Err(e) = sweep(&shared, idle, now_ms()).await {
            tracing::warn!("worktree 를 정리하지 못했어요: {e:#}");
        }
    }
}

/// 한 번 훑는다. 지운 폴더와 대략 비운 바이트 수를 돌려준다.
async fn sweep(shared: &Shared, idle: Duration, now: i64) -> Result<Vec<(PathBuf, u64)>> {
    let members = shared.members();
    let member_cwds: Vec<PathBuf> = members.iter().map(|m| PathBuf::from(&m.cwd)).collect();
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut push = |path: PathBuf| {
        if !candidates.contains(&path) {
            candidates.push(path);
        }
    };
    for path in shared.store.task_worktrees()? {
        push(PathBuf::from(path));
    }
    for (member_id, command) in shared.store.worktree_add_commands()? {
        let cwd = members.iter().find(|m| m.id == member_id).map(|m| PathBuf::from(&m.cwd));
        for path in resolve(&command, cwd.as_deref()) {
            push(path);
        }
    }

    let mut removed = Vec::new();
    for path in candidates {
        let recent = |name: &str| shared.store.last_tool_input_mention(name, now - idle.as_millis() as i64);
        match check(&path, &member_cwds, idle, now, recent).await {
            Ok(Ok(links)) => match remove(&path, &links).await {
                Ok(bytes) => {
                    tracing::info!(path = %path.display(), mb = bytes / 1_000_000, "오래 안 쓴 worktree 를 지웠어요(브랜치는 남아요)");
                    removed.push((path, bytes));
                }
                Err(e) => tracing::warn!(path = %path.display(), "worktree 를 지우지 못했어요: {e:#}"),
            },
            Ok(Err(why)) => tracing::debug!(path = %path.display(), "worktree 를 두어요: {why}"),
            Err(e) => tracing::debug!(path = %path.display(), "worktree 를 살피지 못했어요: {e:#}"),
        }
    }
    if !removed.is_empty() {
        let mb: u64 = removed.iter().map(|(_, b)| b).sum::<u64>() / 1_000_000;
        tracing::info!(count = removed.len(), mb, "worktree 정리를 마쳤어요");
    }
    Ok(removed)
}

/// 명령 글에서 `worktree add` 의 경로를 뽑아 절대 경로로 만든다. 상대 경로는 같은 명령의 `cd <폴더>`·`git -C <폴더>`,
/// 그다음 구성원의 작업 폴더를 기준으로 본다. 그 자리에 연결된 worktree 가 있는 것만 남긴다.
fn resolve(command: &str, member_cwd: Option<&Path>) -> Vec<PathBuf> {
    let mut bases: Vec<PathBuf> = Vec::new();
    for line in command.split(['\n', ';', '&', '|']) {
        let words = fold::split_words(line);
        let mut iter = words.iter();
        while let Some(word) = iter.next() {
            let dir = match word.as_str() {
                "cd" | "pushd" | "-C" | "Set-Location" => iter.next(),
                _ => None,
            };
            if let Some(dir) = dir.and_then(|d| expand_home(d)).filter(|d| d.is_absolute()) {
                bases.push(dir);
            }
        }
    }
    bases.extend(member_cwd.map(Path::to_path_buf));

    let mut out = Vec::new();
    for raw in fold::worktree_paths(command) {
        let Some(path) = expand_home(&raw) else { continue };
        let tries: Vec<PathBuf> =
            if path.is_absolute() { vec![path] } else { bases.iter().map(|base| base.join(&path)).collect() };
        for path in tries {
            let path = normalize(&path);
            if admin_dir(&path).is_some() && !out.contains(&path) {
                out.push(path);
            }
        }
    }
    out
}

fn expand_home(path: &str) -> Option<PathBuf> {
    if path.contains('$') || path.contains('%') {
        return None;
    }
    match path.strip_prefix("~/").or_else(|| path.strip_prefix("~\\")) {
        Some(rest) => {
            let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))?;
            Some(PathBuf::from(home).join(rest))
        }
        None if path == "~" => None,
        None => Some(PathBuf::from(path)),
    }
}

/// `..`·`.` 를 글자로만 접는다(바로가기를 따라가지 않는다).
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other),
        }
    }
    out
}

/// 연결된 worktree 면 원본 저장소 안의 관리 폴더(`<저장소>/.git/worktrees/<이름>`). `.git` 이 파일이어야 한다.
fn admin_dir(path: &Path) -> Option<PathBuf> {
    let dot_git = path.join(".git");
    if !std::fs::symlink_metadata(&dot_git).ok()?.is_file() {
        return None;
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let dir = PathBuf::from(text.trim().strip_prefix("gitdir:")?.trim());
    let dir = if dir.is_absolute() { dir } else { path.join(dir) };
    dir.join("HEAD").is_file().then_some(dir)
}

/// 지워도 되면 먼저 끊을 바로가기 목록, 아니면 두는 이유.
async fn check(
    path: &Path,
    member_cwds: &[PathBuf],
    idle: Duration,
    now: i64,
    recent: impl Fn(&str) -> Result<Option<i64>>,
) -> Result<std::result::Result<Vec<PathBuf>, String>> {
    let Some(admin) = admin_dir(path) else { return Ok(Err("연결된 worktree 가 아님(이미 지워졌거나 원본 저장소)".into())) };
    if admin.join("locked").exists() {
        return Ok(Err("잠긴 worktree".into()));
    }
    if let Some(cwd) = member_cwds.iter().find(|cwd| normalize(cwd).starts_with(path)) {
        return Ok(Err(format!("구성원의 작업 폴더가 안에 있음: {}", cwd.display())));
    }
    let mut last = ["HEAD", "index", "logs/HEAD"].iter().filter_map(|f| modified_ms(&admin.join(f))).max().unwrap_or(0);
    if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        last = last.max(recent(name)?.unwrap_or(0));
    }
    let quiet = now - last;
    if quiet < idle.as_millis() as i64 {
        return Ok(Err(format!("{}시간 전에 씀", quiet / 3_600_000)));
    }
    let refs = git(path, &["for-each-ref", "--count=1", "--contains", "HEAD", "--format=%(refname)"]).await?;
    if refs.trim().is_empty() {
        return Ok(Err("HEAD 커밋이 어느 브랜치·태그에도 없음".into()));
    }
    let changes = changes(path).await?;
    if !changes.is_empty() {
        return Ok(Err(format!("커밋하지 않은 변경 {}개(예: {})", changes.len(), changes[0])));
    }
    if let Some(kept) = kept_ignored(path).await?.first() {
        return Ok(Err(format!("다시 만들 수 없을지 모르는 무시된 파일이 있음: {kept}")));
    }
    Ok(Ok(links_in(path)))
}

/// 지워도 다시 만들 수 있는 무시된 폴더(빌드 결과·내려받은 패키지·캐시).
const DISPOSABLE_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", "out", ".vite", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache",
    ".cache", "coverage", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".venv", "venv", ".gradle",
];
/// 지워도 되는 무시된 파일(이름 끝).
const DISPOSABLE_FILES: &[&str] = &[".DS_Store", "Thumbs.db", ".pyc", ".log", ".tsbuildinfo"];

/// `.gitignore` 에 걸려 git 에 없는 것 중 [`DISPOSABLE_DIRS`]·[`DISPOSABLE_FILES`] 가 아닌 것.
/// 커밋하지 말라고 무시해 둔 모델 파일(GLB)·`.env` 처럼 그 폴더에만 있을 수 있는 것을 worktree 와 함께 잃지 않으려고 본다.
async fn kept_ignored(path: &Path) -> Result<Vec<String>> {
    let out = git(path, &["status", "--porcelain=v1", "-z", "--ignored=traditional", "--untracked-files=normal"]).await?;
    Ok(out
        .split('\0')
        .filter_map(|entry| entry.strip_prefix("!! "))
        .filter(|file| {
            let name = file.trim_end_matches('/').rsplit('/').next().unwrap_or("");
            let disposable = if file.ends_with('/') {
                DISPOSABLE_DIRS.contains(&name)
            } else {
                DISPOSABLE_FILES.iter().any(|end| name.ends_with(end))
            };
            !disposable
        })
        .map(str::to_owned)
        .collect())
}

/// `git status` 가 보이는 변경 중 바로가기가 아닌 것. 비어 있으면 지워도 잃는 것이 없다.
/// 무시되는 파일(`.gitignore` 에 걸린 빌드 결과 등)은 넣지 않는다.
pub async fn changes(path: &Path) -> Result<Vec<String>> {
    let out = git(path, &["status", "--porcelain=v1", "-z", "--untracked-files=normal"]).await?;
    let mut changes = Vec::new();
    let mut entries = out.split('\0').filter(|e| !e.is_empty());
    while let Some(entry) = entries.next() {
        let (code, file) = entry.split_at(entry.len().min(3));
        if code.starts_with('R') || code.starts_with('C') {
            entries.next(); // 이름 바꾸기는 옛 이름이 한 칸 더 온다.
        }
        let link = code == "?? "
            && !file.ends_with('/')
            && std::fs::symlink_metadata(path.join(file)).is_ok_and(|m| m.file_type().is_symlink());
        if !link {
            changes.push(entry.to_owned());
        }
    }
    Ok(changes)
}

/// 폴더 안의 바로가기를 모두 찾는다. 바로가기 안으로는 들어가지 않고, `.git` 은 보지 않는다.
fn links_in(root: &Path) -> Vec<PathBuf> {
    let mut links = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            if dir == root && entry.file_name() == ".git" {
                continue;
            }
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_symlink() || is_junction(&path) {
                links.push(path);
            } else if kind.is_dir() {
                stack.push(path);
            }
        }
    }
    links
}

#[cfg(windows)]
fn is_junction(path: &Path) -> bool {
    use std::os::windows::fs::MetadataExt;
    // FILE_ATTRIBUTE_REPARSE_POINT: 정션도 여기에 걸린다. 안으로 들어가지 않고 링크로 다룬다.
    std::fs::symlink_metadata(path).is_ok_and(|m| m.file_attributes() & 0x400 != 0)
}

#[cfg(not(windows))]
fn is_junction(_: &Path) -> bool {
    false
}

/// 바로가기 자체만 지운다(가리키는 곳은 건드리지 않는다).
fn unlink(path: &Path) -> std::io::Result<()> {
    std::fs::remove_file(path).or_else(|_| std::fs::remove_dir(path))
}

/// 바로가기를 끊고, 다시 깨끗한지 본 뒤 `git worktree remove`(강제 없이). 대략 비운 바이트 수를 돌려준다.
async fn remove(path: &Path, links: &[PathBuf]) -> Result<u64> {
    for link in links {
        unlink(link).with_context(|| format!("바로가기를 끊지 못했어요: {}", link.display()))?;
    }
    if !links_in(path).is_empty() {
        bail!("바로가기가 아직 남아 있어요");
    }
    let left = git(path, &["status", "--porcelain", "--untracked-files=normal"]).await?;
    if !left.trim().is_empty() {
        bail!("바로가기를 끊었는데도 변경이 남아 있어요: {}", left.lines().next().unwrap_or(""));
    }
    let bytes = size_of(path);
    let common = git(path, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).await?;
    git(Path::new(common.trim()), &["worktree", "remove", &path.to_string_lossy()]).await?;
    Ok(bytes)
}

fn size_of(root: &Path) -> u64 {
    let mut total = 0;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(meta) = std::fs::symlink_metadata(entry.path()) else { continue };
            if meta.is_dir() {
                stack.push(entry.path());
            } else {
                total += meta.len();
            }
        }
    }
    total
}

fn modified_ms(path: &Path) -> Option<i64> {
    let time = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(time.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}

/// `git -C <폴더> --no-optional-locks <args>` 의 표준 출력. 살피는 것만으로 index 를 고쳐 쓰지 않게 잠금 없이 부른다.
async fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let mut command = tokio::process::Command::new("git");
    command.arg("-C").arg(dir).arg("--no-optional-locks").args(args).kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = tokio::time::timeout(GIT_TIMEOUT, command.output())
        .await
        .map_err(|_| anyhow::anyhow!("git {} 가 {}초 {TIMEOUT_MARK}", args[0], GIT_TIMEOUT.as_secs()))?
        .context("git 을 실행하지 못했어요")?;
    if !output.status.success() {
        bail!("git {} 실패: {}", args[0], String::from_utf8_lossy(&output.stderr).trim());
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) {
        let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    /// 원본 저장소(main 에 커밋 하나, 무시되는 node_modules 안에 파일 하나)와 그 worktree 하나.
    fn setup(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("nh-tidy-{name}-{}", uuid::Uuid::new_v4()));
        let repo = root.join("repo");
        std::fs::create_dir_all(repo.join("web/node_modules")).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        std::fs::write(repo.join("a.txt"), "하나").unwrap();
        std::fs::write(repo.join(".gitignore"), "node_modules/\ntarget/\n*.glb\n").unwrap();
        std::fs::write(repo.join("web/node_modules/keep.js"), "원본").unwrap();
        std::fs::write(repo.join("web/index.js"), "웹").unwrap();
        sh(&repo, &["add", "a.txt", ".gitignore", "web/index.js"]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "첫"]);
        let wt = root.join("repo-wt");
        sh(&repo, &["worktree", "add", "-q", "-b", "feat", wt.to_str().unwrap(), "main"]);
        (root, repo, wt)
    }

    const DAY: Duration = Duration::from_secs(24 * 3600);
    fn later() -> i64 {
        now_ms() + 2 * DAY.as_millis() as i64
    }
    fn never(_: &str) -> Result<Option<i64>> {
        Ok(None)
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn 바로가기만_있으면_끊고_지우며_원본은_그대로다() {
        let (root, repo, wt) = setup("link");
        // 세션이 하듯 원본의 node_modules 를 바로가기로 걸고, 무시되는 빌드 결과도 만든다.
        std::os::unix::fs::symlink(repo.join("web/node_modules"), wt.join("web_modules")).unwrap();
        std::os::unix::fs::symlink(repo.join("web/node_modules"), wt.join("web/node_modules")).unwrap();
        std::fs::create_dir_all(wt.join("target/debug")).unwrap();
        std::fs::write(wt.join("target/debug/big.bin"), vec![0u8; 4096]).unwrap();

        assert!(changes(&wt).await.unwrap().is_empty(), "바로가기는 변경으로 치지 않는다");
        let links = check(&wt, &[], DAY, later(), never).await.unwrap().unwrap();
        assert_eq!(links.len(), 2);
        let bytes = remove(&wt, &links).await.unwrap();
        assert!(bytes >= 4096);
        assert!(!wt.exists());
        // 원본의 node_modules 와 브랜치는 남는다.
        assert_eq!(std::fs::read_to_string(repo.join("web/node_modules/keep.js")).unwrap(), "원본");
        sh(&repo, &["rev-parse", "--verify", "refs/heads/feat"]);
        std::fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn 커밋_안_한_변경이나_최근에_쓴_것은_두어요() {
        let (root, _repo, wt) = setup("keep");
        // 방금 만든 것은 최근에 쓴 것이다.
        assert!(check(&wt, &[], DAY, now_ms(), never).await.unwrap().unwrap_err().contains("시간 전에 씀"));
        // 세션의 툴 입력에 이름이 나왔어도 쓰는 중이다.
        let mentioned = |_: &str| Ok(Some(later()));
        assert!(check(&wt, &[], DAY, later(), mentioned).await.unwrap().is_err());
        // 구성원 작업 폴더가 안에 있으면 둔다.
        assert!(check(&wt, &[wt.join("sub")], DAY, later(), never).await.unwrap().is_err());
        // 추적하지 않는 보통 파일, 고친 파일은 변경이다.
        std::fs::write(wt.join("new.txt"), "새").unwrap();
        assert!(check(&wt, &[], DAY, later(), never).await.unwrap().unwrap_err().contains("커밋하지 않은 변경"));
        std::fs::remove_file(wt.join("new.txt")).unwrap();
        std::fs::write(wt.join("a.txt"), "고침").unwrap();
        assert!(check(&wt, &[], DAY, later(), never).await.unwrap().is_err());
        sh(&wt, &["checkout", "-q", "--", "a.txt"]);
        // 잠긴 것은 둔다.
        sh(&wt, &["worktree", "lock", wt.to_str().unwrap()]);
        assert!(check(&wt, &[], DAY, later(), never).await.unwrap().unwrap_err().contains("잠긴"));
        sh(&wt, &["worktree", "unlock", wt.to_str().unwrap()]);
        // 커밋 금지로 무시해 둔 모델 파일이 있으면 둔다. 빌드 결과는 지워도 된다.
        std::fs::write(wt.join("otter.glb"), "모델").unwrap();
        assert!(check(&wt, &[], DAY, later(), never).await.unwrap().unwrap_err().contains("otter.glb"));
        std::fs::remove_file(wt.join("otter.glb")).unwrap();
        std::fs::create_dir_all(wt.join("target/debug")).unwrap();
        std::fs::write(wt.join("target/debug/x"), "빌드").unwrap();
        // 이제는 지워도 된다.
        assert!(check(&wt, &[], DAY, later(), never).await.unwrap().is_ok());
        std::fs::remove_dir_all(&root).ok();
    }

    #[tokio::test]
    async fn 떨어진_head_에만_있는_커밋은_두어요() {
        let (root, _repo, wt) = setup("detached");
        sh(&wt, &["checkout", "-q", "--detach"]);
        std::fs::write(wt.join("b.txt"), "둘").unwrap();
        sh(&wt, &["add", "b.txt"]);
        sh(&wt, &["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "둘"]);
        let why = check(&wt, &[], DAY, later(), never).await.unwrap().unwrap_err();
        assert!(why.contains("브랜치·태그에도 없음"), "{why}");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn 명령에서_worktree_경로를_찾는다() {
        let (root, repo, wt) = setup("resolve");
        let repo_s = repo.to_str().unwrap();
        // cd 뒤의 상대 경로, git -C 뒤의 상대 경로, 절대 경로, 작업 폴더 기준 상대 경로.
        assert_eq!(resolve(&format!("cd {repo_s} && git worktree add -b x ../repo-wt main 2>&1"), None), vec![wt.clone()]);
        assert_eq!(resolve(&format!("git -C {repo_s} worktree add -q -b x ../repo-wt"), None), vec![wt.clone()]);
        assert_eq!(resolve(&format!("git worktree add {}", wt.display()), None), vec![wt.clone()]);
        assert_eq!(resolve("git worktree add -b x ../repo-wt", Some(&repo)), vec![wt.clone()]);
        // 원본 저장소(.git 이 폴더)나 없는 폴더, 변수 경로는 고르지 않는다.
        assert!(resolve(&format!("git worktree add {repo_s}"), None).is_empty());
        assert!(resolve("git worktree add ../없음", Some(&repo)).is_empty());
        assert!(resolve("git worktree add $W main", Some(&repo)).is_empty());
        std::fs::remove_dir_all(&root).ok();
    }
}
