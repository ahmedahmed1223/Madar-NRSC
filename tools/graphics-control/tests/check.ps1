param([string]$Screenshot, [string]$OutputDirectory, [switch]$Browser, [switch]$OgrafOnly,
      [ValidateRange(0,28800)][int]$ClassicSoakSeconds=0)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (!$OutputDirectory) { $OutputDirectory = Join-Path $root '..\..\dist\downloads' }
& "$root\build.ps1" -OutputDirectory $OutputDirectory
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $env:TEMP ("MadarGraphicsChecks-" + [guid]::NewGuid() + ".exe")
$sample = Join-Path $PSScriptRoot 'sample.madar.json'
try {
  & $compiler /nologo /langversion:5 /codepage:65001 /target:exe /main:MadarGraphics.CheckPortable "/out:$exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:System.Security.dll "$root\*.cs" "$root\..\studio-sync\StudioLink.cs" "$root\..\studio-sync\StudioHelp.cs" "/resource:$root\..\..\public\studio-help\graphics.png,StudioHelp.png" "$PSScriptRoot\*.cs"
  if ($LASTEXITCODE -ne 0) { throw 'Cannot build checks' }
  if ($ClassicSoakSeconds -gt 0) {
    if ($OgrafOnly -or $Browser -or $Screenshot) { throw 'Run synthetic soak separately.' }
    & $exe --classic-soak $ClassicSoakSeconds
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic classic output soak failed' }
    return
  }
  if ($OgrafOnly) {
    & $exe --ograf-test
    if ($LASTEXITCODE -ne 0) { throw 'OGraf frame checks failed' }
    return
  }
  if ($Screenshot) { & $exe $sample $Screenshot } else { & $exe $sample }
  if ($LASTEXITCODE -ne 0) { throw 'Portable checks failed' }
  if ($Browser) {
    node "$PSScriptRoot\browser-check.cjs" $exe
    if ($LASTEXITCODE -ne 0) { throw 'Chromium output check failed' }
  }
  $player = (Resolve-Path (Join-Path $OutputDirectory 'MadarGraphics.exe')).Path
  foreach ($fixture in @($sample, (Join-Path $PSScriptRoot 'studio.madar.json'), (Join-Path $PSScriptRoot 'optional.madar.json'))) {
    & $player --validate $fixture | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Portable sample validation failed' }
  }
  Write-Output 'PASS portable sample, studio and optional-field rehearsal validation'
} finally {
  if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
}
