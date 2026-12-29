param(
    [Parameter(Mandatory=$true)][string]$SourceDirectory,
    [Parameter(Mandatory=$true)][string]$Destination
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$root = (Get-Item -LiteralPath $SourceDirectory).FullName.TrimEnd('\', '/')
# Windows PowerShell 5.1 can write backslashes via CreateFromDirectory.
# The browser and the server both look up portable ZIP entries using '/'.
$items = Get-ChildItem -LiteralPath $root -Recurse -File -Force | Sort-Object FullName
$stream = [IO.File]::Open($Destination, [IO.FileMode]::CreateNew)
try {
    $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($item in $items) {
            $name = $item.FullName.Substring($root.Length + 1).Replace('\', '/')
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $item.FullName, $name,
                [IO.Compression.CompressionLevel]::Optimal) | Out-Null
        }
    } finally { $archive.Dispose() }
} finally { $stream.Dispose() }
$sum = (Get-FileHash -Algorithm SHA256 -LiteralPath $Destination).Hash.ToLowerInvariant()
$leaf = [IO.Path]::GetFileName($Destination)
Set-Content -LiteralPath "$Destination.sha256" -Encoding Ascii -Value "$sum  $leaf"
Write-Output "$sum  $Destination"
