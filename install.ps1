# 고담비를 한 줄로 설치한다 (Windows). 릴리스 묶음을 받아 풀고 띄운다.
#
#   irm https://raw.githubusercontent.com/malgcheong/godambi/main/install.ps1 | iex
#
# 다시 돌리면 최신 묶음으로 바꾼다(데이터 폴더와 dist\ 의 로그는 그대로 둔다).
# PowerShell 로 받은 파일에는 "인터넷에서 받음" 표시가 붙지 않아 SmartScreen 경고 없이 실행된다.
#
# 환경 변수
#   GODAMBI_VERSION      받을 릴리스 태그 (기본: 최신 릴리스. 예: v0.1.0)
#   GODAMBI_HOME         풀어 둘 폴더 (기본: %LOCALAPPDATA%\Programs\godambi)
#   GODAMBI_NO_RUN=1     설치만 하고 띄우지 않는다
#   GODAMBI_RELEASE_URL  릴리스 주소 (기본: https://github.com/malgcheong/godambi/releases)

# 받다가 끊긴 스크립트가 반만 실행되지 않게 전부 함수 안에 두고 맨 끝에서 부른다.
function Install-Godambi {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'   # 진행 막대를 그리면 Windows PowerShell 5.1 에서 받기가 몹시 느리다
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $releases = if ($env:GODAMBI_RELEASE_URL) { $env:GODAMBI_RELEASE_URL } else { 'https://github.com/malgcheong/godambi/releases' }
    $home_ = if ($env:GODAMBI_HOME) { $env:GODAMBI_HOME } else { Join-Path $env:LOCALAPPDATA 'Programs\godambi' }
    $version = $env:GODAMBI_VERSION

    # 묶음은 x64 하나다. ARM64 Windows 는 x64 실행 파일을 흉내 내어 돌리지만 확인해 보지 않았다.
    if (-not [Environment]::Is64BitOperatingSystem) { throw '64비트 Windows 용 묶음만 있어요.' }
    $target = 'x86_64-pc-windows-msvc'

    # --- 보이는 글 ---------------------------------------------------------------
    # 한 걸음에 한 줄: 색 점, 이름, 흐린 글씨의 자세한 내용. 점(●)은 한글 Windows 의 옛 콘솔 글꼴에도 있는 글자다.
    # 이름은 폭을 맞춰 넘긴다(한글은 두 칸). -Stay 는 줄을 끝내지 않는다(끝난 뒤 같은 줄을 다시 쓰려고).
    function Step([string]$color, [string]$label, [string]$detail, [switch]$Stay) {
        Write-Host '  ● ' -ForegroundColor $color -NoNewline
        Write-Host $label -NoNewline
        if ($detail) { Write-Host $detail -ForegroundColor DarkGray -NoNewline }
        if (-not $Stay) { Write-Host '' }
    }
    $art = @(
        '                       _                        _       _',
        '    __ _    ___     __| |   __ _   _ __ ___    | |__   (_)',
        '   / _` |  / _ \   / _` |  / _` | | ''_ ` _ \   | ''_ \  | |',
        '  | (_| | | (_) | | (_| | | (_| | | | | | | |  | |_) | | |',
        '   \__, |  \___/   \__,_|  \__,_| |_| |_| |_|  |_.__/  |_|',
        '   |___/'
    )

    # --- 버전 ------------------------------------------------------------------
    if (-not $version) {
        # /releases/latest 는 최신 릴리스의 /releases/tag/<태그> 로 넘겨 준다. 그 주소의 끝이 태그다.
        $req = [Net.HttpWebRequest]::Create("$releases/latest")
        $req.Method = 'HEAD'
        $req.UserAgent = 'godambi-install'
        $res = $req.GetResponse()
        $final = $res.ResponseUri.AbsoluteUri
        $res.Close()
        if ($final -notmatch '/tag/([^/?#]+)$') { throw "공개된 릴리스가 아직 없어요 ($releases)." }
        $version = [Uri]::UnescapeDataString($Matches[1])
    }

    Write-Host ''
    foreach ($line in $art) { Write-Host $line -ForegroundColor Yellow }
    Write-Host ''
    Write-Host '  Claude Code 세션 여럿을 한 화면에서' -NoNewline
    Write-Host "   $version · Windows x64" -ForegroundColor DarkGray
    Write-Host ''

    $name = "godambi-$version-$target"
    $file = "$name.zip"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("godambi-install-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force $tmp | Out-Null
    try {
        # --- 받기 --------------------------------------------------------------
        $zip = Join-Path $tmp $file
        Step Yellow '받는 중    ' $file -Stay
        $watch = [Diagnostics.Stopwatch]::StartNew()
        try {
            Invoke-WebRequest -UseBasicParsing -Uri "$releases/download/$version/$file" -OutFile $zip
        } catch {
            Write-Host ''
            throw
        }
        # 받는 동안 보인 줄을 같은 자리에서 끝난 줄로 바꿔 쓴다.
        $size = '{0:N1} MB' -f ((Get-Item $zip).Length / 1MB)
        Write-Host "`r" -NoNewline
        Step Green '받기       ' "$file  ($size, $([int]$watch.Elapsed.TotalSeconds)초)"

        # 릴리스에 같이 올라온 SHA256SUMS.txt 와 맞는지 본다.
        $sums = Join-Path $tmp 'SHA256SUMS.txt'
        $haveSums = $true
        try { Invoke-WebRequest -UseBasicParsing -Uri "$releases/download/$version/SHA256SUMS.txt" -OutFile $sums } catch { $haveSums = $false }
        if ($haveSums) {
            $want = $null
            foreach ($line in Get-Content $sums) {
                $parts = $line -split '\s+', 2
                if ($parts.Count -eq 2 -and $parts[1].TrimStart('*').Trim() -eq $file) { $want = $parts[0]; break }
            }
            if (-not $want) { throw "SHA256SUMS.txt 에 $file 이 없어요." }
            $got = (Get-FileHash -Algorithm SHA256 $zip).Hash
            if ($want -ine $got) { throw '받은 파일이 릴리스의 체크섬과 달라요. 다시 받아 주세요.' }
            Step Green '체크섬     ' '릴리스에 올라온 값과 같아요'
        } else {
            Write-Warning 'SHA256SUMS.txt 가 없어 체크섬은 확인하지 못했어요.'
        }

        # --- 풀기 --------------------------------------------------------------
        Expand-Archive -Path $zip -DestinationPath $tmp -Force
        $src = Join-Path $tmp $name
        if (-not (Test-Path (Join-Path $src 'godambi-daemon.exe')) -or -not (Test-Path (Join-Path $src 'run.ps1'))) {
            throw "묶음 안이 예상과 달라요 ($file)."
        }

        # --- 제자리에 놓기 -------------------------------------------------------
        # run.ps1 은 실행 파일을 dist\ 로 복사해 띄운다. 그래서 떠 있는 동안에도 묶음 쪽 파일은 바꿀 수 있다.
        # dist\ (돌고 있는 실행 파일과 로그)는 건드리지 않는다.
        $upgrade = Test-Path $home_
        if ($upgrade -and -not (Test-Path (Join-Path $home_ 'run.ps1'))) {
            throw "$home_ 이 이미 있는데 고담비 폴더가 아니에요. GODAMBI_HOME 으로 다른 폴더를 정해 주세요."
        }
        New-Item -ItemType Directory -Force $home_ | Out-Null
        Get-ChildItem -Force $home_ | Where-Object { $_.Name -ne 'dist' } | Remove-Item -Recurse -Force
        Copy-Item -Path (Join-Path $src '*') -Destination $home_ -Recurse -Force
        Set-Content -Path (Join-Path $home_ 'VERSION') -Value $version -Encoding ASCII
        Step Green '설치       ' $home_
    } finally {
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    }

    # --- 시작 메뉴 바로 가기 -----------------------------------------------------
    # Windows 는 기본 설정에서 .ps1 을 바로 실행하지 못하게 막는다. 이 바로 가기는 그 제한을 이 스크립트에만 풀어 띄운다.
    $run = Join-Path $home_ 'run.ps1'
    $ps = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path $ps)) { $ps = 'powershell.exe' }
    $psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$run`""
    $again = "powershell -ExecutionPolicy Bypass -File `"$run`""
    try {
        $programs = [Environment]::GetFolderPath('Programs')
        $lnk = Join-Path $programs '고담비.lnk'
        # WScript.Shell 은 시스템 ANSI 코드 페이지에 없는 글자(영어판 Windows 의 한글)가 든 경로에 저장하지 못한다.
        # 영문 이름으로 저장한 뒤 이름만 바꾼다.
        $tmpLnk = Join-Path $programs 'godambi-install.lnk'
        $shell = New-Object -ComObject WScript.Shell
        $shortcut = $shell.CreateShortcut($tmpLnk)
        $shortcut.TargetPath = $ps
        $shortcut.Arguments = $psArgs
        $shortcut.WorkingDirectory = $home_
        $shortcut.Description = '고담비'
        # 아이콘을 정하지 않으면 PowerShell 아이콘으로 보인다. 창 프로그램에 든 고담비 아이콘을 쓴다.
        $appExe = Join-Path $home_ 'godambi-app.exe'
        if (Test-Path $appExe) { $shortcut.IconLocation = "$appExe,0" }
        $shortcut.Save()
        Move-Item -LiteralPath $tmpLnk -Destination $lnk -Force
        Step Green '시작 메뉴  ' '「고담비」 를 넣었어요'
        $again = '시작 메뉴의 「고담비」'
    } catch {
        Write-Warning "시작 메뉴 바로 가기를 만들지 못했어요: $_"
    }

    # --- 띄우기 ----------------------------------------------------------------
    Write-Host ''
    if ($env:GODAMBI_NO_RUN -eq '1') {
        Write-Host '  다 됐어요.' -ForegroundColor Yellow
        Write-Host "  띄우려면: $again" -ForegroundColor DarkGray
        Write-Host ''
        return
    }
    Write-Host '  다 됐어요. 고담비를 띄울게요.' -ForegroundColor Yellow
    Write-Host "  다음부터는: $again" -ForegroundColor DarkGray
    Write-Host ''
    & $ps -NoProfile -ExecutionPolicy Bypass -File $run
    if ($upgrade -and (Get-Process godambi-daemon -ErrorAction SilentlyContinue)) {
        Write-Host '  ● ' -ForegroundColor Yellow -NoNewline
        Write-Host '떠 있던 데몬은 옛 버전 그대로일 수 있어요. 새 버전으로 바꾸려면:'
        Write-Host "    powershell -ExecutionPolicy Bypass -File `"$run`" -Restart" -ForegroundColor DarkGray
        Write-Host '    (주의: 돌던 구성원 세션이 끊겨요.)' -ForegroundColor DarkGray
        Write-Host ''
    }
}

Install-Godambi
