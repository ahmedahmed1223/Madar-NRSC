[CmdletBinding(DefaultParameterSetName = 'Source')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Source')]
    [string] $SourceDirectory,

    [Parameter(Mandatory, ParameterSetName = 'CachedOnly')]
    [switch] $CachedOnly,

    [Parameter(Mandatory, ParameterSetName = 'Package')]
    [string] $PackagePath,

    [Parameter(Mandatory)]
    [string] $CacheDirectory,

    [string] $OGrafDirectory,

    [ValidateRange(1, 65535)]
    [int] $Port = 4278
)

$ErrorActionPreference = 'Stop'
$node = Get-Command 'node.exe' -CommandType Application -ErrorAction Stop | Select-Object -First 1
$version = & $node.Source --version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^v(\d+)\.' -or [int] $Matches[1] -lt 22) {
    throw 'This laboratory requires Node.js 22 or later. No software was installed.'
}

$launcher = Join-Path $PSScriptRoot 'launch-local.mjs'
$arguments = @($launcher, '--cache', $CacheDirectory, '--port', [string] $Port)
if ($OGrafDirectory) { $arguments += @('--ograf', $OGrafDirectory) }
if ($PSCmdlet.ParameterSetName -eq 'CachedOnly') {
    $arguments += '--cached-only'
} elseif ($PSCmdlet.ParameterSetName -eq 'Package') {
    $arguments += @('--package', $PackagePath)
} else {
    $arguments += @('--source', $SourceDirectory)
}

& $node.Source @arguments
exit $LASTEXITCODE
