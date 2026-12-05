#!/usr/bin/env bash
# 빌드해 둔 실행 파일과 웹 화면을 릴리스 묶음 하나로 만든다.
#
#   packaging/package.sh <이름표> [cargo 타깃]
#     예) packaging/package.sh v0.1.0                         -> 이 컴퓨터용 (target/release)
#         packaging/package.sh v0.1.0 x86_64-apple-darwin     -> target/<타깃>/release
#
# 먼저 빌드돼 있어야 한다.
#   cargo build --release -p nh-daemon -p nh-cli [-p nh-app] [--target <타깃>]
#   cd web/world && npm ci && npm run build
#
# 결과: release/godambi-<이름표>-<타깃>.tar.gz (Windows 는 .zip)
#   godambi-<이름표>-<타깃>/
#     godambi-daemon, dambi, (godambi-app)  데몬이 옆의 dambi 을 찾고, 위쪽의 web/world/dist 를 찾는다
#     web/world/dist/             3D 방 화면
#     run.sh / run.ps1, README.md, assets/logo.svg, LICENSE
#     VERSION                     이름표 한 줄. 데몬이 이것으로 새 판이 나왔는지 안다
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LABEL="${1:?이름표(예: v0.1.0)를 주세요}"
TARGET="${2:-}"

if [ -n "$TARGET" ]; then
  BIN="$ROOT/target/$TARGET/release"
else
  BIN="$ROOT/target/release"
  TARGET="$(rustc -vV | sed -n 's/^host: //p')"
fi

case "$TARGET" in
  *windows*) EXE=.exe ;;
  *) EXE= ;;
esac

NAME="godambi-$LABEL-$TARGET"
OUT="$ROOT/release"
STAGE="$OUT/$NAME"
rm -rf "$STAGE"
mkdir -p "$STAGE/web/world"

for exe in godambi-daemon dambi; do
  [ -f "$BIN/$exe$EXE" ] || { echo "없어요: $BIN/$exe$EXE (먼저 cargo build)" >&2; exit 1; }
  cp "$BIN/$exe$EXE" "$STAGE/"
done
# 창 껍데기는 있으면 넣는다. 없으면 브라우저로 http://127.0.0.1:47610/ 를 연다.
[ -f "$BIN/godambi-app$EXE" ] && cp "$BIN/godambi-app$EXE" "$STAGE/"

[ -f "$ROOT/web/world/dist/index.html" ] || { echo "없어요: web/world/dist (먼저 npm run build)" >&2; exit 1; }
cp -R "$ROOT/web/world/dist" "$STAGE/web/world/dist"

# 데몬이 지금 판을 알고 새 판이 나왔는지 견주는 데 쓴다(crates/nh-daemon/src/update.rs).
printf '%s\n' "$LABEL" >"$STAGE/VERSION"

cp "$ROOT/README.md" "$STAGE/"
# README 맨 위의 로고가 깨지지 않게 그 파일만 같은 자리에 넣는다.
mkdir -p "$STAGE/assets" && cp "$ROOT/assets/logo.svg" "$STAGE/assets/"
[ -f "$ROOT/LICENSE" ] && cp "$ROOT/LICENSE" "$STAGE/"
if [ -n "$EXE" ]; then
  cp "$ROOT/run.ps1" "$STAGE/"
else
  cp "$ROOT/run.sh" "$STAGE/"
  chmod +x "$STAGE/run.sh" "$STAGE/godambi-daemon" "$STAGE/dambi"
fi

cd "$OUT"
if [ -n "$EXE" ]; then
  rm -f "$NAME.zip"
  if command -v 7z >/dev/null 2>&1; then 7z a -tzip "$NAME.zip" "$NAME" >/dev/null
  else powershell -NoProfile -Command "Compress-Archive -Path '$NAME' -DestinationPath '$NAME.zip'"
  fi
  echo "$OUT/$NAME.zip"
else
  tar -czf "$NAME.tar.gz" "$NAME"
  echo "$OUT/$NAME.tar.gz"
fi
