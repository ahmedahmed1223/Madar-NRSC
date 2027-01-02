param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\..\artifacts\studio-manager'),
    [switch]$Test,
    [switch]$CatalogTestsOnly,
    [string]$CandidatePackagesRoot,
    [string]$ApprovedCatalog,
    [string]$ApprovedCatalogSha256,
    [string]$ValidatedServer,
    [string]$PackagesRoot = (Join-Path $PSScriptRoot '..\..\artifacts\studio1070\packages')
)
$ErrorActionPreference = 'Stop'
if ($CandidatePackagesRoot -and (!$Test -or $CatalogTestsOnly -or !$ApprovedCatalog)) {
    throw 'The offline upgrade rehearsal requires -Test and a pinned catalog'
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$target = Join-Path $out 'MadarStudioSetup-Windows-x64.exe'
$options = @('/nologo','/langversion:5','/codepage:65001','/platform:x64','/optimize+','/warnaserror+',
    '/r:System.Web.Extensions.dll','/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.IO.Compression.dll',
    "/win32manifest:$PSScriptRoot\Setup.manifest", "/win32icon:$PSScriptRoot\..\playout\playout.ico")
if ($ApprovedCatalog -or $ApprovedCatalogSha256 -or $ValidatedServer) {
    if (!$ApprovedCatalog -or $ApprovedCatalogSha256 -cnotmatch '^[0-9a-f]{64}$' -or $ValidatedServer -notmatch '^\d+\.\d+\.\d+$') {
        throw 'Catalog builds require a reviewed manifest, independent lowercase SHA-256 and validated server version'
    }
    $file = (Get-Item -LiteralPath $ApprovedCatalog).FullName
    if ((Get-Item -LiteralPath $file).Length -gt 65536 -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $ApprovedCatalogSha256) {
        throw 'Approved Studio catalog hash or size mismatch'
    }
    $pin = Join-Path $out 'approved-pin.txt'
    Set-Content -LiteralPath $pin -Value @($ApprovedCatalogSha256, $ValidatedServer) -Encoding Ascii
    $options += @("/resource:$file,approved-catalog", "/resource:$pin,approved-pin")
}
if ($Test -or $CatalogTestsOnly -or $ApprovedCatalog) {
    $checks = [IO.Directory]::CreateDirectory((Join-Path $out 'checks')).FullName
    $testExe = Join-Path $checks 'Checks.exe'
    & $compiler @options /target:exe /main:MadarStudioSetup.Checks "/out:$testExe" "$PSScriptRoot\*.cs" "$PSScriptRoot\tests\Checks.cs" "$PSScriptRoot\tests\CatalogChecks.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot compile installer checks' }
    if ($ApprovedCatalog) {
        & $testExe --verify-embedded
        if ($LASTEXITCODE -ne 0) { throw 'Invalid embedded catalog' }
    }
    if ($CatalogTestsOnly) {
        & $testExe --catalog-only
        if ($LASTEXITCODE -ne 0) { throw 'Catalog checks failed' }
        return
    }
}
if ($Test) {
    $zips = @("$PackagesRoot\MadarPlayout-Windows-x64.zip",
        "$PackagesRoot\MadarGraphics-OGraf-Windows-x64.zip",
        "$PackagesRoot\MadarPrompter-Portable.zip")
    & $testExe @zips
    if ($LASTEXITCODE -ne 0) { throw 'Installer checks failed' }
    if ($CandidatePackagesRoot) {
        & $testExe --upgrade $PackagesRoot $CandidatePackagesRoot
        if ($LASTEXITCODE -ne 0) { throw 'Isolated Studio upgrade rehearsal failed' }
    }
    # This evidence describes the three pinned portable archives only.
    # Do not infer a new download URL from the web application version.
    $manifest = Join-Path $out 'studio-packages.json'
    $manifestHash = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$manifest.sha256" -Encoding Ascii -Value "$manifestHash  studio-packages.json"
}
& $compiler @options /target:winexe "/out:$target" "$PSScriptRoot\*.cs"
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Studio Setup' }
$identity = ([xml](Get-Content -LiteralPath "$PSScriptRoot\Setup.manifest" -Raw)).assembly.assemblyIdentity.version
if ((Get-Item -LiteralPath $target).VersionInfo.FileVersion -ne $identity) { throw 'Manager version mismatch' }
$sha = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$target.sha256" -Encoding Ascii -Value "$sha  MadarStudioSetup-Windows-x64.exe"
Write-Output "$sha  $target"
