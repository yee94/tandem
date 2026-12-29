#Requires -RunAsAdministrator
# Only for a clean Windows test machine. The entire account and transport fixture runs locally.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$true
if (Test-Path 'HKLM:\SOFTWARE\Tandem\Network') { throw 'Existing network installation' }
if (Get-ScheduledTask -TaskName 'dev.yee94.tandem.network' -ErrorAction SilentlyContinue) { throw 'Existing task' }
Push-Location (Join-Path $PSScriptRoot '..')
try {
    blood build tandem.cgi.main -o build/authority.exe
    Expand-Archive build/Tandem-Windows-x64.zip build/network-test -Force
    $env:TANDEM_TEST_CLI='network-test/Tandem/tandem.exe'
    $env:TANDEM_SYSTEM_TEST='1'
    $cli=Join-Path 'build' $env:TANDEM_TEST_CLI
    $before=@(Get-DnsClientNrptRule | ForEach-Object Name | Sort-Object) -join ','
    try {
        & $cli network install
        python relay/access.py
    } finally {
        & $cli network remove
    }
    $after=@(Get-DnsClientNrptRule | ForEach-Object Name | Sort-Object) -join ','
    if ($before -ne $after) { throw 'DNS policy was not restored' }
} finally {
    Remove-Item Env:TANDEM_TEST_CLI,Env:TANDEM_SYSTEM_TEST -ErrorAction SilentlyContinue
    Pop-Location
}
