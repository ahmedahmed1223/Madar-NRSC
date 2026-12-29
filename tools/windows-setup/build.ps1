param(
    [string] $OutputDirectory = (Join-Path $PSScriptRoot '..\..\artifacts\playout\setup'),
    [switch] $Test,
    [switch] $CheckLocalFFmpeg
)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
$out = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
$target = Join-Path $out 'MadarSetup.exe'
$options = @('/nologo', '/langversion:5', '/codepage:65001', '/platform:anycpu', '/optimize+', '/warnaserror+',
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll')
$code = @((Join-Path $PSScriptRoot 'Requirements.cs'), (Join-Path $PSScriptRoot 'SetupWindow.cs'))
$icon = Join-Path $PSScriptRoot '..\playout\playout.ico'
if (Test-Path -LiteralPath $icon) { $options += "/win32icon:$icon" }
& $compiler @options /target:winexe "/out:$target" "/win32manifest:$PSScriptRoot\MadarSetup.manifest" @code
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Setup' }
if ($Test) {
    $checks = Join-Path $out 'checks'
    [void](New-Item -ItemType Directory -Force -Path $checks)
    $testExe = Join-Path $checks 'SetupChecks.exe'
    & $compiler @options /target:exe /main:MadarSetup.Checks "/out:$testExe" @code "$PSScriptRoot\tests\Checks.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Cannot build the setup checks' }
    $testParams = @{}
    if ($CheckLocalFFmpeg) { $testParams.ArgumentList = '--check-local-ffmpeg' }
    $process = Start-Process -FilePath $testExe -WorkingDirectory $checks -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput "$checks\result.log" -RedirectStandardError "$checks\error.log" @testParams
    if ($process.ExitCode -ne 0) {
        Get-Content -LiteralPath "$checks\error.log"
        throw 'Setup checks failed'
    }
    Get-Content -LiteralPath "$checks\result.log"
}
$sha = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$target.sha256" -Encoding Ascii -Value "$sha  MadarSetup.exe"
Write-Output "$sha  $target"
