#requires -Version 7.2
# Run on the release owner's Windows machine after the public Windows workflow.
# No private material is sent to GitHub. Re-running never replaces a release asset.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
    [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$Commit,
    [Parameter(Mandatory)][string]$AssetDirectory,
    [Parameter(Mandatory)][string]$Notes,
    [switch]$Publish
)
$ErrorActionPreference = 'Stop'
$repo = 'BooksBoss17/Keye'
$tag = "v$Version"
function Get-KeyeGitHub([string]$Path) {
    $data = gh api "repos/$repo/$Path"
    if ($LASTEXITCODE -ne 0) {throw "GitHub request failed for $Path"}
    return ($data | ConvertFrom-Json -Depth 70)
}
if (!$IsWindows) { throw 'Use the Windows signing account.' }
if ($Notes.Length -gt 1500 -or [string]::IsNullOrWhiteSpace($Notes)) {throw 'Supply a short release summary.'}
$folder = (Resolve-Path -LiteralPath $AssetDirectory).Path
$asset = Join-Path $folder 'Keye-Setup-x64.exe'
$hash = (Get-FileHash -LiteralPath $asset -Algorithm SHA256).Hash.ToLowerInvariant()
$size = (Get-Item -LiteralPath $asset).Length
$entry = Get-KeyeGitHub 'releases/latest'
if ($entry.tag_name -cne $tag -or $entry.draft -or $entry.prerelease) {throw 'Not the current stable version.'}
$meta = @($entry.assets | Where-Object name -CEQ 'Keye-Setup-x64.exe')
if ($meta.Count -ne 1 -or $meta[0].digest -cne "sha256:$hash" -or $meta[0].size -ne $size -or $size -lt 1048576 -or $size -gt 536870912) {throw 'Release hash or length mismatch.'}
if ((Get-Content -LiteralPath (Join-Path $folder 'SHA256SUMS.txt') -Encoding utf8 -Raw).Trim() -cne "$hash  Keye-Setup-x64.exe") {throw 'Invalid public checksum file.'}
if ((Get-KeyeGitHub "commits/$tag").sha -cne $Commit -or (Get-KeyeGitHub 'commits/main').sha -cne $Commit) {throw 'Ref mismatch.'}
$runs = (Get-KeyeGitHub "actions/workflows/windows.yml/runs?head_sha=$Commit&per_page=30").workflow_runs
foreach ($trigger in 'push','workflow_dispatch') {
    $matchesRun = @($runs | Where-Object { $_.event -eq $trigger -and $_.head_sha -ceq $Commit -and $_.conclusion -eq 'success' })
    if (!$matchesRun.Count) {throw "Successful $trigger build missing."}
    if ($trigger -eq 'workflow_dispatch') {
        $jobs = (Get-KeyeGitHub ("actions/runs/"+$matchesRun[0].id+"/jobs")).jobs
        if (!($jobs | Where-Object { $_.name -eq 'publish' -and $_.conclusion -eq 'success' })) {throw 'Successful publish job required.'}
    }
}
$utf8 = [Text.UTF8Encoding]::new($false)
$payload = [ordered]@{product='Keye.Windows.x64';version=$Version;bytes=$size;sha256=$hash;notes=$Notes}
$data = $utf8.GetBytes(($payload | ConvertTo-Json -Compress))
Add-Type -AssemblyName System.Security
$protected = [IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'KeyeRelease/stable-rsa-v1.dpapi'))
$rsa = [Security.Cryptography.RSA]::Create()
try {
    $privateBytes = [Security.Cryptography.ProtectedData]::Unprotect($protected,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
    $consumed = 0
    $rsa.ImportRSAPrivateKey($privateBytes,[ref]$consumed)
    $pub = [Convert]::ToBase64String($rsa.ExportParameters($false).Modulus)
    $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../UpdateProtocol.cs') -Encoding utf8 -Raw
    if (!$source.Contains('Modulus = "'+$pub+'"') -or $rsa.KeySize -ne 3072) {throw 'Unexpected signing identity.'}
    $signature = $rsa.SignData($data,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
} finally {
    if ($privateBytes) {[Array]::Clear($privateBytes,0,$privateBytes.Length)}
    $rsa.Dispose()
}
$document = [ordered]@{payload=[Convert]::ToBase64String($data);signature=[Convert]::ToBase64String($signature)}
$out = Join-Path $folder 'Keye-Update.json'
[IO.File]::WriteAllText($out,($document | ConvertTo-Json -Compress),$utf8)
$expected = 'sha256:'+(Get-FileHash -Algorithm SHA256 -LiteralPath $out).Hash.ToLowerInvariant()
if ($Publish) {
    $current = Get-KeyeGitHub 'releases/latest'
    if ($current.id -ne $entry.id) {throw 'Release changed during signing.'}
    $found = @($current.assets | Where-Object name -CEQ 'Keye-Update.json')
    if ($found.Count -eq 0) {
        gh release upload $tag $out -R $repo
        if ($LASTEXITCODE -ne 0) {throw 'Upload failed. Recheck assets before retrying.'}
    }
    $check = Get-KeyeGitHub 'releases/latest'
    $published = @($check.assets | Where-Object name -CEQ 'Keye-Update.json')
    if ($check.id -ne $entry.id -or $published.Count -ne 1 -or $published[0].digest -cne $expected) {throw 'Feed verification failed. No attachments were replaced.'}
}
Write-Output "$tag $expected"
