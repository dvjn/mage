// The server's own scripts for working on files in a workspace, and what it makes of what they
// print. Each takes what it works on as arguments, never in its text; a path may start with `~`,
// and a relative one is from the workspace's folder, where each starts.

// Exit codes the scripts give for what is not there or not allowed.
const MISSING = 3;
const DIRECTORY = 4;
const DENIED = 5;

// The path argument, `~` taken as the home; a relative one starts with `./`, so no command takes
// it for an option.
const PATH_FROM_FIRST = [
  `p=$1`,
  `case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac`,
  `case $p in /*) ;; *) p=./$p ;; esac`,
].join("\n");

// A file that must be there and readable: a missing parent that cannot be looked into counts as
// not allowed rather than missing.
const READABLE = [
  `if [ ! -e "$p" ]; then [ -x "$(dirname -- "$p")" ] || exit ${DENIED}; exit ${MISSING}; fi`,
  `[ -d "$p" ] && exit ${DIRECTORY}`,
  `[ -r "$p" ] || exit ${DENIED}`,
].join("\n");

// The most of a line read gives back, and the most of a read in all.
export const LINE_LIMIT = 2000;
export const READ_LIMIT = 50 * 1024;
export const READ_LINES = 2000;
// What read takes from the host: lines are cut to the bytes their longest kept form can take, and
// past this much of them no more fit in a read anyway.
export const READ_STDOUT = 256 * 1024;
// The largest file edit works on, and the most write takes.
export const FILE_LIMIT = 1024 * 1024;
// The most of a match search gives back.
export const MATCH_LIMIT = 500;

// Prints the resolved path and the line count, each ended by a NUL, then the lines asked for, each
// cut short. Arguments: path, first line, line count.
export const READ_SCRIPT = [
  PATH_FROM_FIRST,
  READABLE,
  `printf '%s\\0%s\\0' "$(readlink -f -- "$p")" "$(awk 'END { print NR }' < "$p")"`,
  `tail -n "+$2" < "$p" | head -n "$3" | cut -b "1-${LINE_LIMIT * 4}"`,
].join("\n");

// Prints the resolved path ended by a NUL, then the whole file. Argument: path.
export const WHOLE_SCRIPT = [
  PATH_FROM_FIRST,
  READABLE,
  `printf '%s\\0' "$(readlink -f -- "$p")"`,
  `cat < "$p"`,
].join("\n");

// Writes stdin to a new file beside the file, then puts it in the file's place, so a write cut
// short leaves the file as it was; a symlink is written through, a file the user may not write is
// left alone, an existing file's mode is kept, a new one's follows the umask, and parents are
// made. Prints whether it was made, then its resolved path. Argument: path.
export const WRITE_SCRIPT = [
  PATH_FROM_FIRST,
  `[ -L "$p" ] && p=$(readlink -m -- "$p")`,
  `[ -d "$p" ] && exit ${DIRECTORY}`,
  `if [ -e "$p" ]; then made=0; [ -w "$p" ] || exit ${DENIED}; else made=1; fi`,
  `d=$(dirname -- "$p")`,
  `mkdir -p -- "$d" || exit 1`,
  `t=$(mktemp "$d/.write.XXXXXX") || exit 1`,
  `trap 'rm -f -- "$t"' EXIT`,
  `trap 'exit 1' TERM INT HUP`,
  `cat > "$t" || exit 1`,
  `if [ "$made" = 0 ]; then chmod --reference="$p" -- "$t"; else chmod "$(printf '%o' $(( 0666 & ~0$(umask) )))" -- "$t"; fi || exit 1`,
  `mv -f -- "$t" "$p" || exit 1`,
  `printf '%s\\0%s' "$made" "$(readlink -f -- "$p")"`,
].join("\n");

// With a pattern, its matches as `path:line:text`, by ripgrep where the host has it and grep
// otherwise; without one, the files matching the glob, newest first. One line more than the
// limit, so a cut is known; grep ends with 1 for no match. Arguments: path, pattern, glob, "1" to
// ignore case, limit.
export const SEARCH_SCRIPT = [
  PATH_FROM_FIRST,
  `[ -n "$1" ] || p=$PWD`,
  `n=$(( $5 + 1 ))`,
  `if [ -n "$2" ]; then`,
  `  if command -v rg >/dev/null 2>&1; then`,
  // As grep does: hidden and ignored files too, .git left out.
  `    o=(-H --line-number --no-heading --color never --hidden --no-ignore --glob '!.git')`,
  `    [ -n "$4" ] && o+=(-i)`,
  `    [ -n "$3" ] && o+=(--glob "$3")`,
  `    rg "\${o[@]}" -e "$2" -- "$p" | head -n "$n" | cut -b "1-${MATCH_LIMIT * 4}"`,
  `  else`,
  `    o=(-rnHIE --exclude-dir=.git)`,
  `    [ -n "$4" ] && o+=(-i)`,
  `    [ -n "$3" ] && o+=("--include=$3")`,
  `    grep "\${o[@]}" -e "$2" -- "$p" | head -n "$n" | cut -b "1-${MATCH_LIMIT * 4}"`,
  `  fi`,
  `  s=\${PIPESTATUS[0]}`,
  `else`,
  `  case $3 in */*) t=(-path "*/$3") ;; *) t=(-name "$3") ;; esac`,
  `  find "$p" -name .git -prune -o -type f "\${t[@]}" -printf '%T@ %p\\n' | sort -rn | head -n "$n" | cut -d' ' -f2-`,
  `  s=\${PIPESTATUS[0]}`,
  `fi`,
  // Ended early by head once it had enough.
  `[ "$s" = 141 ] && s=0`,
  `exit "$s"`,
].join("\n");

export function searchArgs(input: {
  pattern?: string | undefined;
  path?: string | undefined;
  glob?: string | undefined;
  caseInsensitive?: boolean | undefined;
  limit: number;
}): string[] {
  return [
    input.path ?? "",
    input.pattern ?? "",
    input.glob ?? "",
    input.caseInsensitive ? "1" : "",
    String(input.limit),
  ];
}

// What the model is told for a script that ended with one of the codes above, or failed
// otherwise with what it printed.
export function failureOf(exitCode: number | null, path: string, stderr: string): string {
  switch (exitCode) {
    case MISSING:
      return `No file at ${path}.`;
    case DIRECTORY:
      return `${path} is a directory; use search with a glob.`;
    case DENIED:
      return `Permission denied: ${path}.`;
    default: {
      const said = stderr.trim().split("\n").slice(-3).join("\n");
      return said || `It failed with exit code ${exitCode ?? "none"}.`;
    }
  }
}

// The fields before the content, each ended by a NUL, and the content after them.
export function fieldsOf(stdout: Buffer, count: number): { fields: string[]; rest: Buffer } {
  const fields: string[] = [];
  let at = 0;
  for (let index = 0; index < count; index += 1) {
    const end = stdout.indexOf(0, at);
    if (end < 0) throw new Error("The host's answer was cut short.");
    fields.push(stdout.subarray(at, end).toString());
    at = end + 1;
  }
  return { fields, rest: stdout.subarray(at) };
}

export interface ReadResult {
  path: string;
  content: string;
  first_line: number;
  total_lines: number;
  truncated: boolean;
}

// A read's lines numbered, each cut at the line limit, the whole cut at a line end once it would
// pass the read limit. `truncated` says lines after the last one given are left. A NUL byte is a
// binary file. `over` says the host dropped the end of what it printed.
export function readResultOf(
  stdout: Buffer,
  { offset, over }: { offset: number; over: boolean },
): ReadResult | { binary: string } | { past: number; path: string } {
  const {
    fields: [path, total],
    rest,
  } = fieldsOf(stdout, 2);
  const totalLines = Number(total);
  if (rest.includes(0)) return { binary: path! };
  if (offset > 1 && offset > totalLines) return { past: totalLines, path: path! };
  const lines = rest.toString("utf8").split("\n");
  // The newline cut ends the last line with, or the one a cut short answer stopped inside.
  if (over || lines.at(-1) === "") lines.pop();
  let content = "";
  let size = 0;
  let given = 0;
  for (const [index, line] of lines.entries()) {
    const numbered = `${offset + index}\t${line.slice(0, LINE_LIMIT)}`;
    const adds = Buffer.byteLength(numbered) + (given > 0 ? 1 : 0);
    if (size + adds > READ_LIMIT && given > 0) break;
    content += (given > 0 ? "\n" : "") + numbered;
    size += adds;
    given += 1;
  }
  return {
    path: path!,
    content,
    first_line: offset,
    total_lines: totalLines,
    truncated: offset - 1 + given < totalLines,
  };
}

// Lines of search output up to the limit, each cut, and whether more were found.
export function listedOf(stdout: Buffer, limit: number, cut = MATCH_LIMIT) {
  const lines = stdout.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return {
    items: lines.slice(0, limit).map((line) => line.slice(0, cut)),
    truncated: lines.length > limit,
  };
}

// The text with `from` replaced by `to`, every time or only where it is found once; `to` is taken
// as it is, with no replacement patterns.
export function replaced(
  text: string,
  from: string,
  to: string,
  every: boolean,
): { text: string; count: number } | { error: "missing" | "many" | "same"; count: number } {
  if (from === to) return { error: "same", count: 0 };
  const parts = text.split(from);
  const count = parts.length - 1;
  if (count === 0) return { error: "missing", count };
  if (count > 1 && !every) return { error: "many", count };
  return { text: parts.join(to), count };
}
