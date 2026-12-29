# Installs the AgentBag command line tool on Windows:
#
#   irm https://agentbag.dev/install.ps1 | iex
#
# and takes it off again:
#
#   iex "& { $(irm https://agentbag.dev/install.ps1) } -Uninstall"
#
# It needs no administrator rights. It uses the Node.js you have, or fetches the
# official one for this tool alone. It says what it will do before it does it.
# Works in Windows PowerShell 5.1 and in PowerShell 7.
#
# Settings, all optional, as environment variables:
#   AGENTBAG_VERSION      another version of the tool
#   AGENTBAG_INSTALL_DIR  where the program goes      (%USERPROFILE%\.agentbag\runtime)
#   AGENTBAG_BIN_DIR      where the command goes      (%LOCALAPPDATA%\AgentBag\bin)
#   AGENTBAG_NO_PATH=1    leave the PATH alone
#   AGENTBAG_REGISTRY     another npm registry        (https://registry.npmjs.org)
#   AGENTBAG_NODE_MIRROR  another source of Node.js   (https://nodejs.org/dist)

param([switch]$Uninstall)

# One block, so that half a script does nothing, and so that nothing is left in
# the session of the user.
& {
  param([bool]$Uninstall)

  $ErrorActionPreference = 'Stop'
  # Its progress bar makes a download many times slower in 5.1.
  $ProgressPreference = 'SilentlyContinue'

  # >>> pins, updated with each release
  $PinnedVersion = '0.1.1'
  $PinnedIntegrity = 'sha512-RfGpPbrZMeTcsLgCmXCShHaxfLXkBH8wZAM+SEP+WCib9jhiJJmxOAUZ+aGdqHUoEFQuqn/GIfj8b8Sc4RmQoQ=='
  $NodeVersion = '26.15.1'
  $NodeSha256 = @{
    'arm64' = '41319cc1ed09ff2ec785fcc23343867d03e9479c5ebed3546a7fa50fb220729a'
    'x64' = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
  }
  # <<< pins

  # What `engines` in the tool's package.json asks for.
  $NodeMinimum = [version]'22.12'

  $Site = 'https://agentbag.dev'
  $LauncherMark = 'Starts AgentBag. Written by its installer.'

  function Get-Setting([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ($value) { $value } else { $Default }
  }

  # The rest of a PATH stays as it is, letter by letter.
  function Get-PathWith([string]$Path, [string]$Folder) {
    $parts = @($Path -split ';' | Where-Object { $_ })
    $same = @($parts | Where-Object {
        [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -eq $Folder
      })
    if ($same.Count -gt 0) { return $Path }
    if ($Path -and -not $Path.EndsWith(';')) { $Path += ';' }
    $Path + $Folder
  }

  function Get-PathWithout([string]$Path, [string]$Folder) {
    @($Path -split ';' | Where-Object {
        [Environment]::ExpandEnvironmentVariables($_).TrimEnd('\') -ne $Folder
      }) -join ';'
  }

  # Changes the PATH of this user. The usual .NET call would write out every
  # variable in it, so the registry is read and written as it is.
  function Get-UserPath {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
    if (-not $key) { return '' }
    try {
      $raw = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames
      [string]$key.GetValue('Path', '', $raw)
    } finally { $key.Close() }
  }

  function Set-UserPath([string]$Path) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
    try {
      $key.SetValue('Path', $Path, [Microsoft.Win32.RegistryValueKind]::ExpandString)
    } finally { $key.Close() }
    # Tells the programs that run about it, by removing a variable that is not
    # there. PowerShell would make an empty text of a plain $null.
    [Environment]::SetEnvironmentVariable('AGENTBAG_PATH_CHANGED', [NullString]::Value, 'User')
  }

  # A path for a .cmd file, which is read in an old encoding: the user's folder
  # by its variable, since a name may have any letter. $null when others are left.
  function Get-CmdPath([string]$Path) {
    $home_ = $env:USERPROFILE.TrimEnd('\')
    $prefix = ''
    if ($Path.StartsWith("$home_\", [StringComparison]::OrdinalIgnoreCase)) {
      $prefix = '%USERPROFILE%'
      $Path = $Path.Substring($home_.Length)
    }
    if ($Path -notmatch '^[ -~]*$') { return $null }
    $prefix + $Path.Replace('%', '%%')
  }

  # The full path of a Node.js on the PATH that the tool can run on. A version
  # manager puts a stand-in there, so Node itself says where it is.
  function Find-Node {
    # Only in folders with a full path: another may be the one that is open.
    $found = $env:Path -split ';' | ForEach-Object { $_.Trim('"').TrimEnd('\') } |
      Where-Object { $_ -match '^([A-Za-z]:|\\\\)' -and $_ -notmatch '^[A-Za-z]:[^\\/]' } |
      ForEach-Object { "$_\node.exe" } |
      Where-Object { Test-Path -LiteralPath $_ -PathType Leaf -ErrorAction SilentlyContinue } |
      Select-Object -First 1
    if (-not $found) { return $null }
    try {
      $path = [string](& $found -p 'process.execPath')
      $version = [string](& $found -p 'process.versions.node')
      $bun = [string](& $found -p 'process.versions.bun')
    } catch { return $null }
    if ($bun -ne 'undefined' -or $version -notmatch '^\d+\.\d+') { return $null }
    if ([version]$Matches[0] -lt $NodeMinimum) { return $null }
    if (-not (Test-Path -LiteralPath $path) -or -not (Get-CmdPath $path)) { return $null }
    $path
  }

  function Get-Architecture {
    # The one of the machine. A process may run as another one.
    $key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
    switch ((Get-ItemProperty $key).PROCESSOR_ARCHITECTURE) {
      'AMD64' { 'x64' }
      'ARM64' { 'arm64' }
      default { throw "There is no Node.js to fetch for $_. Nothing was installed." }
    }
  }

  function Get-Download([string]$Address, [string]$File, [string]$Name) {
    try {
      Invoke-WebRequest -Uri $Address -OutFile $File -UseBasicParsing
    } catch {
      throw "$Name could not be downloaded: $($_.Exception.Message) Nothing was installed. Try again."
    }
  }

  # A program that runs cannot be written over on Windows, but it can be renamed.
  function Move-Over([string]$From, [string]$To) {
    if (Test-Path -LiteralPath $To) {
      $old = "$To.old-$([guid]::NewGuid().ToString('N'))"
      Move-Item -LiteralPath $To -Destination $old
      try { Move-Item -LiteralPath $From -Destination $To } catch {
        Move-Item -LiteralPath $old -Destination $To
        throw
      }
      Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
    } else { Move-Item -LiteralPath $From -Destination $To }
  }

  function Remove-IfEmpty([string]$Folder) {
    if ((Test-Path -LiteralPath $Folder) -and -not (Get-ChildItem -LiteralPath $Folder -Force)) {
      Remove-Item -LiteralPath $Folder -Force
    }
  }

  function Remove-Leftovers {
    Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '^(\.new|(node\.exe|agentbag\.mjs|LICENSE|NODE-LICENSE)\.old)-[0-9a-f]{32}$' } |
      Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
  }

  # A file of that name that is not ours is never touched.
  function Assert-Launcher {
    foreach ($file in $launcher, $shim) {
      if ((Test-Path -LiteralPath $file) -and
        -not (Select-String -LiteralPath $file -SimpleMatch $LauncherMark -Quiet)) {
        throw "$file is there already and did not come from this installer."
      }
    }
  }

  # The same for the folder of the program, which may be one that the user chose.
  function Assert-Folder {
    if (Test-Path -LiteralPath (Join-Path $dir 'agentbag.mjs')) { return }
    if (Get-ChildItem -LiteralPath $dir -Force -ErrorAction SilentlyContinue) {
      throw "$dir holds other files. Choose an empty folder."
    }
  }

  function Write-Launchers([string]$Node, [string]$Program) {
    # It does not look for another Node: `cmd` starts with the open folder, where
    # a repository may have a program of that name.
    # Its message has no command to download with, for which Windows refuses it.
    $cmd = @(
      '@echo off'
      "rem $LauncherMark"
      'setlocal'
      "set `"AGENTBAG_NODE=$(Get-CmdPath $Node)`""
      'if not exist "%AGENTBAG_NODE%" ('
      "  echo agentbag: Node.js is gone. Install agentbag again: $Site/docs/install >&2"
      '  exit /b 1'
      ')'
      "`"%AGENTBAG_NODE%`" `"$(Get-CmdPath $Program)`" %*"
    ) -join "`r`n"
    # Git Bash does not find a .cmd by its bare name. A Linux in WSL finds this
    # one too, where the tool would sync the wrong home folder.
    $sh = @(
      '#!/bin/sh'
      "# $LauncherMark"
      'case $(uname -s) in'
      '  MINGW* | MSYS* | CYGWIN*) exec "$(dirname "$0")/agentbag.cmd" "$@" ;;'
      'esac'
      "echo 'agentbag: not installed here, only on Windows. Run: curl -fsSL $Site/install.sh | sh' >&2"
      'exit 127'
    ) -join "`n"
    [IO.File]::WriteAllText((Join-Path $stage 'agentbag.cmd'), "$cmd`r`n", [Text.Encoding]::ASCII)
    [IO.File]::WriteAllText((Join-Path $stage 'agentbag'), "$sh`n", [Text.Encoding]::ASCII)
  }

  function Install-Node([string]$Architecture) {
    $name = "node-v$NodeVersion-win-$Architecture"
    $file = Join-Path $stage 'node.zip'
    Write-Host "Downloading Node.js $NodeVersion..."
    Get-Download "$mirror/v$NodeVersion/$name.zip" $file 'Node.js'
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $NodeSha256[$Architecture]) {
      throw 'The downloaded Node.js is not the one that was expected (wrong checksum). Nothing was installed.'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($file)
    try {
      foreach ($pair in @('node.exe', 'node.exe'), @('LICENSE', 'NODE-LICENSE')) {
        $entry = $zip.GetEntry("$name/$($pair[0])")
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $stage $pair[1]))
      }
    } finally { $zip.Dispose() }
  }

  function Install-Package([string]$Node) {
    Write-Host "Downloading agentbag $version..."
    $metadata = Join-Path $stage 'package.json'
    $file = Join-Path $stage 'package.tgz'
    Get-Download "$registry/agentbag/$version" $metadata "agentbag $version"
    $dist = ([IO.File]::ReadAllText($metadata) | ConvertFrom-Json).dist
    if ($registry -like 'https:*' -and $dist.tarball -notlike 'https:*') {
      throw 'The package is not served over https. Nothing was installed.'
    }
    Get-Download $dist.tarball $file "agentbag $version"

    $sha512 = [Security.Cryptography.SHA512]::Create()
    $hash = $sha512.ComputeHash([IO.File]::ReadAllBytes($file))
    $found = "sha512-$([Convert]::ToBase64String($hash))"
    $isPinned = $version -eq $PinnedVersion
    if ($found -cne $dist.integrity -or ($isPinned -and $found -cne $PinnedIntegrity)) {
      throw 'The downloaded agentbag is not the one that was published (wrong checksum). Nothing was installed.'
    }

    # From inside the folder, since tar may not read every letter in a path.
    Push-Location -LiteralPath $stage
    try {
      & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf package.tgz package/dist/index.js package/LICENSE
      if ($LASTEXITCODE -ne 0) { throw 'The package could not be unpacked. Nothing was installed.' }
    } finally { Pop-Location }
    Move-Item -LiteralPath (Join-Path $stage 'package\dist\index.js') -Destination (Join-Path $stage 'agentbag.mjs')
    Move-Item -LiteralPath (Join-Path $stage 'package\LICENSE') -Destination (Join-Path $stage 'LICENSE')
    $answer = [string](& $Node (Join-Path $stage 'agentbag.mjs') --version)
    if ($answer -ne "agentbag $version") {
      throw "agentbag $version does not start here. Nothing was installed."
    }
  }

  function Install-AgentBag {
    if ($version -notmatch '^[0-9A-Za-z.+-]+$') { throw "$version is not a version." }
    foreach ($folder in $dir, $bin) {
      if (-not (Get-CmdPath $folder)) { throw "Choose a folder with plain letters instead of $folder." }
    }
    if ($version -eq $PinnedVersion -and -not $PinnedIntegrity) {
      throw "This installer has no checksum for agentbag $version, so it cannot check it. Nothing was installed."
    }
    Assert-Launcher
    Remove-Leftovers
    Assert-Folder

    # Ours stays in use once it is there: the session hooks start it by its path.
    $own = Join-Path $dir 'node.exe'
    $needsNode = $false
    if (Test-Path -LiteralPath $own) {
      $node = $own
      $needsNode = "$(& $own --version)" -ne "v$NodeVersion"
    } else {
      $node = Find-Node
      if (-not $node) {
        $node = $own
        $needsNode = $true
      }
    }
    $architecture = if ($needsNode) { Get-Architecture }
    $isOnPath = (Get-PathWith $env:Path $bin) -ceq $env:Path
    $addsPath = $false
    if (-not $env:AGENTBAG_NO_PATH) {
      $userPath = Get-UserPath
      $newPath = Get-PathWith $userPath $bin
      $addsPath = $newPath -cne $userPath
    }

    Write-Host "AgentBag $version. This will, for your user only:"
    if ($needsNode) {
      Write-Host "  - download Node.js $NodeVersion from $($mirror -replace '^\w+://') (about 40 MB), for this tool alone"
    } elseif ($node -ne $own) {
      Write-Host "  - use the Node.js you have, $node"
    }
    Write-Host "  - download agentbag from $($registry -replace '^\w+://') and check it"
    Write-Host "  - put it in $dir"
    Write-Host "  - add the command $launcher"
    if ($addsPath) { Write-Host "  - add $bin to your PATH" }
    Write-Host 'It reads none of your files. Nothing syncs before you run: agentbag setup'
    Write-Host ''

    # Everything is made ready in a folder of its own and moved at the end, so
    # that a run that is cut off changes nothing.
    $stage = Join-Path $dir ".new-$([guid]::NewGuid().ToString('N'))"
    [void][IO.Directory]::CreateDirectory($stage)
    try {
      $run = $node
      if ($needsNode) {
        Install-Node $architecture
        $run = Join-Path $stage 'node.exe'
      }
      Install-Package $run
      Write-Launchers $node (Join-Path $dir 'agentbag.mjs')

      [void][IO.Directory]::CreateDirectory($bin)
      # First, since it marks the folder as ours.
      Move-Over (Join-Path $stage 'agentbag.mjs') (Join-Path $dir 'agentbag.mjs')
      if ($needsNode) {
        Move-Over (Join-Path $stage 'node.exe') $own
        Move-Over (Join-Path $stage 'NODE-LICENSE') (Join-Path $dir 'NODE-LICENSE')
      }
      Move-Over (Join-Path $stage 'LICENSE') (Join-Path $dir 'LICENSE')
      Move-Over (Join-Path $stage 'agentbag') $shim
      Move-Over (Join-Path $stage 'agentbag.cmd') $launcher
      # The copy that the session hooks start, when this machine is set up.
      $copy = Join-Path $env:USERPROFILE '.agentbag\bin\agentbag.mjs'
      if (Test-Path -LiteralPath $copy) {
        Copy-Item -LiteralPath (Join-Path $dir 'agentbag.mjs') -Destination (Join-Path $stage 'hooks.mjs')
        Move-Over (Join-Path $stage 'hooks.mjs') $copy
      }
    } finally {
      Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
      Remove-IfEmpty $dir
      Remove-IfEmpty (Join-Path $env:USERPROFILE '.agentbag')
    }

    if ($addsPath) {
      Set-UserPath $newPath
      # For the terminal that this runs in.
      $env:Path = Get-PathWith $env:Path $bin
    }
    Write-Host 'Installed. Next:'
    if ($isOnPath -or $addsPath) { Write-Host '  agentbag setup' }
    else { Write-Host "  & `"$launcher`" setup" }
    Write-Host 'To update, run the installer again. To remove it all:'
    Write-Host "  iex `"& { `$(irm $Site/install.ps1) } -Uninstall`""
    if ($env:AGENTBAG_INSTALL_DIR -or $env:AGENTBAG_BIN_DIR) {
      Write-Host 'with the same AGENTBAG_INSTALL_DIR and AGENTBAG_BIN_DIR as now.'
    }
  }

  function Uninstall-AgentBag {
    Assert-Launcher
    $program = Join-Path $dir 'agentbag.mjs'
    if (-not (Test-Path -LiteralPath $launcher) -and -not (Test-Path -LiteralPath $program)) {
      throw "There is no agentbag in $dir."
    }
    # Takes back what it wrote for the agents, which would look for it otherwise.
    $records = 'config.json', 'ledger.json' | Where-Object {
      Test-Path -LiteralPath (Join-Path $env:USERPROFILE ".agentbag\$_")
    }
    if ($records) {
      if (-not (Test-Path -LiteralPath $program)) {
        throw "The program is not in $dir, so nothing was removed. Run this with the AGENTBAG_INSTALL_DIR of the install."
      }
      $node = Join-Path $dir 'node.exe'
      if (-not (Test-Path -LiteralPath $node)) { $node = Find-Node }
      if (-not $node) {
        throw 'Node.js is gone, so nothing was removed. Run the installer once more, then this.'
      }
      & $node $program uninstall
      if ($LASTEXITCODE -ne 0) {
        throw 'Not all could be taken back, so the program stays. Look at the lines above, then run this again.'
      }
    }
    if (-not (Test-Path -LiteralPath $launcher)) {
      Write-Host "There was no command in $bin. If you chose another folder with AGENTBAG_BIN_DIR, delete agentbag there."
    }
    $files = @($launcher, $shim)
    if (Test-Path -LiteralPath $program) {
      foreach ($name in 'node.exe', 'NODE-LICENSE', 'LICENSE') { $files += Join-Path $dir $name }
      $files += $program
      Remove-Leftovers
    }
    foreach ($file in $files) {
      if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force }
    }
    $parents = (Join-Path $env:USERPROFILE '.agentbag'), (Join-Path $env:LOCALAPPDATA 'AgentBag')
    foreach ($folder in @($dir, $bin) + $parents) { Remove-IfEmpty $folder }
    if (-not $env:AGENTBAG_NO_PATH) {
      $userPath = Get-UserPath
      $newPath = Get-PathWithout $userPath $bin
      if ($newPath -cne $userPath) { Set-UserPath $newPath }
      $env:Path = Get-PathWithout $env:Path $bin
    }
    Write-Host 'The agentbag program is off this machine.'
  }

  if ($env:OS -ne 'Windows_NT') {
    throw "This one is for Windows. On macOS and Linux run: curl -fsSL $Site/install.sh | sh"
  }
  if (-not [Environment]::Is64BitProcess) {
    throw 'Open the 64-bit PowerShell and run this again.'
  }
  # 5.1 may offer servers only older ones. 0 leaves it to Windows.
  if ([int][Net.ServicePointManager]::SecurityProtocol -ne 0) {
    [Net.ServicePointManager]::SecurityProtocol =
      [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  }

  $version = Get-Setting 'AGENTBAG_VERSION' $PinnedVersion
  $dir = (Get-Setting 'AGENTBAG_INSTALL_DIR' (Join-Path $env:USERPROFILE '.agentbag\runtime')).TrimEnd('\')
  $bin = (Get-Setting 'AGENTBAG_BIN_DIR' (Join-Path $env:LOCALAPPDATA 'AgentBag\bin')).TrimEnd('\')
  $registry = (Get-Setting 'AGENTBAG_REGISTRY' 'https://registry.npmjs.org').TrimEnd('/')
  $mirror = (Get-Setting 'AGENTBAG_NODE_MIRROR' 'https://nodejs.org/dist').TrimEnd('/')
  $launcher = Join-Path $bin 'agentbag.cmd'
  $shim = Join-Path $bin 'agentbag'
  foreach ($folder in $dir, $bin) {
    if (-not [IO.Path]::IsPathRooted($folder)) { throw "$folder must be a full path." }
  }
  if ($Uninstall) { Uninstall-AgentBag } else { Install-AgentBag }
} $Uninstall.IsPresent
