//! 고담비 감독자 데몬.
//!
//! 구성원마다 `claude` 프로세스를 관리하고, 채팅 기록을 저장하고, 화면에 WebSocket 으로 알린다.

mod accounts;
mod codex_process;
mod codex_translate;
mod config;
mod connect;
mod connect_job;
mod dirs;
mod drawer;
mod files;
mod engine;
mod fold;
mod oneshot;
mod router;
mod inbox;
mod limits;
mod manuals;
mod member;
mod memory;
mod memory_tidy;
mod memory_watch;
mod shared_memory;
mod privacy;
mod process;
mod progress;
mod push;
mod remote;
mod reports;
mod room;
mod roster;
mod schedule;
mod server;
mod store;
mod skill_usage;
mod skills;
mod team;
mod tidy;
mod translate;
mod update;
mod web;
mod wiki;

use anyhow::{Context as _, Result, bail};
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tokio::{net::TcpListener, sync::broadcast};

/// 화면 하나가 밀릴 수 있는 사건 수. 넘으면 그 접속을 끊고 다시 붙게 한다.
const BUS_CAPACITY: usize = 4096;

const USAGE: &str = "사용법: godambi-daemon [--data-dir <폴더>] [--port <번호>] [--web-dir <폴더>]\n        godambi-daemon --version\n\
\n\
  --data-dir  설정과 DB를 둘 폴더 (기본: 플랫폼의 앱 데이터 폴더 아래 godambi)\n\
  --port      WebSocket 포트 (기본: config.toml의 port)\n\
  --web-dir   웹 화면의 빌드 폴더 (기본: 실행 파일 위쪽의 web/world/dist)\n\
\n\
로그 수준은 환경변수 NH_LOG로 바꿔요 (예: NH_LOG=debug).";

struct Args {
    data_dir: Option<PathBuf>,
    port: Option<u16>,
    web_dir: Option<PathBuf>,
}

fn parse_args() -> Result<Option<Args>> {
    let mut args = Args { data_dir: None, port: None, web_dir: None };
    let mut it = std::env::args().skip(1);
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--help" | "-h" => return Ok(None),
            "--version" | "-V" => {
                println!("godambi-daemon {}", env!("CARGO_PKG_VERSION"));
                std::process::exit(0);
            }
            "--data-dir" => args.data_dir = Some(it.next().context("--data-dir 뒤에 폴더가 필요해요")?.into()),
            "--web-dir" => args.web_dir = Some(it.next().context("--web-dir 뒤에 폴더가 필요해요")?.into()),
            "--port" => {
                let value = it.next().context("--port 뒤에 번호가 필요해요")?;
                args.port = Some(value.parse().with_context(|| format!("포트 번호가 아니에요: {value}"))?);
            }
            other => bail!("알 수 없는 인자예요: {other}\n\n{USAGE}"),
        }
    }
    Ok(Some(args))
}

#[tokio::main]
async fn main() -> Result<()> {
    if std::env::args().nth(1).as_deref() == Some("memory") {
        return shared_memory::run_cli();
    }
    // 데몬이 자기 권한을 새 프로세스에서 물어보는 길(privacy.rs). 사람이 직접 부르는 명령이 아니다.
    if std::env::args().nth(1).as_deref() == Some(privacy::PROBE_ARG) {
        privacy::run_probe(std::env::args().nth(2).as_deref());
        return Ok(());
    }
    let Some(args) = parse_args()? else {
        println!("{USAGE}");
        return Ok(());
    };
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_env("NH_LOG").unwrap_or_else(|_| "info".into()),
        )
        .with_writer(std::io::stderr)
        .init();

    let data_dir = match args.data_dir {
        Some(dir) => std::path::absolute(dir)?,
        None => config::default_data_dir()?,
    };
    let cfg = config::load_or_create(&data_dir)?;
    // 데이터 폴더가 바로가기면 진짜 경로로 바꾼다. 세션에 알려 주는 기억 폴더가 바로가기를 거치면
    // Claude Code 가 쓰기를 거절한다. Windows 는 `\\?\` 경로가 되어 그대로 둔다.
    #[cfg(unix)]
    let data_dir = data_dir.canonicalize().unwrap_or(data_dir);
    let port = args.port.unwrap_or(cfg.port);

    // 포트를 먼저 잡는다. 127.0.0.1 에만 연다(이 포트로 PC 에서 명령을 실행할 수 있으므로 밖으로 직접 열지 않는다).
    // 이미 도는 고담비가 있으면 여기서 끝난다. DB 를 연 뒤에 잡으면, 못 뜨는 두 번째 데몬이 뜰 때마다
    // 도는 데몬의 진행 중인 일과 툴 호출을 「다시 시작돼서」 로 닫아 버린다(2026-12-20 에 그랬다).
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let listener = std::net::TcpListener::bind(addr)
        .with_context(|| format!("{addr} 주소를 열 수 없어요. 고담비가 이미 실행 중인지 확인해 주세요"))?;
    listener.set_nonblocking(true)?;

    let store = Arc::new(store::Store::open(&config::db_path(&data_dir))?);
    let closed = store.close_dangling_tool_calls("고담비가 다시 시작돼서 결과를 받지 못했어요.")?;
    if closed > 0 {
        tracing::info!(closed, "끝나지 않은 툴 호출을 닫았어요");
    }
    let closed = store.close_open_tasks("고담비가 다시 시작돼서 결과를 돌려받지 못했어요.")?;
    if closed > 0 {
        tracing::info!(closed, "끝나지 않은 넘긴 일을 닫았어요");
    }

    // 구성원 명부. 예전 방식(config.toml 의 [[member]])이 있으면 파일로 옮겨 적는다.
    let mut roster = roster::load(&data_dir, &cfg.legacy_members)?;
    manuals::ensure(&data_dir).context("매뉴얼 폴더를 만들지 못했어요")?;
    wiki::ensure(&data_dir).context("위키 폴더를 만들지 못했어요")?;
    let reports_dir = cfg.reports_dir.clone().unwrap_or_else(|| data_dir.join("reports"));
    reports::ensure(&reports_dir).with_context(|| format!("보고서 폴더를 만들지 못했어요: {}", reports_dir.display()))?;
    manuals::ensure_report_manual(&data_dir, &reports_dir).context("「보고서 쓰기」 매뉴얼을 쓰지 못했어요")?;
    manuals::ensure_photo_manual(&data_dir).context("「화면 고친 일 보고」 매뉴얼을 쓰지 못했어요")?;
    // 기억은 데이터 폴더 아래 `memory/` 에 모은다. 서랍과 구성원의 작업 폴더 것을 먼저 옮겨 온다
    // (노트 화면과 분류기는 세션이 뜨기 전에도 기억을 읽는다).
    memory::set_root(&data_dir);
    if let Some(home) = memory::claude_home() {
        let drawer_cwds: Vec<PathBuf> = drawer::load(&data_dir).drawers.into_iter().map(|d| d.cwd).collect();
        for cwd in drawer_cwds.iter().chain(roster.iter().map(|m| &m.cwd)) {
            memory::gather(&home, &cwd.display().to_string());
        }
    }
    let mut members = Vec::with_capacity(roster.len());
    for member in &mut roster {
        let mut state = store.load_member_state(&member.id)?;
        // 예전에는 화면에서 고른 모델을 DB 에 따로 뒀다. 이제는 구성원 파일 하나로 모은다.
        if state.model_choice.is_some() {
            member.model = state.effective_model(member.model.as_deref());
            roster::save(&data_dir, member)?;
            state.model_choice = None;
            store.save_member_state(&member.id, &state)?;
        }
        members.push(member::initial_member(member, state));
    }

    // 에이전트가 일을 넘길 때 부르는 명령. 데몬 실행 파일 옆에 있다.
    let nh = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join(if cfg!(windows) { "dambi.exe" } else { "dambi" })))
        .filter(|path| path.is_file());
    if nh.is_none() {
        tracing::warn!("데몬 옆에 dambi 명령이 없어요. 구성원들이 일을 넘기지 못해요");
    }

    // 새 세션이 일을 시작할 폴더. 기본값(데이터 폴더 아래 workspace)은 처음 띄울 때 없으니 만들어 둔다.
    // 따로 적은 폴더는 만들지 않는다(오타로 엉뚱한 곳에 폴더가 생기지 않게).
    let session_cwd = cfg.session_cwd.clone().unwrap_or_else(|| data_dir.join("workspace"));
    if cfg.session_cwd.is_none() {
        std::fs::create_dir_all(&session_cwd).with_context(|| format!("{} 폴더를 만들 수 없어요", session_cwd.display()))?;
    } else if !session_cwd.is_dir() {
        tracing::warn!(path = %session_cwd.display(), "config.toml 의 session_cwd 폴더가 없어요. 새 세션이 일을 시작하지 못해요");
    }

    update::init(&data_dir);
    // 데몬을 다시 켜도 사용량 칸이 비지 않게, 마지막으로 받은 한도 값을 읽어 둔다.
    let saved_limits = limits::load(&data_dir);
    let (bus, _) = broadcast::channel(BUS_CAPACITY);
    let shared = Arc::new(member::Shared {
        store,
        bus,
        members: Mutex::new(members),
        routes: Mutex::new(HashMap::new()),
        rate_limit: Mutex::new(saved_limits.claude),
        codex_rate_limit: Mutex::new(saved_limits.codex),
        current_tasks: Mutex::new(HashMap::new()),
        models: cfg.model_options(),
        web: web::WebConfig {
            root: args.web_dir.or(cfg.web_dir.clone()).or_else(web::find_root),
            port,
            allowed_origins: web::Origins::new(cfg.allowed_origins.clone()),
            inbox: Some(crate::inbox::dir(&data_dir)),
            reports: Some(reports_dir.clone()),
            files: files::roots(&data_dir, &reports_dir).into_iter().map(|(key, _, dir)| (key.to_owned(), dir)).collect(),
            room: Some(crate::room::path(&data_dir)),
            wiki: Some(crate::wiki::dir(&data_dir)),
        },
        claude: process::find_claude(cfg.claude_path.as_deref()),
        git_bash: process::find_git_bash(),
        nh,
        port,
        rotate_tokens: cfg.rotate_tokens,
        reports_dir: reports_dir.clone(),
        session_cwd,
        session_approval: Mutex::new(cfg.session_approval),
        session_model: Mutex::new((cfg.session_engine, cfg.session_model.clone())),
        user_name: cfg.user_name.clone().map(|n| n.trim().to_owned()).filter(|n| !n.is_empty()),
        push_relay: cfg.push_relay.clone().map(|u| u.trim().trim_end_matches('/').to_owned()).filter(|u| push::relay_ok(u)),
        data_dir: data_dir.clone(),
    });

    let listener = TcpListener::from_std(listener)?;

    let ids = roster.iter().map(|m| m.id.clone()).collect::<Vec<_>>().join(", ");
    for member in roster {
        team::start_actor(&shared, member);
    }

    tracing::info!(
        data_dir = %data_dir.display(),
        claude = %shared.claude.display(),
        git_bash = ?shared.git_bash,
        web = ?shared.web.root,
        nh = ?shared.nh,
        rotate_tokens = shared.rotate_tokens,
        "ws://{addr} 에서 기다려요. 구성원: {ids}",
    );

    tokio::spawn(schedule::run(shared.clone()));
    // 오래 쉰 갈래 세션을 원래 세션으로 합친다(fold.rs).
    tokio::spawn(fold::run(shared.clone()));
    // 세션이 만든 worktree 중 오래 안 쓰고 커밋 안 한 변경이 없는 것을 지운다(tidy.rs).
    tokio::spawn(tidy::run(shared.clone(), cfg.worktree_idle_hours));
    // 세션이 쉴 때 그 사이 사용자 글을 살펴 기억할 것을 남긴다(memory_watch.rs).
    if cfg.auto_memory {
        tokio::spawn(memory_watch::run(shared.clone()));
    } else {
        tracing::info!("자동 기억을 끕니다(auto_memory = false)");
    }
    // 승인 대기·끝남 등을 짝지은 아이폰에 알린다(push.rs). 중계기 주소가 없으면 바로 끝난다.
    tokio::spawn(push::run(shared.clone()));
    // 새 판이 나오면 받아 두고, 모두 쉴 때 바꿔 끼운다(update.rs). 소스에서 띄운 데몬은 하지 않는다.
    tokio::spawn(update::run(shared.clone()));
    tokio::select! {
        _ = server::serve(listener, shared) => {}
        _ = tokio::signal::ctrl_c() => tracing::info!("내려가요"),
    }
    Ok(())
}
