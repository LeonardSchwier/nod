param([Parameter(Mandatory = $true)][string]$Command, [string]$Arg = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Win {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
}
'@

function Press-Keys([byte[]]$keys) {
  foreach ($k in $keys) { [Win]::keybd_event($k, 0, 0, [UIntPtr]::Zero) }
  Start-Sleep -Milliseconds 80
  [array]::Reverse($keys)
  foreach ($k in $keys) { [Win]::keybd_event($k, 0, 2, [UIntPtr]::Zero) }
}

function Find-Named([string]$pattern) {
  $root = [System.Windows.Automation.AutomationElement]::RootElement
  $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($e in $all) { try { if ($e.Current.Name -match $pattern -and $e.Current.BoundingRectangle.Width -gt 0) { return $e } } catch {} }
  return $null
}

function Save-Screen([string]$path) {
  $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
  $bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
  $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
}

function Nod-Windows {
  Get-Process nod -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }
}

switch ($Command) {
  'screenshot' {
    $bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bitmap = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CopyFromScreen($bounds.Left, $bounds.Top, 0, 0, $bitmap.Size)
    $bitmap.Save($Arg, [System.Drawing.Imaging.ImageFormat]::Png)
    $graphics.Dispose(); $bitmap.Dispose()
    "{""width"":$($bounds.Width),""height"":$($bounds.Height)}"
  }
  'close-wsl-welcome' {
    $closed = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Windows Subsystem for Linux*' -or $_.ProcessName -like 'wslsettings*' })
    $closed | Stop-Process -Force -ErrorAction SilentlyContinue
    "closed $($closed.Count)"
  }
  'dnd' {
    Press-Keys @(0x5B, 0x4E)
    Start-Sleep -Milliseconds 1800
    $toggle = Find-Named '^Do not disturb'
    $before = 'missing'; $after = 'missing'
    if ($toggle) {
      try {
        $pattern = $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern)
        $before = "$($pattern.Current.ToggleState)"
        if ($Arg -eq 'off' -and $pattern.Current.ToggleState -eq 'On') { $pattern.Toggle(); Start-Sleep -Milliseconds 600 }
        $after = "$($pattern.Current.ToggleState)"
      } catch { $before = "no toggle pattern: $($toggle.Current.ControlType.ProgrammaticName) $($_.Exception.Message)" }
    }
    if ($Arg -like '*.png') { Save-Screen $Arg }
    Press-Keys @(0x1B)
    Start-Sleep -Milliseconds 500
    "dnd before=$before after=$after name='$($toggle.Current.Name)'"
  }
  'control-toast' {
    [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
    [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
    $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
    $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Control</text><text>Runner control toast from PowerShell</text></binding></visual></toast>')
    $toast = New-Object Windows.UI.Notifications.ToastNotification $xml
    [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show($toast)
    'shown'
  }
  'shortcut-info' {
    $shell = New-Object -ComObject Shell.Application
    $folder = $shell.NameSpace((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Nod'))
    $item = if ($folder) { $folder.ParseName('Nod.lnk') }
    $aumid = if ($item) { $item.ExtendedProperty('System.AppUserModel.ID') }
    $start = Get-StartApps | Where-Object { $_.Name -like '*Nod*' } | ForEach-Object { "$($_.Name) => $($_.AppID)" }
    $focus = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings' -ErrorAction SilentlyContinue | Select-Object -Property NOC_GLOBAL_SETTING_TOASTS_ENABLED)
    $pushToasts = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\PushNotifications' -ErrorAction SilentlyContinue).ToastEnabled
    [pscustomobject]@{ shortcutAumid = "$aumid"; startApps = @($start); toastEnabled = "$pushToasts"; globalToasts = "$($focus.NOC_GLOBAL_SETTING_TOASTS_ENABLED)" } | ConvertTo-Json -Compress
  }
  'minimize' {
    $done = @()
    foreach ($p in Nod-Windows) { [Win]::ShowWindow($p.MainWindowHandle, 6) | Out-Null; $done += $p.Id }
    "minimized $($done -join ',')"
  }
  'restore' {
    $done = @()
    foreach ($p in Nod-Windows) { [Win]::ShowWindow($p.MainWindowHandle, 9) | Out-Null; $done += $p.Id }
    "restored $($done -join ',')"
  }
  'window-state' {
    $foreground = [Win]::GetForegroundWindow()
    $fgPid = 0; [Win]::GetWindowThreadProcessId($foreground, [ref]$fgPid) | Out-Null
    $fgName = (Get-Process -Id $fgPid -ErrorAction SilentlyContinue).ProcessName
    $windows = @(Nod-Windows | ForEach-Object { [pscustomobject]@{ pid = $_.Id; title = $_.MainWindowTitle; minimized = [Win]::IsIconic($_.MainWindowHandle); visible = [Win]::IsWindowVisible($_.MainWindowHandle) } })
    [pscustomobject]@{ foreground = "$fgName"; windows = $windows } | ConvertTo-Json -Compress -Depth 4
  }
  'toasts' {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $found = @()
    foreach ($e in $all) {
      try {
        $name = $e.Current.Name
        $class = $e.Current.ClassName
        if (($Arg -and $name -like "*$Arg*") -or $class -match 'Toast' -or $name -match 'notification') {
          $r = $e.Current.BoundingRectangle
          $found += [pscustomobject]@{ name = $name; class = $class; x = [int]$r.X; y = [int]$r.Y; w = [int]$r.Width; h = [int]$r.Height }
        }
      } catch {}
    }
    $found | Select-Object -First 25 | ConvertTo-Json -Compress
  }
  'click-toast' {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    $opened = $false
    do {
      $all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($e in $all) {
        try {
          if ($e.Current.Name -like "*$Arg*" -and $e.Current.BoundingRectangle.Width -gt 0) {
            $r = $e.Current.BoundingRectangle
            $x = [int]($r.X + $r.Width / 2); $y = [int]($r.Y + $r.Height / 2)
            [Win]::SetCursorPos($x, $y) | Out-Null
            [Win]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
            [Win]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
            "clicked $($e.Current.ClassName) '$($e.Current.Name)' at $x,$y (center opened: $opened)"
            return
          }
        } catch {}
      }
      Start-Sleep -Milliseconds 500
      if (-not $opened -and [DateTime]::UtcNow -gt $deadline.AddSeconds(-10)) { Press-Keys @(0x5B, 0x4E); $opened = $true; Start-Sleep -Milliseconds 1500 }
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($opened) { Press-Keys @(0x1B) }
    'not found'
  }
  default { throw "Unknown command $Command" }
}
