#!/usr/bin/env bash
# macOS 앱 묶음(고담비.app)과 설치 파일(.dmg)을 만든다. 서명·공증은 환경 변수가 있을 때만 한다.
#
#   packaging/macos/make-app.sh <이름표>
#     예) packaging/macos/make-app.sh v0.2.0
#
# 먼저 빌드돼 있어야 한다.
#   cargo build --release -p nh-daemon -p nh-cli
#   cd web/world && npm ci && npm run build
#
# 서명(있으면): SIGN_ID   = codesign 이름이나 해시. 예) "Developer ID Application: 이름 (팀ID)"
#               SIGN_KEYCHAIN, SIGN_KEYCHAIN_PASS_FILE = 서명 전용 키체인과 그 암호 파일(있으면 먼저 잠금을 푼다)
# 공증(있으면): NOTARY_KEY = App Store Connect API 키(.p8) 경로, NOTARY_KEY_ID, NOTARY_ISSUER
#
# 결과: release/macos/고담비.app, release/godambi-<이름표>-macos-<arch>.dmg
#   고담비.app/Contents/
#     MacOS/godambi-app    창: 실행기에게 데몬을 맡기고 화면을 WKWebView 창에 띄운다(packaging/macos/GodambiApp.swift)
#     MacOS/godambi        실행기: 데몬이 없으면 띄우고 화면 주소를 알려 준다(crates/nh-cli/src/bin/godambi.rs)
#     MacOS/godambi-daemon   데몬. 옆의 dambi 을 찾는다
#     MacOS/dambi          CLI
#     Resources/web/world/dist, Resources/AppIcon.icns
#     Resources/VERSION    이름표 한 줄. 데몬이 이것으로 새 판이 나왔는지 안다
#
# 스스로 올리기: 깔린 앱은 릴리스에서 godambi-<이름표>-macos-<arch>.dmg 를 받아 바꿔 끼운다.
# 그래서 여기서 만든 .dmg 를 그 이름 그대로 GitHub Release 에 올려야 한다(서명·공증한 것만 받아들인다).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LABEL="${1:?이름표(예: v0.2.0)를 주세요}"
VERSION="${LABEL#v}"
BIN="$ROOT/target/release"
ARCH="$(uname -m)"
APP_NAME="고담비"
BUNDLE_ID="io.github.malgcheong.godambi"

OUT="$ROOT/release"
WORK="$OUT/macos"
APP="$WORK/$APP_NAME.app"
DMG="$OUT/godambi-$LABEL-macos-$ARCH.dmg"

say() { printf '%s\n' "$*"; }
die() { printf '오류: %s\n' "$*" >&2; exit 1; }

for exe in godambi godambi-daemon dambi; do
  [ -x "$BIN/$exe" ] || die "없어요: $BIN/$exe (먼저 cargo build --release -p nh-daemon -p nh-cli)"
done
[ -f "$ROOT/web/world/dist/index.html" ] || die "없어요: web/world/dist (먼저 npm run build)"

rm -rf "$WORK"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/web/world"
cp "$BIN/godambi" "$BIN/godambi-daemon" "$BIN/dambi" "$APP/Contents/MacOS/"
# 창 프로그램. Xcode 없이 명령줄 도구의 swiftc 로 된다.
xcrun swiftc -O -target "$ARCH-apple-macos12.0" -o "$APP/Contents/MacOS/godambi-app" "$ROOT/packaging/macos/GodambiApp.swift"
# 심볼릭 링크·확장 속성은 서명을 깨므로 실제 파일만 복사한다.
rsync -aL --exclude '.DS_Store' "$ROOT/web/world/dist/" "$APP/Contents/Resources/web/world/dist/"
# 데몬이 지금 판을 알고 새 판이 나왔는지 견주는 데 쓴다(crates/nh-daemon/src/update.rs).
printf '%s\n' "$LABEL" >"$APP/Contents/Resources/VERSION"
xattr -cr "$APP"

# --- 아이콘 -------------------------------------------------------------------
ICONSET="$WORK/AppIcon.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$ROOT/packaging/macos/AppIcon.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$ROOT/packaging/macos/AppIcon.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

# --- Info.plist ---------------------------------------------------------------
# 창 앱이라 Dock 에 아이콘이 있다. 알림 이름표(NSUserNotificationAlertStyle)는 배너.
# NS…UsageDescription 은 macOS 허용 창에 뜨는 까닭 글이다. 세션은 데몬의 자식이라 세션이 폴더를 건드리면
# 이 앱 이름으로 창이 뜬다(설정 → 맥 권한에서 미리 받는다, crates/nh-daemon/src/privacy.rs).
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>godambi-app</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>$VERSION</string>
  <key>CFBundleVersion</key><string>$VERSION</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleDevelopmentRegion</key><string>ko</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.developer-tools</string>
  <key>NSUserNotificationAlertStyle</key><string>banner</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSDocumentsFolderUsageDescription</key><string>세션이 문서 폴더의 파일을 읽고 고칠 때 써요.</string>
  <key>NSDesktopFolderUsageDescription</key><string>세션이 데스크탑의 파일을 읽고 고칠 때 써요.</string>
  <key>NSDownloadsFolderUsageDescription</key><string>세션이 다운로드 폴더의 파일을 읽고 고칠 때 써요.</string>
  <key>NSRemovableVolumesUsageDescription</key><string>세션이 외장 디스크의 파일을 읽고 고칠 때 써요.</string>
  <key>NSNetworkVolumesUsageDescription</key><string>세션이 네트워크 디스크의 파일을 읽고 고칠 때 써요.</string>
  <key>NSAppleEventsUsageDescription</key><string>세션이 다른 앱을 대신 다룰 때 써요.</string>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null

# --- 서명 ---------------------------------------------------------------------
# 안쪽 실행 파일부터, 마지막에 묶음. hardened runtime(--options runtime)과 시각 도장(--timestamp)은 공증의 조건이다.
if [ -n "${SIGN_ID:-}" ]; then
  if [ -n "${SIGN_KEYCHAIN:-}" ] && [ -n "${SIGN_KEYCHAIN_PASS_FILE:-}" ]; then
    security unlock-keychain -p "$(cat "$SIGN_KEYCHAIN_PASS_FILE")" "$SIGN_KEYCHAIN"
  fi
  for exe in dambi godambi-daemon godambi godambi-app; do
    codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP/Contents/MacOS/$exe"
  done
  codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP"
  codesign --verify --deep --strict --verbose=2 "$APP"
  say "서명함: $SIGN_ID"
else
  say "SIGN_ID 가 없어 서명하지 않았어요(다른 맥에서는 경고가 떠요)."
fi

# --- 설치 파일(.dmg) -------------------------------------------------------------
# 창 안에 앱과 「응용 프로그램」 바로가기를 둔다: 끌어다 놓으면 설치.
STAGE="$WORK/dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
rm -f "$DMG"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
rm -rf "$STAGE"
[ -n "${SIGN_ID:-}" ] && codesign --force --timestamp --sign "$SIGN_ID" "$DMG"

# --- 공증 ---------------------------------------------------------------------
# .dmg 를 올리면 안의 앱까지 함께 검사받는다. 통과하면 표(ticket)를 .dmg 에 붙여 인터넷 없이도 경고 없이 열리게 한다.
if [ -n "${SIGN_ID:-}" ] && [ -n "${NOTARY_KEY:-}" ]; then
  : "${NOTARY_KEY_ID:?NOTARY_KEY_ID 가 필요해요}" "${NOTARY_ISSUER:?NOTARY_ISSUER 가 필요해요}"
  xcrun notarytool submit "$DMG" --key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER" --wait
  xcrun stapler staple "$DMG"
  xcrun stapler staple "$APP"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$DMG"
  spctl --assess --type execute --verbose=2 "$APP"
  say "공증함"
else
  say "공증하지 않았어요(SIGN_ID 와 NOTARY_KEY 가 있어야 해요)."
fi

say "$APP"
say "$DMG"
