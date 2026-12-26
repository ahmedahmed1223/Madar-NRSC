param([string]$Screenshot)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
& "$root\build.ps1"
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$exe = Join-Path $env:TEMP ("MadarGraphicsChecks-" + [guid]::NewGuid() + ".exe")
$sample = Join-Path $PSScriptRoot 'sample.madar.json'
try {
  & $compiler /nologo /langversion:5 /codepage:65001 /target:exe /main:MadarGraphics.CheckPortable "/out:$exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "$root\*.cs" "$PSScriptRoot\Check.cs"
  if ($LASTEXITCODE -ne 0) { throw 'Cannot build checks' }
  if ($Screenshot) { & $exe $sample $Screenshot } else { & $exe $sample }
  if ($LASTEXITCODE -ne 0) { throw 'Portable checks failed' }
  $player = (Resolve-Path "$root\..\..\dist\downloads\MadarGraphics.exe").Path
  $result = Start-Process -WindowStyle Hidden -FilePath $player -ArgumentList @('--validate',('"' + $sample + '"')) -Wait -PassThru
  if ($result.ExitCode -ne 0) { throw 'Portable sample validation failed' }
} finally {
  if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
}
