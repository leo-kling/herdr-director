#!/bin/sh
# Install Director, and Herdr if it is not there:
#
#   curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh
#
# It looks at what this computer has, says what it will install and from where, then asks one question.
# Nothing is changed before you say yes. It never uses sudo. Run it again after a stop: it goes on.
#   --yes    ask nothing (to pass it: curl ... | sh -s -- --yes)
# Everything is in functions, and the last line starts them: a download cut in the middle runs nothing.
set -eu

repository=https://github.com/leo-kling/herdr-director.git
herdr_installer=https://releases.herdr.dev/app/install.sh
guide=https://leok.dev/director/docs/getting-started/
line='curl -fsSL https://raw.githubusercontent.com/leo-kling/herdr-director/main/get.sh | sh'

say() { printf '%s\n' "$@"; } # one line for each argument
stop() { say "$*" >&2; exit 1; }
there() { command -v "$1" >/dev/null 2>&1; }

ask() { # the script itself arrives on stdin, so the answer comes from the terminal
  [ "$yes" = no ] || return 0
  printf '%s [y/N] ' "$1" > /dev/tty
  IFS= read -r answer < /dev/tty || answer=
  case "$answer" in y | Y | yes | Yes | YES) ;; *) return 1 ;; esac
}

at_least() { # at_least 2.50.1 2 31
  major=${1%%.*} rest=${1#*.}
  minor=${rest%%.*}
  [ "$major" -gt "$2" ] || { [ "$major" -eq "$2" ] && [ "$minor" -ge "$3" ]; }
}

number() { sed -n 's/^[^0-9]*\([0-9][0-9]*\.[0-9][0-9.]*\).*/\1/p' | head -n 1; }

# ---- What is there

look_system() {
  [ -n "${HOME:-}" ] || stop "HOME is not set, so there is no place to install Director. Nothing was changed."
  if [ "$(id -u)" = 0 ] && [ -n "${SUDO_USER:-}" ]; then
    stop "Run this line without sudo: Director is installed for you, not for the whole computer. Nothing was changed."
  fi
  case "$(uname -s)" in
    Darwin) system=macos ;;
    Linux) system=linux ;;
    MINGW* | MSYS* | CYGWIN*) stop "Director does not run on Windows, only on macOS and Linux. Nothing was changed." ;;
    *) stop "Director runs on macOS and Linux only. Nothing was changed." ;;
  esac
}

look_tools() { # wanted: the missing ones. old: those that are too old
  wanted='' old=''
  # Without Apple's tools, git and python3 are stand-ins that open a window when they run.
  if [ "$system" = macos ] && ! xcode-select -p >/dev/null 2>&1; then
    for tool in git python3; do
      case "$(command -v "$tool" || true)" in '' | /usr/bin/*) wanted="$wanted $tool" ;; esac
    done
  fi
  for tool in git python3 bash; do
    case "$wanted" in *" $tool"*) continue ;; esac
    if ! there "$tool"; then wanted="$wanted $tool"; continue; fi
    [ "$tool" != bash ] || continue
    version=$("$tool" --version 2>&1 | number)
    case "$tool" in
      git) at_least "${version:-0.0}" 2 31 || old="Git ${version:-?} is too old: Director needs 2.31 or later." ;;
      python3) at_least "${version:-0.0}" 3 9 || old="${old:+$old }Python ${version:-?} is too old: Director needs 3.9 or later." ;;
    esac
  done
}

look_herdr() { # herdr: its version, or nothing
  herdr=''
  if there herdr-app; then
    herdr=$(herdr-app --version 2>/dev/null | number)
    # Such as a Linux without a desktop, which lacks its libraries.
    [ -n "$herdr" ] || stop "Herdr is installed but does not start here: $(herdr-app --version 2>&1 | head -n 1)
Herdr needs a desktop. Install what this line names, then run the same line again.$unchanged"
    at_least "${herdr:-0.0}" 0 2 || { at_least "${herdr:-0.0}" 0 1 && [ "$(printf '%s' "$herdr" | cut -d. -f3)" -ge 21 ]; } ||
      stop "Herdr ${herdr:-?} is too old: Director needs 0.1.21 or later. Update Herdr, then run this line again.$unchanged"
    there hc || stop "Herdr is not finished: open it once, then run this line again.$unchanged"
    return
  fi
  for app in "$HOME/Applications/Herdr.app" "${DIRECTOR_TEST_APPLICATIONS:-/Applications}/Herdr.app"; do
    if [ "$system" = macos ] && [ -e "$app" ]; then
      stop "Herdr is on this Mac but was never opened: open it once, then run this line again. Nothing was changed."
    fi
  done
  machine=$(uname -m)
  # Rosetta says x86_64 on a Mac with an Apple chip.
  if [ "$system" = macos ] && [ "$machine" = x86_64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" != 1 ]; then
    stop "Herdr needs a Mac with an Apple chip, and this one has an Intel processor. Nothing was changed."
  fi
  case "$machine" in
    x86_64 | amd64 | arm64 | aarch64) ;;
    *) stop "Herdr has no version for this processor ($machine). Nothing was changed." ;;
  esac
}

look_director() { # director: the version Herdr has. clone: its folder, which must still be there, or nothing for a package
  director='' clone='' copied=''
  # As from Herdr's gallery: the files were copied, and the installer never ran.
  if grep -q '"id": "director"' "$app_home/mods/director/mod.json" 2>/dev/null && [ ! -e "$app_home/data/director/install.json" ]; then copied='only its files'; fi
  if [ -f "$app_home/data/director/install.json" ] && [ -f "$app_home/mods/director/bin/director-update" ] && there python3 &&
    case "$wanted" in *python3*) false ;; esac; then
    director=$(python3 -I - "$app_home/data/director/install.json" <<'PY' || true
import json, os, sys
info = json.load(open(sys.argv[1], "rb"))
if info.get("package") or os.path.exists(os.path.join(info.get("source") or "", ".git")):
    print(info.get("version") or "?")
    print("" if info.get("package") else info["source"])
PY
    )
    clone=$(say "$director" | sed -n 2p) director=$(say "$director" | sed -n 1p)
  fi
}

is_ours() { [ -e "$folder/.git" ] && [ -f "$folder/install.sh" ] && [ -f "$folder/mods/director/mod.json" ]; }

# ---- What to do

linux_tools() { # the exact command, for the user to run
  if there apt-get; then say "sudo apt-get update && sudo apt-get install -y$wanted"
  elif there dnf; then say "sudo dnf install -y$wanted"
  elif there pacman; then say "sudo pacman -S --needed$(printf '%s' "$wanted" | sed 's/python3/python/')"
  elif there zypper; then say "sudo zypper install -y$wanted"
  else say "your package manager, for:$wanted"; fi
}

screen() {
  say "" "Director adds a team of coding agents to Herdr, an app where they run."
  say "" "On this computer:"
  case "$wanted" in *git* | *python3*) say "  Git and Python   missing" ;; *) say "  Git and Python   ready" ;; esac
  say "  Herdr            ${herdr:-missing}"
  say "  Director         ${director:-${copied:-missing}}"
  say "" "This will:"
  [ -z "$wanted" ] || say "  - open Apple's window that installs Git and Python (Command Line Tools, from Apple)"
  [ -n "$herdr" ] || say "  - install Herdr with its own installer, from $herdr_installer"
  if [ -n "$director" ]; then say "  - look for a newer Director and install it"
  elif is_ours; then say "  - add Director to Herdr, from $folder"
  else say "  - download Director from github.com/leo-kling/herdr-director to $folder, and add it to Herdr"; fi
  [ -z "$copied" ] || say "  - replace the files of Director that Herdr has. If they differ, they are kept in $app_home/data/director/backup"
  say "" "Good to know: by default, the agents that Director starts run commands without asking you, and without a sandbox."
  say "To be asked first: ${guide}#to-be-asked-first" ""
}

apple_tools() {
  xcode-select --install >/dev/null 2>&1 || true
  say "Apple's window is open. Click Install and wait until it says that the software was installed."
  if [ "$yes" = no ]; then
    printf 'Then press Enter here. ' > /dev/tty
    IFS= read -r answer < /dev/tty || true
  fi
  look_tools
  [ -z "$wanted$old" ] || stop "Git and Python are not ready yet. When Apple's window is done, run the same line again: $line"
}

get_herdr() {
  say "Installing Herdr..."
  curl -fsSL "$herdr_installer" -o "$temporary/herdr.sh" || stop "Herdr's installer did not download. Check your connection, then run the same line again."
  sh "$temporary/herdr.sh" || stop "Herdr is not installed: the lines above say why. Then run the same line again."
  look_herdr
  [ -n "$herdr" ] || stop "Herdr's installer has ended, but Herdr is not there. Install it from https://herdr.dev, then run the same line again."
}

last_release() { # sets release and commit: the newest vX.Y.Z that origin itself has on main. A tag made here proves nothing.
  release='' commit=''
  git -C "$1" ls-remote --tags origin 'v*' > "$temporary/tags" 2>/dev/null || return 1
  # An annotated tag has a second line, with ^{}: both lead to its commit.
  sed -n 's|^\([0-9a-f]*\).refs/tags/v\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)\(^{}\)*$|\2 \1|p' "$temporary/tags" |
    sort -t . -k 1,1nr -k 2,2nr -k 3,3nr > "$temporary/releases"
  while read -r number commit; do
    commit=$(git -C "$1" rev-parse --verify --quiet "$commit^{commit}") || continue
    if git -C "$1" merge-base --is-ancestor "$commit" origin/main; then release=v$number; return; fi
  done < "$temporary/releases"
  return 1
}

next_steps() { # herdr-director says the same
  say "" "Director is installed." "" "What to do next:"
  say "  1. Open Herdr. Beside Spaces, click +, then type cd and the folder of your project."
  say "  2. Click + at the end of the tabs and choose Director." "  3. Tell the lead, on the left, what you want." "The guide: $guide"
}

update_director() { # to the last release, never to what main has after it
  tool=$app_home/mods/director/bin/herdr-director
  if [ -z "$clone" ]; then python3 "$tool" update || exit 1; return; fi # a package: it says what to type
  if grep -q '"--release"' "$tool" 2>/dev/null; then python3 "$tool" update --release || exit 1; return; fi
  # A Director from before that option would install the tip of main. The last release has an updater that knows it.
  git -C "$clone" fetch --quiet origin main 2>/dev/null && last_release "$clone" || stop "Director could not ask for its last release from $clone. Check your connection, then run this line again."
  git -C "$clone" show "$commit:mods/director/bin/director-update" > "$temporary/director-update" 2>/dev/null || true
  grep -q '"--release"' "$temporary/director-update" ||
    stop "No release to update to in $clone. Click Update in Director when its bar offers it, or run this line again later."
  said=$(python3 "$temporary/director-update" apply --release) || exit 1
  # herdr-director says the same
  python3 -I -c 'import json, sys
was, now, ahead = map(json.loads(sys.argv[1]).get, ("from", "to", "ahead"))
print(f"Director is left as it is: {sys.argv[2]} is ahead of the last release, {ahead}." if ahead else
      f"Director is up to date: {now}." if was == now else
      f"Director is updated from {was} to {now}.\nIn each open project, click its name in the bar and choose Restart lead.")' "$said" "$clone"
}

get_director() {
  look_director
  if [ -n "$director" ]; then update_director; return; fi
  tool=$folder/mods/director/bin/herdr-director
  if is_ours; then # downloaded before a stop, maybe long ago. Never over changes made there.
    git -C "$folder" fetch --quiet origin main && last_release "$folder" ||
      stop "Director is not installed: its last release could not be checked. Check your connection, then run the same line again."
    { [ -z "$(git -C "$folder" status --porcelain --untracked-files=no)" ] &&
      git -C "$folder" merge --quiet --ff-only --no-overwrite-ignore "$commit" >/dev/null 2>&1; } ||
      stop "$folder has changes of its own, so it cannot be updated. Move that folder, then run the same line again."
    [ "$(git -C "$folder" rev-parse HEAD)" = "$commit" ] ||
      stop "$folder is ahead of the last release, $release, and was left as it is. To install what it holds, run ./install.sh there.
To install the release, move that folder, then run the same line again."
  else
    say "Downloading Director (about 30 MB)..."
    mkdir -p "$(dirname "$folder")"
    for left in "$folder".part*; do # maybe an earlier download that was cut, maybe not: never ours to delete
      [ ! -e "$left" ] || say "$left was already there and stays. If a download that was cut left it, you can delete it."
    done
    part=$(mktemp -d "$folder.part.XXXXXX")
    git clone --quiet --branch main "$repository" "$part/herdr-director" || stop "Director did not download. Check your connection, then run the same line again."
    # The last release, on main: what main has after it is not tested yet.
    last_release "$part/herdr-director" || stop "Director did not download. Check your connection, then run the same line again."
    git -C "$part/herdr-director" reset --quiet --hard "$commit"
    # Under the same name in the folder above: it fails when something took that name meanwhile, and never goes inside it.
    mv "$part/herdr-director" "$(dirname "$folder")/" 2>/dev/null ||
      stop "$folder appeared during the download and was left as it is. If another install is running, wait for its end. Then run the same line again."
  fi
  if [ ! -f "$tool" ]; then # a release from before herdr-director
    bash "$folder/install.sh" > "$temporary/install.txt" || { cat "$temporary/install.txt"; stop "Director is not installed. The lines above say why."; }
    next_steps
    return
  fi
  if [ "$yes" = yes ]; then set -- --yes; else set --; fi
  python3 "$tool" setup --asked "$@" || exit 1
}

main() {
  yes=no unchanged=' Nothing was changed.'
  for option in "$@"; do
    case "$option" in
      --yes) yes=yes ;;
      -h | --help) say "Installs Director, and Herdr if it is not there. --yes: ask nothing." "The guide: $guide"; exit 0 ;;
      *) stop "Unknown option: $option. The only one is --yes." ;;
    esac
  done
  look_system
  # Herdr installs there, and a terminal opened before does not look there yet.
  PATH=$PATH:$HOME/.local/bin
  export PATH
  app_home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
  folder=${XDG_DATA_HOME:-$HOME/.local/share}/herdr-director
  if [ "$yes" = no ] && ! (: < /dev/tty) 2>/dev/null; then
    stop "There is no terminal to ask you in. Run this line in a terminal, or end it with: sh -s -- --yes. Nothing was changed."
  fi
  look_tools
  if [ "$system" = linux ] && [ -n "$wanted" ]; then
    stop "Director needs:$wanted. Install with: $(linux_tools)
Then run this line again. Nothing was changed."
  fi
  [ -z "$old" ] || stop "$old Update, then run this line again. Nothing was changed."
  look_herdr
  look_director
  if [ -z "$director" ] && [ -e "$folder" ] && ! is_ours; then
    stop "$folder is already there and is not Director. Move it, then run this line again. Nothing was changed."
  fi
  screen
  ask "Go on?" || stop "Nothing was changed."
  unchanged=''
  temporary=$(mktemp -d) part=''
  trap 'rm -rf "$temporary" ${part:+"$part"}' EXIT
  trap 'say ""; stop "Stopped. To go on, run the same line again."' INT TERM HUP
  [ -z "$wanted" ] || apple_tools
  [ -n "$herdr" ] || get_herdr
  get_director
}

main "$@"
