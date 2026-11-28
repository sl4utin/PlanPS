#Requires -Version 5.1
param([string]$PythonWindowed)
$ErrorActionPreference = 'Stop'
$directory = Join-Path $PSScriptRoot 'dist/PlanPS'
$launcher = Join-Path $directory 'Launcher.pyw'
$icon = Join-Path $directory 'PlanPS.ico'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf) -or -not (Test-Path -LiteralPath $icon -PathType Leaf)) {
    throw 'Сначала соберите редактор командой .\build.ps1.'
}
if (-not $PythonWindowed) {
    $registered = Get-ChildItem -Path 'HKCU:\Software\Python\PythonCore', 'HKLM:\Software\Python\PythonCore' -ErrorAction SilentlyContinue
    $PythonWindowed = $registered | ForEach-Object {
        $entry = Get-Item -LiteralPath (Join-Path $_.PSPath 'InstallPath') -ErrorAction SilentlyContinue
        if ($entry) { $entry.GetValue('WindowedExecutablePath') }
    } | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
}
if (-not $PythonWindowed) {
    $installDir = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Python'
    $PythonWindowed = Get-ChildItem -LiteralPath $installDir -Directory -Filter 'pythoncore-*' -ErrorAction SilentlyContinue |
        ForEach-Object { Join-Path $_.FullName 'pythonw.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
if (-not $PythonWindowed -or -not (Test-Path -LiteralPath $PythonWindowed -PathType Leaf)) {
    throw 'Укажите путь к установленному pythonw.exe с Tk через параметр -PythonWindowed.'
}
$runtime = (Resolve-Path -LiteralPath $PythonWindowed).Path
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
if (-not (Test-Path -LiteralPath $desktop -PathType Container)) { throw 'Папка рабочего стола не найдена.' }

$location = Join-Path $desktop 'План PS.lnk'
$arguments = "`"$launcher`""
$shell = New-Object -ComObject WScript.Shell
$link = $shell.CreateShortcut($location)
if (Test-Path -LiteralPath $location) {
    $previousLauncher = Join-Path $directory 'Launch.ps1'
    $previousRuntime = Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $previousArguments = "-NoProfile -STA -WindowStyle Hidden -File `"$previousLauncher`""
    $isPreviousLink = $link.TargetPath -eq $previousRuntime -and $link.Arguments -eq $previousArguments
    if ($link.Arguments -ne $arguments -and -not $isPreviousLink) {
        throw "На рабочем столе уже существует ярлык с другим назначением: $location"
    }
}
$link.TargetPath = $runtime
$link.Arguments = $arguments
$link.WorkingDirectory = $directory
$link.IconLocation = "$icon,0"
$link.Description = 'План PS — выбор режима запуска'
$link.Save()
Write-Output $location
