param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
if (!$OutputDirectory) { $OutputDirectory = Join-Path $repo 'artifacts/studio-clock-tests' }
$dir = (New-Item -ItemType Directory -Force -Path $OutputDirectory).FullName
$compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$previous = $env:MADAR_STUDIO_TEST_BIN
Push-Location -LiteralPath $repo
try {
    & $compiler /nologo /optimize+ /platform:x64 /target:exe /r:System.Web.Extensions.dll "/out:$dir/MadarStudioSync.exe" "$PSScriptRoot\StudioLink.cs" "$PSScriptRoot\StudioPublisher.cs"
    if ($LASTEXITCODE) { throw 'Cannot build clock' }
    & $compiler /nologo /optimize+ /platform:x64 /target:exe /r:System.Web.Extensions.dll "/out:$dir/Observer.exe" "$PSScriptRoot\StudioLink.cs" "$PSScriptRoot\StudioObserver.test.cs"
    if ($LASTEXITCODE) { throw 'Cannot build observer' }
    $env:MADAR_STUDIO_TEST_BIN=$dir
    node --test tools/playout/studioSync.test.mjs
    if ($LASTEXITCODE) { throw 'Studio clock verification failed' }
} finally { $env:MADAR_STUDIO_TEST_BIN=$previous; Pop-Location }
