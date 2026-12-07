//! macOS 앱 묶음(고담비.app)의 실행기. 앱의 창(packaging/macos/GodambiApp.swift)이 `GODAMBI_NO_OPEN=1` 로
//! 불러 화면 주소를 받아 간다. 그 변수 없이 바로 돌리면 브라우저로 화면을 연다.
//!
//! 하는 일은 run.sh 와 같다: 데몬이 안 떠 있으면 옆의 `godambi-daemon` 을 띄우고, 화면 주소를 알려 준다.
//! 떠 있는 데몬이 이 앱의 옛 판이면(앱을 새 판으로 바꿔 깔았는데 데몬은 그대로 남은 경우) 모두 쉴 때 내리고 새로 띄운다.
//! 데몬은 이 프로그램과 떨어진 프로세스 그룹으로 띄워서, 이 프로그램이 끝나도 구성원 세션과 함께 계속 돈다.
//!
//! Finder 가 띄운 앱의 PATH 는 `/usr/bin:/bin:/usr/sbin:/sbin` 뿐이라 데몬이 `claude` 를 못 찾는다.
//! 그래서 로그인 셸에 PATH 를 물어 데몬에 넘긴다(못 물으면 흔한 설치 위치를 더한다).

#[cfg(not(unix))]
fn main() {
    eprintln!("godambi 실행 프로그램은 macOS 앱 전용이에요. Windows에서는 run.ps1을 쓰세요.");
}

#[cfg(unix)]
fn main() {
    if let Err(message) = unix::run() {
        unix::alert(&message);
        std::process::exit(1);
    }
}

#[cfg(unix)]
mod unix {
    use std::{
        ffi::OsString,
        fs::OpenOptions,
        net::{SocketAddr, TcpStream},
        os::unix::process::CommandExt as _,
        path::{Path, PathBuf},
        process::{Command, Stdio},
        thread::sleep,
        time::{Duration, Instant},
    };

    /// 데몬 데이터 폴더 이름. 데몬(config.rs)과 같은 규칙: 새 이름이 없고 옛 이름이 있으면 옛 것.
    const DATA_DIR_NAME: &str = "godambi";
    const OLD_DATA_DIR_NAMES: [&str; 2] = ["sudal-gym", "nam-holdings-simple"];
    /// 데몬이 뜨기를 기다리는 시간.
    const START_TIMEOUT: Duration = Duration::from_secs(15);
    /// 로그인 셸에 PATH 를 묻고 기다리는 시간. 셸 설정이 느리거나 멈춰도 앱이 안 뜨는 일이 없게.
    const SHELL_TIMEOUT: Duration = Duration::from_secs(4);

    pub fn run() -> Result<(), String> {
        let exe = std::env::current_exe().map_err(|e| format!("실행 파일 위치를 알 수 없어요: {e}"))?;
        let bin = exe.parent().ok_or("실행 파일 폴더를 알 수 없어요")?;
        let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME을 알 수 없어요")?;
        let port = port(&data_dir(&home));
        let url = format!("http://127.0.0.1:{port}/");

        if running(port) {
            refresh_stale_daemon(bin, port);
        }
        if !running(port) {
            start_daemon(bin, &home, port)?;
        }
        // 시험용: 브라우저는 열지 않는다.
        if std::env::var_os("GODAMBI_NO_OPEN").is_some() {
            println!("{url}");
            return Ok(());
        }
        Command::new("/usr/bin/open").arg(&url).status().map_err(|e| format!("브라우저를 열지 못했어요: {e}"))?;
        Ok(())
    }

    fn data_dir(home: &Path) -> PathBuf {
        let base = home.join("Library").join("Application Support");
        let new = base.join(DATA_DIR_NAME);
        if new.exists() {
            return new;
        }
        OLD_DATA_DIR_NAMES.iter().map(|old| base.join(old)).find(|old| old.exists()).unwrap_or(new)
    }

    /// 설정 파일의 `port = <번호>`. 없으면 기본 포트.
    fn port(data_dir: &Path) -> u16 {
        std::fs::read_to_string(data_dir.join("config.toml"))
            .ok()
            .and_then(|text| parse_port(&text))
            .unwrap_or(nh_proto::DEFAULT_PORT)
    }

    pub(crate) fn parse_port(text: &str) -> Option<u16> {
        text.lines()
            // 표(`[model]` 등)에 들어가기 전, 맨 위의 값만 본다.
            .take_while(|line| !line.trim_start().starts_with('['))
            .filter_map(|line| line.split('#').next()?.split_once('='))
            .find(|(key, _)| key.trim() == "port")
            .and_then(|(_, value)| value.trim().parse().ok())
    }

    fn running(port: u16) -> bool {
        let addr = SocketAddr::from(([127, 0, 0, 1], port));
        TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_ok()
    }

    /// 앱을 새 판으로 바꿔 깔아도 옛 데몬은 계속 돈다(앱을 꺼도 데몬은 남으니까). 그러면 화면만 새 판이고
    /// 새 기능(스스로 올리기 등)은 켜지지 않는다. 떠 있는 데몬이 이 앱 묶음의 것이고, 실행 파일이 데몬이 뜬 뒤에
    /// 바뀌었으면 옛 판이다. 일하는 세션이 없을 때만 내린다(다음에 앱을 켤 때 다시 본다).
    /// 다른 자리에서 뜬 데몬(저장소에서 빌드해 띄운 것 등)은 건드리지 않는다.
    fn refresh_stale_daemon(bin: &Path, port: u16) {
        let daemon = bin.join("godambi-daemon");
        let Some(pid) = listener_pid(port) else { return };
        let Some((elapsed, command)) = process_info(pid) else { return };
        let same = match (std::fs::canonicalize(&command), std::fs::canonicalize(&daemon)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        };
        if !same {
            return;
        }
        let Ok(meta) = std::fs::metadata(&daemon) else { return };
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        // ctime 은 파일을 바꿔 넣은 시각이다(mtime 은 복사해도 만든 때 그대로라 쓸 수 없다).
        if !replaced_after_start(std::os::unix::fs::MetadataExt::ctime(&meta), now, elapsed) {
            return;
        }
        match busy_members(port) {
            Some(0) => {}
            Some(n) => {
                eprintln!("고담비 서버가 이전 버전이지만 일하는 세션이 {n}개 있어 그대로 둬요.");
                return;
            }
            None => {
                eprintln!("고담비 서버가 이전 버전이지만 대기 중인지 알 수 없어 그대로 둬요.");
                return;
            }
        }
        eprintln!("이전 버전 고담비 서버({pid})를 종료하고 새 버전으로 시작해요.");
        let pid = pid.to_string();
        let _ = Command::new("/bin/kill").args(["-TERM", &pid]).status();
        if !wait_stopped(port, Duration::from_secs(8)) {
            let _ = Command::new("/bin/kill").args(["-KILL", &pid]).status();
            wait_stopped(port, Duration::from_secs(4));
        }
    }

    fn wait_stopped(port: u16, timeout: Duration) -> bool {
        let started = Instant::now();
        while started.elapsed() < timeout {
            if !running(port) {
                return true;
            }
            sleep(Duration::from_millis(200));
        }
        !running(port)
    }

    /// 그 포트에서 듣는 프로세스.
    fn listener_pid(port: u16) -> Option<u32> {
        let out = Command::new("/usr/sbin/lsof")
            .args(["-nP", &format!("-iTCP:{port}"), "-sTCP:LISTEN", "-t"])
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        String::from_utf8_lossy(&out.stdout).lines().next()?.trim().parse().ok()
    }

    /// 프로세스가 뜬 지 몇 초인지와 실행 파일 경로.
    fn process_info(pid: u32) -> Option<(i64, PathBuf)> {
        let out = Command::new("/bin/ps")
            .args(["-o", "etime=", "-o", "comm=", "-p", &pid.to_string()])
            // Finder 가 띄운 앱에는 로케일이 없다. 그러면 ps 가 경로의 한글(고담비.app)을 `\240` 꼴로 바꿔 찍는다.
            .env("LC_ALL", "en_US.UTF-8")
            .stdin(Stdio::null())
            .stderr(Stdio::null())
            .output()
            .ok()?;
        let text = String::from_utf8_lossy(&out.stdout);
        let (etime, command) = text.trim().split_once(char::is_whitespace)?;
        Some((parse_etime(etime)?, PathBuf::from(command.trim())))
    }

    /// ps 의 etime(`[[일-]시:]분:초`)을 초로.
    pub(crate) fn parse_etime(text: &str) -> Option<i64> {
        let (days, rest) = match text.split_once('-') {
            Some((days, rest)) => (days.parse::<i64>().ok()?, rest),
            None => (0, text),
        };
        let mut secs = 0i64;
        let parts: Vec<&str> = rest.split(':').collect();
        if !(2..=3).contains(&parts.len()) {
            return None;
        }
        for part in parts {
            secs = secs * 60 + part.parse::<i64>().ok()?;
        }
        Some(days * 86_400 + secs)
    }

    /// 실행 파일이 프로세스가 뜬 뒤에 바뀌었나. ps 의 시간은 초 단위라 몇 초의 틈을 둔다.
    pub(crate) fn replaced_after_start(file_changed: i64, now: i64, elapsed: i64) -> bool {
        file_changed > now - elapsed + 3
    }

    /// 데몬에 붙어 첫 인사에서 일하는 세션 수를 센다. 인사를 못 받거나 못 읽으면 None.
    fn busy_members(port: u16) -> Option<u32> {
        let (mut socket, _) = tungstenite::connect(format!("ws://127.0.0.1:{port}")).ok()?;
        if let tungstenite::stream::MaybeTlsStream::Plain(stream) = socket.get_ref() {
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
        }
        for _ in 0..5 {
            match socket.read().ok()? {
                tungstenite::Message::Text(body) => return count_busy(body.as_str()),
                tungstenite::Message::Close(_) => return None,
                _ => {}
            }
        }
        None
    }

    /// 인사(hello)의 구성원 상태에서 쉬지 않는 것을 센다. 옛 데몬의 인사도 읽도록 필요한 칸만 본다.
    pub(crate) fn count_busy(hello: &str) -> Option<u32> {
        let value: serde_json::Value = serde_json::from_str(hello).ok()?;
        let members = value.get("members")?.as_array()?;
        let busy = members
            .iter()
            .filter(|m| {
                let state = m.get("status").and_then(|s| s.get("state")).and_then(|s| s.as_str());
                !matches!(state, Some("offline" | "idle" | "failed"))
            })
            .count();
        Some(busy as u32)
    }

    fn start_daemon(bin: &Path, home: &Path, port: u16) -> Result<(), String> {
        let daemon = bin.join("godambi-daemon");
        if !daemon.is_file() {
            return Err(format!("고담비 서버 실행 파일이 없어요: {}", daemon.display()));
        }
        let logs = home.join("Library").join("Logs").join("Godambi");
        std::fs::create_dir_all(&logs).map_err(|e| format!("로그 폴더를 만들지 못했어요: {e}"))?;
        let log_path = logs.join("godambi-daemon.log");
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .map_err(|e| format!("로그 파일을 열지 못했어요: {e}"))?;
        let err_log = log.try_clone().map_err(|e| e.to_string())?;

        let mut command = Command::new(&daemon);
        // 웹 화면은 앱 묶음의 Resources 에 있다(Contents/MacOS/../Resources/web/world/dist).
        let web = bin.join("..").join("Resources").join("web").join("world").join("dist");
        if web.join("index.html").is_file() {
            command.arg("--web-dir").arg(&web);
        }
        let mut child = command
            .env("PATH", login_path(home))
            .current_dir(home)
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(err_log)
            // 이 프로그램과 다른 프로세스 그룹: 실행기가 끝나도, Dock 에서 끝내도 데몬은 남는다.
            .process_group(0)
            .spawn()
            .map_err(|e| format!("고담비 서버를 시작하지 못했어요: {e}"))?;

        let started = Instant::now();
        while started.elapsed() < START_TIMEOUT {
            if running(port) {
                return Ok(());
            }
            if let Ok(Some(status)) = child.try_wait() {
                return Err(format!("고담비 서버가 바로 종료됐어요({status}). 로그: {}", log_path.display()));
            }
            sleep(Duration::from_millis(200));
        }
        Err(format!("고담비 서버가 {}초 안에 응답하지 않았어요. 로그: {}", START_TIMEOUT.as_secs(), log_path.display()))
    }

    /// 데몬에 넘길 PATH: 로그인 셸의 PATH, 그 뒤에 흔한 설치 위치와 지금의 PATH.
    fn login_path(home: &Path) -> OsString {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(path) = ask_login_shell() {
            dirs.extend(std::env::split_paths(&path));
        }
        for extra in [".local/bin", ".claude/local", ".npm-global/bin", ".bun/bin"] {
            dirs.push(home.join(extra));
        }
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
        if let Some(path) = std::env::var_os("PATH") {
            dirs.extend(std::env::split_paths(&path));
        }
        let mut seen = std::collections::HashSet::new();
        dirs.retain(|dir| seen.insert(dir.clone()));
        std::env::join_paths(dirs).unwrap_or_else(|_| std::env::var_os("PATH").unwrap_or_default())
    }

    fn ask_login_shell() -> Option<OsString> {
        let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
        let mut child = Command::new(shell)
            .args(["-l", "-c", "printf %s \"$PATH\""])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let started = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) | Err(_) => return None,
                Ok(None) if started.elapsed() > SHELL_TIMEOUT => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                Ok(None) => sleep(Duration::from_millis(50)),
            }
        }
        let mut out = String::new();
        std::io::Read::read_to_string(&mut child.stdout.take()?, &mut out).ok()?;
        // 셸 설정이 무언가를 찍었으면 마지막 줄이 PATH 다.
        let path = out.lines().last()?.trim().to_owned();
        (!path.is_empty()).then(|| path.into())
    }

    /// 실패를 알림 창으로 보인다(앱으로 띄우면 터미널이 없다).
    pub fn alert(message: &str) {
        eprintln!("{message}");
        let quoted = message.replace('\\', "\\\\").replace('"', "\\\"");
        let _ = Command::new("/usr/bin/osascript")
            .args(["-e", &format!("display alert \"고담비를 열지 못했어요\" message \"{quoted}\" as critical")])
            .status();
    }

    #[cfg(test)]
    mod tests {
        use super::{count_busy, parse_etime, parse_port, replaced_after_start};

        #[test]
        fn ps_의_지난_시간을_초로_읽는다() {
            assert_eq!(parse_etime("00:07"), Some(7));
            assert_eq!(parse_etime("12:34"), Some(754));
            assert_eq!(parse_etime("01:02:03"), Some(3723));
            assert_eq!(parse_etime("2-01:02:03"), Some(2 * 86_400 + 3723));
            assert_eq!(parse_etime("abc"), None);
        }

        #[test]
        fn 데몬이_뜬_뒤에_바뀐_실행_파일만_옛_판으로_본다() {
            // 100초 전에 뜬 데몬(뜬 시각 900).
            assert!(replaced_after_start(950, 1000, 100));
            assert!(!replaced_after_start(800, 1000, 100));
            // 바꿔 넣자마자 뜬 데몬은 옛 판이 아니다.
            assert!(!replaced_after_start(901, 1000, 100));
        }

        #[test]
        fn 인사에서_일하는_세션을_센다() {
            let hello = r#"{"type":"hello","members":[
                {"id":"s1","status":{"state":"offline"}},
                {"id":"s2","status":{"state":"idle"}},
                {"id":"s3","status":{"state":"using_tool","tool":"Bash"}},
                {"id":"s4","status":{"state":"background","count":1}},
                {"id":"s5","status":{"state":"failed","error":"x"}}]}"#;
            assert_eq!(count_busy(hello), Some(2));
            assert_eq!(count_busy(r#"{"type":"hello","members":[]}"#), Some(0));
            assert_eq!(count_busy(r#"{"type":"error"}"#), None);
        }

        #[test]
        fn 설정에서_포트를_읽는다() {
            assert_eq!(parse_port("# 설정\nport = 47611\n"), Some(47611));
            assert_eq!(parse_port("port=47612 # 주석\n"), Some(47612));
            assert_eq!(parse_port("# port = 1\nworkspace = \"x\"\n"), None);
            assert_eq!(parse_port("[[model]]\nport = 3\n"), None);
            assert_eq!(parse_port("report = 5\n"), None);
        }
    }
}
