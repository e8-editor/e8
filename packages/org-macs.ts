// What Org's files share, after Org's org-macs.el: markers placed by
// Org's own rules when it replaces text, and the edits that keep them.

import { shellQuoteArgument } from "dired-aux";
import { fileRelativeName } from "files";
import { eraseBuffer } from "subr";
import { fitWindowToBuffer, popToBuffer, windowFullWidthP } from "window";

/**
 * A marker of the core's, as Emacs's: it moves with every edit to its
 * buffer, however made. Setting `pos` moves it into the current buffer,
 * as move-marker does.
 */
export type Marker = { readonly id: e8.Marker; pos: number };

/** This package's markers, for the edits that place them by a rule of their own, as replace-match does. */
export const markers: Marker[] = [];

/** Markers that outlive the command that made them, as Org's org-last-indent-begin-marker, which the sweep below leaves. */
const lasting = new Set<Marker>();

/** A marker kept across commands, until dropped. */
export function lastingMarker(pos: number, advances = false): Marker {
  const m = marker(pos, advances);
  lasting.add(m);
  return m;
}

export function marker(pos: number, advances = false): Marker {
  const id = e8.makeMarker(pos, { advances });
  const m: Marker = {
    id,
    get pos() {
      return e8.markerPosition(id) ?? 0;
    },
    set pos(p: number) {
      e8.setMarker(id, p, e8.bufferName());
    },
  };
  markers.push(m);
  return m;
}

export function dropMarker(m: Marker): void {
  const i = markers.indexOf(m);
  if (i < 0) return;
  markers.splice(i, 1);
  lasting.delete(m);
  e8.deleteMarker(m.id);
}

// A marker made here lives only while the command that made it runs, unless
// made with lastingMarker. One
// an error or a quit left behind, before the command dropped it, would be
// moved on every later edit; it is dropped once the outermost command is
// over, when no prompt or recursive edit keeps a command waiting partway.
e8.addHook("post-command-hook", () => {
  if (markers.length === lasting.size || e8.minibufferDepth() > 0 || e8.recursionDepth() > 0) return;
  for (const m of [...markers]) if (!lasting.has(m)) dropMarker(m);
});

/** Whether the region is active and not empty, as org-region-active-p asks. */
export function orgRegionActive(): boolean {
  const mark = e8.mark();
  return e8.regionActive() && mark !== undefined && mark !== e8.point();
}

/** The line a position is on, point's by default. */
/**
 * Whether the character at point is hidden, or at the end of a line, the
 * one before, as (or (org-invisible-p) (org-invisible-p2)) checks.
 */
export function invisibleHere(): boolean {
  const p = e8.point();
  if (e8.invisibleAt(p)) return true;
  const eol = p === e8.pointMax() || e8.charAfter(p) === "\n";
  return eol && p > e8.pointMin() && e8.invisibleAt(p - 1);
}

export function lineAt(pos = e8.point()): number {
  return e8.lineOf(pos);
}

/** Where a line starts, or the end of the buffer past the last line. */
export function lineStartOrEnd(line: number): number {
  return line < e8.lineCount() ? e8.lineStart(line) : e8.bufferSize();
}

/** The character at a position, or "" outside the buffer. */
export function charAt(pos: number): string {
  return pos >= 0 && pos < e8.bufferSize() ? e8.bufferText(pos, pos + 1) : "";
}

/**
 * The fewest stars an inline task has, when org-inlinetask is loaded, as
 * org-inlinetask-outline-regexp counts them: org-inlinetask-min-level, or
 * 2N-1 with org-odd-levels-only. Undefined without it, as Org's
 * (featurep 'org-inlinetask) is nil, or with the level nil. Org's core
 * asks (boundp 'org-inlinetask-min-level) where E8 has no featurep.
 */
export function inlinetaskStars(): number | undefined {
  if (!e8.boundp("org-inlinetask-min-level")) return undefined;
  const min = e8.variable("org-inlinetask-min-level");
  if (typeof min !== "number") return undefined;
  return e8.variable("org-odd-levels-only") === true ? 2 * min - 1 : min;
}

/**
 * The most stars a heading has to the commands that leave inline tasks
 * out, as org-get-limited-outline-regexp counts them: one level less than
 * org-inlinetask-min-level, 2N-1 stars for it with org-odd-levels-only.
 * Infinity without org-inlinetask.
 */
export function limitedStars(): number {
  if (inlinetaskStars() === undefined) return Infinity;
  const limit = (e8.variable("org-inlinetask-min-level") as number) - 1;
  return e8.variable("org-odd-levels-only") === true ? 2 * limit - 1 : limit;
}

/** Puts this package's markers in the current buffer where `moved` says, after an edit that moved them its own way. */
export function placeMarkers(saved: [Marker, number][]): void {
  const here = e8.bufferName();
  for (const [m, p] of saved) if (e8.markerBuffer(m.id) === here) m.pos = p;
}

/**
 * A heading's title without the statistics cookies before and after it, as
 * org-complex-heading-regexp-format lets a title be matched with them:
 * "Tasks [1/3]" is the heading "Tasks".
 */
export function titleWithoutCookies(title: string): string {
  return title.replace(/^(?:\[[0-9%/]+\] *)*/, "").replace(/(?: *\[[0-9%/]+\])*$/, "");
}

export function edInsert(pos: number, text: string, beforeMarkers = false): void {
  if (text === "") return;
  e8.gotoChar(pos);
  if (beforeMarkers) e8.insertBeforeMarkers(text);
  else e8.insert(text);
}

/**
 * Deletes from `from` to `to`, kept to the accessible text, as Org's
 * deletions to (line-beginning-position 2) and the like stop at a
 * narrowing's edges; code that means the whole buffer widens first.
 */
export function edDelete(from: number, to: number): string {
  [from, to] = [Math.max(from, e8.pointMin()), Math.min(to, e8.pointMax())];
  if (to <= from) return "";
  return e8.deleteRegion(from, to);
}


/** Scrolls *Org Select* for a key, as org-scroll: a line with C-n and C-p, a screen with C-v and M-v, saying so at either end. */
function mksScroll(key: string): void {
  const down = key === "C-n" || key === "C-v";
  if (e8.posVisibleInWindowP(down ? e8.pointMax() : e8.pointMin()) !== undefined) {
    e8.message(down ? "End of buffer" : "Beginning of buffer");
    return;
  }
  const command = down ? "scroll-up-command" : "scroll-down-command";
  // A line ignores errors, as org-scroll's ignore-errors around (scroll-up 1).
  if (key === "C-n" || key === "C-p") e8.conditionCase(() => e8.callWithPrefix(1, command), { error: () => undefined });
  else e8.call(command);
}

/**
 * Asks for one of a table's entries by its keys, a key at a time, as
 * org-mks does: *Org Select* lists the entries and prefixes a key can
 * choose, under `title`; a prefix, an entry of a key and a description
 * only, lists those under it. Returns the entry, or for one of `specials`
 * its key; C-g aborts.
 */
export function orgMks(table: e8.Value[][], title: string, prompt = "Select: ", specials: [string, string][] = []): e8.Value[] | string {
  const name = "*Org Select*";
  return e8.saveWindowExcursion(() => {
    e8.call("switch-to-buffer-other-window", name);
    try {
      let current = "";
      for (;;) {
        const allowed = new Set<string>();
        const prefixes = new Set<string>();
        let text = `${title}\n\n`;
        const prefix = current === "" ? "" : `${current} `;
        for (const entry of table) {
          const key = String(entry[0] ?? "");
          if (!key.startsWith(current) || [...key].length !== [...current].length + 1) continue;
          const k = [...key].at(-1)!;
          if (entry.length === 2) {
            prefixes.add(k);
            allowed.add(k === " " || k === "\r" ? "\t" : k);
            text += `${prefix}[${k}]...  ${String(entry[1])}...\n`;
          } else if (entry.length > 2) {
            allowed.add(k);
            text += `${prefix}[${k}]     ${String(entry[1])}\n`;
          }
        }
        if (specials.length > 0) {
          text += `${"-".repeat(79)}\n`;
          for (const [key, description] of specials) {
            text += `[${key}]     ${description}\n`;
            allowed.add(key);
          }
        }
        e8.letBind({ "inhibit-read-only": true }, () => {
          eraseBuffer();
          e8.insert(text);
        });
        e8.gotoChar(0);
        e8.call("shrink-window-if-larger-than-buffer");
        // A menu taller than its window can be scrolled, as org--mks-read-key and org-scroll let it.
        const navigation = e8.posVisibleInWindowP(Math.max(e8.pointMax() - 1, 0)) === undefined;
        e8.makeLocalVariable("header-line-format");
        e8.setVariable("header-line-format", navigation ? "Use C-n, C-p, C-v, M-v to navigate." : null);
        let pressed: string;
        for (;;) {
          const key = e8.readKey(prompt);
          if (navigation && (key === "C-n" || key === "C-p" || key === "C-v" || key === "M-v")) {
            mksScroll(key);
            continue;
          }
          pressed = key === "SPC" || key === "TAB" || key === "RET" ? "\t" : key;
          if (pressed === "C-g" || allowed.has(pressed)) break;
          e8.message(`Invalid key: ‘${pressed}’`);
        }
        if (pressed === "C-g") e8.userError("Abort");
        current += pressed;
        if (prefixes.has(pressed)) continue;
        const entry = table.find((e) => e[0] === current);
        if (entry) return entry;
        if (specials.some(([k]) => k === current)) return current;
        e8.signal("error", "No entry available");
      }
    } finally {
      if (e8.bufferList().includes(name)) e8.call("kill-buffer", name);
    }
  });
}

/**
 * Shows BUFFER below the selected window's, the frame split in two, as
 * pop-to-buffer with org-display-buffer-split: the other windows go first.
 */
export function orgPopToBufferSplit(buffer: string): void {
  try {
    e8.call("delete-other-windows");
  } catch {
    // As ignore-errors: a window that cannot be the only one stays with the others.
  }
  popToBuffer(buffer, ["display-buffer-in-direction", ["direction", "down"]]);
}

/** Fits WINDOW to its buffer unless it is beside another, as org-fit-window-to-buffer. */
export function orgFitWindowToBuffer(window: e8.Window = e8.selectedWindow()): void {
  if (windowFullWidthP(window)) fitWindowToBuffer(window);
}

/** A template filled from a spec, as format-spec: %% a percent, %X the spec's X, with flags, width and precision; an X not in it is an error. */
export function formatSpec(template: string, spec: { [k: string]: string }): string {
  return template.replace(/%(?:%|([-0 ^_<>]*)(\d*)(?:\.(\d+))?([A-Za-z]))/g, (_m, flags: string | undefined, width: string, precision: string | undefined, c: string | undefined) => {
    if (c === undefined) return "%";
    if (!(c in spec)) e8.signal("error", `Invalid format character: \`%${c}'`);
    let v = spec[c] ?? "";
    if (precision !== undefined) v = v.slice(0, parseInt(precision, 10));
    if (flags?.includes("^")) v = v.toUpperCase();
    if (flags?.includes("_")) v = v.toLowerCase();
    const w = parseInt(width || "0", 10);
    if (v.length < w) v = flags?.includes("-") ? v.padEnd(w) : v.padStart(w, flags?.includes("0") ? "0" : " ");
    return v;
  });
}

// Compiling a file with a program, as org-compile-file: LaTeX's PDFs, and
// anything else Org makes from a file.

/** Whether a value names or is a function. */
const functionP = (v: unknown): boolean => typeof v === "function" || (typeof v === "string" && v !== "" && e8.fboundp(v)) || (typeof v === "symbol" && e8.fboundp(e8.symbolName(v)));

/** A file's modification time, its name relative to default-directory, or undefined. */
const mtime = (file: string): number | undefined => e8.fileAttributes(e8.expandFileName(file))?.modified;

const defaultDirectory = () => String(e8.variable("default-directory") ?? "./");

/** The commands that compile a file, as org-compile-file-commands: a function, or each shell command with %b, %f, %F, %o, %O and SPEC's escapes filled. */
export function compileFileCommands(source: string, process: any, ext: string, spec: { [k: string]: string } = {}, errMsg?: string): any[] {
  const base = e8.fileNameNondirectory(source).replace(/\.[^.]*$/, "");
  const pwd = e8.fileTruename(defaultDirectory());
  const absname = e8.expandFileName(source, pwd);
  const relname = e8.fileNameAbsoluteP(source) ? fileRelativeName(source, pwd) : source;
  const relpath = e8.fileNameDirectory(relname) ?? "./";
  const output = absname.replace(/\.[^./]*$/, "") + "." + ext;
  if (functionP(process)) return [process];
  if (Array.isArray(process) && process.length) {
    const full = { ...spec, b: shellQuoteArgument(base), f: shellQuoteArgument(relname), F: shellQuoteArgument(absname), o: shellQuoteArgument(relpath), O: shellQuoteArgument(output) };
    return process.map((command: any) => formatSpec(String(command), full));
  }
  return e8.signal("error", `No valid command to process "${source}"${typeof errMsg === "string" ? ".  " + errMsg : ""}`);
}

/** Run a shell command, its output at the end of a buffer, as shell-command does with a buffer: through call-process, so an agent asks first. */
function shellCommand(command: string, logBuf?: string): void {
  const shell = String(e8.variable("shell-file-name") || "/bin/sh");
  const switchArg = String(e8.variable("shell-command-switch") || "-c");
  if (logBuf) e8.withCurrentBuffer(logBuf, () => e8.gotoChar(e8.pointMax()));
  e8.callProcess(shell, null, logBuf ?? null, false, switchArg, command);
}

/** Compile SOURCE with PROCESS, as org-compile-file: returns the file it made, SOURCE's name with EXT, or fails with ERR-MSG. */
export function orgCompileFile(source: string, process: any, ext: string, errMsg?: string, logBuf?: string, spec?: { [k: string]: string }): string {
  const commands = compileFileCommands(source, process, ext, spec, errMsg);
  const output = source.replace(/\.[^./]*$/, "") + "." + ext;
  const relname = e8.fileNameAbsoluteP(source) ? fileRelativeName(source, e8.fileTruename(defaultDirectory())) : source;
  if (logBuf) e8.getBufferCreate(logBuf);
  const time = mtime(output);
  e8.saveWindowExcursion(() => {
    for (const command of commands) {
      if (typeof command === "string" && !functionP(command)) shellCommand(command, logBuf);
      else if (typeof command === "function") command(shellQuoteArgument(relname));
      else e8.funcall(typeof command === "symbol" ? e8.symbolName(command) : String(command), shellQuoteArgument(relname));
    }
  });
  const after = mtime(output);
  if (after === undefined || (time !== undefined && !(after > time))) {
    const msg = errMsg !== undefined && /\S/.test(errMsg) ? "  " + errMsg.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "") : errMsg === undefined ? "nil" : errMsg;
    e8.signal("error", `File "${output}" wasn't produced${msg}`);
  }
  return output;
}

e8.defun("org-compile-file", (source: string, process: any, ext: string, errMsg?: string, logBuf?: string, spec?: any) =>
  orgCompileFile(source, process, ext, errMsg ?? undefined, logBuf ?? undefined, Array.isArray(spec) ? Object.fromEntries(spec.map((e: any) => [String(e[0]), String(e[1])])) : spec ?? undefined),
);
