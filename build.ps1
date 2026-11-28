$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$version = '1.0.3912.50'
$cache = Join-Path $root '.build'
$sdk = Join-Path $cache "webview2-$version"
$core = Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.Core.dll'
$forms = Join-Path $sdk 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
$loader = Join-Path $sdk 'runtimes/win-x64/native/WebView2Loader.dll'

if (@($core, $forms, $loader).Where({ -not (Test-Path -LiteralPath $_ -PathType Leaf) }).Count) {
    $null = New-Item -ItemType Directory -Path $cache -Force
    $archive = Join-Path $cache "webview2-$version.zip"
    $package = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
    Invoke-WebRequest -Uri $package -OutFile $archive
    Expand-Archive -LiteralPath $archive -DestinationPath $sdk -Force
}

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$destination = Join-Path $root 'dist/PlanPS'
$assets = Join-Path $destination 'editor'
$null = New-Item -ItemType Directory -Path $assets -Force
$app = Join-Path $destination 'PlanPS.exe'
$manifest = Join-Path $root 'desktop/Plan.manifest'
$source = Join-Path $root 'desktop/Program.cs'
$appIcon = Join-Path $root 'desktop/Plan.ico'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$app" "/win32manifest:$manifest" "/win32icon:$appIcon" `
    /reference:System.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll `
    /reference:System.Web.Extensions.dll "/reference:$core" "/reference:$forms" $source
if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать PlanPS.exe.' }

Copy-Item -LiteralPath $core, $forms, $loader -Destination $destination -Force
Copy-Item -LiteralPath (Join-Path $sdk 'LICENSE.txt') -Destination (Join-Path $destination 'WebView2-LICENSE.txt') -Force
Copy-Item -LiteralPath (Join-Path $sdk 'NOTICE.txt') -Destination (Join-Path $destination 'WebView2-NOTICE.txt') -Force
Copy-Item -LiteralPath (Join-Path $root 'index.html') -Destination $assets -Force
Copy-Item -LiteralPath (Join-Path $root 'src') -Destination $assets -Recurse -Force
Copy-Item -LiteralPath (Join-Path $root 'desktop/Launcher.pyw') -Destination $destination -Force
Copy-Item -LiteralPath $appIcon -Destination (Join-Path $destination 'PlanPS.ico') -Force
Copy-Item -LiteralPath $appIcon -Destination (Join-Path $assets 'favicon.ico') -Force
Write-Output $app
