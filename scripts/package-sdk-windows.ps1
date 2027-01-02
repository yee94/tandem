#Requires -Version 7.3
param(
    [string]$VcpkgRoot = $env:VCPKG_INSTALLATION_ROOT,
    [string]$OutDir = "build/dist"
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location (Join-Path $PSScriptRoot '..')
$stage = $null
try {
    if (!$IsWindows) { throw 'Windows x64 is required' }
    if ($VcpkgRoot) {
        $triplet = 'x64-windows-static-md'
        if (!(Test-Path "$VcpkgRoot/installed/$triplet/lib/libsodium.lib")) {
            & "$VcpkgRoot/vcpkg.exe" install "libsodium:$triplet"
        }
        New-Item embedded/native -ItemType Directory -Force | Out-Null
        Copy-Item "$VcpkgRoot/installed/$triplet/lib/libsodium.lib" embedded/native/ -Force
    }
    if (!(Test-Path 'embedded/native/libsodium.lib')) {
        throw 'Missing embedded/native/libsodium.lib (pass -VcpkgRoot or install libsodium:x64-windows-static-md)'
    }

    $env:BLOOD_CPU = 'x86-64'
    New-Item build -ItemType Directory -Force | Out-Null
    $tempDir = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { [IO.Path]::GetTempPath() }
    $emittedHeader = Join-Path $tempDir "tandem_sdk_check_$([guid]::NewGuid()).h"

    blood build tandem_sdk --release --emit cdylib --rt-prefix tandem_rt --emit-header $emittedHeader -o build/tandem_sdk.dll
    if (!(Test-Path 'build/tandem_sdk.dll')) { throw 'build/tandem_sdk.dll missing after build' }

    # Verify expected symbols in emitted header & embedded/tandem.h
    $emittedText = Get-Content $emittedHeader -Raw
    $headerText = Get-Content embedded/tandem.h -Raw
    foreach ($sym in @(
        'tandem_abi_major', 'tandem_abi_minor', 'tandem_capabilities',
        'tandem_crypto_op', 'tandem_frame_seal', 'tandem_frame_open', 'tandem_record_encode', 'tandem_record_feed',
        'tandem_directory_open', 'tandem_directory_op', 'tandem_directory_close',
        'tandem_network_open', 'tandem_network_op', 'tandem_network_close',
        'tandem_stream_open', 'tandem_stream_op', 'tandem_stream_close',
        'tandem_media_open', 'tandem_media_close'
    )) {
        if ($emittedText -notmatch [regex]::Escape("$sym(")) { throw "Missing symbol $sym in Blood header" }
        if ($headerText -notmatch [regex]::Escape("$sym(")) { throw "Missing symbol $sym in embedded/tandem.h" }
    }
    Remove-Item $emittedHeader -Force -ErrorAction SilentlyContinue

    # Verify zero VPN/TUN strings in compiled DLL
    $dllBytes = [IO.File]::ReadAllBytes((Resolve-Path 'build/tandem_sdk.dll'))
    $dllAscii = [Text.Encoding]::ASCII.GetString($dllBytes)
    foreach ($forbidden in @('td_tun_new', 'PacketTunnelProvider', 'TandemVpnService', 'BIND_VPN_SERVICE')) {
        if ($dllAscii.Contains($forbidden)) { throw "Forbidden VPN/TUN symbol/string detected in tandem_sdk.dll: $forbidden" }
    }

    Copy-Item embedded/tandem.h build/tandem.h -Force
    $dllSha = (Get-FileHash 'build/tandem_sdk.dll' -Algorithm SHA256).Hash.ToLowerInvariant()
    @"
{
  "contract": "tandem.network/1",
  "version": "0.9.4",
  "platform": "windows-x64",
  "arch": "x86_64",
  "abiMajor": 1,
  "abiMinor": 1,
  "rtPrefix": "tandem_rt",
  "capabilitiesMask": "0x1ff",
  "capabilities": ["account", "services", "stream", "observe", "media", "offlineDirect", "adaptiveRouting", "relaySet", "relayChain"],
  "vpnIsolated": true,
  "artifact": "tandem_sdk.dll",
  "sha256": "$dllSha"
}
"@ | Set-Content 'build/tandem-sdk-manifest.json' -Encoding utf8NoBOM

    $stage = New-Item "build/sdk-win-$([guid]::NewGuid())" -ItemType Directory -Force
    $pkgName = 'Tandem-SDK-windows-x64'
    $pkgDir = New-Item "$stage/$pkgName" -ItemType Directory -Force
    New-Item "$pkgDir/build" -ItemType Directory -Force | Out-Null
    New-Item "$pkgDir/embedded" -ItemType Directory -Force | Out-Null
    New-Item "$pkgDir/sdk" -ItemType Directory -Force | Out-Null
    New-Item "$pkgDir/bindings/c" -ItemType Directory -Force | Out-Null
    New-Item "$pkgDir/bindings/rust" -ItemType Directory -Force | Out-Null

    Copy-Item 'build/tandem_sdk.dll' "$pkgDir/build/" -Force
    Copy-Item 'embedded/native/libsodium.lib' 'cli/native/libsodium.lib' -Force
    blood build tandem.main --release -o build/tandem-link.exe
    if ($LASTEXITCODE -ne 0) { throw 'Failed to build Tandem link server' }
    Copy-Item 'build/tandem-link.exe' "$pkgDir/build/" -Force
    Copy-Item 'build/tandem.h' "$pkgDir/build/" -Force
    Copy-Item 'build/tandem-sdk-manifest.json' "$pkgDir/build/" -Force
    Copy-Item 'embedded/tandem.h' "$pkgDir/embedded/" -Force
    Copy-Item 'THIRD_PARTY_NOTICES.txt' "$pkgDir/" -Force
    foreach ($f in @('native.ts', 'network.ts', 'server.ts', 'link-server.ts', 'relay-host.ts', 'adaptive.ts', 'transit.ts', 'relay-channel.ts', 'adaptive-routing.test.ts', 'browser.ts', 'network.test.ts', 'security.test.ts')) {
        Copy-Item "sdk/$f" "$pkgDir/sdk/" -Force
    }
    Copy-Item 'bindings/c/*' "$pkgDir/bindings/c/" -Recurse -Force
    foreach ($item in @('Cargo.toml', 'Cargo.lock', 'build.rs', 'src', 'examples')) {
        Copy-Item "bindings/rust/$item" "$pkgDir/bindings/rust/$item" -Recurse -Force
    }

    # Generate internal SHA256SUMS.txt
    $pkgFull = (Resolve-Path $pkgDir).Path
    $sums = Get-ChildItem -Path $pkgFull -Recurse -File | Sort-Object FullName | ForEach-Object {
        $rel = [IO.Path]::GetRelativePath($pkgFull, $_.FullName).Replace('\', '/')
        $h = (Get-FileHash $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        "$h  $rel"
    }
    ($sums -join "`n") + "`n" | Set-Content "$pkgDir/SHA256SUMS.txt" -Encoding ascii -NoNewline

    New-Item $OutDir -ItemType Directory -Force | Out-Null
    $zipPath = Join-Path $OutDir "$pkgName.zip"
    if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
    Compress-Archive -LiteralPath $pkgDir.FullName -DestinationPath $zipPath
    $zipSha = (Get-FileHash $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    "$zipSha  $pkgName.zip`n" | Set-Content "$zipPath.sha256" -Encoding ascii -NoNewline

    # Also produce .tar.gz with identical contents (Bun entrypoint + tandem_sdk.dll) for Yuri build consumption
    $tgzPath = Join-Path $OutDir "$pkgName.tar.gz"
    if (Test-Path $tgzPath) { Remove-Item $tgzPath -Force }
    tar.exe -czf $tgzPath -C $stage.FullName $pkgName
    if ($LASTEXITCODE -ne 0 -or !(Test-Path $tgzPath)) { throw 'Failed to create Tandem-SDK-windows-x64.tar.gz' }
    $tgzSha = (Get-FileHash $tgzPath -Algorithm SHA256).Hash.ToLowerInvariant()
    "$tgzSha  $pkgName.tar.gz`n" | Set-Content "$tgzPath.sha256" -Encoding ascii -NoNewline

    # Verify both .zip and .tar.gz by unpacking into isolated directories and running full Bun test suite
    foreach ($kind in @('zip', 'tgz')) {
        $unpack = New-Item "$stage/unpack-$kind" -ItemType Directory -Force
        if ($kind -eq 'zip') {
            Expand-Archive -LiteralPath $zipPath -DestinationPath $unpack.FullName
        } else {
            tar.exe -xzf $tgzPath -C $unpack.FullName
            if ($LASTEXITCODE -ne 0) { throw 'Failed to extract Tandem-SDK-windows-x64.tar.gz' }
        }
        Push-Location "$unpack/$pkgName"
        try {
            foreach ($line in (Get-Content 'SHA256SUMS.txt')) {
                if ([string]::IsNullOrWhiteSpace($line)) { continue }
                $parts = $line -split '  ', 2
                $actual = (Get-FileHash $parts[1] -Algorithm SHA256).Hash.ToLowerInvariant()
                if ($actual -ne $parts[0]) { throw "Checksum mismatch ($kind) for $($parts[1])" }
            }
            if (!(Get-Command bun -ErrorAction SilentlyContinue)) {
                throw 'bun is required to verify unpacked Windows SDK'
            }
            bun test sdk/network.test.ts sdk/security.test.ts sdk/adaptive-routing.test.ts
            if ($LASTEXITCODE -ne 0) { throw "Unpacked Windows SDK ($kind) bun test failed" }
            bun -e '
              import { TandemDirectoryServer } from "./sdk/server.ts";
              import { mkdtempSync, rmSync } from "node:fs";
              import { tmpdir } from "node:os";
              import { join } from "node:path";
              const dir = mkdtempSync(join(tmpdir(), "tandem-win-dir-"));
              try {
                const s = await TandemDirectoryServer.start({ port: 0, host: "127.0.0.1", dataDir: dir });
                if (!s.directoryUrl.startsWith("http://127.0.0.1:") || s.issuerId.length !== 64) {
                  throw new Error("invalid directory server state");
                }
                await s.close();
              } finally {
                rmSync(dir, { recursive: true, force: true });
              }
            '
            if ($LASTEXITCODE -ne 0) { throw "Unpacked Windows SDK ($kind) directory smoke failed" }
        } finally {
            Pop-Location
        }
    }
    Write-Host "ok: packaged & verified $zipPath (sha256=$zipSha) and $tgzPath (sha256=$tgzSha)"
} finally {
    if ($stage) { Remove-Item -LiteralPath $stage.FullName -Recurse -Force -ErrorAction SilentlyContinue }
    Pop-Location
}
