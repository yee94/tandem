#Requires -Version 7.3
param([string]$VcpkgRoot = $env:VCPKG_INSTALLATION_ROOT)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location (Join-Path $PSScriptRoot '..')
$originalLocal = $env:LOCALAPPDATA
$originalCpu = $env:BLOOD_CPU
$stage = $null
try {
    if (!$IsWindows -or !$VcpkgRoot) { throw 'Windows x64 and -VcpkgRoot are required' }
    $env:BLOOD_CPU = 'x86-64'
    $version = [regex]::Match((Get-Content workspace.blood -Raw), 'toolchain:\s*"([0-9.]+)"').Groups[1].Value
    if (!$version -or ((blood --version) -split '\s+')[1] -ne $version) { throw "Expected Blood $version" }
    $triplet = 'x64-windows-static-md'
    & "$VcpkgRoot/vcpkg.exe" install "libsodium:$triplet"
    foreach ($nativeDir in @('cli/native', 'embedded/native')) {
        New-Item $nativeDir -ItemType Directory -Force | Out-Null
        Copy-Item "$VcpkgRoot/installed/$triplet/lib/libsodium.lib" "$nativeDir/" -Force
    }
    blood check cli desktop embedded i18n routes
    blood lint cli desktop embedded i18n routes
    blood test --release cli desktop embedded i18n routes transport

    $stage = New-Item "build/win-$([guid]::NewGuid())" -ItemType Directory -Force
    $bundle = New-Item "$stage/Tandem" -ItemType Directory
    blood build tandem.app.main -o "$bundle/tandem.exe"
    blood build tandem_ui.main -o "$bundle/tandem-ui.exe"
    python scripts/windows-icon.py "$bundle/tandem.exe" "$bundle/tandem-ui.exe"
    Copy-Item network/setup-windows.ps1 "$bundle/network-setup.ps1"
    & "$bundle/network-setup.ps1" -Action validate
    Copy-Item assets/svg "$bundle/svg" -Recurse
    Copy-Item THIRD_PARTY_NOTICES.txt $bundle.FullName
    $name = 'Tandem-Windows-x64.zip'
    Compress-Archive -LiteralPath $bundle.FullName -DestinationPath "$stage/$name"

    # Exercise the extracted files with a different working directory and a fresh user store.
    $dest = "$stage/测试 安装"
    Expand-Archive -LiteralPath "$stage/$name" -DestinationPath $dest
    $env:LOCALAPPDATA = (New-Item "$stage/本地 数据" -ItemType Directory).FullName
    $cli = "$dest/Tandem/tandem.exe"
    $card = & $cli identity
    if ($card -cnotmatch '^td1\.[a-f0-9]{64}\.[A-Za-z0-9-]+$' -or (& $cli identity) -cne $card) { throw 'Identity did not persist' }
    if ((& $cli help) -match 'demo|bench-account') { throw 'Unexpected lab build' }
    $app = Start-Process "$dest/Tandem/tandem-ui.exe" -ArgumentList '--check-package' -PassThru
    if (!$app.WaitForExit(30000)) { $app.Kill(); throw 'Desktop package check timed out' }
    if ($app.ExitCode -ne 0) { throw "Desktop package check failed ($($app.ExitCode))" }
    # An extra reader on the identity file must prevent access.
    & icacls.exe (Join-Path $env:LOCALAPPDATA '.tandem\identity') /grant '*S-1-5-18:(R)' | Out-Null
    $denied = Start-Process $cli -ArgumentList 'identity' -PassThru -Wait -NoNewWindow `
        -RedirectStandardOutput "$stage/out.txt" -RedirectStandardError "$stage/err.txt"
    if ($denied.ExitCode -ne 1 -or (Get-Item "$stage/out.txt").Length) { throw 'Expected rejection of a non-private identity' }
    Move-Item "$stage/$name" "build/$name" -Force
    $hash = (Get-FileHash "build/$name" -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $name`n" | Set-Content "build/$name.sha256" -Encoding ascii -NoNewline
} finally {
    $env:LOCALAPPDATA = $originalLocal
    $env:BLOOD_CPU = $originalCpu
    if ($stage) { Remove-Item -LiteralPath $stage.FullName -Recurse -Force }
    Pop-Location
}
