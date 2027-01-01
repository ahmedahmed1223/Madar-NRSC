param([string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = if ($OutputDirectory) { $OutputDirectory } else { Join-Path $PSScriptRoot '..\..\dist\downloads' }
New-Item -Path $out -ItemType Directory -Force | Out-Null
$target = Join-Path $out 'MadarGraphics.exe'
& $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /optimize+ "/win32icon:$PSScriptRoot\MadarGraphics.ico" "/out:$target" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /r:System.Security.dll "$PSScriptRoot\*.cs" "$PSScriptRoot\..\studio-sync\StudioLink.cs" "$PSScriptRoot\..\studio-sync\StudioHelp.cs" "/resource:$PSScriptRoot\..\..\public\studio-help\graphics.png,StudioHelp.png"
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Graphics' }
Get-FileHash -LiteralPath $target
