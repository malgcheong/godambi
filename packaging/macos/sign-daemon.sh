#!/bin/bash
# 소스에서 빌드한 데몬(target/release/godambi-daemon)에 개발자 서명을 입힌다.
#
# 까닭: cargo 가 만든 실행 파일은 임시(adhoc) 서명이라 빌드할 때마다 macOS 가 다른 프로그램으로 본다.
# 그러면 화면 기록·폴더 접근 같은 허용이 빌드마다 풀린다. 같은 인증서와 같은 식별자로 서명하면
# 다시 빌드해도 같은 프로그램으로 보아 허용이 남는다.
#
# 쓰는 법: cargo build --release -p nh-daemon -p nh-cli 뒤에
#   SIGN_ID="Developer ID Application: 이름 (팀ID)" packaging/macos/sign-daemon.sh
# 환경: SIGN_ID(필수), SIGN_KEYCHAIN·SIGN_KEYCHAIN_PASS_FILE(서명 전용 키체인을 쓸 때. make-app.sh 와 같다)
# 이미 같은 팀으로 서명돼 있으면 아무것도 하지 않는다.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
BIN="${1:-$ROOT/target/release/godambi-daemon}"
IDENT="io.github.malgcheong.godambi.daemon"

[ "$(uname)" = "Darwin" ] || { echo "맥에서만 써요."; exit 0; }
[ -n "${SIGN_ID:-}" ] || { echo "SIGN_ID 가 없어 서명하지 않았어요."; exit 1; }
[ -f "$BIN" ] || { echo "실행 파일이 없어요: $BIN"; exit 1; }

info="$(codesign -dvv "$BIN" 2>&1 || true)"
if echo "$info" | grep -q "^Identifier=$IDENT$" && ! echo "$info" | grep -q "TeamIdentifier=not set"; then
  echo "이미 서명돼 있어요: $BIN"
  exit 0
fi

if [ -n "${SIGN_KEYCHAIN:-}" ] && [ -n "${SIGN_KEYCHAIN_PASS_FILE:-}" ]; then
  security unlock-keychain -p "$(cat "$SIGN_KEYCHAIN_PASS_FILE")" "$SIGN_KEYCHAIN"
fi
# 돌고 있는 데몬의 파일을 제자리에서 고치면 그 프로세스가 죽을 수 있다. 사본에 서명하고 바꿔치기한다.
tmp="$BIN.signing.$$"
cp "$BIN" "$tmp"
codesign --force --timestamp=none --identifier "$IDENT" --sign "$SIGN_ID" "$tmp"
codesign --verify --strict "$tmp"
mv -f "$tmp" "$BIN"
echo "서명함: $BIN ($IDENT)"
