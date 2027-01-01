param([string]$OutputDirectory = "$PSScriptRoot\..\..\dist\downloads",
      [string]$WebDirectory = "$PSScriptRoot\..\..\public\prompter",
      [switch]$PortableZip)
$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
New-Item -Path $OutputDirectory -ItemType Directory -Force | Out-Null
$target = Join-Path (Resolve-Path -LiteralPath $OutputDirectory).Path 'MadarPrompter.exe'
$webAssets = 'index.html', 'app.css', 'app.js', 'prompter.svg'
$resources = foreach ($name in $webAssets) { "/resource:$WebDirectory\$name,$name" }
& $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /optimize+ "/win32icon:$PSScriptRoot\MadarPrompter.ico" "/out:$target" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll @resources "$PSScriptRoot\*.cs" "$PSScriptRoot\..\studio-sync\StudioLink.cs" "$PSScriptRoot\..\studio-sync\StudioHelp.cs" "/resource:$PSScriptRoot\..\..\public\studio-help\prompter.png,StudioHelp.png" "$PSScriptRoot\..\graphics-control\MadarInstall.cs" "$PSScriptRoot\..\graphics-control\MadarStudioDevice.cs" /r:System.Security.dll
if ($LASTEXITCODE -ne 0) { throw 'Cannot build Madar Prompter' }
Get-FileHash -LiteralPath $target

if ($PortableZip) {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    $path = Join-Path (Split-Path -Parent $target) 'MadarPrompter-Portable.zip'
    $files = [ordered]@{ 'MadarPrompter.exe' = $target; 'README.ar.md' = "$PSScriptRoot\README.md" }
    foreach ($name in $webAssets) { $files["Web/$name"] = (Resolve-Path -LiteralPath "$WebDirectory\$name").Path }
    # Include only the portable assets, never existing output files, drafts or test fixtures.
    $stream = [IO.File]::Create($path)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($entry in $files.GetEnumerator()) {
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $entry.Value, $entry.Key) | Out-Null
            }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
    $zipHash = Get-FileHash -LiteralPath $path -Algorithm SHA256
    [IO.File]::WriteAllText("$path.sha256", $zipHash.Hash.ToLowerInvariant() + "  MadarPrompter-Portable.zip`n", [Text.Encoding]::ASCII)
    $zipHash
}
