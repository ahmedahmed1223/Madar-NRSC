$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot\..\..\..").Path
$out = [IO.Directory]::CreateDirectory("$root\artifacts\studio-help").FullName
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$common = @('/nologo', '/langversion:5', '/codepage:65001', '/target:exe', '/main:HelpScreens',
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', '/r:System.Security.dll',
    "$root\tools\studio-sync\StudioLink.cs", "$root\tools\studio-sync\StudioHelp.cs", "$PSScriptRoot\HelpScreens.cs")
$graphics = "$root\tools\graphics-control"
$expected = ([xml](Get-Content -LiteralPath "$root\tools\studio-installer\Setup.manifest" -Raw)).assembly.assemblyIdentity.version
& $compiler "/resource:$root\public\studio-help\graphics.png,StudioHelp.png" "/out:$out\GraphicsCheck.exe" @common "$graphics\*.cs"
if ($LASTEXITCODE -ne 0) { throw 'Graphics help checks did not compile' }
if ((Get-Item -LiteralPath "$out\GraphicsCheck.exe").VersionInfo.FileVersion -ne $expected) { throw 'Unexpected Graphics help version' }
& "$out\GraphicsCheck.exe" $out "$graphics\tests\studio.madar.json"
if ($LASTEXITCODE -ne 0) { throw 'Graphics help checks failed' }
$resources = foreach ($name in 'index.html', 'app.css', 'app.js', 'prompter.svg') { "/resource:$root\public\prompter\$name,$name" }
& $compiler @resources /define:PROMPTER "/resource:$root\public\studio-help\prompter.png,StudioHelp.png" "/out:$out\PrompterCheck.exe" @common "$root\tools\prompter-control\*.cs" "$graphics\MadarInstall.cs" "$graphics\MadarStudioDevice.cs"
if ($LASTEXITCODE -ne 0) { throw 'Prompter help checks did not compile' }
if ((Get-Item -LiteralPath "$out\PrompterCheck.exe").VersionInfo.FileVersion -ne $expected) { throw 'Unexpected Prompter help version' }
& "$out\PrompterCheck.exe" $out
if ($LASTEXITCODE -ne 0) { throw 'Prompter help checks failed' }
Write-Output "PASS synthetic Studio control windows at $out"
