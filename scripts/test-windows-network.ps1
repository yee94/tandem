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
    # The hosted Windows image may run IIS on all addresses. Reserve HTTP only on the disposable runner.
    $iis=Get-Service -Name W3SVC -ErrorAction SilentlyContinue
    $restoreIis=$env:TANDEM_TEST_RUNNER -eq 'github-hosted' -and $iis.Status -eq 'Running'
    try {
        Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue | Format-Table LocalAddress,LocalPort,OwningProcess
        if ($restoreIis) { Stop-Service W3SVC }
        Get-NetTCPConnection -LocalPort 80 -State Listen -ErrorAction SilentlyContinue | Format-Table LocalAddress,LocalPort,OwningProcess
        & $cli network install
        python relay/access.py
    } finally {
        try { & $cli network remove } finally { if ($restoreIis) { Start-Service W3SVC } }
    }
    $after=@(Get-DnsClientNrptRule | ForEach-Object Name | Sort-Object) -join ','
    if ($before -ne $after) { throw 'DNS policy was not restored' }
} finally {
    Remove-Item Env:TANDEM_TEST_CLI,Env:TANDEM_SYSTEM_TEST -ErrorAction SilentlyContinue
    Pop-Location
}
