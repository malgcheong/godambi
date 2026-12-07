#!/usr/bin/env bash
# 고담비를 한 줄로 설치한다 (macOS / Linux). 릴리스 묶음을 받아 풀고 띄운다.
#
#   curl -fsSL https://raw.githubusercontent.com/malgcheong/godambi/main/install.sh | bash
#
# 다시 돌리면 최신 묶음으로 바꾼다(데이터 폴더와 로그는 그대로 둔다).
# 뒤에 붙인 인자는 run.sh 에 그대로 넘긴다.
#   ... | bash -s -- --no-open
#
# 환경 변수
#   GODAMBI_VERSION      받을 릴리스 태그 (기본: 최신 릴리스. 예: v0.1.0)
#   GODAMBI_HOME         풀어 둘 폴더 (기본: ~/.godambi)
#   GODAMBI_NO_RUN=1     설치만 하고 띄우지 않는다
#   GODAMBI_RELEASE_URL  릴리스 주소 (기본: https://github.com/malgcheong/godambi/releases)
set -euo pipefail

# 받다가 끊긴 스크립트가 반만 실행되지 않게 전부 함수 안에 두고 맨 끝에서 부른다.
main() {
  local releases="${GODAMBI_RELEASE_URL:-https://github.com/malgcheong/godambi/releases}"
  local home="${GODAMBI_HOME:-$HOME/.godambi}"
  local version="${GODAMBI_VERSION:-}"

  say() { printf '%s\n' "$*"; }
  die() { printf '오류: %s\n' "$*" >&2; exit 1; }

  # --- 보이는 글 ---------------------------------------------------------------
  # 색은 터미널에 바로 찍을 때만 입힌다(파일·파이프로 받거나 NO_COLOR 가 있으면 글자만).
  local yellow="" green="" dim="" off=""
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-dumb}" != dumb ]; then
    yellow=$'\033[1;33m' green=$'\033[32m' dim=$'\033[2m' off=$'\033[0m'
  fi
  # 한 걸음에 한 줄: 초록 점, 이름(폭을 맞춰 넘긴다. 한글은 두 칸), 흐린 글씨의 자세한 내용.
  step() { printf '  %s●%s %s%s%s%s\n' "$green" "$off" "$1" "$dim" "${2:-}" "$off"; }
  banner() {
    printf '\n%s' "$yellow"
    cat <<'ART'
                       _                        _       _
    __ _    ___     __| |   __ _   _ __ ___    | |__   (_)
   / _` |  / _ \   / _` |  / _` | | '_ ` _ \   | '_ \  | |
  | (_| | | (_) | | (_| | | (_| | | | | | | |  | |_) | | |
   \__, |  \___/   \__,_|  \__,_| |_| |_| |_|  |_.__/  |_|
   |___/
ART
    printf '%s\n  Claude Code 세션 여럿을 한 화면에서%s   %s · %s%s\n\n' "$off" "$dim" "$1" "$2" "$off"
  }

  command -v curl >/dev/null 2>&1 || die "curl이 없어요."
  command -v tar >/dev/null 2>&1 || die "tar가 없어요."

  # --- 이 컴퓨터에 맞는 묶음 ---------------------------------------------------
  local os arch target
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os/$arch" in
    Darwin/arm64) target=aarch64-apple-darwin ;;
    Darwin/x86_64) target=x86_64-apple-darwin ;;
    Linux/x86_64 | Linux/amd64) target=x86_64-unknown-linux-gnu ;;
    *) die "$os $arch용 설치 파일은 아직 없어요. 소스에서 빌드해 주세요: https://github.com/malgcheong/godambi#실행" ;;
  esac

  # --- 버전 --------------------------------------------------------------------
  if [ -z "$version" ]; then
    # /releases/latest 는 최신 릴리스의 /releases/tag/<태그> 로 넘겨 준다. 그 주소의 끝이 태그다.
    local latest
    latest="$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest")" ||
      die "최신 릴리스를 찾지 못했어요 ($releases/latest)."
    case "$latest" in
      */tag/*) version="${latest##*/tag/}" ;;
      *) die "공개된 릴리스가 아직 없어요 ($releases)." ;;
    esac
  fi

  banner "$version" "$target"

  local name="godambi-$version-$target"
  local file="$name.tar.gz"
  local tmp
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT

  # --- 받기 --------------------------------------------------------------------
  curl -fSL --progress-bar -o "$tmp/$file" "$releases/download/$version/$file" ||
    die "설치 파일을 다운로드하지 못했어요: $releases/download/$version/$file"
  local size
  size="$(wc -c <"$tmp/$file" | awk '{ printf "%.1f MB", $1 / 1048576 }')"
  step "다운로드   " "$file  ($size)"

  # 릴리스에 같이 올라온 SHA256SUMS.txt 와 맞는지 본다.
  if curl -fsSL -o "$tmp/SHA256SUMS.txt" "$releases/download/$version/SHA256SUMS.txt" 2>/dev/null; then
    local want got
    want="$(awk -v f="$file" '{ n = $2; sub(/^\*/, "", n); if (n == f) print $1 }' "$tmp/SHA256SUMS.txt" | head -n1)"
    [ -n "$want" ] || die "SHA256SUMS.txt에 $file 항목이 없어요."
    if command -v sha256sum >/dev/null 2>&1; then
      got="$(sha256sum "$tmp/$file" | awk '{print $1}')"
    else
      got="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"
    fi
    [ "$want" = "$got" ] || die "다운로드한 파일이 릴리스의 체크섬과 달라요. 다시 시도해 주세요."
    step "체크섬     " "릴리스에 올라온 값과 같아요"
  else
    say "주의: SHA256SUMS.txt가 없어 체크섬은 확인하지 못했어요." >&2
  fi

  # --- 풀기 --------------------------------------------------------------------
  tar -xzf "$tmp/$file" -C "$tmp"
  [ -x "$tmp/$name/godambi-daemon" ] && [ -f "$tmp/$name/run.sh" ] || die "설치 파일 구성이 예상과 달라요 ($file)."
  # macOS: 브라우저로 받은 파일에 붙는 격리 표시가 있으면 지운다(curl 로 받으면 보통 없다).
  if [ "$os" = Darwin ]; then xattr -dr com.apple.quarantine "$tmp/$name" 2>/dev/null || true; fi

  # --- 제자리에 놓기 -------------------------------------------------------------
  # 로그는 옮겨 두고, 옛 묶음은 새 묶음을 놓은 뒤에 지운다. 떠 있는 데몬은 옛 실행 파일로 계속 돈다.
  local upgrade=0
  mkdir -p "$(dirname "$home")"
  if [ -e "$home" ]; then
    [ -f "$home/run.sh" ] || die "$home 폴더가 이미 있는데 고담비 폴더가 아니에요. GODAMBI_HOME으로 다른 폴더를 정해 주세요."
    upgrade=1
    [ -d "$home/logs" ] && mv "$home/logs" "$tmp/$name/logs"
    mv "$home" "$tmp/old"
  fi
  mv "$tmp/$name" "$home"
  printf '%s\n' "$version" >"$home/VERSION"
  step "설치       " "$home"

  # --- 띄우기 ------------------------------------------------------------------
  say ""
  if [ "${GODAMBI_NO_RUN:-0}" = 1 ]; then
    say "  ${yellow}설치가 끝났어요.${off}"
    say "  ${dim}실행하려면: $home/run.sh${off}"
    say ""
    return 0
  fi
  say "  ${yellow}설치가 끝났어요. 고담비를 실행할게요.${off}"
  say "  ${dim}다음부터는: $home/run.sh${off}"
  say ""
  "$home/run.sh" "$@"
  if [ "$upgrade" = 1 ]; then
    say ""
    say "  ${yellow}●${off} 고담비가 실행 중이었다면 이전 버전 그대로예요(화면만 새 버전). 새 버전으로 바꾸려면:"
    say "    ${dim}$home/run.sh --restart${off}"
    say "    ${dim}(주의: 실행 중인 세션이 끊겨요.)${off}"
  fi
}

main "$@"
