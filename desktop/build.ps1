param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$CacheDirectory = (Join-Path $env:LOCALAPPDATA 'ClasspageBuildCache')
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {throw 'Windows x64 with the .NET Framework compiler is required.'}
$out = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $out) {throw "Choose a new output directory: $out"}
$cache = [IO.Path]::GetFullPath($CacheDirectory)
[IO.Directory]::CreateDirectory($cache) | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-PinnedArchive($name, $url, $hash) {
    $file = Join-Path $cache $name
    if (-not (Test-Path -LiteralPath $file)) {
        $part = $file + '.' + [Guid]::NewGuid().ToString('N')
        try {
            Invoke-WebRequest -UseBasicParsing $url -OutFile $part
            if ((Get-FileHash -LiteralPath $part).Hash -ne $hash) {throw "Unexpected SHA256: $name"}
            [IO.File]::Move($part, $file)
        } finally {if ([IO.File]::Exists($part)) {[IO.File]::Delete($part)}}
    }
    if ((Get-FileHash -LiteralPath $file).Hash -ne $hash) {throw "Unexpected SHA256: $file"}
    return $file
}
$python = Get-PinnedArchive 'python.zip' 'https://www.python.org/ftp/python/3.13.11/python-3.13.11-embed-amd64.zip' '1EC066FB61BA5E8C73E29E048CD07C26850F74585E3A116005135B31B8004890'
$sdk = Get-PinnedArchive 'webview.zip' 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.3537.50/microsoft.web.webview2.1.0.3537.50.nupkg' '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA'
$parent = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($out))
$stage = [IO.Directory]::CreateDirectory((Join-Path $parent.FullName ('.classpage-build-' + [guid]::NewGuid().ToString('N')))).FullName
$pyDir = Join-Path $stage 'runtime'
[IO.Compression.ZipFile]::ExtractToDirectory($python,$pyDir)
[IO.File]::AppendAllText((Join-Path $pyDir 'python313._pth'), [Environment]::NewLine + '../app' + [Environment]::NewLine)
$archive = [IO.Compression.ZipFile]::OpenRead($sdk)
try {
    foreach ($pair in @(
        @('lib/net462/Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.Core.dll'),
        @('lib/net462/Microsoft.Web.WebView2.WinForms.dll','Microsoft.Web.WebView2.WinForms.dll'),
        @('runtimes/win-x64/native/WebView2Loader.dll','WebView2Loader.dll'),
        @('LICENSE.txt','WebView2-LICENSE.txt'), @('NOTICE.txt','WebView2-NOTICE.txt'))) {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry($pair[0]),(Join-Path $stage $pair[1]))
    }
} finally { $archive.Dispose() }
$src = Split-Path $PSScriptRoot
$app = [IO.Directory]::CreateDirectory((Join-Path $stage 'app')).FullName
& python -B -X utf8 (Join-Path $PSScriptRoot 'setup/math_runtime.py') $app $cache cp313
if ($LASTEXITCODE) { throw 'Cannot stage the pinned legacy equation reader' }
Get-ChildItem -LiteralPath $src -File | Where-Object { $_.Extension -in '.py','.ps1','.cs' } | Copy-Item -Destination $app
foreach ($name in 'ui','templates','resources','resource_manifest.json') {Copy-Item -LiteralPath (Join-Path $src $name) -Destination $app -Recurse}
Copy-Item -LiteralPath (Join-Path $src 'codex_wake.cjs') -Destination $app
Copy-Item -LiteralPath (Join-Path $src 'dsh_wake.cjs') -Destination $app
& python -B -X utf8 (Join-Path $PSScriptRoot 'setup/native_runtime.py') $stage $cache
if ($LASTEXITCODE) {throw 'Native agent dependency verification failed'}
# The installed manuals are siblings. Keep the source tree's relative links
# in development only and ship all of the referenced offline help files.
$utf8 = [Text.UTF8Encoding]::new($false)
$deskGuide = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'README.md'), $utf8)
$userGuide = [IO.File]::ReadAllText((Join-Path $src 'README.md'), $utf8)
$userGuide = [regex]::Replace($userGuide, '(?s)<!-- studio-dev:start -->.*?<!-- studio-dev:end -->', '')
[IO.File]::WriteAllText((Join-Path $stage 'README.md'), $deskGuide.Replace('](../README.md)', '](GUIDE.md)'), $utf8)
[IO.File]::WriteAllText((Join-Path $stage 'GUIDE.md'), $userGuide.Replace('](desktop/README.md)', '](README.md)').Replace('](templates/', '](app/templates/'), $utf8)
Copy-Item -LiteralPath (Join-Path $src 'FORMAT.md') -Destination $stage
foreach ($name in 'LICENSE','NOTICE','THIRD_PARTY_NOTICES.md') {
    $notice = Join-Path $src $name
    if (!(Test-Path -LiteralPath $notice -PathType Leaf)) { throw "Missing distribution notice: $name" }
    Copy-Item -LiteralPath $notice -Destination $stage
}
$refs = @('/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll','/reference:System.Web.Extensions.dll',
    ('/reference:' + (Join-Path $stage 'Microsoft.Web.WebView2.Core.dll')),('/reference:' + (Join-Path $stage 'Microsoft.Web.WebView2.WinForms.dll')))
$mediaRefs = @('Windows.Foundation','Windows.Storage','Windows.Media') | ForEach-Object {
    '/reference:' + (Join-Path $env:WINDIR "System32/WinMetadata/$_.winmd")
}
& $compiler /nologo /platform:x64 /target:exe /optimize+ /codepage:65001 ("/out:"+(Join-Path $app 'StudioVideo.exe')) '/reference:System.Runtime.dll' '/reference:System.Runtime.InteropServices.WindowsRuntime.dll' '/reference:System.Threading.Tasks.dll' '/reference:System.Runtime.InteropServices.dll' @mediaRefs (Join-Path $src 'StudioVideo.cs')
if ($LASTEXITCODE) {throw 'Compilation failed: native video reader'}
$deliverySource = Join-Path $PSScriptRoot 'WorkBuddyDelivery.cs'
$interop = Join-Path $stage 'KeyeAutomation.dll'
$importer = Join-Path $stage 'ImportUIAutomation.exe'
& $compiler /nologo ("/out:" + $importer) (Join-Path $PSScriptRoot 'setup/ImportUIAutomation.cs')
if ($LASTEXITCODE) { throw 'Cannot build UI Automation type importer' }
& $importer $interop
if ($LASTEXITCODE) { throw 'Cannot import Windows UI Automation types' }
& $compiler /nologo /target:exe /platform:x64 /optimize+ /codepage:65001 ("/out:" + (Join-Path $app 'WorkBuddyDelivery.exe')) ("/link:" + $interop) $deliverySource
if ($LASTEXITCODE) {throw 'Compilation failed: WorkBuddy delivery'}
$sources = Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | Where-Object FullName -ne $deliverySource | ForEach-Object FullName
$opts = @('/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output','/codepage:65001',
    ('/win32manifest:' + (Join-Path $PSScriptRoot 'app.manifest')),('/win32icon:' + (Join-Path $PSScriptRoot 'studio.ico')),
    ('/resource:' + (Join-Path $PSScriptRoot 'show-guard.js') + ',Keye.ShowGuard'),
    ('/out:' + (Join-Path $stage 'Keye.exe')))
& $compiler @opts @refs ("/link:" + $interop) @sources
if ($LASTEXITCODE) {throw 'Compilation failed: ClasspageStudio'}
Remove-Item -LiteralPath $importer,$interop
[IO.Directory]::Move($stage,$out)
Write-Output $out
