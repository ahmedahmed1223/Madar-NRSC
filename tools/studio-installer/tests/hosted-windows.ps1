# Only on disposable GitHub-hosted Windows VMs. No local override. The other
# installer tests use private menus and never call RegisterWindows.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:MADAR_STUDIO_HOST -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP -or
    $env:GITHUB_REPOSITORY -ne 'ahmedahmed1223/Madar-NRSC' -or
    $env:GITHUB_EVENT_NAME -ne 'pull_request' -or $env:GITHUB_JOB -ne 'windows' -or
    ![Environment]::Is64BitProcess -or $PSVersionTable.PSEdition -ne 'Desktop') {
    throw 'Requires the ephemeral GitHub Windows integration job'
}
$source = [IO.Path]::Combine($env:RUNNER_TEMP, 'studio-zips')
$build = Join-Path $env:RUNNER_TEMP 'studio-build'
$arabic = -join [char[]](0x645,0x62f,0x627,0x631,32,0x62a,0x62f,0x631,0x64a,0x628)
$root = [IO.Path]::Combine($env:RUNNER_TEMP, $arabic)
$programs = [Environment]::GetFolderPath('Programs', 'DoNotVerify')
$menu = [IO.Path]::Combine($programs, 'Madar Studio 10.7.0')
$keys = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall'
$apps = @('Playout','Graphics','Prompter')
foreach ($path in @($menu,$root,$build) + @($apps | ForEach-Object { "$keys\MadarStudio.$_" })) {
    if (Test-Path -LiteralPath $path) { throw 'Refusing to touch a pre-existing Studio installation' }
}

# build.ps1 -Test checks the original release ZIPs against the built-in
# lengths and hashes. Run the same offline path again in the compiled EXE.
& "$PSScriptRoot\..\build.ps1" -Test -PackagesRoot $source -OutputDirectory $build
$exe = Join-Path $build 'MadarStudioSetup-Windows-x64.exe'
$hash = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
$assembly = [Reflection.Assembly]::LoadFile($exe)
$instance = [Reflection.BindingFlags]'NonPublic,Instance'
$static = [Reflection.BindingFlags]'NonPublic,Static'
$type = $assembly.GetType('MadarStudioSetup.Install', $true)
$manager = $type.GetConstructor($instance, $null,
    [type[]]@([string],[string],[string],[bool],[bool]), $null).Invoke(@($source, $root, $programs, $false, $true))
$register = $type.GetField('Register', $instance)
$register.SetValue($manager, $type.GetMethod('RegisterWindows', $instance).CreateDelegate($register.FieldType, $manager))
$operation = $assembly.GetType('MadarStudioSetup.Operation', $true)
$manage = $type.GetMethod('Manage', $instance)
$packages = $assembly.GetType('MadarStudioSetup.Package', $true).GetField('All', $static).GetValue($null)
$links = $assembly.GetType('MadarStudioSetup.Links', $true).GetMethod('Check', $static)
if ($packages.Length -ne 3) { throw 'Expected all three Studio apps' }
foreach ($package in $packages) {
    $manage.Invoke($manager, @($package, [Enum]::Parse($operation,'Install')))
}
$retained = Join-Path $root ('StudioManager-' + $hash.Substring(0,16) + '.exe')
if ((Get-FileHash -LiteralPath $retained -Algorithm SHA256).Hash -ne $hash) { throw 'Wrong uninstall executable' }
if (@(Get-ChildItem -LiteralPath $menu -File -Filter '*.lnk').Count -ne 4) { throw 'Wrong Start entry count' }
foreach ($package in $packages) {
    $app = $package.GetType().GetField('App', $instance).GetValue($package)
    $targets = $package.GetType().GetField('Programs', $instance).GetValue($package)
    $location = [IO.Path]::Combine($root, $app)
    $entry = Get-ItemProperty -LiteralPath "$keys\MadarStudio.$app"
    if ($apps -notcontains $app -or $entry.InstallLocation -ne $location -or
        $entry.DisplayName -ne "Madar $app" -or $entry.DisplayVersion -ne '10.7.0' -or
        $entry.DisplayIcon -ne (Join-Path $location $targets[0]) -or
        $entry.UninstallString -ne ('"' + $retained + '" --remove ' + $app)) { throw "Invalid registration for $app" }
    foreach ($target in $targets) {
        if (!$links.Invoke($null, @($menu, $location, $target))) { throw "Missing Start shortcut for $target" }
    }
}

# Only Graphics has a noninteractive file-validation path in the original
# release. Launch via the real shell shortcut with an offline rehearsal file.
$sample = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..\graphics-control\tests\sample.madar.json").Path
$shortcut = Join-Path $menu 'Madar Graphics 10.7.0.lnk'
$process = Start-Process -FilePath $shortcut -ArgumentList ('--validate "' + $sample + '"') -WindowStyle Hidden -Wait -PassThru
if (!$process -or $process.ExitCode -ne 0) { throw 'Start shortcut validation failed' }
foreach ($package in $packages) {
    $manage.Invoke($manager, @($package, [Enum]::Parse($operation,'Remove')))
}
foreach ($app in $apps) {
    if ((Test-Path -LiteralPath "$keys\MadarStudio.$app") -or !(Test-Path -LiteralPath "$root\$app.previous")) {
        throw "Incomplete removal for $app"
    }
}
if (@(Get-ChildItem -LiteralPath $menu -File -Filter '*.lnk').Count) { throw 'Start shortcuts left after removal' }
Write-Output 'PASS registered three original packages, checked four Start shortcuts, ran offline validation and removed registrations'
