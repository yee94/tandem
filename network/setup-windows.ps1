param(
    [ValidateSet('install','remove','serve','validate')][string]$Action='install',
    [string]$Owner
)
$ErrorActionPreference='Stop'
$tag='dev.yee94.tandem.network'
$server='127.84.0.1'
$key='SOFTWARE\Tandem\Network'

function Get-TandemNames([byte[]]$Packet) {
    if ($Packet.Length -lt 7 -or $Packet.Length -gt 130052) { throw 'Invalid request length' }
    $names=[Text.Encoding]::ASCII.GetString($Packet,4,$Packet.Length-4).Split("`n")
    if ($names.Count -gt 512) { throw 'Too many names' }
    foreach ($name in $names) {
        if ($name.Length -gt 253 -or $name -cnotmatch '\A[a-z0-9.-]+\z') { throw 'Invalid DNS name' }
        $labels=$name.Split('.')
        if ($labels.Count -lt 2 -or $labels[-1] -notmatch '[a-z]' -or $labels[-1] -in 'local','localhost','arpa','onion') { throw 'Invalid suffix' }
        foreach ($label in $labels) {
            if (!$label.Length -or $label.Length -gt 63 -or $label.StartsWith('-') -or $label.EndsWith('-')) { throw 'Invalid label' }
        }
    }
    return $names
}

function Clear-TandemPolicy {
    foreach ($rule in Get-DnsClientNrptRule) {
        if ($rule.Comment -eq $tag -and $rule.NameServers -contains $server) {
            Remove-DnsClientNrptRule -Name $rule.Name -Force
        }
    }
}

if ($Action -eq 'validate') {
    $packet=[byte[]](1,0,0,0)+[Text.Encoding]::ASCII.GetBytes("dev.tandem`nweb.team.test")
    if (@(Get-TandemNames $packet).Count -ne 2) { throw 'Missing names' }
    foreach ($bad in '.test','*.test','host','a.b local','foo.local','a..b','a.b-','a.123','a.test;cmd') {
        try { Get-TandemNames ([byte[]](1,0,0,0)+[Text.Encoding]::ASCII.GetBytes($bad)) } catch { continue }
        throw "Accepted $bad"
    }
    return
}

if ($Action -eq 'serve') {
    $state=[Microsoft.Win32.Registry]::LocalMachine.OpenSubKey($key,$true)
    $request=$state.OpenSubKey('Request')
    $state.DeleteValue('Applied',$false)
    Clear-TandemPolicy
    $current=''
    try {
        while ($true) {
            $packet=$request.GetValue('Names')
            $next=''
            if ($packet -is [byte[]] -and $packet.Length -ge 7 -and $packet.Length -le 130052) {
                try {
                    $names=@(Get-TandemNames $packet)
                    $publisher=[BitConverter]::ToUInt32($packet,0)
                    if (Get-Process -Id $publisher -ErrorAction SilentlyContinue) { $next=[Convert]::ToBase64String($packet) }
                } catch { $next='' }
            }
            if ($next -cne $current) {
                $state.DeleteValue('Applied',$false)
                Clear-TandemPolicy
                $current=''
                if ($next -and (Get-NetUDPEndpoint -LocalAddress $server -LocalPort 53 -OwningProcess $publisher -ErrorAction SilentlyContinue)) {
                    $other=@(Get-DnsClientNrptRule | ForEach-Object { $_.Namespace })
                    if (!($names | Where-Object { $_ -in $other })) {
                        Add-DnsClientNrptRule -Namespace $names -NameServers $server -Comment $tag -DisplayName 'Tandem'
                        $state.SetValue('Applied',$packet,[Microsoft.Win32.RegistryValueKind]::Binary)
                        $current=$next
                    }
                }
            }
            $state.SetValue('Heartbeat',[DateTime]::UtcNow.ToFileTimeUtc(),[Microsoft.Win32.RegistryValueKind]::QWord)
            Start-Sleep -Seconds 1
        }
    } finally {
        $state.DeleteValue('Applied',$false)
        Clear-TandemPolicy
        $request.Dispose()
        $state.Dispose()
    }
}

$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
if (!$Owner) { $Owner=$identity.User.Value }
$exe=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $sid=[Security.Principal.SecurityIdentifier]::new($Owner)
    $argsLine='-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -Action {1} -Owner {2}' -f $PSCommandPath,$Action,$sid.Value
    $p=Start-Process -FilePath $exe -Verb RunAs -ArgumentList $argsLine -Wait -PassThru
    exit $p.ExitCode
}
$dir=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'TandemNetwork'
$script=Join-Path $dir 'policy.ps1'
if (Get-ScheduledTask -TaskName $tag -TaskPath '\' -ErrorAction SilentlyContinue) {
    Stop-ScheduledTask -TaskName $tag -TaskPath '\'
    Unregister-ScheduledTask -TaskName $tag -TaskPath '\' -Confirm:$false
}
Clear-TandemPolicy
[Microsoft.Win32.Registry]::LocalMachine.DeleteSubKeyTree($key,$false)
if ($Action -eq 'remove') {
    if (Test-Path -LiteralPath $script) { Remove-Item -LiteralPath $script -Force }
    return
}
$null=New-Item -ItemType Directory -Path $dir -Force
Copy-Item -LiteralPath $PSCommandPath -Destination $script -Force
$state=[Microsoft.Win32.Registry]::LocalMachine.CreateSubKey($key)
$request=$state.CreateSubKey('Request')
$acl=$request.GetAccessControl()
$sid=[Security.Principal.SecurityIdentifier]::new($Owner)
$acl.AddAccessRule([Security.AccessControl.RegistryAccessRule]::new($sid,'SetValue','Allow'))
$request.SetAccessControl($acl)
$request.Dispose()
$state.Dispose()
$task=New-ScheduledTaskAction -Execute $exe -Argument ('-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "{0}" -Action serve' -f $script)
$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartInterval (New-TimeSpan -Minutes 1) -RestartCount 10 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $tag -User 'SYSTEM' -RunLevel Highest -Trigger (New-ScheduledTaskTrigger -AtStartup) -Action $task -Settings $settings | Out-Null
Start-ScheduledTask -TaskName $tag
for ($i=0; $i -lt 20; $i++) {
    if ([Microsoft.Win32.Registry]::GetValue("HKEY_LOCAL_MACHINE\$key",'Heartbeat',$null)) { return }
    Start-Sleep -Milliseconds 500
}
throw 'Tandem DNS policy task did not start'
