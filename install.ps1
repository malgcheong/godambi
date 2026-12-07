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
    $ProgressPreference = 'SilentlyContinue'   # PowerShell 이 스스로 그리는 진행 막대([oooo   ])는 쓰지 않는다. 받기 막대는 아래에서 직접 그린다
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $releases = if ($env:GODAMBI_RELEASE_URL) { $env:GODAMBI_RELEASE_URL } else { 'https://github.com/malgcheong/godambi/releases' }
    $home_ = if ($env:GODAMBI_HOME) { $env:GODAMBI_HOME } else { Join-Path $env:LOCALAPPDATA 'Programs\godambi' }
    $version = $env:GODAMBI_VERSION

    # 묶음은 x64 하나다. ARM64 Windows 는 x64 실행 파일을 흉내 내어 돌리지만 확인해 보지 않았다.
    if (-not [Environment]::Is64BitOperatingSystem) { throw '64비트 Windows용 설치 파일만 있어요.' }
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
    # 받는 동안과 푸는 동안에는 같은 줄을 고쳐 쓴다. 파일·파이프로 받을 때(CI 등)는 끝난 줄만 찍는다.
    $live = $false
    try { $live = -not [Console]::IsOutputRedirected } catch { }
    function Clear-Line {
        $w = 79
        try { if ([Console]::WindowWidth -gt 1) { $w = [Console]::WindowWidth - 1 } } catch { }
        Write-Host ("`r" + (' ' * $w) + "`r") -NoNewline
    }
    # 받기 막대: 받은 만큼 노란 줄, 남은 만큼 흐린 줄. 줄 글자(━)는 한글 Windows 의 옛 콘솔 글꼴에도 있다(거기서는 두 칸).
    function Show-Bar([long]$got, [long]$total) {
        Write-Host "`r  ● " -ForegroundColor Yellow -NoNewline
        Write-Host '다운로드 중' -NoNewline
        $mb = '{0:N1}' -f ($got / 1MB)
        if ($total -gt 0) {
            $cells = 20
            $fill = [int][Math]::Floor($cells * [Math]::Min(1.0, $got / $total))
            Write-Host ('━' * $fill) -ForegroundColor Yellow -NoNewline
            Write-Host ('━' * ($cells - $fill)) -ForegroundColor DarkGray -NoNewline
            $pct = [int][Math]::Floor(100 * [Math]::Min(1.0, $got / $total))
            Write-Host ('  {0,3}%  {1} / {2:N1} MB ' -f $pct, $mb, ($total / 1MB)) -ForegroundColor DarkGray -NoNewline
        } else {
            Write-Host "$mb MB " -ForegroundColor DarkGray -NoNewline
        }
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
    $pending = $false
    try {
        # --- 받기 --------------------------------------------------------------
        $zip = Join-Path $tmp $file
        $url = "$releases/download/$version/$file"
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $in = $null; $out = $null; $res = $null
        try {
            $req = [Net.HttpWebRequest]::Create($url)
            $req.UserAgent = 'godambi-install'
            $res = $req.GetResponse()
            $total = $res.ContentLength
            $in = $res.GetResponseStream()
            $out = [IO.File]::Create($zip)
            $buf = New-Object byte[] 131072
            $got = [long]0
            $tick = [Diagnostics.Stopwatch]::StartNew()
            if ($live) { Show-Bar 0 $total }
            while (($n = $in.Read($buf, 0, $buf.Length)) -gt 0) {
                $out.Write($buf, 0, $n)
                $got += $n
                if ($live -and $tick.ElapsedMilliseconds -ge 80) { Show-Bar $got $total; $tick.Restart() }
            }
        } catch {
            if ($live) { Write-Host '' }
            throw "설치 파일을 다운로드하지 못했어요: $url ($($_.Exception.Message))"
        } finally {
            if ($out) { $out.Dispose() }
            if ($in) { $in.Dispose() }
            if ($res) { $res.Close() }
        }
        # 받는 동안 보인 막대를 같은 자리에서 끝난 줄로 바꿔 쓴다.
        $size = '{0:N1} MB' -f ((Get-Item $zip).Length / 1MB)
        if ($live) { Clear-Line }
        Step Green '다운로드   ' "$file  ($size, $([int]$watch.Elapsed.TotalSeconds)초)"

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
            if (-not $want) { throw "SHA256SUMS.txt에 $file 항목이 없어요." }
            $got = (Get-FileHash -Algorithm SHA256 $zip).Hash
            if ($want -ine $got) { throw '다운로드한 파일이 릴리스의 체크섬과 달라요. 다시 시도해 주세요.' }
            Step Green '체크섬     ' '릴리스에 올라온 값과 같아요'
        } else {
            Write-Warning 'SHA256SUMS.txt가 없어 체크섬은 확인하지 못했어요.'
        }

        # --- 풀기 --------------------------------------------------------------
        # Expand-Archive 는 Windows PowerShell 5.1 에서 자기 진행 막대([oooo   ])를 그리고 느리다. .NET 으로 바로 푼다.
        if ($live) { Step Yellow '설치하는 중' '' -Stay; $pending = $true }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
        $src = Join-Path $tmp $name
        if (-not (Test-Path (Join-Path $src 'godambi-daemon.exe')) -or -not (Test-Path (Join-Path $src 'run.ps1'))) {
            throw "설치 파일 구성이 예상과 달라요 ($file)."
        }

        # --- 제자리에 놓기 -------------------------------------------------------
        # run.ps1 은 실행 파일을 dist\ 로 복사해 띄운다. 그래서 떠 있는 동안에도 묶음 쪽 파일은 바꿀 수 있다.
        # dist\ (돌고 있는 실행 파일과 로그)는 건드리지 않는다.
        $upgrade = Test-Path $home_
        if ($upgrade -and -not (Test-Path (Join-Path $home_ 'run.ps1'))) {
            throw "$home_ 폴더가 이미 있는데 고담비 폴더가 아니에요. GODAMBI_HOME으로 다른 폴더를 정해 주세요."
        }
        New-Item -ItemType Directory -Force $home_ | Out-Null
        Get-ChildItem -Force $home_ | Where-Object { $_.Name -ne 'dist' } | Remove-Item -Recurse -Force
        Copy-Item -Path (Join-Path $src '*') -Destination $home_ -Recurse -Force
        Set-Content -Path (Join-Path $home_ 'VERSION') -Value $version -Encoding ASCII
        if ($pending) { Clear-Line; $pending = $false }
        Step Green '설치       ' $home_
    } finally {
        if ($pending) { Write-Host '' }
        Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
    }

    # --- 바탕 화면 바로 가기 -----------------------------------------------------
    # Windows 는 기본 설정에서 .ps1 을 바로 실행하지 못하게 막는다. 이 바로 가기는 그 제한을 이 스크립트에만 풀어 띄운다.
    $run = Join-Path $home_ 'run.ps1'
    $ps = Join-Path $PSHOME 'powershell.exe'
    if (-not (Test-Path $ps)) { $ps = 'powershell.exe' }
    $psArgs = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$run`""
    $again = "powershell -ExecutionPolicy Bypass -File `"$run`""
    try {
        # 바탕 화면이 OneDrive 로 옮겨져 있어도 GetFolderPath 가 옮겨진 자리를 돌려준다.
        $desktop = [Environment]::GetFolderPath('Desktop')
        $lnk = Join-Path $desktop '고담비.lnk'
        # WScript.Shell 은 시스템 ANSI 코드 페이지에 없는 글자(영어판 Windows 의 한글)가 든 경로에 저장하지 못한다.
        # 영문 이름으로 저장한 뒤 이름만 바꾼다.
        $tmpLnk = Join-Path $desktop 'godambi-install.lnk'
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
        Step Green '바탕 화면  ' '「고담비」 아이콘을 만들었어요'
        $again = '바탕 화면의 「고담비」'
    } catch {
        Write-Warning "바탕 화면 바로 가기를 만들지 못했어요: $_"
    }
    # 예전 설치는 시작 메뉴에 바로 가기를 넣었다. 남아 있으면 지운다.
    try {
        $old = Join-Path ([Environment]::GetFolderPath('Programs')) '고담비.lnk'
        if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force }
    } catch { }

    # --- 띄우기 ----------------------------------------------------------------
    Write-Host ''
    if ($env:GODAMBI_NO_RUN -eq '1') {
        Write-Host '  설치가 끝났어요.' -ForegroundColor Yellow
        Write-Host "  실행하려면: $again" -ForegroundColor DarkGray
        Write-Host ''
        return
    }
    Write-Host '  설치가 끝났어요. 고담비를 실행할게요.' -ForegroundColor Yellow
    Write-Host "  다음부터는: $again" -ForegroundColor DarkGray
    Write-Host ''
    & $ps -NoProfile -ExecutionPolicy Bypass -File $run
    if ($upgrade -and (Get-Process godambi-daemon -ErrorAction SilentlyContinue)) {
        Write-Host '  ● ' -ForegroundColor Yellow -NoNewline
        Write-Host '실행 중이던 고담비는 이전 버전 그대로일 수 있어요. 새 버전으로 바꾸려면:'
        Write-Host "    powershell -ExecutionPolicy Bypass -File `"$run`" -Restart" -ForegroundColor DarkGray
        Write-Host '    (주의: 실행 중인 세션이 끊겨요.)' -ForegroundColor DarkGray
        Write-Host ''
    }
}

Install-Godambi
