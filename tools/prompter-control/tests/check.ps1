param([switch]$Browser,
      [string]$WebDirectory = "$PSScriptRoot\..\..\..\public\prompter",
      [string]$OutputDirectory = "$PSScriptRoot\..\..\..\artifacts\prompter-qa\windows")
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
$target = Join-Path $OutputDirectory 'Checks.exe'
& $compiler /nologo /langversion:5 /codepage:65001 /target:exe /main:MadarPrompter.Checks "/out:$target" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll "/resource:$WebDirectory\index.html,index.html" "/resource:$WebDirectory\app.css,app.css" "/resource:$WebDirectory\app.js,app.js" "/resource:$WebDirectory\prompter.svg,prompter.svg" "$root\*.cs" "$root\..\graphics-control\MadarInstall.cs" "$root\..\graphics-control\MadarStudioDevice.cs" /r:System.Security.dll "$PSScriptRoot\Checks.cs"
if ($LASTEXITCODE -ne 0) { throw 'Failed to compile prompter checks' }
& $target $WebDirectory $OutputDirectory
if ($LASTEXITCODE -ne 0) { throw 'Prompter checks failed' }
if ($Browser) {
    & "$root\build.ps1" -OutputDirectory $OutputDirectory -WebDirectory $WebDirectory -PortableZip
    & node "$PSScriptRoot\package.mjs" $OutputDirectory $WebDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Failed to verify portable assets' }
    & $compiler /nologo /langversion:5 /codepage:65001 /target:exe "/out:$OutputDirectory\HiddenHost.exe" /r:System.Windows.Forms.dll "$PSScriptRoot\HiddenHost.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Failed to compile portable host checks' }
    & node "$PSScriptRoot\portable.mjs" $OutputDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Portable browser checks failed' }
}
