param(
    [Parameter(Mandatory)][string]$BuildRoot,
    [Parameter(Mandatory)][string]$Compiler,
    [string]$CacheDirectory = (Join-Path $env:LOCALAPPDATA 'ClasspageBuildCache')
)
$ErrorActionPreference = 'Stop'
$stage = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($BuildRoot)).FullName
$payload = Join-Path $stage 'payload'
if (!(Test-Path -LiteralPath $payload)) {
    & (Join-Path $PSScriptRoot '../build.ps1') -OutputDirectory $payload -CacheDirectory $CacheDirectory
}
foreach ($item in @(
    @('net48.exe','https://go.microsoft.com/fwlink/?linkid=2085155'),
    @('webview.exe','https://go.microsoft.com/fwlink/p/?LinkId=2124703')
)) {
    $installer = Join-Path $stage $item[0]
    if (!(Test-Path -LiteralPath $installer)) {
        Invoke-WebRequest -UseBasicParsing $item[1] -OutFile $installer
    }
    $signature = Get-AuthenticodeSignature -LiteralPath $installer
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
        throw "Invalid Microsoft signature: $installer"
    }
}
$support = [IO.Directory]::CreateDirectory((Join-Path $payload 'setup')).FullName
# The portable subsetter must ship with the application and work without a network.
& (Join-Path $payload 'runtime/python.exe') -B -X utf8 -c "import uharfbuzz as hb; from ppt_fonts import CATALOG, FONT_FILES, ROOT, _web_data, SANS; assert hb.__version__ == '0.57.0' and set(CATALOG)==FONT_FILES; assert _web_data(SANS,ROOT/'NotoSansSC.ttf',{0x9875})[0][:4] == b'wOFF'"
if ($LASTEXITCODE -ne 0) {throw 'Bundled font runtime validation failed'}
# Check the actual staged guide with the private interpreter before packaging.
& (Join-Path $payload 'runtime/python.exe') -B -X utf8 -c "from example import guide_package; from deck import validate; from portable import decode_assets; p=guide_package(); validate(p['deck']); list(decode_assets(p['assets']))"
if ($LASTEXITCODE -ne 0) {throw 'Bundled Keye guide validation failed'}
& (Join-Path $payload 'runtime/python.exe') -B -X utf8 -c "import component_resources as r; assert set(r.PREVIEWS)==set(r.SPECS); [r.resource_bytes(r.resolve([key])[-1]) for key in r.FILES]; [(r.cover(key), r.preview(key)) for key in r.PREVIEWS]"
if ($LASTEXITCODE -ne 0) {throw 'Bundled Keye component library validation failed'}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'agents.py'),(Join-Path $PSScriptRoot 'service.py'),(Join-Path $PSScriptRoot 'uninstall_cache.py') -Destination $support
# PyYAML's pure-Python parser reads DSH YAML nodes without executing custom tags.
@'
from pathlib import Path
import importlib.metadata as md
import shutil, sys
out = Path(sys.argv[1])
dist = md.distribution("PyYAML")
assert dist.version == "6.0.3", "Build dependency: PyYAML==6.0.3"
for f in dist.files:
    if str(f).startswith("yaml/") and str(f).endswith(".py"):
        target = out / f
        target.parent.mkdir(exist_ok=True, parents=True)
        shutil.copyfile(dist.locate_file(f), target)
    if str(f).endswith("licenses/LICENSE"):
        shutil.copyfile(dist.locate_file(f), out / "PyYAML-LICENSE.txt")
'@ | python -B -X utf8 - $support
if ($LASTEXITCODE -ne 0) {throw 'YAML parser staging failed'}
$project = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
foreach ($name in 'LICENSE','NOTICE','THIRD_PARTY_NOTICES.md') {
    $shipped = Join-Path $payload $name
    if (!(Test-Path -LiteralPath $shipped -PathType Leaf)) { throw "Missing distribution notice: $name" }
    if ((Get-FileHash -LiteralPath $shipped).Hash -ne (Get-FileHash -LiteralPath (Join-Path $project $name)).Hash) {
        throw "Distribution notice does not match source: $name"
    }
}
# The wizard can be opened over an existing install and then pointed at a new folder.
# Size the whole payload, independent of the per-file upgrade checks.
# The small detached runner survives replacement of the editor.
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll /reference:System.Windows.Forms.dll ("/out:" + (Join-Path $support 'KeyeUpdate.exe')) (Join-Path $PSScriptRoot '../UpdateProtocol.cs') (Join-Path $PSScriptRoot '../UpdateDownload.cs') (Join-Path $PSScriptRoot 'UpdateRunner.cs')
if ($LASTEXITCODE) {throw 'Update runner compilation failed'}
$payloadFiles = Get-ChildItem -LiteralPath $payload -Recurse -File
$inventory = Join-Path $support 'installed.sha256'
$managed = foreach ($file in $payloadFiles) {
    (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash + '  ' + $file.FullName.Substring($payload.Length + 1)
}
[IO.File]::WriteAllLines($inventory, [string[]]$managed, [Text.UTF8Encoding]::new($false))
$payloadFiles += Get-Item -LiteralPath $inventory
$payloadMB = [Math]::Ceiling(($payloadFiles | Measure-Object -Property Length -Sum).Sum / 1MB)
# The maintenance tool runs from Setup's temporary directory. Bind it to this
# exact inventory without including the tool in its own signed-off payload.
$stamp = Join-Path $stage 'PackageStamp.cs'
$guard = Join-Path $stage 'KeyeGuard.exe'
$inventoryDigest = (Get-FileHash -LiteralPath $inventory -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($stamp, 'internal static class PackageStamp { internal const string Inventory = "' + $inventoryDigest + '"; }')
& $csc /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll ("/out:" + $guard) (Join-Path $PSScriptRoot 'UpgradeGuard.cs') $stamp
if ($LASTEXITCODE) {throw 'Upgrade guard compilation failed'}
$guardHash = (Get-FileHash -LiteralPath $guard -Algorithm SHA256).Hash
$guardEntries = @(('#define GuardDigest "' + $guardHash + '"'), ('Source: "' + $guard + '"; Flags: dontcopy'))
$entries = foreach ($file in $payloadFiles) {
    $relative = $file.FullName.Substring($payload.Length + 1)
    if ($relative -match '["'']') {throw "Unsupported payload file name: $relative"}
    $directory = Split-Path $relative -Parent
    $dest = if ($directory) { '{app}\' + $directory } else { '{app}' }
    $digest = (Get-FileHash -LiteralPath $file.FullName).Hash
    'Source: "' + $file.FullName + '"; DestDir: "' + $dest + '"; Flags: ignoreversion onlyifdoesntexist; Check: NeedsFile(''' + $relative + ''',''' + $digest + ''')'
}
[IO.File]::WriteAllLines((Join-Path $stage 'files.iss'), [string[]]($guardEntries + $entries), [Text.UTF8Encoding]::new($true))
& $Compiler /Qp "/DBuildRoot=$stage" "/DFullInstallMB=$payloadMB" (Join-Path $PSScriptRoot 'studio.iss')
if ($LASTEXITCODE -ne 0) {throw 'Inno Setup compilation failed'}
