param(
  [Parameter(Mandatory=$true)][string]$Studio,
  [Parameter(Mandatory=$true)][string]$RuntimeZip,
  [Parameter(Mandatory=$true)][string]$OutputDirectory,
  [switch]$SkipZip
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$hash = '995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $RuntimeZip).Hash -ne $hash) { throw 'Expected Electron v45.8.2 win32-x64.zip' }
$runtime = Join-Path $OutputDirectory 'OGraf'
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Use a new output folder' }
& (Join-Path $repo 'tools/graphics-control/build.ps1') -OutputDirectory $OutputDirectory
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::ExtractToDirectory((Resolve-Path -LiteralPath $RuntimeZip).Path, $runtime)
Rename-Item -LiteralPath (Join-Path $runtime 'electron.exe') -NewName 'MadarStudio.exe'
Rename-Item -LiteralPath (Join-Path $runtime 'resources/default_app.asar') -NewName 'sample.disabled'
& node (Join-Path $PSScriptRoot 'assemble.mjs') $runtime $Studio
if ($LASTEXITCODE) { throw 'Cannot assemble the Studio runtime' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination $OutputDirectory
Copy-Item -LiteralPath (Join-Path $repo 'tools/graphics-control/README.md') -Destination (Join-Path $OutputDirectory 'CONTROL.md')
Copy-Item -LiteralPath (Join-Path $repo 'tools/graphics-control/README-Library.md') -Destination $OutputDirectory
foreach ($name in @('sample','studio','optional')) {
  Copy-Item -LiteralPath (Join-Path $repo "tools/graphics-control/tests/$name.madar.json") -Destination $OutputDirectory
}
if (!$SkipZip) {
  $file = Join-Path (Split-Path -Parent $OutputDirectory) 'MadarGraphics-OGraf-Windows-x64.zip'
  [System.IO.Compression.ZipFile]::CreateFromDirectory($OutputDirectory, $file, [System.IO.Compression.CompressionLevel]::Optimal, $false)
  $sum = (Get-FileHash -Algorithm SHA256 -LiteralPath $file).Hash.ToLowerInvariant()
  Set-Content -LiteralPath "$file.sha256" -Encoding Ascii -Value "$sum  MadarGraphics-OGraf-Windows-x64.zip"
}
