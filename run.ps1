# 고담비를 띄운다: 데몬이 안 떠 있으면 먼저 띄우고, 화면을 연다.
#
# 처음이거나 코드를 바꿨으면 먼저 빌드한다.
#   cargo build --release -p nh-daemon -p nh-app -p nh-cli     (빠르게 도는 판, 처음에는 10분쯤 걸린다)
#   cargo build -p nh-daemon -p nh-app -p nh-cli               (개발용, 빌드는 빠르고 실행은 느리다)
#   cd web\world; npm install; npm run build                   (3D 월드)
#
# 실행 파일은 dist\ 로 복사해서 띄운다. Windows 는 실행 중인 exe 를 덮어쓸 수 없어서,
# target 폴더에서 바로 띄우면 떠 있는 동안 다시 빌드할 수 없다.
# 릴리스 빌드와 개발 빌드가 둘 다 있으면 더 최근에 빌드한 쪽을 쓴다.
#
#   run.ps1            떠 있는 것은 그대로 두고, 없는 것만 띄운다
#   run.ps1 -Restart   데몬과 화면을 내리고 최신 빌드로 다시 띄운다
#
# 데몬은 창 없이 뜬다. 로그: dist\godambi-daemon.log (직전 실행 것은 godambi-daemon.log.old)
param([switch]$Restart)

$dist = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null

# 데몬, 화면, dambi 명령(구성원들이 일을 넘길 때 부른다)이 한 묶음이다. 데몬 기준으로 더 최근 빌드를 고른다.
# 릴리스 묶음을 풀었으면 실행 파일이 이 스크립트 옆에 있다.
$src = @((Join-Path $PSScriptRoot 'target\release'), (Join-Path $PSScriptRoot 'target\debug'), $PSScriptRoot) |
    Where-Object { Test-Path (Join-Path $_ 'godambi-daemon.exe') } |
    Sort-Object { (Get-Item (Join-Path $_ 'godambi-daemon.exe')).LastWriteTime } -Descending |
    Select-Object -First 1
if (-not $src) { throw '빌드한 실행 파일이 없어요. 먼저 cargo build 를 실행하세요.' }

if ($Restart) {
    Get-Process godambi-app, godambi-daemon -ErrorAction SilentlyContinue | Stop-Process -Force -Confirm:$false
    Start-Sleep -Milliseconds 700
}

function Copy-Part([string]$name) {
    $from = Join-Path $src "$name.exe"
    if (Test-Path $from) { Copy-Item $from (Join-Path $dist "$name.exe") -Force }
}

if (-not (Get-Process godambi-daemon -ErrorAction SilentlyContinue)) {
    Copy-Part 'godambi-daemon'
    # dambi 는 데몬 옆에 있어야 데몬이 찾는다. 에이전트가 쓰는 중일 수 있어 실패해도 넘어간다.
    try { Copy-Part 'dambi' } catch { Write-Warning "dambi.exe 를 바꾸지 못했어요: $_" }
    # 데몬은 콘솔 프로그램이라 그냥 띄우면 터미널 창이 하나 따라 뜬다. 창은 숨기고 로그는 dist\godambi-daemon.log 로 받는다.
    # 직전 실행의 로그는 godambi-daemon.log.old 로 하나 남긴다(갑자기 꺼졌을 때 원인을 보려고).
    $log = Join-Path $dist 'godambi-daemon.log'
    if (Test-Path $log) { Move-Item $log "$log.old" -Force }
    Start-Process -FilePath (Join-Path $dist 'godambi-daemon.exe') -WindowStyle Hidden -RedirectStandardError $log
    Start-Sleep -Seconds 1
}
if (-not (Get-Process godambi-app -ErrorAction SilentlyContinue)) {
    Copy-Part 'godambi-app'
    Start-Process -FilePath (Join-Path $dist 'godambi-app.exe')
}
