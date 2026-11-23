// The shell text the server sends to a host, and the output it keeps of what comes back.

// One shell word, whatever the text holds.
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

const WORKSPACE_PREFIX = "ws-";

// A workspace's Unix user: short enough for any useradd, and a valid name on its own.
export function usernameFor(workspaceId: string): string {
  return `${WORKSPACE_PREFIX}${workspaceId.toLowerCase()}`;
}

const USERNAME = /^[a-z_][a-z0-9_-]{0,31}$/;

function checked(username: string): string {
  if (!USERNAME.test(username)) throw new Error(`not a workspace user name: ${username}`);
  return username;
}

// Makes the user and its private home when missing, then prints the home.
export function ensureUserScript(username: string): string {
  const name = checked(username);
  return [
    "set -e",
    `id -u ${name} >/dev/null 2>&1 || sudo -n useradd --create-home --shell /bin/bash ${name}`,
    `home=$(getent passwd ${name} | cut -d: -f6)`,
    `sudo -n chmod 700 "$home"`,
    `printf '%s' "$home"`,
  ].join("\n");
}

// Runs the command as the user, in its home, under a login shell; killed after the timeout.
export function asUser(username: string, command: string, timeoutSecs: number): string {
  const name = checked(username);
  const secs = Math.max(1, Math.ceil(timeoutSecs));
  return (
    `sudo -n -H -u ${name} -- timeout --signal=TERM --kill-after=5 ${secs} ` +
    `bash -c 'cd "$HOME" && exec bash -lc "$0"' ${shellQuote(command)}`
  );
}

// Runs one of the server's own fixed scripts as the user, in its home, under a timeout; no profile
// or rc file is read, so nothing but the script prints. What it works on comes as its arguments,
// "$1" on, never in its text.
export function asUserScript(
  username: string,
  script: string,
  args: readonly string[],
  timeoutSecs: number,
): string {
  const name = checked(username);
  const secs = Math.max(1, Math.ceil(timeoutSecs));
  return [
    `sudo -n -H -u ${name} -- timeout --signal=TERM --kill-after=5 ${secs}`,
    `bash --noprofile --norc -c ${shellQuote(`cd "$HOME" || exit 1\n${script}`)} bash`,
    ...args.map(shellQuote),
  ].join(" ");
}

// A workspace's user, and never any other: what is sent with it ends or deletes all it has.
function workspaceUser(username: string): string {
  if (!checked(username).startsWith(WORKSPACE_PREFIX)) {
    throw new Error(`not a workspace user: ${username}`);
  }
  return username;
}

// Ends whatever the user still runs; workspace users run nothing else, and no other user is ever
// sent this, as the login user's own session would end with it.
export function killUser(username: string): string {
  return `sudo -n pkill -KILL -u ${workspaceUser(username)}`;
}

// Deletes the user: ends what it runs, removes what it left in the shared temp directories (a
// later user may be given its uid), then the user and its home, trying once more after another
// kill when userdel finds it still in use. Done for a user that is not there, or that another
// close deleted meanwhile.
export function destroyUserScript(username: string): string {
  const name = workspaceUser(username);
  return [
    `id -u ${name} >/dev/null 2>&1 || exit 0`,
    `sudo -n pkill -KILL -u ${name}`,
    `sudo -n find /tmp /var/tmp /dev/shm -xdev -user ${name} -delete 2>/dev/null`,
    `sudo -n userdel --remove ${name} 2>/dev/null && exit 0`,
    `sleep 1`,
    `sudo -n pkill -KILL -u ${name}`,
    `sudo -n userdel --remove ${name} || ! id -u ${name} >/dev/null 2>&1`,
  ].join("\n");
}

// Adds the key line it reads on stdin to the login user's authorized_keys when no line there is
// already it, making the directory and file private when missing. Run under `sh` whatever the
// user's login shell is.
export function installKeyScript(): string {
  const script = [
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
  return `sh -c ${shellQuote(script)}`;
}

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
