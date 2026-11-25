// The shell text the server sends to a host, and the output it keeps of what comes back. Every
// workspace runs as the host's login user, in a folder of its own under that user's home. What a
// workspace runs carries its id in its environment, inherited by all it starts, so it can be found
// and ended without ending anything else the user runs.

// One shell word, whatever the text holds.
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

// The command line that runs the sh script with the arguments, whatever the login user's shell:
// the login shell sees one quoted word of base64 and nothing it could read its own way.
export function hostCommand(script: string, args: readonly string[] = []): string {
  const text = args.length > 0 ? `set -- ${args.map(shellQuote).join(" ")}\n${script}` : script;
  const encoded = Buffer.from(text).toString("base64");
  return `sh -c 'eval "$(printf %s ${encoded} | base64 -d)"'`;
}

// Where the workspaces are, under the login user's home.
export const WORKSPACES_DIR = "agent-workspaces";

// The variable whose value marks what a workspace runs.
export const WORKSPACE_MARK = "AGENT_WORKSPACE_ID";

const WORKSPACE_ID = /^[0-9a-z]{1,64}$/;

// A workspace's id as its folder's name and its mark: lowercase, and nothing a path or a shell
// could read otherwise.
export function workspaceName(id: string): string {
  const name = id.toLowerCase();
  if (!WORKSPACE_ID.test(name)) throw new Error(`not a workspace id: ${id}`);
  return name;
}

// `stop` ends every process of the user marked with the workspace "$w", over again until none is
// left, as one may start another while the rest are ended.
const STOP = [
  `stop() {`,
  `  n=0`,
  `  while [ "$n" -lt 20 ]; do`,
  `    found=`,
  `    for f in $(grep -lzxF -- "${WORKSPACE_MARK}=$w" /proc/[0-9]*/environ 2>/dev/null); do`,
  `      f=\${f#/proc/}; kill -KILL "\${f%/environ}" 2>/dev/null && found=1`,
  `    done`,
  `    [ -n "$found" ] || return 0`,
  `    n=$((n + 1))`,
  `  done`,
  `}`,
].join("\n");

// Makes the workspace's private folder when missing, then prints its path.
export const OPEN_SCRIPT = [
  `umask 077`,
  `d="$HOME/${WORKSPACES_DIR}/$1"`,
  `mkdir -p -- "$d" || exit 1`,
  `printf '%s' "$d"`,
].join("\n");

export function openArgs(id: string): string[] {
  return [workspaceName(id)];
}

// Ends what the workspace runs, then deletes its folder, files it made read-only included. Done
// for a workspace whose folder is not there.
export const DESTROY_SCRIPT = [
  `w=$1`,
  STOP,
  `stop`,
  `d="$HOME/${WORKSPACES_DIR}/$w"`,
  `[ -e "$d" ] || exit 0`,
  `chmod -R u+rwx -- "$d" 2>/dev/null`,
  `rm -rf -- "$d"`,
  `[ ! -e "$d" ]`,
].join("\n");

export function destroyArgs(id: string): string[] {
  return [workspaceName(id)];
}

// Ends what the workspace runs, as after a call that was cut off.
export const STOP_SCRIPT = [`w=$1`, STOP, `stop`].join("\n");

// Runs the program in the workspace's folder under a timeout, marked as the workspace's, then ends
// whatever it left running, so nothing outlives the call nor keeps its output open; what an
// earlier call left, as one a server that died had running, is ended first. Arguments: the id,
// the folder, the seconds, then the program and its arguments.
export const RUN_SCRIPT = [
  `w=$1 d=$2 s=$3`,
  `shift 3`,
  STOP,
  `stop`,
  `cd -- "$d" 2>/dev/null || { echo "This workspace's folder is gone; clean it up and open a new one." >&2; exit 1; }`,
  `${WORKSPACE_MARK}=$w timeout --signal=TERM --kill-after=5 "$s" "$@"`,
  `c=$?`,
  `stop`,
  `exit "$c"`,
].join("\n");

function runArgs(
  workspace: { id: string; path: string },
  timeoutSecs: number,
  program: readonly string[],
): string[] {
  const secs = Math.max(1, Math.ceil(timeoutSecs));
  return [workspaceName(workspace.id), workspace.path, String(secs), ...program];
}

// A command in the workspace, under a bash login shell.
export function commandArgs(
  workspace: { id: string; path: string },
  command: string,
  timeoutSecs: number,
): string[] {
  return runArgs(workspace, timeoutSecs, ["bash", "-lc", command]);
}

// One of the server's own fixed scripts in the workspace; no profile or rc file is read, so
// nothing but the script prints. What it works on comes as its arguments, "$1" on, never in its
// text.
export function scriptArgs(
  workspace: { id: string; path: string },
  script: string,
  args: readonly string[],
  timeoutSecs: number,
): string[] {
  return runArgs(workspace, timeoutSecs, [
    "bash",
    "--noprofile",
    "--norc",
    "-c",
    script,
    "bash",
    ...args,
  ]);
}

// What the tools need of a host besides a POSIX sh; prints those missing, and /proc when the host
// has none, as ending a workspace's processes reads it. Sent as it is, so it reads the same to any
// login shell, and needs nothing it checks for.
export const CHECK_COMMAND =
  `sh -c 'for t in base64 bash timeout grep awk find mktemp readlink; do ` +
  `command -v "$t" >/dev/null 2>&1 || printf "%s " "$t"; done; ` +
  `[ -r /proc/self/environ ] || printf "/proc "'`;

// Adds the key line it reads on stdin to the login user's authorized_keys when no line there is
// already it, making the directory and file private when missing.
export const INSTALL_KEY_SCRIPT = [
  "set -e",
  "umask 077",
  'dir="$HOME/.ssh"',
  'file="$dir/authorized_keys"',
  "IFS= read -r key",
  '[ -n "$key" ]',
  'mkdir -p "$dir"',
  'chmod 700 "$dir"',
  'touch "$file"',
  'chmod 600 "$file"',
  // Grep finding nothing is 1; anything else is an error, not a missing key.
  'if grep -qxF -- "$key" "$file"; then exit 0; elif [ $? -ne 1 ]; then exit 1; fi',
  'if [ -s "$file" ] && [ -n "$(tail -c 1 "$file")" ]; then echo >> "$file"; fi',
  `printf '%s\\n' "$key" >> "$file"`,
].join("\n");

// The exit code `timeout` gives when it ended the command.
export const TIMED_OUT = 124;

export const OUTPUT_LIMIT = 64 * 1024;

// Output kept up to a limit: the start and the end, the middle dropped once it is too long.
export function outputBuffer(limit = OUTPUT_LIMIT) {
  const headLimit = Math.floor(limit / 2);
  const tailLimit = limit - headLimit;
  let head = "";
  let tail = "";
  let cut = false;
  return {
    push(text: string) {
      if (head.length < headLimit) {
        const room = headLimit - head.length;
        head += text.slice(0, room);
        text = text.slice(room);
      }
      if (!text) return;
      tail += text;
      if (tail.length > tailLimit) {
        tail = tail.slice(tail.length - tailLimit);
        cut = true;
      }
    },
    result(): { output: string; cut: boolean } {
      return { output: cut ? `${head}\n[output cut]\n${tail}` : head + tail, cut };
    },
  };
}
