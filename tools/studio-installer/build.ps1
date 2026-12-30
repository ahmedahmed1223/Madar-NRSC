param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\..\artifacts\studio1061\installer'),
    [switch]$Test,
    [string]$PackagesRoot = (Join-Path $PSScriptRoot '..\..\artifacts\studio1061\packages')
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$target = Join-Path $out 'MadarStudioSetup-Windows-x64.exe'
$options = @('/nologo','/langversion:5','/codepage:65001','/platform:x64','/optimize+','/warnaserror+',
    '/r:System.Windows.Forms.dll','/r:System.Drawing.dll','/r:System.IO.Compression.dll',
    "/win32manifest:$PSScriptRoot\Setup.manifest", "/win32icon:$PSScriptRoot\..\playout\playout.ico")
& $compiler @options /target:winexe "/out:$target" "$PSScriptRoot\*.cs"
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Studio Setup' }
if ($Test) {
    $checks = [IO.Directory]::CreateDirectory((Join-Path $out 'checks')).FullName
    $testExe = Join-Path $checks 'Checks.exe'
    & $compiler @options /target:exe /main:MadarStudioSetup.Checks "/out:$testExe" "$PSScriptRoot\*.cs" "$PSScriptRoot\tests\Checks.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot compile installer checks' }
    $zips = @("$PackagesRoot\MadarPlayout-Windows-x64.zip",
        "$PackagesRoot\MadarGraphics-OGraf-Windows-x64.zip",
        "$PackagesRoot\MadarPrompter-Portable.zip")
    & $testExe @zips
    if ($LASTEXITCODE -ne 0) { throw 'Installer checks failed' }
}
$sha = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$target.sha256" -Encoding Ascii -Value "$sha  MadarStudioSetup-Windows-x64.exe"
Write-Output "$sha  $target"
