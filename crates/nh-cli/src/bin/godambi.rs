//! macOS 앱 묶음(고담비.app)의 실행기. 앱의 창(packaging/macos/GodambiApp.swift)이 `GODAMBI_NO_OPEN=1` 로
//! 불러 화면 주소를 받아 간다. 그 변수 없이 바로 돌리면 브라우저로 화면을 연다.
//!
//! 하는 일은 run.sh 와 같다: 데몬이 안 떠 있으면 옆의 `godambi-daemon` 을 띄우고, 화면 주소를 알려 준다.
//! 데몬은 이 프로그램과 떨어진 프로세스 그룹으로 띄워서, 이 프로그램이 끝나도 구성원 세션과 함께 계속 돈다.
//!
//! Finder 가 띄운 앱의 PATH 는 `/usr/bin:/bin:/usr/sbin:/sbin` 뿐이라 데몬이 `claude` 를 못 찾는다.
//! 그래서 로그인 셸에 PATH 를 물어 데몬에 넘긴다(못 물으면 흔한 설치 위치를 더한다).

#[cfg(not(unix))]
fn main() {
    eprintln!("godambi 실행기는 macOS 앱 묶음용이에요. Windows 에서는 run.ps1 을 쓰세요.");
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
        let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME 을 알 수 없어요")?;
        let port = port(&data_dir(&home));
        let url = format!("http://127.0.0.1:{port}/");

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

    fn start_daemon(bin: &Path, home: &Path, port: u16) -> Result<(), String> {
        let daemon = bin.join("godambi-daemon");
        if !daemon.is_file() {
            return Err(format!("데몬 실행 파일이 없어요: {}", daemon.display()));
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
            .map_err(|e| format!("데몬을 띄우지 못했어요: {e}"))?;

        let started = Instant::now();
        while started.elapsed() < START_TIMEOUT {
            if running(port) {
                return Ok(());
            }
            if let Ok(Some(status)) = child.try_wait() {
                return Err(format!("데몬이 바로 꺼졌어요({status}). 로그: {}", log_path.display()));
            }
            sleep(Duration::from_millis(200));
        }
        Err(format!("데몬이 {}초 안에 응답하지 않았어요. 로그: {}", START_TIMEOUT.as_secs(), log_path.display()))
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
        use super::parse_port;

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
