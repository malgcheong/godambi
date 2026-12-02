#!/usr/bin/env bash
# 고담비를 한 줄로 설치한다 (macOS / Linux). 릴리스 묶음을 받아 풀고 띄운다.
#
#   curl -fsSL https://raw.githubusercontent.com/malgcheong/sudal-gym/main/install.sh | bash
#
# 다시 돌리면 최신 묶음으로 바꾼다(데이터 폴더와 로그는 그대로 둔다).
# 뒤에 붙인 인자는 run.sh 에 그대로 넘긴다.
#   ... | bash -s -- --no-open
#
# 환경 변수
#   GODAMBI_VERSION      받을 릴리스 태그 (기본: 최신 릴리스. 예: v0.1.0)
#   GODAMBI_HOME         풀어 둘 폴더 (기본: ~/.godambi)
#   GODAMBI_NO_RUN=1     설치만 하고 띄우지 않는다
#   GODAMBI_RELEASE_URL  릴리스 주소 (기본: https://github.com/malgcheong/sudal-gym/releases)
set -euo pipefail

# 받다가 끊긴 스크립트가 반만 실행되지 않게 전부 함수 안에 두고 맨 끝에서 부른다.
main() {
  local releases="${GODAMBI_RELEASE_URL:-https://github.com/malgcheong/sudal-gym/releases}"
  local home="${GODAMBI_HOME:-$HOME/.godambi}"
  local version="${GODAMBI_VERSION:-}"

  say() { printf '%s\n' "$*"; }
  die() { printf '오류: %s\n' "$*" >&2; exit 1; }

  command -v curl >/dev/null 2>&1 || die "curl 이 없어요."
  command -v tar >/dev/null 2>&1 || die "tar 가 없어요."

  # --- 이 컴퓨터에 맞는 묶음 ---------------------------------------------------
  local os arch target
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os/$arch" in
    Darwin/arm64) target=aarch64-apple-darwin ;;
    Darwin/x86_64) target=x86_64-apple-darwin ;;
    Linux/x86_64 | Linux/amd64) target=x86_64-unknown-linux-gnu ;;
    *) die "$os $arch 용 묶음은 아직 없어요. 소스에서 빌드해 주세요: https://github.com/malgcheong/sudal-gym#실행" ;;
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

  local name="sudal-gym-$version-$target"
  local file="$name.tar.gz"
  local tmp
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT

  # --- 받기 --------------------------------------------------------------------
  say "고담비 $version ($target) 를 받아요."
  curl -fSL --progress-bar -o "$tmp/$file" "$releases/download/$version/$file" ||
    die "묶음을 받지 못했어요: $releases/download/$version/$file"

  # 릴리스에 같이 올라온 SHA256SUMS.txt 와 맞는지 본다.
  if curl -fsSL -o "$tmp/SHA256SUMS.txt" "$releases/download/$version/SHA256SUMS.txt" 2>/dev/null; then
    local want got
    want="$(awk -v f="$file" '{ n = $2; sub(/^\*/, "", n); if (n == f) print $1 }' "$tmp/SHA256SUMS.txt" | head -n1)"
    [ -n "$want" ] || die "SHA256SUMS.txt 에 $file 이 없어요."
    if command -v sha256sum >/dev/null 2>&1; then
      got="$(sha256sum "$tmp/$file" | awk '{print $1}')"
    else
      got="$(shasum -a 256 "$tmp/$file" | awk '{print $1}')"
    fi
    [ "$want" = "$got" ] || die "받은 파일이 릴리스의 체크섬과 달라요. 다시 받아 주세요."
    say "체크섬이 맞아요."
  else
    say "주의: SHA256SUMS.txt 가 없어 체크섬은 확인하지 못했어요." >&2
  fi

  # --- 풀기 --------------------------------------------------------------------
  tar -xzf "$tmp/$file" -C "$tmp"
  [ -x "$tmp/$name/sudal-daemon" ] && [ -f "$tmp/$name/run.sh" ] || die "묶음 안이 예상과 달라요 ($file)."
  # macOS: 브라우저로 받은 파일에 붙는 격리 표시가 있으면 지운다(curl 로 받으면 보통 없다).
  if [ "$os" = Darwin ]; then xattr -dr com.apple.quarantine "$tmp/$name" 2>/dev/null || true; fi

  # --- 제자리에 놓기 -------------------------------------------------------------
  # 로그는 옮겨 두고, 옛 묶음은 새 묶음을 놓은 뒤에 지운다. 떠 있는 데몬은 옛 실행 파일로 계속 돈다.
  local upgrade=0
  mkdir -p "$(dirname "$home")"
  if [ -e "$home" ]; then
    [ -f "$home/run.sh" ] || die "$home 이 이미 있는데 고담비 폴더가 아니에요. GODAMBI_HOME 으로 다른 폴더를 정해 주세요."
    upgrade=1
    [ -d "$home/logs" ] && mv "$home/logs" "$tmp/$name/logs"
    mv "$home" "$tmp/old"
  fi
  mv "$tmp/$name" "$home"
  printf '%s\n' "$version" >"$home/VERSION"
  say "설치했어요: $home"

  # --- 띄우기 ------------------------------------------------------------------
  if [ "${GODAMBI_NO_RUN:-0}" = 1 ]; then
    say "띄우려면: $home/run.sh"
    return 0
  fi
  "$home/run.sh" "$@"
  say ""
  say "다음부터는: $home/run.sh"
  if [ "$upgrade" = 1 ]; then
    say "데몬이 떠 있었다면 옛 버전 그대로예요(화면만 새 버전). 새 버전으로 바꾸려면: $home/run.sh --restart"
    say "(주의: 돌던 구성원 세션이 끊겨요.)"
  fi
}

main "$@"
