#!/bin/sh

set -eu

repository="aryan-mann/promi"

if [ -t 1 ]; then
  terminal_output=1
else
  terminal_output=0
fi
if [ "$terminal_output" -eq 1 ] && [ -z "${NO_COLOR:-}" ]; then
  accent="$(printf '\033[36m')"
  success="$(printf '\033[32m')"
  danger="$(printf '\033[31m')"
  bold="$(printf '\033[1m')"
  dim="$(printf '\033[2m')"
  reset="$(printf '\033[0m')"
else
  accent=""
  success=""
  danger=""
  bold=""
  dim=""
  reset=""
fi

# Show paths under the home directory as ~/... so messages stay short.
tidy_path() {
  case "$1" in
    "$HOME"/*) printf '~/%s' "${1#"$HOME"/}" ;;
    *) printf '%s' "$1" ;;
  esac
}

fail() {
  printf '%s=>%s %s\n' "$danger" "$reset" "$1" >&2
  exit 1
}

step() {
  printf '%s=>%s %s\n' "$accent" "$reset" "$1"
}

plugin_repositories=""
rollback=0
authenticated=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --authenticated)
      authenticated=1
      shift
      ;;
    --rollback)
      rollback=1
      shift
      ;;
    --with)
      [ "$#" -ge 2 ] || fail "--with requires OWNER/REPO."
      case "$2" in
        ''|*[!A-Za-z0-9._/-]*|*/*/*|/*|*/|.*|*/.*) fail "--with requires a GitHub OWNER/REPO, not a URL or path." ;;
        */*) ;;
        *) fail "--with requires OWNER/REPO." ;;
      esac
      plugin_repositories="$plugin_repositories $2"
      shift 2
      ;;
    -h|--help)
      printf 'Usage: install.sh [--authenticated] [--with OWNER/REPO]...\n       install.sh --rollback\n\n'
      printf 'An upgrade keeps the replaced release; --rollback switches back to it without a download.\n'
      printf 'Requires Node >=22.19 and curl for anonymous public releases. --authenticated uses logged-in gh for private releases; --with requires authenticated gh and Git.\n'
      printf 'Needs about 600 MB free. Unpacks beside the install (PROMI_INSTALL_DIR, default ~/.local/share/promi), or in TMPDIR when set.\n'
      printf 'Only request repositories you trust: plugins may execute code at startup/Reload.\n'
      printf 'Existing manual clones are never overwritten; managed reruns keep the installed revision.\n'
      exit 0
      ;;
    *) fail "Unknown argument: $1. Use --help for usage." ;;
  esac
done

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "Promi supports macOS and Linux." ;;
esac

case "$(uname -m)" in
  arm64|aarch64) architecture="arm64" ;;
  x86_64|amd64) architecture="x64" ;;
  *) fail "Promi does not support this architecture: $(uname -m)" ;;
esac

install_root="${PROMI_INSTALL_DIR:-$HOME/.local/share/promi}"
destination="$install_root/current"
previous="$install_root/previous"

release_version() {
  if [ -f "$1/VERSION" ]; then tr -d '\n' < "$1/VERSION"; else printf 'unknown'; fi
}

# A running Promi resolves workers and extensions from its install directory, so swapping it
# underneath breaks the next command or reload. Match any process launched from that directory.
promi_is_running() {
  [ -d "$destination" ] || return 1
  # Passed through the environment: awk's own arguments would otherwise match itself.
  # promi upgrade runs this script from the installed release, so it names its own process to skip.
  ps -eo pid=,args= 2>/dev/null | PROMI_INSTALLED_AT="$destination/" PROMI_INSTALLED_REAL="$(cd "$destination" && pwd -P)/" awk '
    $1 == ENVIRON["PROMI_UPGRADE_PID"] { next }
    index($0, ENVIRON["PROMI_INSTALLED_AT"]) || index($0, ENVIRON["PROMI_INSTALLED_REAL"]) { found = 1 }
    END { exit found ? 0 : 1 }'
}

refuse_while_running() {
  if promi_is_running; then
    fail "Promi is running from $destination. Stop Promi first (promi stop, or Ctrl-C where promi start is running), then rerun."
  fi
}

if [ "$rollback" -eq 1 ]; then
  [ -z "$plugin_repositories" ] || fail "--rollback cannot be combined with --with."
  [ -d "$previous" ] || fail "There is no previous Promi release to roll back to in $install_root."
  [ -d "$destination" ] || fail "There is no current Promi release in $install_root."
  refuse_while_running
  swap="$install_root/.rollback.$$"
  mv "$destination" "$swap"
  mv "$previous" "$destination" || { mv "$swap" "$destination"; fail "Rollback failed; the current release is unchanged."; }
  mv "$swap" "$previous"
  printf '%s=>%s Rolled back to Promi %s (%s is kept as the previous release).\n' "$success" "$reset" "$(release_version "$destination")" "$(release_version "$previous")"
  [ -n "${PROMI_UPGRADE_PID:-}" ] || printf 'Start Promi again (promi start or promi start:bg) to run it.\n'
  exit 0
fi

refuse_while_running

for command_name in awk mktemp node sleep tar; do
  command -v "$command_name" >/dev/null 2>&1 || fail "Required command is missing: $command_name"
done

node -e '
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 19)) process.exit(1);
' || fail "Node 22.19 or newer is required. Install a supported Node version and retry."

if [ "$authenticated" -eq 1 ] || [ -n "$plugin_repositories" ]; then
  command -v gh >/dev/null 2>&1 || fail "Authenticated access requires GitHub CLI (gh)."
  gh auth status --hostname github.com >/dev/null 2>&1 || fail "GitHub CLI is not authenticated for github.com. Run gh auth login and retry."
fi
if [ "$authenticated" -eq 0 ]; then
  command -v curl >/dev/null 2>&1 || fail "Anonymous installation requires curl."
fi
if [ -n "$plugin_repositories" ]; then
  command -v git >/dev/null 2>&1 || fail "Git is required when using --with. Install Git and retry."
fi

version="${PROMI_VERSION:-latest}"
node -e 'if (process.argv[1].trim() !== process.argv[1] || !/^(latest|v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)$/.test(process.argv[1])) process.exit(1)' -- "$version" || fail "PROMI_VERSION must be latest or a version tag such as v1.2.3."

asset="promi-$platform-$architecture.tar.gz"
bin_root="${PROMI_BIN_DIR:-$HOME/.local/bin}"
staged="$install_root/.install.$$"
backup="$install_root/.previous.$$"

# Room for the download plus the unpacked release (about 100 MB and 360 MB across 29,000 files),
# with headroom; the replaced release is kept until the new one is in place.
work_kib=614400
install_kib=460800
release_files=40000

free_kib() {
  df -Pk "$1" 2>/dev/null | awk 'NR == 2 && $4 ~ /^[0-9]+$/ { print $4 }'
}

# Free inodes, or nothing when the filesystem doesn't count them (btrfs and some others report 0).
free_files() {
  df -Pi "$1" 2>/dev/null | awk '
    NR == 1 { for (i = 1; i <= NF; i++) { name = tolower($i); if (name == "ifree") free = i; if (name == "iused") used = i } }
    NR == 2 && free && used && $free ~ /^[0-9]+$/ && $used ~ /^[0-9]+$/ && ($free + $used) > 0 { print $free }'
}

filesystem_of() {
  df -P "$1" 2>/dev/null | awk 'NR == 2 { print $1 }'
}

# Refuse before downloading rather than failing halfway through unpacking.
require_room() {
  room_kib="$(free_kib "$1")"
  if [ -n "$room_kib" ] && [ "$room_kib" -lt "$2" ]; then
    fail "Promi needs about $(($2 / 1024)) MB free in $(tidy_path "$1"), but only $((room_kib / 1024)) MB is free. Free some space, or set $4 to a folder on a roomier disk, then rerun."
  fi
  room_files="$(free_files "$1")"
  if [ -n "$room_files" ] && [ "$room_files" -lt "$3" ]; then
    fail "Promi unpacks about 29,000 files, but $(tidy_path "$1") has room for only $room_files more. Delete unused files there, or set $4 to a folder on another disk, then rerun."
  fi
}

temporary=""
download_pid=""
plugin_stage=""
plugin_lock=""

cleanup() {
  if [ -n "$download_pid" ] && kill -0 "$download_pid" 2>/dev/null; then
    kill "$download_pid" 2>/dev/null || true
    wait "$download_pid" 2>/dev/null || true
  fi
  if [ -n "$temporary" ]; then rm -rf "$temporary"; fi
  if [ -n "$plugin_stage" ]; then rm -rf "$plugin_stage"; fi
  if [ -n "$plugin_lock" ]; then rmdir "$plugin_lock" 2>/dev/null || true; fi
  if [ -e "$staged" ] || [ -L "$staged" ]; then rm -rf "$staged"; fi
  if [ -e "$backup" ] || [ -L "$backup" ]; then
    if [ ! -e "$destination" ] && [ ! -L "$destination" ]; then
      mv "$backup" "$destination"
    else
      rm -rf "$backup"
    fi
  fi
  # A failed first install leaves nothing behind.
  if [ "${created_root:-0}" -eq 1 ]; then rmdir "$install_root" 2>/dev/null || true; fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Unpack on the install disk: /tmp is often a small RAM disk on Linux, and a same-disk rename makes
# the final swap instant. An explicit TMPDIR is honoured.
mkdir -p "$install_root" || fail "Cannot create $(tidy_path "$install_root"). Set PROMI_INSTALL_DIR to a writable folder."
created_root=0
[ -n "$(ls -A "$install_root" 2>/dev/null)" ] || created_root=1
if [ -n "${TMPDIR:-}" ] && [ -d "$TMPDIR" ]; then
  work_root="${TMPDIR%/}"
  require_room "$work_root" "$work_kib" "$release_files" TMPDIR
  if [ "$(filesystem_of "$work_root")" != "$(filesystem_of "$install_root")" ]; then
    require_room "$install_root" "$install_kib" "$release_files" PROMI_INSTALL_DIR
  fi
else
  work_root="$install_root"
  require_room "$work_root" "$work_kib" "$release_files" PROMI_INSTALL_DIR
fi
temporary="$(mktemp -d "$work_root/.promi-install.XXXXXX")" || fail "Cannot create a working folder in $(tidy_path "$work_root")."

archive="$temporary/$asset"
checksum_file="$temporary/$asset.sha256"
download_log="$temporary/download.log"

# Anonymous requests never consult curl configuration or forward credentials. GitHub's
# HTTPS asset redirects are allowed; authentication is exclusively delegated to gh.
public_download() {
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 30 --max-time 600 --output "$2" "$1"
}
release_api() {
  if [ "$authenticated" -eq 1 ]; then
    gh api --hostname github.com "repos/$repository/$1" > "$2"
  else
    public_download "https://api.github.com/repos/$repository/$1" "$2"
  fi
}
release_download() {
  endpoint="releases/latest"
  [ "$version" = latest ] || endpoint="releases/tags/$version"
  release_api "$endpoint" "$temporary/release.json" || return 1
  node - "$temporary/release.json" "$version" "$asset" "$repository" > "$temporary/tag" <<'RELEASE_METADATA'
const fs = require('node:fs');
try {
  const [file, wanted, asset, repository] = process.argv.slice(2);
  if (fs.statSync(file).size > 2000000) throw Error();
  const release = JSON.parse(fs.readFileSync(file, 'utf8'));
  const tag = release.tag_name;
  if (typeof tag !== 'string' || tag.trim() !== tag || !/^v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(tag) ||
      release.draft !== false || typeof release.prerelease !== 'boolean' ||
      (wanted === 'latest' ? release.prerelease : tag !== wanted) || !Array.isArray(release.assets)) throw Error();
  for (const name of [asset, `${asset}.sha256`]) {
    const matches = release.assets.filter(item => item?.name === name);
    if (matches.length !== 1 || matches[0].state !== 'uploaded' ||
        matches[0].browser_download_url !== `https://github.com/${repository}/releases/download/${tag}/${name}` ||
        (matches[0].digest != null && !/^sha256:[a-f0-9]{64}$/.test(matches[0].digest))) throw Error();
  }
  console.log(tag);
} catch { console.error('Invalid release metadata or missing native release assets.'); process.exit(1); }
RELEASE_METADATA
  [ "$?" -eq 0 ] || return 1
  tag="$(tr -d '\n' < "$temporary/tag")"
  release_api "commits/$tag" "$temporary/commit.json" || return 1
  if [ "$authenticated" -eq 1 ]; then
    gh release download "$tag" --repo "$repository" --pattern "$asset" --pattern "$asset.sha256" --dir "$temporary" --clobber
  else
    public_download "https://github.com/$repository/releases/download/$tag/$asset" "$archive" || return 1
    public_download "https://github.com/$repository/releases/download/$tag/$asset.sha256" "$checksum_file"
  fi
}

render_progress() {
  frame="$1"
  width=24
  block=6
  travel=$((width - block + 1))
  start=$((frame % travel))
  index=0
  bar=""
  while [ "$index" -lt "$width" ]; do
    if [ "$index" -ge "$start" ] && [ "$index" -lt $((start + block)) ]; then
      bar="${bar}="
    else
      bar="${bar} "
    fi
    index=$((index + 1))
  done
  printf '\r   %s[%s]%s' "$accent" "$bar" "$reset"
}

# Keep this helper embedded: the installer is downloaded, inspected, then run as one file.
cat > "$temporary/plugins.mjs" <<'PLUGIN_HELPER'
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

const [phase, root, stage, ...repositories] = process.argv.slice(2);
const paint = code => process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m` : '';
const [accent, dim, reset] = [paint(36), paint(2), paint(0)];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exists = path => {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
function git(args, cwd, githubAuth = false) {
  const credentials = githubAuth ? ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'] : [];
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...credentials, ...args], {
    cwd, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never',
      GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oConnectTimeout=15 -oStrictHostKeyChecking=yes' },
  }).trim();
}
function containedJson(directory, path) {
  const actual = realpathSync(path);
  const local = relative(realpathSync(directory), actual);
  if (local.startsWith(`..${sep}`) || local === '..' || resolve(actual) === resolve(directory) ||
      !lstatSync(path).isFile()) throw new Error(`Expected a contained regular JSON file: ${path}`);
  if (lstatSync(path).size > 1_000_000) throw new Error(`JSON file is too large: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}
const promiFields = ['displayName', 'category', 'defaultEnabled', 'package', 'tools', 'configuration', 'contributions',
  'stylesheet', 'mcp', 'dataVersion', 'apiVersion'];
const promiApiVersion = 1;
function manifest(directory) {
  const value = containedJson(directory, join(directory, 'plugin.json'));
  const fields = ['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'];
  if (!object(value) || value.$schema !== 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json' ||
      typeof value.name !== 'string' || value.name.length > 64 ||
      !/^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(value.name) ||
      Object.keys(value).some(key => !fields.includes(key))) throw new Error(`Invalid Agent Plugins 1.0 manifest in ${directory}`);
  for (const key of ['version', 'description', 'homepage', 'repository', 'license']) {
    if (value[key] !== undefined && typeof value[key] !== 'string') throw new Error(`Invalid manifest ${key}`);
  }
  if (value.author !== undefined && (!object(value.author) || Object.entries(value.author).some(([key, field]) =>
    !['name', 'email', 'url'].includes(key) || typeof field !== 'string'))) throw new Error('Invalid manifest author');
  if (value.keywords !== undefined && (!Array.isArray(value.keywords) || value.keywords.some(key => typeof key !== 'string')))
    throw new Error('Invalid manifest keywords');
  if (value.extensions !== undefined && (!object(value.extensions) || Object.values(value.extensions).some(extension => !object(extension))))
    throw new Error('Invalid manifest extensions');
  // Promi checks every com.promi field itself when it loads; this catches what would make the install unusable.
  const promi = value.extensions?.['com.promi'];
  if (promi === undefined) return { name: value.name, sources: [] };
  const unknown = Object.keys(promi).find(key => !promiFields.includes(key));
  if (unknown) throw new Error(`Invalid com.promi field ${unknown} in ${value.name}`);
  if (promi.apiVersion !== undefined && (!Number.isInteger(promi.apiVersion) || promi.apiVersion < 1))
    throw new Error(`Invalid com.promi.apiVersion in ${value.name}`);
  if (promi.apiVersion > promiApiVersion)
    throw new Error(`${value.name} needs Promi plugin API ${promi.apiVersion}; this installer supports ${promiApiVersion}`);
  for (const [key, limit] of [['displayName', 120], ['category', 80]]) {
    if (promi[key] !== undefined && (typeof promi[key] !== 'string' || !promi[key].length || promi[key].length > limit))
      throw new Error(`Invalid com.promi.${key} in ${value.name}`);
  }
  if (promi.defaultEnabled !== undefined && typeof promi.defaultEnabled !== 'boolean')
    throw new Error(`Invalid com.promi.defaultEnabled in ${value.name}`);
  if (promi.mcp !== undefined && (!object(promi.mcp) || Object.entries(promi.mcp).some(([key, server]) =>
      !key.length || !object(server) || Object.keys(server).some(field => !['oauthClientId', 'lifecycle'].includes(field)) ||
      (server.oauthClientId !== undefined && (typeof server.oauthClientId !== 'string' || !server.oauthClientId.length ||
        server.oauthClientId.length > 500)) ||
      (server.lifecycle !== undefined && !['lazy', 'eager', 'keep-alive', 'lazy-keep-alive'].includes(server.lifecycle)))))
    throw new Error(`Invalid com.promi.mcp in ${value.name}`);
  const source = typeof promi.package === 'string' ? promi.package : promi.package?.source;
  if (promi.package !== undefined && typeof source !== 'string') throw new Error(`Invalid com.promi.package in ${value.name}`);
  if (typeof source === 'string' && source.startsWith('.') &&
      (!source.startsWith('./com.promi/') || source.split('/').slice(1).some(part => part === '.' || part === '..')))
    throw new Error(`com.promi.package in ${value.name} must be under ./com.promi/`);
  return { name: value.name, sources: typeof source === 'string' && source.startsWith('git:') ? [source] : [] };
}
// A repository is one plugin (plugin.json at its root) or a collection: each visible child folder
// with a plugin.json is a plugin. Returns the Git package sources to check.
function plugins(directory) {
  if (exists(join(directory, 'plugin.json'))) return manifest(directory).sources;
  const collection = join(directory, 'com.promi', 'collection.json');
  if (exists(collection)) {
    const value = containedJson(directory, collection);
    if (!object(value) || Object.keys(value).some(key => key !== 'displayName') ||
        (value.displayName !== undefined && (typeof value.displayName !== 'string' || !value.displayName.length ||
          value.displayName.length > 120))) throw new Error(`Invalid com.promi/collection.json in ${directory}`);
  }
  const names = new Set();
  const sources = [];
  for (const child of readdirSync(directory).filter(name => !name.startsWith('.')).sort()) {
    const path = join(directory, child);
    if (!lstatSync(path).isDirectory() || !exists(join(path, 'plugin.json'))) continue;
    const plugin = manifest(path);
    if (names.has(plugin.name)) throw new Error(`Two plugins in ${directory} are named ${plugin.name}`);
    names.add(plugin.name);
    sources.push(...plugin.sources);
  }
  if (names.size === 0) throw new Error(`No Agent Plugin found in ${directory}: add plugin.json at the root or in a child folder`);
  return sources;
}
function gitSource(source) {
  const raw = source.slice(4);
  const ref = raw.lastIndexOf('@');
  // Pi appends @revision; the @ in git@host is part of the SSH URL, not a revision.
  const address = ref > raw.indexOf(':') ? raw.slice(0, ref) : raw;
  if (!/^(https:\/\/|ssh:\/\/|git@)[^\s]+$/.test(address)) throw new Error(`Unsupported Git dependency address: ${source}`);
  return address;
}
const statePath = join(stage, 'plan.json');
try {
  if (phase === 'prepare') {
    const entries = new Map();
    for (const requested of repositories) {
      if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(requested)) throw new Error('--with requires OWNER/REPO');
      const repository = requested.toLowerCase();
      const name = repository.split('/')[1];
      if (name === 'com.promi') throw new Error(`Reserved plugin directory: ${name}`);
      if (entries.has(name) && entries.get(name).repository !== repository) throw new Error(`Plugin directory collision: ${name}`);
      entries.set(name, { repository, name, destination: join(root, name) });
    }
    // Check all existing destinations before any network or writes to installed packages.
    for (const entry of entries.values()) {
      if (!exists(entry.destination)) continue;
      const marker = join(entry.destination, '.git', 'promi-install.json');
      if (!lstatSync(entry.destination).isDirectory() || !exists(join(entry.destination, '.git')) ||
          !lstatSync(join(entry.destination, '.git')).isDirectory() || !exists(marker) || !lstatSync(marker).isFile())
        throw new Error(`Existing manual clone or path will not be replaced: ${entry.destination}`);
      const state = JSON.parse(readFileSync(marker, 'utf8'));
      if (state.version !== 1 || state.repository !== entry.repository ||
          realpathSync(git(['rev-parse', '--show-toplevel'], entry.destination)) !== realpathSync(entry.destination) ||
          git(['remote', 'get-url', 'origin'], entry.destination) !== `https://github.com/${entry.repository}.git` ||
          git(['rev-parse', 'HEAD'], entry.destination) !== state.commit ||
          git(['status', '--porcelain', '--untracked-files=all'], entry.destination))
        throw new Error(`Managed plugin was changed; preserving it: ${entry.destination}`);
      plugins(entry.destination);
      entry.existing = true;
      entry.commit = state.commit;
    }
    const checked = new Set();
    for (const entry of entries.values()) {
      const directory = entry.existing ? entry.destination : join(stage, entry.name);
      if (!entry.existing) {
        console.log(`${accent}=>${reset} Fetching plugin ${entry.repository} ${dim}(trusted code: it runs inside Promi)${reset}`);
        try { git(['clone', '--quiet', '--', `https://github.com/${entry.repository}.git`, directory], undefined, true); }
        catch { throw new Error(`Cannot clone ${entry.repository}. Check gh authentication and repository access.`); }
        entry.commit = git(['rev-parse', 'HEAD'], directory);
      }
      for (const source of plugins(directory)) {
        const address = gitSource(source);
        if (checked.has(address)) continue;
        try { if (!git(['ls-remote', '--', address])) throw new Error('No refs'); }
        catch { throw new Error(`Cannot access Git dependency ${address}. Check repository permissions and SSH credentials/known hosts for SSH sources; gh login alone does not establish SSH access.`); }
        checked.add(address);
      }
      if (!entry.existing) writeFileSync(join(directory, '.git', 'promi-install.json'), JSON.stringify({
        version: 1, repository: entry.repository, commit: entry.commit,
      }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
    writeFileSync(statePath, JSON.stringify([...entries.values()]));
  } else if (phase === 'publish') {
    const entries = JSON.parse(readFileSync(statePath, 'utf8'));
    for (const entry of entries) {
      if (!entry.existing && exists(entry.destination)) throw new Error(`Plugin destination appeared during installation; preserving it: ${entry.destination}`);
    }
    const published = [];
    try {
      for (const entry of entries) {
        if (!entry.existing) {
          // Reserve the name exclusively: never rename over somebody else's empty directory.
          mkdirSync(entry.destination);
          try { renameSync(join(stage, entry.name), entry.destination); }
          catch (error) { rmdirSync(entry.destination); throw error; }
          published.push(entry);
        }
        console.log(`${accent}=>${reset} ${entry.existing ? 'Kept' : 'Installed'} ${entry.repository} ${dim}at ${entry.commit.slice(0, 7)}${reset}`);
      }
    } catch (error) {
      for (const entry of published.reverse()) renameSync(entry.destination, join(stage, entry.name));
      throw error;
    }
  } else throw new Error('Invalid installer phase');
} catch (error) {
  console.error(`=> ${error.message}`);
  process.exitCode = 1;
}
PLUGIN_HELPER

if [ -n "$plugin_repositories" ]; then
  if [ -n "${PROMI_PROFILE_HOME:-}${PROMI_PLUGIN_DIRS:-}" ]; then
    printf 'Warning: PROMI_PROFILE_HOME or PROMI_PLUGIN_DIRS may hide plugins installed in ~/.well-known/promi.\n' >&2
  fi
  plugin_root="$HOME/.well-known/promi"
  [ ! -L "$HOME/.well-known" ] && [ ! -L "$plugin_root" ] || fail "Plugin installation does not follow symlinked discovery directories."
  mkdir -p "$plugin_root"
  if ! mkdir "$plugin_root/.installer-lock"; then
    fail "Another plugin install may be running (.installer-lock exists). Check before removing a stale lock."
  fi
  plugin_lock="$plugin_root/.installer-lock"
  plugin_stage="$(mktemp -d "$plugin_root/.install.XXXXXX")"
  # Repository arguments were restricted to non-whitespace GitHub identifiers above.
  # shellcheck disable=SC2086
  node "$temporary/plugins.mjs" prepare "$plugin_root" "$plugin_stage" $plugin_repositories || fail "Plugin preparation failed; existing installations were not changed."
fi

step "Downloading Promi"
release_download >"$download_log" 2>&1 &
download_pid=$!
if [ "$terminal_output" -eq 1 ]; then
  frame=0
  while kill -0 "$download_pid" 2>/dev/null; do
    render_progress "$frame"
    frame=$((frame + 1))
    sleep 0.08
  done
fi
download_status=0
wait "$download_pid" || download_status=$?
download_pid=""
if [ "$download_status" -ne 0 ]; then
  if [ "$terminal_output" -eq 1 ]; then
    printf '\r   %s[download failed]%s        \n' "$danger" "$reset"
  fi
  # Transport diagnostics can contain credential-bearing redirect URLs; never echo them.
  fail "Release download or metadata validation failed for $platform/$architecture. A public release may be missing, private, rate-limited, or inaccessible. For authorized private access use --authenticated after gh auth login."
fi
if [ "$terminal_output" -eq 1 ]; then
  printf '\r   %s[========================]%s\n' "$success" "$reset"
fi

step "Verifying package"
expected="$(awk -v asset="$asset" 'NF == 2 && $2 == asset { print tolower($1) }' "$checksum_file")"
case "$expected" in
  ''|*[!0-9a-fA-F]*) fail "The release checksum is missing or invalid." ;;
esac
[ "${#expected}" -eq 64 ] || fail "The release checksum is invalid."

if command -v shasum >/dev/null 2>&1; then
  actual="$(shasum -a 256 "$archive" | awk '{ print $1 }')"
elif command -v sha256sum >/dev/null 2>&1; then
  actual="$(sha256sum "$archive" | awk '{ print $1 }')"
else
  fail "shasum or sha256sum is required."
fi
[ "$actual" = "$expected" ] || fail "The downloaded package did not match its checksum."
node -e '
  const [file, asset, actual] = process.argv.slice(1);
  const entry = JSON.parse(require("node:fs").readFileSync(file, "utf8")).assets.find(item => item.name === asset);
  if (entry.digest != null && entry.digest !== `sha256:${actual}`) process.exit(1);
' "$temporary/release.json" "$asset" "$actual" || fail "The package does not match its GitHub release digest."
# Keep archive contents away from installer control files and reject traversal before extraction.
tar -tzf "$archive" > "$temporary/entries" || fail "Could not list the release archive."
node -e '
  const names = require("node:fs").readFileSync(process.argv[1], "utf8").trimEnd().split("\n");
  if (!names.length || names.some(name => !/^promi(?:\/|$)/.test(name) || name.includes("\\") || name.split("/").some(part => part === ".." || part === "."))) process.exit(1);
' "$temporary/entries" || fail "The release archive contains unsafe paths."
mkdir "$temporary/unpacked"

step "Installing Promi"
if ! unpack_errors="$(tar -xzf "$archive" -C "$temporary/unpacked" --no-same-owner --no-same-permissions 2>&1)"; then
  printf '%s\n' "$unpack_errors" | tail -n 3 >&2
  case "$unpack_errors" in
    *"No space left"*|*"Disk quota"*) fail "Ran out of disk space unpacking Promi in $(tidy_path "$work_root"); nothing was changed. Free some space, or set TMPDIR to a folder on a roomier disk, then rerun." ;;
    *) fail "Could not unpack the release package in $(tidy_path "$work_root"); nothing was changed." ;;
  esac
fi
[ -x "$temporary/unpacked/promi/promi" ] || fail "The release package is invalid."
# Require identity before replacing anything. Read data only; never import downloaded code.
node - "$temporary" "$platform" "$architecture" <<'PACKAGE_IDENTITY' || fail "The release package identity is invalid; nothing was changed."
const fs = require('node:fs');
const path = require('node:path');
try {
  const [root, platform, architecture] = process.argv.slice(2);
  const read = name => {
    const file = path.join(root, name);
    if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 2000000) throw Error();
    return fs.readFileSync(file, 'utf8');
  };
  const release = JSON.parse(read('unpacked/promi/RELEASE.json'));
  const commit = JSON.parse(read('commit.json')).sha;
  const tag = read('tag').trim();
  if (!fs.lstatSync(path.join(root, 'unpacked/promi')).isDirectory() ||
      !fs.lstatSync(path.join(root, 'unpacked/promi/promi')).isFile() ||
      typeof commit !== 'string' || commit.length !== 40 || !/^[a-f0-9]{40}$/.test(commit) || release.schema !== 1 ||
      release.version !== tag.slice(1) || read('unpacked/promi/VERSION').trim() !== release.version ||
      release.sourceCommit !== commit || release.sourceDirty !== false ||
      typeof release.lockfileSha256 !== 'string' || release.lockfileSha256.length !== 64 || !/^[a-f0-9]{64}$/.test(release.lockfileSha256) ||
      release.platform !== platform || release.architecture !== architecture) throw Error();
} catch { console.error('Missing or mismatched release identity, version, platform, source revision or digest.'); process.exit(1); }
PACKAGE_IDENTITY
mv "$temporary/unpacked/promi" "$staged" || fail "Could not move the release into $(tidy_path "$install_root"); nothing was changed. Check its free space."
from_version=""
if [ -d "$destination" ]; then from_version="$(release_version "$destination")"; fi
to_version="$(release_version "$staged")"
if [ -n "$from_version" ] && [ "$from_version" != "unknown" ] && [ "$to_version" != "unknown" ]; then
  if ! node -e '
    const parse = (value) => value.replace(/^v/, "").split(/[.-]/).slice(0, 3).map(Number);
    const [from, to] = [parse(process.argv[1]), parse(process.argv[2])];
    if ([...from, ...to].some(Number.isNaN)) process.exit(0);
    for (let index = 0; index < 3; index += 1) if (to[index] !== from[index]) process.exit(to[index] > from[index] ? 0 : 1);
  ' "$from_version" "$to_version"; then
    printf '%s=>%s Installing %s over newer %s. Profile files the newer Promi wrote may be refused until you upgrade again; nothing is overwritten.\n' "$danger" "$reset" "$to_version" "$from_version" >&2
  fi
fi

if [ -n "$plugin_stage" ]; then
  node "$temporary/plugins.mjs" publish "$plugin_root" "$plugin_stage" || fail "Plugin installation failed."
  printf '   %sPlugins load the next time Promi starts. No setup scripts were run.%s\n' "$dim" "$reset"
fi

refuse_while_running
if [ -e "$destination" ] || [ -L "$destination" ]; then mv "$destination" "$backup"; fi
mv "$staged" "$destination"
# Keep the replaced release so --rollback can return to it.
if [ -e "$backup" ] || [ -L "$backup" ]; then
  rm -rf "$previous"
  mv "$backup" "$previous"
fi

mkdir -p "$bin_root"
command_link="$bin_root/promi"
link_ready=1
if [ -L "$command_link" ] || [ ! -e "$command_link" ]; then
  ln -sfn "$destination/promi" "$command_link"
else
  link_ready=0
  printf '%s=>%s %s already exists and was not replaced.\n' "$danger" "$reset" "$command_link" >&2
fi

line_exists() {
  file="$1"
  wanted="$2"
  [ -f "$file" ] || return 1
  while IFS= read -r existing || [ -n "$existing" ]; do
    [ "$existing" = "$wanted" ] && return 0
  done < "$file"
  return 1
}

configure_default_path() {
  shell_name="${SHELL##*/}"
  case "$shell_name" in
    zsh)
      config_file="$HOME/.zshrc"
      config_line='export PATH="$HOME/.local/bin:$PATH"'
      ;;
    bash)
      if [ "$platform" = "darwin" ]; then config_file="$HOME/.bash_profile";
      else config_file="$HOME/.bashrc";
      fi
      config_line='export PATH="$HOME/.local/bin:$PATH"'
      ;;
    fish)
      config_file="$HOME/.config/fish/config.fish"
      config_line='fish_add_path "$HOME/.local/bin"'
      mkdir -p "$HOME/.config/fish"
      ;;
    *)
      config_file="$HOME/.profile"
      config_line='export PATH="$HOME/.local/bin:$PATH"'
      ;;
  esac

  if ! line_exists "$config_file" "$config_line"; then
    printf '\n# Promi\n%s\n' "$config_line" >> "$config_file"
  fi
  printf '%s=>%s Added %s to PATH in %s.\n' "$success" "$reset" "$(tidy_path "$bin_root")" "$(tidy_path "$config_file")"
  path_hint="source $(tidy_path "$config_file")"
}

prompt_for_path() {
  if [ "$bin_root" != "$HOME/.local/bin" ] || ! (: < /dev/tty > /dev/tty) 2>/dev/null; then
    printf 'Add %s to PATH to use the promi command directly.\n' "$(tidy_path "$bin_root")"
    start_command="$(tidy_path "$command_link")"
    return
  fi

  while :; do
    printf '\nAdd %s to PATH? (y/n) ' "$(tidy_path "$bin_root")" > /dev/tty
    answer=""
    IFS= read -r answer < /dev/tty || answer="n"
    case "$answer" in
      y|Y|yes|YES|Yes)
        configure_default_path
        return
        ;;
      n|N|no|NO|No|'')
        start_command="$(tidy_path "$command_link")"
        return
        ;;
      *) printf 'Please answer y or n.\n' > /dev/tty ;;
    esac
  done
}

printf '\n%s✓ Installed%s Promi %s at %s.\n' "$success" "$reset" "$(release_version "$destination")" "$(tidy_path "$destination")"
if [ -d "$previous" ] && [ -z "${PROMI_UPGRADE_PID:-}" ]; then
  printf '  %sThe replaced release (%s) is kept; install.sh --rollback switches back to it.%s\n' "$dim" "$(release_version "$previous")" "$reset"
fi
start_command="promi"
path_hint=""
if [ "$link_ready" -eq 1 ] && [ -z "${PROMI_UPGRADE_PID:-}" ]; then
  case ":${PATH:-}:" in
    *:"$bin_root":*) ;;
    *) prompt_for_path ;;
  esac
  printf '\n%sNext:%s ' "$bold" "$reset"
  if [ -n "$path_hint" ]; then printf 'run %s%s%s (or open a new terminal), then ' "$bold" "$path_hint" "$reset"; fi
  printf 'start Promi:\n  %s%s start:bg --tailscale%s   %s# or "%s start" to run it in this terminal%s\n' \
    "$accent" "$start_command" "$reset" "$dim" "$start_command" "$reset"
fi
