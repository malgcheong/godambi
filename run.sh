#!/usr/bin/env bash
# 고담비를 실행한다 (macOS / Linux). 고담비 서버가 실행 중이 아니면 시작하고, 화면을 연다.
#
#   ./run.sh                 실행 중인 서버는 그대로 두고, 없으면 시작한 뒤 화면을 연다
#   ./run.sh --build         먼저 빌드한다 (처음이거나 코드를 바꿨을 때. 처음에는 10분쯤 걸린다)
#   ./run.sh --restart       서버를 종료하고 다시 시작한다
#                            (주의: 실행 중이던 claude 세션도 같이 끊긴다)
#   ./run.sh --no-open       화면(브라우저/창)은 열지 않는다
#   ./run.sh -- <인자...>    "--" 뒤는 고담비 서버에 그대로 넘긴다 (예: -- --port 47611 --data-dir /tmp/nh)
#
# 저장소에서 빌드했으면 target/release 나 target/debug 중 더 최근 것을, 릴리스 설치 파일을 풀었으면
# 이 스크립트 옆의 실행 파일을 쓴다. 서버 로그는 logs/godambi-daemon.log 에 쌓인다.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD=0
RESTART=0
OPEN=1
DAEMON_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --build) BUILD=1 ;;
    --restart) RESTART=1 ;;
    --no-open) OPEN=0 ;;
    --) shift; DAEMON_ARGS=("$@"); break ;;
    -h|--help) sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "알 수 없는 인자예요: $1 (./run.sh --help)" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '%s\n' "$*"; }
warn() { printf '주의: %s\n' "$*" >&2; }
die() { printf '오류: %s\n' "$*" >&2; exit 1; }

# 점으로 나눈 버전 비교: a >= b 면 참.
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -n1)" = "$2" ]; }

# --- 전제 조건 ---------------------------------------------------------------
MIN_CLAUDE=2.1.280
if command -v claude >/dev/null 2>&1; then
  claude_ver="$(claude --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -n1 || true)"
  if [ -n "$claude_ver" ] && ! version_ge "$claude_ver" "$MIN_CLAUDE"; then
    warn "설치된 Claude Code는 $claude_ver 버전이에요. $MIN_CLAUDE 이상이어야 기본 모델 목록이 동작해요 (claude update)."
  fi
else
  warn "claude 명령을 PATH에서 찾지 못했어요. Claude Code를 설치하거나 config.toml에 claude_path를 적어 주세요."
fi

# --- 빌드 --------------------------------------------------------------------
if [ "$BUILD" = 1 ]; then
  [ -f "$ROOT/Cargo.toml" ] || die "--build는 저장소에서만 쓸 수 있어요."
  [ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"
  command -v cargo >/dev/null 2>&1 || die "Rust가 없어요. https://rustup.rs 로 설치해 주세요 (1.85 이상)."
  command -v npm >/dev/null 2>&1 || die "Node.js(npm)가 없어요. Node 20 이상을 설치해 주세요."
  (cd "$ROOT" && cargo build --release -p nh-daemon -p nh-cli)
  (cd "$ROOT/web/world" && npm install && npm run build)
fi

# --- 실행 파일 고르기 ----------------------------------------------------------
BIN_DIR=""
if [ -x "$ROOT/godambi-daemon" ]; then
  BIN_DIR="$ROOT"                                   # 릴리스 묶음
else
  newest=0
  for d in "$ROOT/target/release" "$ROOT/target/debug"; do
    [ -x "$d/godambi-daemon" ] || continue
    t="$(stat -f %m "$d/godambi-daemon" 2>/dev/null || stat -c %Y "$d/godambi-daemon")"
    if [ "$t" -gt "$newest" ]; then newest="$t"; BIN_DIR="$d"; fi
  done
fi
[ -n "$BIN_DIR" ] || die "빌드한 실행 파일이 없어요. ./run.sh --build 로 먼저 빌드하세요."
[ -x "$BIN_DIR/dambi" ] || warn "$BIN_DIR/dambi 파일이 없어요. 세션끼리 일 넘기기(dambi assign)가 안 돼요 (cargo build -p nh-cli)."
if [ ! -f "$ROOT/web/world/dist/index.html" ]; then
  warn "web/world/dist 폴더가 없어요. 화면이 열리지 않아요 (cd web/world && npm install && npm run build)."
fi

# --- 포트 (화면 주소용) ---------------------------------------------------------
data_dir=""
port=""
for ((i = 0; i < ${#DAEMON_ARGS[@]}; i++)); do
  case "${DAEMON_ARGS[$i]}" in
    --port) port="${DAEMON_ARGS[$((i + 1))]:-}" ;;
    --data-dir) data_dir="${DAEMON_ARGS[$((i + 1))]:-}" ;;
  esac
done
if [ -z "$data_dir" ]; then
  case "$(uname -s)" in
    Darwin) data_base="$HOME/Library/Application Support" ;;
    *) data_base="${XDG_DATA_HOME:-$HOME/.local/share}" ;;
  esac
  # 데몬과 같은 규칙: 새 이름(godambi) 폴더가 없으면 옛 이름(sudal-gym, nam-holdings-simple) 중 있는 것을 쓴다.
  data_dir="$data_base/godambi"
  if [ ! -e "$data_dir" ]; then
    for old in sudal-gym nam-holdings-simple; do
      if [ -e "$data_base/$old" ]; then data_dir="$data_base/$old"; break; fi
    done
  fi
fi
if [ -z "$port" ] && [ -f "$data_dir/config.toml" ]; then
  port="$(grep -E '^[[:space:]]*port[[:space:]]*=' "$data_dir/config.toml" | head -n1 | grep -oE '[0-9]+' || true)"
fi
port="${port:-47610}"
URL="http://127.0.0.1:$port/"

# --- 데몬 ---------------------------------------------------------------------
# 이 포트에 데몬이 응답하면 떠 있는 것으로 본다(포트를 달리 하면 여러 개를 띄울 수 있다).
running() { curl -fsS -o /dev/null --max-time 2 "$URL" 2>/dev/null; }

if [ "$RESTART" = 1 ] && running; then
  warn "고담비를 종료해요. 실행 중인 세션도 끊겨요."
  pids="$(lsof -ti "tcp:$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then kill $pids || true; else pkill -x godambi-daemon || true; fi
  for _ in $(seq 1 30); do running || break; sleep 0.2; done
  running && die "고담비가 종료되지 않아요. launchd/systemd가 다시 시작하고 있는지 확인하세요."
fi

if running; then
  say "고담비가 이미 실행 중이에요."
else
  mkdir -p "$ROOT/logs"
  LOG="$ROOT/logs/godambi-daemon.log"
  # nohup: 이 터미널을 닫아도 데몬과 구성원 세션이 살아 있게 한다.
  nohup "$BIN_DIR/godambi-daemon" ${DAEMON_ARGS[@]+"${DAEMON_ARGS[@]}"} >>"$LOG" 2>&1 &
  pid=$!
  up=0
  for _ in $(seq 1 50); do
    if ! kill -0 "$pid" 2>/dev/null; then
      tail -n 20 "$LOG" >&2
      die "고담비가 시작하자마자 종료됐어요. 위 로그를 확인하세요 ($LOG)."
    fi
    if running; then up=1; break; fi
    sleep 0.2
  done
  [ "$up" = 1 ] || warn "10초 안에 $URL 주소가 응답하지 않았어요. 로그: $LOG"
  say "고담비를 시작했어요 (pid $pid, 로그 $LOG)."
fi

# --- 화면 ---------------------------------------------------------------------
say "화면: $URL"
if [ "$OPEN" = 1 ]; then
  if [ -x "$BIN_DIR/godambi-app" ] && ! pgrep -x godambi-app >/dev/null 2>&1; then
    nohup "$BIN_DIR/godambi-app" >/dev/null 2>&1 &
  elif command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then
    open "$URL"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$URL" >/dev/null 2>&1 || true
  fi
fi
