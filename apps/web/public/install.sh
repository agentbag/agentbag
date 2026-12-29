#!/bin/sh
# Installs the AgentBag command line tool on macOS and Linux:
#
#   curl -fsSL https://agentbag.dev/install.sh | sh
#
# and takes it off again:
#
#   curl -fsSL https://agentbag.dev/install.sh | sh -s -- --uninstall
#
# It needs no administrator rights. It uses the Node.js you have, or fetches the
# official one for this tool alone. It says what it will do before it does it.
#
# Settings, all optional, as environment variables:
#   AGENTBAG_VERSION      another version of the tool
#   AGENTBAG_INSTALL_DIR  where the program goes      (~/.agentbag/runtime)
#   AGENTBAG_BIN_DIR      where the command goes      (~/.local/bin)
#   AGENTBAG_NO_PATH=1    leave the PATH alone
#   AGENTBAG_REGISTRY     another npm registry        (https://registry.npmjs.org)
#   AGENTBAG_NODE_MIRROR  another source of Node.js   (https://nodejs.org/dist)

set -eu

# >>> pins, updated with each release
PINNED_VERSION='0.2.0'
PINNED_INTEGRITY='sha512-ou+yzgVjMCKwDbNr0hSlNRYrOYftnDEPpKnttvc63BIZPv1f8A7LcHSN6EoV2fuSeupXEeJ85ECYruxZp8gfEw=='
NODE_VERSION='26.15.1'
node_sha256() {
  case $1 in
    darwin-arm64) echo 61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515 ;;
    darwin-x64) echo e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32 ;;
    linux-arm64) echo 445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    linux-x64) echo 1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
    linux-x64-musl) echo c73d3bc92ade871b5d7a1f325deb7ea411503b3b7094b71833f7562a5b7bf0dd ;;
  esac
}
# <<< pins

# What `engines` in the tool's package.json asks for.
NODE_MAJOR=22
NODE_MINOR=12

SITE='https://agentbag.dev'
MARK='added by the AgentBag installer'
LAUNCHER_MARK='Starts AgentBag. Written by its installer.'

say() { printf '%s\n' "$*"; }
stop() {
  printf 'agentbag: %s\n' "$*" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }

# A path as people write it.
short() {
  case $1 in
    "$HOME"/*) printf '~%s' "${1#"$HOME"}" ;;
    *) printf '%s' "$1" ;;
  esac
}

# A text as one word for a shell.
quoted() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# fetch <address> <file>, with a second try. The shell opens the file, because a
# curl from snap may not write to hidden folders.
fetch() { fetch_once "$@" || { sleep 1 && fetch_once "$@"; }; }
fetch_once() {
  case $1 in
    https://*) only='=https' ;;
    *) only='=http,https' ;;
  esac
  if has curl; then
    curl --fail --silent --show-error --location --proto "$only" \
      --proto-redir "$only" --connect-timeout 20 \
      --speed-limit 1000 --speed-time 30 "$1" >"$2"
  else
    # It has no option for this, so its record of the answers is looked at.
    wget -S -O - "$1" >"$2" 2>"$2.log" || return 1
    if [ "$only" = '=https' ] && grep -qi '^ *location: *http:' "$2.log"; then
      return 1
    fi
  fi
}

sha256_of() {
  if has sha256sum; then
    sha256sum <"$1" | cut -d ' ' -f 1
  elif has shasum; then
    shasum -a 256 <"$1" | cut -d ' ' -f 1
  else
    openssl dgst -sha256 -r <"$1" | cut -d ' ' -f 1
  fi
}

# The full path of a Node.js on the PATH that the tool can run on. A version
# manager puts a stand-in there, so Node itself says where it is.
find_node() {
  has node || return 1
  node -e '
    const [major, minor] = process.versions.node.split(".").map(Number)
    const [wantMajor, wantMinor] = process.argv.slice(1).map(Number)
    const isNew = major > wantMajor || (major === wantMajor && minor >= wantMinor)
    if (process.versions.bun || !isNew) process.exit(1)
    console.log(process.execPath)
  ' "$NODE_MAJOR" "$NODE_MINOR" 2>/dev/null
}

find_platform() {
  system=$(uname -s)
  machine=$(uname -m)
  case $system in
    Darwin)
      system=darwin
      # A terminal that runs under Rosetta calls an Apple chip x86_64.
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
        machine=arm64
      fi
      ;;
    Linux) system=linux ;;
    MINGW* | MSYS* | CYGWIN*)
      stop "This one is for macOS and Linux. In PowerShell run: irm $SITE/install.ps1 | iex"
      ;;
    *) stop "There is no Node.js to fetch for $system. Install Node.js $NODE_MAJOR.$NODE_MINOR or newer yourself and run this again." ;;
  esac
  case $machine in
    x86_64 | amd64) machine=x64 ;;
    arm64 | aarch64) machine=arm64 ;;
  esac
  platform=$system-$machine
  if [ "$system" = linux ]; then
    # Alpine and the like have another C library.
    if ldd /bin/sh 2>&1 | grep -q musl; then platform=$platform-musl; fi
  fi
  if [ -z "$(node_sha256 "$platform")" ]; then
    stop "There is no Node.js to fetch for $platform. Install Node.js $NODE_MAJOR.$NODE_MINOR or newer with your package manager and run this again."
  fi
}

# The file that a new terminal of this user reads.
find_profile() {
  # A container may not say which shell its user has.
  shell=${SHELL:-}
  case ${shell##*/} in
    zsh) profile=${ZDOTDIR:-$HOME}/.zshrc ;;
    fish) profile=${XDG_CONFIG_HOME:-$HOME/.config}/fish/conf.d/agentbag.fish ;;
    bash)
      profile=$HOME/.bashrc
      if [ "$(uname -s)" = Darwin ]; then
        # Terminals on macOS read the first of these that is there.
        profile=$HOME/.bash_profile
        for file in .bash_profile .bash_login .profile; do
          if [ -f "$HOME/$file" ]; then
            profile=$HOME/$file
            break
          fi
        done
      fi
      ;;
    *) profile=$HOME/.profile ;;
  esac
}

path_line() {
  case $profile in
    *.fish) say "fish_add_path -g $(quoted "$bin") # $MARK" ;;
    *) say "export PATH=$(quoted "$bin"):\"\$PATH\" # $MARK" ;;
  esac
}
add_to_path() {
  if [ -f "$profile" ] && LC_ALL=C grep -qxF "$(path_line)" "$profile"; then return; fi
  if ! (write_profile) 2>/dev/null; then
    say "$(short "$profile") cannot be written. Add $bin to your PATH yourself."
    profile=
  fi
}
write_profile() {
  mkdir -p "$(dirname "$profile")"
  if [ -f "$profile" ]; then
    # Its last line may have no end.
    if [ -n "$(tail -c 1 "$profile")" ]; then echo >>"$profile"; fi
  fi
  path_line >>"$profile"
}

# A file of that name that is not ours is never touched.
check_launcher() {
  if [ -e "$launcher" ] || [ -L "$launcher" ]; then
    if ! grep -q "$LAUNCHER_MARK" "$launcher" 2>/dev/null; then
      stop "$(short "$launcher") is there already and did not come from this installer. If npm put it there, run: npm uninstall --global agentbag"
    fi
  fi
}

# The same for the folder of the program, which may be one that the user chose.
check_folder() {
  if [ -e "$dir/agentbag.mjs" ] || [ ! -d "$dir" ]; then return; fi
  for file in "$dir"/* "$dir"/.[!.]*; do
    case ${file##*/} in
      '*' | '.[!.]*' | .new.*) ;;
      *) stop "$(short "$dir") holds other files. Choose an empty folder." ;;
    esac
  done
}

write_launcher() {
  cat >"$1" <<EOF
#!/bin/sh
# $LAUNCHER_MARK
node=$(quoted "$node")
# Only in folders with a full path, not in the one that is open.
find_node() {
  set -f
  IFS=:
  for folder in \$PATH; do
    case \$folder in
      /*) if [ -f "\$folder/node" ] && [ -x "\$folder/node" ]; then
        printf '%s\n' "\$folder/node"
        return
      fi ;;
    esac
  done
  return 1
}
if [ ! -x "\$node" ]; then
  node=\$(find_node) || {
    echo 'agentbag: Node.js is gone. Run: curl -fsSL $SITE/install.sh | sh' >&2
    exit 1
  }
fi
exec "\$node" $(quoted "$dir/agentbag.mjs") "\$@"
EOF
  chmod 755 "$1"
}

# The PATH without the folders that depend on where this runs, which could hold
# anybody's programs.
full_paths() {
  set -f
  IFS=:
  for folder in $PATH; do
    case $folder in /*) printf '%s:' "$folder" ;; esac
  done
}

clean_up() {
  if [ -n "${stage:-}" ]; then rm -rf "$stage"; fi
  # Only when they are empty.
  if [ -n "${dir:-}" ]; then
    rmdir "$dir" "$HOME/.agentbag" 2>/dev/null || true
  fi
}

install_node() {
  name=node-v$NODE_VERSION-$platform
  say "Downloading Node.js $NODE_VERSION..."
  fetch "$mirror/v$NODE_VERSION/$name.tar.gz" "$stage/node.tar.gz" ||
    stop "Node.js could not be downloaded. Nothing was installed. Try again."
  if [ "$(sha256_of "$stage/node.tar.gz")" != "$(node_sha256 "$platform")" ]; then
    stop "The downloaded Node.js is not the one that was expected (wrong checksum). Nothing was installed."
  fi
  # Without the owner in the archive, which counts when root runs this.
  tar -xzof "$stage/node.tar.gz" -C "$stage" "$name/bin/node" "$name/LICENSE"
  mv "$stage/$name/bin/node" "$stage/node"
  mv "$stage/$name/LICENSE" "$stage/NODE-LICENSE"
  "$stage/node" --version >/dev/null ||
    stop "Node.js $NODE_VERSION does not run on this system. Nothing was installed. Install Node.js $NODE_MAJOR.$NODE_MINOR or newer with your package manager and run this again."
}

install_package() {
  say "Downloading agentbag $version..."
  fetch "$registry/agentbag/$version" "$stage/package.json" ||
    stop "agentbag $version could not be found on $registry. Nothing was installed."
  tarball=$("$run" -e '
    const [file, registry] = process.argv.slice(1)
    const { dist } = JSON.parse(require("node:fs").readFileSync(file, "utf8"))
    if (registry.startsWith("https:") && !dist.tarball.startsWith("https:"))
      throw new Error("The package is not served over https")
    console.log(dist.tarball)
  ' "$stage/package.json" "$registry") ||
    stop "The answer of $registry could not be read. Nothing was installed."
  fetch "$tarball" "$stage/package.tgz" ||
    stop "agentbag $version could not be downloaded. Nothing was installed. Try again."

  pinned=
  if [ "$version" = "$PINNED_VERSION" ]; then pinned=$PINNED_INTEGRITY; fi
  "$run" -e '
    const [metadata, tarball, pinned] = process.argv.slice(1)
    const { readFileSync } = require("node:fs")
    const { createHash } = require("node:crypto")
    const { dist } = JSON.parse(readFileSync(metadata, "utf8"))
    const hash = createHash("sha512").update(readFileSync(tarball))
    const found = `sha512-${hash.digest("base64")}`
    const isRight = found === dist.integrity && (!pinned || found === pinned)
    process.exit(isRight ? 0 : 1)
  ' "$stage/package.json" "$stage/package.tgz" "$pinned" ||
    stop "The downloaded agentbag is not the one that was published (wrong checksum). Nothing was installed."

  tar -xzof "$stage/package.tgz" -C "$stage" package/dist/index.js package/LICENSE
  mv "$stage/package/dist/index.js" "$stage/agentbag.mjs"
  mv "$stage/package/LICENSE" "$stage/LICENSE"
  if [ "$("$run" "$stage/agentbag.mjs" --version)" != "agentbag $version" ]; then
    stop "agentbag $version does not start here. Nothing was installed."
  fi
}

install() {
  version=${AGENTBAG_VERSION:-$PINNED_VERSION}
  case $version in
    *[!0-9A-Za-z.+-]*) stop "$version is not a version." ;;
  esac
  if [ "$version" = "$PINNED_VERSION" ] && [ -z "$PINNED_INTEGRITY" ]; then
    stop "This installer has no checksum for agentbag $version, so it cannot check it. Nothing was installed."
  fi
  if ! has curl && ! has wget; then stop "curl or wget is needed."; fi
  has tar || stop "tar is needed."
  check_launcher
  check_folder

  # Ours stays in use once it is there: the session hooks start it by its path.
  needs_node=
  if [ -x "$dir/node" ]; then
    node=$dir/node
    if [ "$("$node" --version 2>/dev/null)" != "v$NODE_VERSION" ]; then needs_node=1; fi
  elif node=$(find_node); then
    :
  else
    node=$dir/node
    needs_node=1
  fi
  if [ -n "$needs_node" ]; then find_platform; fi

  profile=
  case :$PATH: in
    *:"$bin":*) ;;
    *) if [ -z "${AGENTBAG_NO_PATH:-}" ]; then find_profile; fi ;;
  esac

  say "AgentBag $version. This will, for your user only:"
  if [ -n "$needs_node" ]; then
    say "  - download Node.js $NODE_VERSION from ${mirror#*://} (about 60 MB), for this tool alone"
  elif [ "$node" != "$dir/node" ]; then
    say "  - use the Node.js you have, $(short "$node")"
  fi
  say "  - download agentbag from ${registry#*://} and check it"
  say "  - put it in $(short "$dir")"
  say "  - add the command $(short "$launcher")"
  if [ -n "$profile" ]; then
    say "  - add $(short "$bin") to your PATH, with one line in $(short "$profile")"
  fi
  say "It reads none of your files. Nothing syncs before you run: agentbag setup"
  say

  # Everything is made ready in a folder of its own and moved at the end, so
  # that a run that is cut off changes nothing.
  (umask 077 && mkdir -p "$dir")
  rm -rf "$dir"/.new.*
  stage=$(mktemp -d "$dir/.new.XXXXXX")
  run=$node
  if [ -n "$needs_node" ]; then
    install_node
    run=$stage/node
  fi
  install_package
  write_launcher "$stage/launcher"

  mkdir -p "$bin"
  # First, since it marks the folder as ours.
  mv -f "$stage/agentbag.mjs" "$dir/agentbag.mjs"
  if [ -n "$needs_node" ]; then
    mv -f "$stage/node" "$dir/node"
    mv -f "$stage/NODE-LICENSE" "$dir/NODE-LICENSE"
  fi
  mv -f "$stage/LICENSE" "$dir/LICENSE"
  mv -f "$stage/launcher" "$launcher"
  # The copy that the session hooks start, when this machine is set up.
  if [ -f "$HOME/.agentbag/bin/agentbag.mjs" ]; then
    cp "$dir/agentbag.mjs" "$stage/hooks.mjs"
    mv -f "$stage/hooks.mjs" "$HOME/.agentbag/bin/agentbag.mjs"
  fi
  if [ -n "$profile" ]; then add_to_path; fi

  say "Installed. Next:"
  found=$(command -v agentbag || true)
  if [ "$found" = "$launcher" ]; then
    say "  agentbag setup"
  elif [ -n "$profile" ]; then
    say "  open a new terminal and run: agentbag setup"
  else
    say "  $(short "$launcher") setup"
  fi
  if [ -n "$found" ] && [ "$found" != "$launcher" ]; then
    say "Another agentbag comes first on your PATH: $found"
  fi
  say "To update, run the installer again. To remove it all:"
  say "  curl -fsSL $SITE/install.sh | sh -s -- --uninstall"
  if [ -n "${AGENTBAG_INSTALL_DIR:-}${AGENTBAG_BIN_DIR:-}" ]; then
    say "with the same AGENTBAG_INSTALL_DIR and AGENTBAG_BIN_DIR as now."
  fi
}

uninstall() {
  check_launcher
  program=$dir/agentbag.mjs
  if [ ! -e "$launcher" ] && [ ! -e "$program" ]; then
    stop "There is no agentbag in $(short "$dir")."
  fi
  # Takes back what it wrote for the agents, which would look for it otherwise.
  if [ -f "$HOME/.agentbag/config.json" ] || [ -f "$HOME/.agentbag/ledger.json" ]; then
    if [ ! -e "$program" ]; then
      stop "The program is not in $(short "$dir"), so nothing was removed. Run this with the AGENTBAG_INSTALL_DIR of the install."
    fi
    node=$dir/node
    if [ ! -x "$node" ]; then
      node=$(find_node) ||
        stop "Node.js is gone, so nothing was removed. Run the installer once more, then this."
    fi
    "$node" "$program" uninstall ||
      stop "Not all could be taken back, so the program stays. Look at the lines above, then run this again."
  fi
  if [ -e "$program" ]; then
    rm -f "$dir/node" "$dir/NODE-LICENSE" "$dir/LICENSE" "$program"
    rm -rf "$dir"/.new.*
  fi
  if [ ! -e "$launcher" ]; then
    say "There was no command in $(short "$bin"). If you chose another folder with AGENTBAG_BIN_DIR, delete agentbag there."
  fi
  rm -f "$launcher"
  # Other programs may be there by now, and need the PATH too.
  if [ -z "$(ls -A "$bin" 2>/dev/null)" ]; then remove_from_path; fi
  say "The agentbag program is off this machine. Open a new terminal before you install it again."
}

remove_from_path() {
  find_profile
  if [ ! -f "$profile" ] || ! grep -q "$MARK" "$profile"; then return; fi
  rest=$(mktemp)
  # Byte by byte, since a profile may hold text in any encoding. Written into
  # the same file, which may be a link.
  if ! { LC_ALL=C sed "/$MARK/d" "$profile" >"$rest" && cat "$rest" >"$profile"; } 2>/dev/null; then
    say "$(short "$profile") cannot be written. Take the line with \"$MARK\" out yourself."
  fi
  rm -f "$rest"
  case $profile in *.fish) rm -f "$profile" ;; esac
}

main() {
  if [ -z "${HOME:-}" ]; then stop "HOME is not set."; fi
  PATH=$(full_paths)
  PATH=${PATH%:}
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    stop "Run this without sudo. It installs for your own user."
  fi
  dir=${AGENTBAG_INSTALL_DIR:-$HOME/.agentbag/runtime}
  bin=${AGENTBAG_BIN_DIR:-$HOME/.local/bin}
  case $dir$bin in *'
'*) stop "A folder has a line break in its name." ;; esac
  case $dir in /*) ;; *) stop "AGENTBAG_INSTALL_DIR must be a full path." ;; esac
  case $bin in /*) ;; *) stop "AGENTBAG_BIN_DIR must be a full path." ;; esac
  launcher=$bin/agentbag
  registry=${AGENTBAG_REGISTRY:-https://registry.npmjs.org}
  registry=${registry%/}
  mirror=${AGENTBAG_NODE_MIRROR:-https://nodejs.org/dist}
  mirror=${mirror%/}
  trap clean_up EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP
  case ${1:-} in
    '') install ;;
    --uninstall) uninstall ;;
    *) stop "Unknown option $1. The only one is --uninstall." ;;
  esac
}

# On the last line, so that half a script does nothing.
main "$@"
