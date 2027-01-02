param(
    [Parameter(Mandatory=$true)][string]$CandidateDirectory,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-f]{64}$')][string]$ManagerSha256
)
# Run in Windows PowerShell 5.1, STA. Exercise the compiled artifact in a
# disposable workspace directory, never the interactive registration callback.
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $CandidateDirectory).Path
$exe = Join-Path $source 'MadarStudioSetup-Windows-x64.exe'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash -ne $ManagerSha256) { throw 'Manager SHA-256 mismatch' }
$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..\..").Path
$scratch = Join-Path $repo ('artifacts\studio-check-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$arabic = -join [char[]](0x645,0x62f,0x627,0x631,32,0x62a,0x62f,0x631,0x64a,0x628)
$root = [IO.Path]::Combine($scratch, $arabic)
$menu = [IO.Path]::Combine($scratch, 'Test Menu')
[void][IO.Directory]::CreateDirectory($scratch)
Add-Type -AssemblyName System.Windows.Forms,System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
$assembly = [Reflection.Assembly]::LoadFile($exe)
$instance = [Reflection.BindingFlags]'NonPublic,Instance'
$static = [Reflection.BindingFlags]'NonPublic,Static'
$installType = $assembly.GetType('MadarStudioSetup.Install', $true)
$manager = $installType.GetConstructor($instance, $null,
    [type[]]@([string],[string],[string],[bool],[bool]), $null).Invoke(@($source, $root, $menu, $false, $true))
$catalog = $installType.GetField('Catalog', $instance).GetValue($manager)
$packages = $assembly.GetType('MadarStudioSetup.Package', $true).GetField('All', $static).GetValue($null)
$version = $assembly.GetName().Version.ToString(3)
foreach ($package in $packages) {
    $latest = $catalog.GetType().GetMethod('Latest', $instance).Invoke($catalog, @($package))
    $installType.GetMethod('Run', $instance).Invoke($manager, @($latest))
    $actual = $installType.GetMethod('Installed', $instance).Invoke($manager, @($package))
    if ($actual -ne $version) { throw 'Expected current desktop packages in this rehearsal' }
    $values = $installType.GetMethod('RegistrationValues', $instance).Invoke($manager, @($latest))
    if ($values['UninstallString'] -notmatch '^"([^"]+)" --remove [A-Za-z]+$' -or
        (Get-FileHash -Algorithm SHA256 -LiteralPath $Matches[1]).Hash -ne $ManagerSha256) {
        throw 'Uninstall command must point to the verified manager, never its host'
    }
}
$shortcuts = @(Get-ChildItem -LiteralPath $menu -Recurse -Filter '*.lnk' -File)
if ($shortcuts.Count -ne 4) { throw 'Expected four local shortcuts' }
function Initialize-HiddenControl([Windows.Forms.Control]$Control) {
    [void]$Control.Handle
    foreach ($item in $Control.Controls) { Initialize-HiddenControl $item }
    $Control.PerformLayout()
}
$setup = $assembly.GetType('MadarStudioSetup.Setup', $true)
$argsForForm = New-Object 'object[]' 1
$argsForForm[0] = [string[]]@()
$window = [Activator]::CreateInstance($setup, $instance, $null, $argsForForm, $null)
try {
    $window.Icon = [Drawing.Icon]::ExtractAssociatedIcon($exe)
    $window.ClientSize = [Drawing.Size]::new(850,820)
    $setup.GetField('location', $instance).GetValue($window).Text = $root
    foreach ($language in @('ar','en')) {
        $setup.GetMethod('ChangeLanguage', $instance).Invoke($window, @($language -eq 'en'))
        Initialize-HiddenControl $window
        $action = $setup.GetField('mode', $instance).GetValue($window)
        if ($action.SelectedIndex -ne 0 -or !$action.Text) { throw 'Missing current installation action' }
        foreach ($choice in $setup.GetField('choices', $instance).GetValue($window)) {
            if ([regex]::Matches($choice.Text, [regex]::Escape($version)).Count -ne 3) { throw 'Unexpected package metadata' }
        }
        $image = [Drawing.Bitmap]::new($window.Width,$window.Height)
        try {
            $window.DrawToBitmap($image, [Drawing.Rectangle]::new(0,0,$window.Width,$window.Height))
            $image.Save((Join-Path $scratch "manager-$language.png"), [Drawing.Imaging.ImageFormat]::Png)
        } finally { $image.Dispose() }
        if ($window.Visible) { throw 'Unexpected visible manager' }
    }
} finally { $window.Dispose() }
Write-Output "PASS offline compiled Studio Manager $version, three apps and four local shortcuts in $scratch"
