param([string]$OutputDirectory = "$PSScriptRoot\..\..\dist\downloads",
      [string]$WebDirectory = "$PSScriptRoot\..\..\public\prompter")
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
New-Item -Path $OutputDirectory -ItemType Directory -Force | Out-Null
$target = Join-Path $OutputDirectory 'MadarPrompter.exe'
& $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /optimize+ "/win32icon:$PSScriptRoot\..\graphics-control\MadarGraphics.ico" "/out:$target" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/resource:$WebDirectory\index.html,index.html" "/resource:$WebDirectory\app.css,app.css" "/resource:$WebDirectory\app.js,app.js" "$PSScriptRoot\*.cs"
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Prompter' }
Get-FileHash -LiteralPath $target
