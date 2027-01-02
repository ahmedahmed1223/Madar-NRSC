param(
  [string]$OutputDirectory,
  [string]$RuntimeDirectory,
  [string]$RuntimeZip,
  [string]$DemoDirectory,
  [string]$Version,
  [switch]$SkipZip
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
if (!$OutputDirectory) { $OutputDirectory = Join-Path $repo 'artifacts/playout/windows' }
if (!$RuntimeDirectory) { $RuntimeDirectory = Join-Path $repo 'artifacts/desk-1031/ograf-104-verified/portable/OGraf' }
if (!$Version) { $Version = (Get-Content -Raw -LiteralPath (Join-Path $repo 'package.json') | ConvertFrom-Json).version }
if ($Version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid release version' }
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Use a new output directory' }
$files = @('main.mjs','desktop.mjs','desktopWindow.mjs','preload.cjs','engine-preload.cjs','playout.ico',
    'avi.mjs','aviSource.mjs','timing.mjs','playlistStorage.mjs','columns.mjs','rangeControls.mjs','trim.mjs','trim.css','audit.mjs',
    'framing.mjs','framing.css','itemNotes.mjs','itemNotes.css','previewWindow.mjs','preview.html','preview.mjs','preview.css',
    'index.html','desk.mjs','model.mjs','desk.css','icons.mjs','output.html','output.mjs','output.css',
    'automation.mjs','madar.mjs','cache.mjs','ffmpeg.mjs','transport.mjs','graphicsLink.mjs','rundown.mjs','language.mjs','english.mjs','layouts.mjs','studioSync.mjs')
$files += @('liveInput.mjs','liveInputWeb.mjs','mixTransition.mjs','mixEngine.mjs','mixPanel.mjs','mixPanel.css','mixScene.mjs','mixScenePanel.mjs','mixScene.css','mixAudio.mjs','mixAudioPanel.mjs','mixAudio.css','liveInputPanel.mjs','liveInputPlayer.mjs','liveInput.css')
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'output-stream.mjs')) { $files += 'output-stream.mjs' }
foreach ($name in $files) {
  if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $name) -PathType Leaf)) { throw "Missing application file: $name" }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
if ($RuntimeZip) {
  $checksum = '995589212d0daceb6e37e828dcc565765c343aba9bf2b7acbc4f912c8b1be3b3'
  if ((Get-FileHash -Algorithm SHA256 -LiteralPath $RuntimeZip).Hash -ne $checksum) { throw 'Expected Electron 45.8.2 win32-x64.zip' }
  $archive = [IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $RuntimeZip).Path)
  try {
    foreach ($item in $archive.Entries) {
      if ($item.FullName -notmatch '^([^/]+|locales/[a-z0-9-]+\.pak)$') { continue }
      $dest = Join-Path $OutputDirectory $item.FullName
      [void][IO.Directory]::CreateDirectory((Split-Path -Parent $dest))
      [IO.Compression.ZipFileExtensions]::ExtractToFile($item, $dest)
    }
  } finally { $archive.Dispose() }
} else {
  # Nothing under the previous product's resources directory is copied.
  $runtime = (Resolve-Path -LiteralPath $RuntimeDirectory).Path
  $base = @(Get-ChildItem -File -LiteralPath $runtime)
  $locales = @(Get-ChildItem -File -LiteralPath (Join-Path $runtime 'locales') -Filter '*.pak')
  foreach ($item in ($base + $locales)) {
    $name = $item.FullName.Substring($runtime.Length+1).Replace('MadarStudio.exe','electron.exe')
    $dest = Join-Path $OutputDirectory $name
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $dest))
    Copy-Item -LiteralPath $item.FullName -Destination $dest
  }
}
# Pin all 72 runtime files, including the original Electron and Chromium licenses.
$output = (Resolve-Path -LiteralPath $OutputDirectory).Path
$base = @(Get-ChildItem -File -LiteralPath $output)
$locales = @(Get-ChildItem -File -LiteralPath (Join-Path $output 'locales'))
[string[]]$names = ($base + $locales) | ForEach-Object { $_.FullName.Substring($output.Length+1) }
[Array]::Sort($names,[StringComparer]::Ordinal)
$list = @($names | ForEach-Object { $_ + ':' + (Get-FileHash -LiteralPath (Join-Path $output $_) -Algorithm SHA256).Hash })
$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes(($list -join '|')))).Replace('-','')
if ($hash -ne '04E1674739A9533D5E398CE627C966DFAF18F4792FD3881E4C850A5C15A12316') { throw 'Unexpected Electron runtime contents' }
$electron = Join-Path $output 'electron.exe'
if ((Get-Item -LiteralPath $electron).VersionInfo.FileVersion -ne '45.8.2') { throw 'Unexpected Electron version' }
if ((Get-FileHash -LiteralPath $electron -Algorithm SHA256).Hash -ne '6c5e608d5ad6aabc47d95d1ff1769187f511c8d25a3c825ea8c06f47a2063391') { throw 'Unexpected Electron executable' }
Rename-Item -LiteralPath $electron -NewName 'MadarPlayout.exe'
$app = Join-Path $output 'resources/app'
$assets = Join-Path $app 'assets'
[void][IO.Directory]::CreateDirectory($assets)
foreach ($name in $files) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $app }
if (-not ('MadarPlayout.DesktopIcon' -as [type])) {
  Add-Type -Path (Join-Path $PSScriptRoot 'desktopIcon.cs')
}
$rc = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits\10\bin\10.0.26100.0\x64\rc.exe'
if (!(Test-Path -LiteralPath $rc -PathType Leaf)) { throw 'Install Windows SDK 10.0.26100.0 to compile Playout resources' }
$res = Join-Path (Split-Path -Parent $output) ('playout-' + [guid]::NewGuid().ToString('N') + '.res')
& $rc /nologo /fo $res (Join-Path $PSScriptRoot 'desktopVersion.rc')
if ($LASTEXITCODE -ne 0) { throw 'Cannot compile Playout version information' }
$binary = Join-Path $output 'MadarPlayout.exe'
[MadarPlayout.DesktopIcon]::Embed($binary, (Join-Path $app 'playout.ico'), $res)
$info = (Get-Item -LiteralPath $binary).VersionInfo
if ($info.ProductName -cne 'Madar Playout' -or $info.FileDescription -cne 'Madar Playout' -or
    $info.OriginalFilename -cne 'MadarPlayout.exe' -or $info.FileVersion -ne '45.8.2') {
    throw 'Incorrect Windows Playout identity'
}
$manifest = @{name='madar-playout';productName='Madar Playout';version=$Version;main='main.mjs';private=$true}
Set-Content -LiteralPath (Join-Path $app 'package.json') -Encoding Ascii -Value ($manifest | ConvertTo-Json -Compress)
Copy-Item -LiteralPath (Join-Path $repo 'public/studio-help/playout.png') -Destination (Join-Path $assets 'playout-help.png')
$fonts = Join-Path $repo 'node_modules/@fontsource/ibm-plex-sans-arabic'
foreach ($weight in @(400,600)) {
  Copy-Item -LiteralPath (Join-Path $fonts "files/ibm-plex-sans-arabic-arabic-$weight-normal.woff2") -Destination (Join-Path $assets "ibm-$weight.woff2")
}
Copy-Item -LiteralPath (Join-Path $fonts 'LICENSE') -Destination (Join-Path $assets 'LICENSE-IBM-Plex.txt')
Copy-Item -LiteralPath (Join-Path $repo 'node_modules/lucide-react/LICENSE') -Destination (Join-Path $assets 'LICENSE-Lucide.txt')
Set-Content -LiteralPath (Join-Path $output 'THIRD-PARTY-NOTICES.txt') -Encoding Ascii -Value @(
  'Electron 45.8.2 (Windows x64) - LICENSE'
  'Chromium and bundled third-party components - LICENSES.chromium.html'
  'Lucide and Feather SVG icons - resources/app/assets/LICENSE-Lucide.txt'
  'IBM Plex Sans Arabic (400 and 600) - resources/app/assets/LICENSE-IBM-Plex.txt'
  'External FFmpeg, NDI Tools and Desktop Video software is not bundled.'
)
$guide = Join-Path $PSScriptRoot 'README.md'
if (Test-Path -LiteralPath $guide) { Copy-Item -LiteralPath $guide -Destination $output }
if ($DemoDirectory) {
  $demo = Join-Path $output 'Demo'
  [void][IO.Directory]::CreateDirectory($demo)
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'studio.madar.json') -Destination $demo
  $samples = @{'opening.mp4'='57E2ED8886E1D760679938E2545113974CC5902FF70501BC96E7504FCA507CDE'
    'background.png'='4D61BABFD11E920F9230F31B87A49A3F14AD4A6A4664CCB3448D00052573B15F'
    'silence.wav'='B62771D89884ED59ECE20A74D359CF41CCE83DB32579230E9F9C58A63D2EACB2'}
  $media = Get-ChildItem -LiteralPath $DemoDirectory -File | Get-FileHash -Algorithm SHA256
  foreach ($key in $samples.Keys) {
    $match = @($media | Where-Object Hash -eq $samples[$key])
    if ($match.Count -ne 1) { throw "Missing verified training asset: $key" }
    Copy-Item -LiteralPath $match[0].Path -Destination (Join-Path $demo $key)
  }
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'MadarTraining.cmd') -Destination $output
}
$setup = Join-Path $repo 'artifacts/playout/setup/MadarSetup.exe'
if (Test-Path -LiteralPath $setup -PathType Leaf) {
  Copy-Item -LiteralPath $setup -Destination $output
  $sum = (Get-FileHash -LiteralPath (Join-Path $output 'MadarSetup.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
  if (Test-Path -LiteralPath "$setup.sha256" -PathType Leaf) {
    $expected = ((Get-Content -Raw -LiteralPath "$setup.sha256").Trim() -split '\s+')[0]
    if ($sum -ne $expected) { throw 'Unexpected setup helper SHA256' }
  }
  Set-Content -LiteralPath (Join-Path $app 'setup.sha256') -Encoding Ascii -Value $sum
}
$helper = Join-Path $PSScriptRoot 'desktopNdi.cs'
if (Test-Path -LiteralPath $helper -PathType Leaf) {
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
  $tools = Join-Path $output 'tools'
  [void][IO.Directory]::CreateDirectory($tools)
  & $compiler /nologo /optimize+ /platform:x64 /target:exe "/win32icon:$app/playout.ico" "/out:$tools/MadarPlayoutNDI.exe" $helper
  if ($LASTEXITCODE -ne 0) { throw 'Cannot build local NDI helper' }
  & $compiler /nologo /optimize+ /platform:x64 /target:exe /reference:System.Drawing.dll "/win32icon:$app/playout.ico" "/out:$tools/MadarInputNDI.exe" (Join-Path $PSScriptRoot 'liveInputNdi.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Cannot build NDI input' }
}
$syncRoot = Join-Path $repo 'tools/studio-sync'
$syncTools = Join-Path $output 'tools'
[void][IO.Directory]::CreateDirectory($syncTools)
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /platform:x64 /target:exe /r:System.Web.Extensions.dll "/win32icon:$app/playout.ico" "/out:$syncTools/MadarStudioSync.exe" (Join-Path $syncRoot 'StudioLink.cs') (Join-Path $syncRoot 'StudioPublisher.cs')
if ($LASTEXITCODE -ne 0) { throw 'Cannot build studio sync clock' }
Get-FileHash -LiteralPath (Join-Path $output 'MadarPlayout.exe') -Algorithm SHA256
if (!$SkipZip) {
  $zip = Join-Path (Split-Path -Parent $output) 'MadarPlayout-Windows-x64.zip'
  & (Join-Path $repo 'tools/studio-installer/archive.ps1') -SourceDirectory $output -Destination $zip
}
