// Basic functions packages share, after Emacs's subr.el and subr-x.el.
// Import them by feature name, as Lisp requires subr-x:
//
//   import { truthy, forwardLine } from "subr";

/** Whether a value counts as true, as anything but nil does in Emacs: not null, undefined or false. */
export const truthy = (v: e8.Value | undefined): boolean => v !== undefined && v !== null && v !== false;

/** A variable's value as a number, or `fallback` if it is not one. */
export function numberValue(name: string, fallback: number): number {
  const v = e8.variable(name);
  return typeof v === "number" ? v : fallback;
}

/** A regexp matching `s` itself, as Emacs's regexp-quote. */
export const regexpQuote = (s: string): string => s.replace(/[[*.\\?+^$]/g, "\\$&");

/** A JavaScript regexp's source matching `s` itself, for a package's own regexps; regexpQuote is for Emacs's. */
export const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The matches of a global regexp in a string, as `text.matchAll(re)` gives
 * them, without the copy of the regexp that matchAll makes on each call,
 * which QuickJS builds by compiling it again.
 */
export function allMatches(re: RegExp, text: string): RegExpExecArray[] {
  const found: RegExpExecArray[] = [];
  const from = re.lastIndex;
  re.lastIndex = 0;
  for (let m = re.exec(text); m !== null; m = re.exec(text)) {
    found.push(m);
    if (m[0] === "") re.lastIndex += re.unicode && (text.codePointAt(re.lastIndex) ?? 0) > 0xffff ? 2 : 1;
  }
  re.lastIndex = from;
  return found;
}

/** How many characters a string has, as buffer positions count them, not UTF-16 units. */
export function charCount(s: string): number {
  return /[\uD800-\uDFFF]/.test(s) ? Array.from(s).length : s.length;
}

/**
 * Moves point `n` lines forward, back if negative, to the start of a line,
 * as Emacs's forward-line: within the accessible text, returning how many
 * lines it fell short.
 */
export function forwardLine(n: number): number {
  const start = e8.point();
  const line = e8.lineOf(start);
  const first = e8.lineOf(e8.pointMin());
  const last = e8.lineOf(e8.pointMax());
  if (n <= 0) {
    e8.gotoChar(Math.max(e8.pointMin(), e8.lineStart(Math.max(first, line + n))));
    return Math.min(0, line + n - first);
  }
  if (line + n <= last) {
    e8.gotoChar(e8.lineStart(line + n));
    return 0;
  }
  e8.gotoChar(e8.pointMax());
  let shortfall = n - (last - line);
  if (e8.point() !== start && e8.bufferText(e8.point() - 1, e8.point()) !== "\n") shortfall--;
  return shortfall;
}

// Emacs's names for what a line of E8's API does, so a port reads as the
// Lisp it follows. Each returns undefined where Emacs returns nil.

/** Whether point is at the end of the accessible text, as eobp. */
export const eobp = (): boolean => e8.point() === e8.pointMax();
/** Whether point is at the start of the accessible text, as bobp. */
export const bobp = (): boolean => e8.point() === e8.pointMin();
/** Whether point is at the start of a line or of the accessible text, as bolp, fields or not. */
export const bolp = (): boolean => e8.point() === e8.pointMin() || e8.point() === e8.lineStart(e8.lineOf(e8.point()));
/** Whether point is at the end of a line or of the accessible text, as eolp, fields or not. */
export const eolp = (): boolean => e8.point() === e8.pointMax() || e8.point() === e8.lineEnd(e8.lineOf(e8.point()));

/** The accessible text of the current buffer, with its properties, as buffer-string. */
export const bufferString = (): e8.PropertizedString => e8.bufferSubstring(e8.pointMin(), e8.pointMax());

/** Delete the whole of the current buffer's text, narrowed or not, as erase-buffer. */
export function eraseBuffer(): void {
  e8.widen();
  e8.deleteRegion(e8.pointMin(), e8.pointMax());
}

function region(): [number, number] {
  const mark = e8.mark();
  if (mark === undefined) e8.signal("error", "The mark is not set now, so there is no region");
  return [Math.min(e8.point(), mark), Math.max(e8.point(), mark)];
}
/** Where the region starts, as region-beginning: an error when there is no mark. */
export const regionBeginning = (): number => region()[0];
/** Where the region ends, as region-end: an error when there is no mark. */
export const regionEnd = (): number => region()[1];

/** A new marker at point, as point-marker. */
export const pointMarker = (): e8.Marker => e8.makeMarker(e8.point());
/** A new marker at the start of the accessible text, as point-min-marker. */
export const pointMinMarker = (): e8.Marker => e8.makeMarker(e8.pointMin());
/** A new marker at the end of the accessible text, as point-max-marker. */
export const pointMaxMarker = (): e8.Marker => e8.makeMarker(e8.pointMax());
/**
 * A new marker where a marker or position is, advancing on insertion there
 * if `type`, as copy-marker; undefined for a marker that points nowhere.
 */
export function copyMarker(marker: e8.MarkerLike, type = false): e8.Marker | undefined {
  const pos = typeof marker === "number" ? marker : e8.markerPosition(marker);
  if (pos === undefined) return undefined;
  const buffer = typeof marker === "number" ? e8.currentBuffer() : e8.markerBuffer(marker);
  if (buffer === undefined) return undefined;
  const at = Math.max(0, Math.min(pos, e8.withCurrentBuffer(buffer, () => e8.bufferSize())));
  return e8.makeMarker(at, { buffer, advances: type });
}

/** Insert `count` copies of a character, inheriting properties if `inherit`, as insert-char. */
export function insertChar(char: string | number, count = 1, inherit = false): void {
  if (count <= 0) return;
  const text = (typeof char === "number" ? String.fromCodePoint(char) : char).repeat(count);
  if (inherit) e8.insertAndInherit(text);
  else e8.insert(text);
}

/** The names of the text properties anywhere from start to end. */
function propertyNames(start: number, end: number): Set<string> {
  const names = new Set<string>();
  for (let p: number | undefined = start; p !== undefined && p < end; p = e8.nextPropertyChange(p, end)) {
    for (const name of Object.keys(e8.textPropertiesAt(p))) names.add(name);
  }
  return names;
}

/**
 * Give the text from start to end each of `properties`, as
 * add-text-properties; whether any changed.
 */
export function addTextProperties(start: number, end: number, properties: { [name: string]: e8.Value }): boolean {
  let changed = false;
  for (const [name, value] of Object.entries(properties)) {
    if (e8.textPropertyNotAll(start, end, name, value) === undefined) continue;
    e8.putTextProperty(start, end, name, value);
    changed = true;
  }
  return changed;
}

/** Remove the named text properties from start to end, as remove-text-properties; whether any were there. */
export function removeTextProperties(start: number, end: number, names: string[] | { [name: string]: unknown }): boolean {
  const there = propertyNames(start, end);
  let changed = false;
  for (const name of Array.isArray(names) ? names : Object.keys(names)) {
    if (!there.has(name)) continue;
    e8.removeTextProperty(start, end, name);
    changed = true;
  }
  return changed;
}

/** Remove the text properties a list names from start to end, as remove-list-of-text-properties. */
export const removeListOfTextProperties = (start: number, end: number, names: string[]): boolean =>
  removeTextProperties(start, end, names);

/**
 * Make `properties` the only text properties from start to end, none if
 * undefined, as set-text-properties, which returns t.
 */
export function setTextProperties(start: number, end: number, properties?: { [name: string]: e8.Value }): boolean {
  for (const name of propertyNames(start, end)) e8.removeTextProperty(start, end, name);
  if (properties) addTextProperties(start, end, properties);
  return true;
}

/**
 * The value of a property at a position, as get-char-property: from the
 * overlay there with the highest priority that has it, among equals the
 * one starting later, then the one ending sooner, else the text property.
 */
export function getCharProperty(position: number, name: string): e8.Value | undefined {
  return getCharPropertyAndOverlay(position, name)[0];
}

/**
 * The value of a property at a position and the overlay it came from, as
 * get-char-property-and-overlay: undefined for the overlay when it is the
 * text's property, or nobody's.
 */
export function getCharPropertyAndOverlay(position: number, name: string): [e8.Value | undefined, number | undefined] {
  let best: number | undefined;
  let bestPriority = -Infinity;
  for (const ov of e8.overlaysAt(position)) {
    if (e8.overlayGet(ov, name) === undefined) continue;
    const p = e8.overlayGet(ov, "priority");
    const priority = typeof p === "number" ? p : 0;
    const start = e8.overlayStart(ov) ?? 0, bestStart = best === undefined ? 0 : (e8.overlayStart(best) ?? 0);
    const narrower = best !== undefined && (start > bestStart || (start === bestStart && (e8.overlayEnd(ov) ?? 0) < (e8.overlayEnd(best) ?? 0)));
    if (best === undefined || priority > bestPriority || (priority === bestPriority && narrower)) {
      best = ov;
      bestPriority = priority;
    }
  }
  return best !== undefined ? [e8.overlayGet(best, name), best] : [e8.getTextProperty(position, name), undefined];
}

/** Nothing: E8's overlays need no recentering, as Emacs's no longer do either. */
export function overlayRecenter(_position: number): void {}

/**
 * A new overlay with the same buffer, place and properties as another, as
 * copy-overlay; undefined for a deleted one, as E8 has no overlays in no buffer.
 */
export function copyOverlay(overlay: number): number | undefined {
  const buffer = e8.overlayBuffer(overlay);
  const props = e8.overlayProperties(overlay);
  if (buffer === undefined || props === undefined) return undefined;
  return e8.withCurrentBuffer(buffer, () => e8.makeOverlay(e8.overlayStart(overlay)!, e8.overlayEnd(overlay)!, props));
}

/**
 * Clear from start to end, the accessible text by default, the overlays
 * whose property `name` is `value`, every overlay without a name, as
 * remove-overlays: one reaching outside the range is cut back to the part
 * outside, split in two if it reaches out both ends.
 */
export function removeOverlays(start = e8.pointMin(), end = e8.pointMax(), name?: string, value?: e8.Value): void {
  if (start > end) [start, end] = [end, start];
  for (const o of e8.overlaysIn(start, end)) {
    if (name !== undefined && (e8.overlayGet(o, name) ?? null) !== (value ?? null)) continue;
    const os = e8.overlayStart(o)!, oe = e8.overlayEnd(o)!;
    if (os < start) {
      // The original keeps the part after, a copy the part before, as Emacs's.
      if (oe > end) {
        e8.moveOverlay(copyOverlay(o)!, os, start);
        e8.moveOverlay(o, end, oe);
      } else {
        e8.moveOverlay(o, os, start);
      }
    } else if (oe > end) {
      e8.moveOverlay(o, end, oe);
    } else {
      e8.deleteOverlay(o);
    }
  }
}

/** Whether a window is live, showing a buffer on any frame, as window-live-p. */
export const windowLiveP = (window: unknown): boolean => e8.windowLiveP(window);
/** A frame's parent frame, as frame-parent: E8 has no child frames. */
export const frameParent = (_frame?: e8.FrameLike): e8.Frame | undefined => undefined;
/** The last frame that was not only a minibuffer, as last-nonminibuffer-frame: E8's frames all have windows. */
export const lastNonminibufferFrame = (): e8.Frame => e8.selectedFrame();
/** A frame's text area's width in columns, as frame-text-cols. */
export const frameTextCols = (frame?: e8.FrameLike): number => e8.frameWidth(frame);
/** The selected frame's text area's height in lines, as frame-text-lines. */
export const frameTextLines = (): number => e8.frameHeight();
/** Select a frame and bring it in front, as x-focus-frame. */
export function xFocusFrame(frame: e8.FrameLike): void {
  e8.selectFrame(frame);
  e8.raiseFrame(frame);
}

/**
 * Runs `body` with new files given at most `modes`, as subr.el's
 * with-file-modes: default-file-modes set to them, and set back after,
 * however `body` ends.
 */
export function withFileModes<T>(modes: number, body: () => T): T {
  const umask = e8.defaultFileModes();
  e8.setDefaultFileModes(modes);
  try {
    return body();
  } finally {
    e8.setDefaultFileModes(umask);
  }
}

/**
 * Run `body` with a window selected and its buffer current, then select
 * again the frame and window that were, and make the buffer that was
 * current current again, as with-selected-window, leaving the buffer
 * list as it is.
 */
export function withSelectedWindow<T>(window: e8.WindowLike, body: () => T): T {
  const oldFrame = e8.selectedFrame(), oldWindow = e8.selectedWindow();
  return e8.withCurrentBuffer(e8.currentBuffer(), () => {
    const frame = e8.windowFrame(window);
    // Another frame's own selected window is put back too.
    const otherFrame = frame !== undefined && frame !== oldFrame ? frame : undefined;
    const otherSelected = otherFrame === undefined ? undefined : e8.frameSelectedWindow(otherFrame);
    if (otherFrame !== undefined) e8.selectFrame(otherFrame);
    e8.selectWindow(window, true);
    try {
      return body();
    } finally {
      if (otherFrame !== undefined && frameLiveP(otherFrame) && otherSelected !== undefined && windowLiveP(otherSelected)) {
        if (e8.selectedFrame() !== otherFrame) e8.selectFrame(otherFrame);
        e8.selectWindow(otherSelected, true);
      }
      if (frameLiveP(oldFrame) && e8.selectedFrame() !== oldFrame) e8.selectFrame(oldFrame);
      if (windowLiveP(oldWindow)) e8.selectWindow(oldWindow, true);
    }
  });
}

/** Run `body`, then select again the frame and window that were, and the buffer that was current, as save-selected-window. */
export function saveSelectedWindow<T>(body: () => T): T {
  return withSelectedWindow(e8.selectedWindow(), body);
}

/** Run `body` with a frame selected, then select the one that was, and the buffer that was current, as with-selected-frame. */
export function withSelectedFrame<T>(frame: e8.FrameLike, body: () => T): T {
  const old = e8.selectedFrame();
  return e8.withCurrentBuffer(e8.currentBuffer(), () => {
    e8.selectFrame(frame);
    try {
      return body();
    } finally {
      if (frameLiveP(old)) e8.selectFrame(old);
    }
  });
}

/** Whether a frame is live, as frame-live-p. */
export const frameLiveP = (frame: unknown): boolean => e8.frameLiveP(frame);
/** A window showing a buffer, the current one by default, as get-buffer-window: the selected window first. */
export function getBufferWindow(buffer?: e8.BufferLike): e8.Window | undefined {
  const name = buffer === undefined ? e8.bufferName(e8.currentBuffer()) : e8.bufferName(buffer);
  if (name === undefined) return undefined;
  const selected = e8.selectedWindow();
  if (e8.windowBuffer(selected) === name) return selected;
  return e8.windowList().find((w) => e8.windowBuffer(w) === name);
}
/** The minibuffer's window while a minibuffer is open, as active-minibuffer-window. */
export const activeMinibufferWindow = (): e8.Window | undefined => (e8.minibufferDepth() > 0 ? e8.minibufferWindow() : undefined);
/** Whether a window, the selected one by default, is the minibuffer's, as window-minibuffer-p. */
export function windowMinibufferP(window?: e8.WindowLike): boolean {
  const w = window ?? e8.selectedWindow();
  return w === e8.minibufferWindow() || w === 0;
}

/** The process with a name, as get-process; a process is itself. */
export const getProcess = (name: e8.ProcessLike): e8.Process | undefined => e8.getProcess(name);
/** Whether a value is a process, listed or gone, as processp: a name is not one. */
export const processp = (value: unknown): value is e8.Process => e8.processp(value);
/** A process's name, as process-name. */
export const processName = (process: e8.ProcessLike): string => e8.processName(process) ?? String(process);
/** A property of a process, as subr.el's process-get. */
export function processGet(process: e8.ProcessLike, prop: e8.Value): e8.Value | undefined {
  const plist = e8.processPlist(process);
  for (let i = 0; i + 1 < plist.length; i += 2) if (plist[i] === prop) return plist[i + 1];
  return undefined;
}
/** Set a property of a process, as subr.el's process-put. Returns the value. */
export function processPut<T extends e8.Value>(process: e8.ProcessLike, prop: e8.Value, value: T): T {
  const plist = e8.processPlist(process);
  const i = plist.findIndex((p, j) => j % 2 === 0 && p === prop);
  if (i >= 0 && i + 1 < plist.length) plist[i + 1] = value;
  else plist.push(prop, value);
  e8.setProcessPlist(process, plist);
  return value;
}

/**
 * Run a shell command with the text from `start` to `end` as its input,
 * as subr.el's call-shell-region: callProcessRegion running
 * shell-file-name with shell-command-switch and the command, `start` and
 * `buffer` as it takes them. Returns the exit code.
 */
export function callShellRegion(
  start: number | string | null,
  end: number | null,
  command: string,
  del?: boolean | null,
  buffer?: e8.CallProcessDestination,
): number | string | undefined {
  const shell = String(e8.variable("shell-file-name") ?? "/bin/sh");
  const forShell = String(e8.variable("shell-command-switch") ?? "-c");
  return e8.callProcessRegion(start, end, shell, del, buffer, null, forShell, command);
}

/** Whether a file name names a directory, ending in a slash, as directory-name-p. */
export const directoryNameP = (name: string): boolean => name.endsWith("/");

/**
 * Signal buffer-read-only if the current buffer is read-only, unless
 * inhibit-read-only is set or the text at `position` has an
 * inhibit-read-only property, as barf-if-buffer-read-only.
 */
export function barfIfBufferReadOnly(position: number = e8.point()): void {
  if (!e8.bufferReadOnly() || truthy(e8.variable("inhibit-read-only"))) return;
  if (truthy(e8.getTextProperty(position, "inhibit-read-only"))) return;
  e8.signal("buffer-read-only", `Buffer is read-only: #<buffer ${e8.bufferName(e8.currentBuffer())}>`);
}

/** As e8.replaceBufferContents, here since subr had it first. */
export const replaceBufferContents = (source: e8.BufferLike): boolean => e8.replaceBufferContents(source);

/** As e8.transposeRegions, here since subr had it first. */
export const transposeRegions = (start1: number, end1: number, start2: number, end2: number, leaveMarkers = false): void =>
  e8.transposeRegions(start1, end1, start2, end2, leaveMarkers);

/**
 * Give a buffer the major mode new buffers get, as set-buffer-major-mode:
 * major-mode's default, or with that nil the current buffer's mode,
 * unless its mode-class is special.
 */
export function setBufferMajorMode(buffer: e8.BufferLike): void {
  const current = e8.variable("major-mode");
  e8.withCurrentBuffer(buffer, () => {
    let mode = e8.defaultValue("major-mode");
    if (mode === null || mode === undefined || mode === false) {
      mode = typeof current === "string" && e8.get(current, "mode-class") !== Symbol.for("special") && e8.get(current, "mode-class") !== "special" ? current : "fundamental-mode";
    }
    e8.call(typeof mode === "string" && e8.commandExists(mode) ? (mode as e8.CommandName) : "fundamental-mode");
  });
}

/**
 * The byte the character at a position stands for, point by default, or
 * a string's first character, as get-byte: an ASCII character's code, or
 * a raw byte's; an error for any other character.
 */
export function getByte(position?: number, string?: string): number {
  const c = string !== undefined ? Array.from(string)[position ?? 0]?.codePointAt(0) : e8.charAfter(position ?? e8.point())?.codePointAt(0);
  if (c === undefined) e8.signal("args-out-of-range", `No character at ${position ?? e8.point()}`);
  if (c < 0x80) return c;
  if (c >= 0x10ff80 && c <= 0x10ffff) return c - 0x10ff00;
  return e8.signal("error", `Not an ASCII nor an 8-bit character: ${c}`);
}

/** Insert `count` copies of a byte, as an ASCII character or a raw byte, as insert-byte. */
export function insertByte(byte: number, count = 1, inherit = false): void {
  if (byte < 0 || byte > 255) e8.signal("args-out-of-range", `Not a byte: ${byte}`);
  insertChar(byte < 0x80 ? byte : 0x10ff00 + byte, count, inherit);
}

/** Run `body`, as combine-after-change-calls: E8 runs each change's after-change functions as it happens. */
export const combineAfterChangeCalls = <T>(body: () => T): T => body();
/** Nothing, as E8 has no combined changes waiting, as combine-after-change-execute. */
export function combineAfterChangeExecute(): void {}

/** The buffer visiting a file whose true name is `filename`, as get-truename-buffer. */
export function getTruenameBuffer(filename: string): string | undefined {
  return e8.bufferList().find((b) => {
    const file = e8.withCurrentBuffer(b, () => e8.bufferFileName());
    if (file === undefined) return false;
    // Emacs keeps buffer-file-truename abbreviated, ~ for the home directory.
    const truename = e8.fileTruename(file);
    return truename === filename || e8.abbreviateFileName(truename) === filename;
  });
}

/** Whether the first element of `a` is less than the first of `b`, as car-less-than-car, for sorting. */
export const carLessThanCar = (a: [number, ...unknown[]], b: [number, ...unknown[]]): boolean => a[0] < b[0];

e8.defineCommand({
  name: "global-set-key",
  doc: "Bind a key sequence to a command in the global keymap, as Emacs's global-set-key: every buffer sees it unless a local binding shadows it.",
  params: [
    { name: "key", kind: "keys", prompt: "Set key globally: " },
    { name: "command", kind: "command", prompt: (key) => `Set key ${key} to command: ` },
  ],
  run: (key, command) => {
    e8.defineKey(e8.currentGlobalMap(), key, command);
  },
});

e8.defineCommand({
  name: "local-set-key",
  doc: "Bind a key sequence to a command in the current buffer's local map, as Emacs's local-set-key: the major mode's keymap, so every buffer in that mode sees it.",
  params: [
    { name: "key", kind: "keys", prompt: "Set key locally: " },
    { name: "command", kind: "command", prompt: (key) => `Set key ${key} locally to command: ` },
  ],
  run: (key, command) => {
    let map = e8.currentLocalMap();
    if (map === undefined) {
      map = e8.makeSparseKeymap();
      e8.useLocalMap(map);
    }
    e8.defineKey(map, key, command);
  },
});

e8.defineCommand({
  name: "global-unset-key",
  doc: "Take a key sequence's binding out of the global keymap, as Emacs's global-unset-key.",
  params: [{ name: "key", kind: "keys", prompt: "Unset key globally: " }],
  run: (key) => {
    e8.defineKey(e8.currentGlobalMap(), key, null);
  },
});

e8.defineCommand({
  name: "local-unset-key",
  doc: "Take a key sequence's binding out of the current buffer's local map, as Emacs's local-unset-key.",
  params: [{ name: "key", kind: "keys", prompt: "Unset key locally: " }],
  run: (key) => {
    const map = e8.currentLocalMap();
    if (map !== undefined) e8.defineKey(map, key, null);
  },
});

e8.defineCommand({
  name: "delete-minibuffer-contents",
  doc: "Delete all the input in the minibuffer, leaving the prompt.",
  run: () => {
    e8.deleteRegion(e8.minibufferPromptEnd(), e8.pointMax());
  },
});

e8.defineCommand({
  name: "undefined",
  doc: "Beep and say the keys typed do nothing here, as keys bound to this command, to hide a binding, do.",
  run: () => {
    e8.ding();
    e8.message(`${e8.thisSingleCommandKeys()} is undefined`);
  },
});

e8.defineVariable({
  name: "read-hide-char",
  doc: "The character read-passwd shows in place of each character of a password; * when nil.",
  value: null,
});
e8.defineVariable({
  name: "read-passwd--hide-password",
  doc: "Whether the password being read is shown as read-hide-char rather than as typed.",
  value: true,
});

/** Shows each character of the input as read-hide-char, or as typed while visible, as read-passwd--hide-password. */
function hidePassword(): void {
  const hide = truthy(e8.variable("read-passwd--hide-password"));
  const shown = String(e8.variable("read-hide-char") ?? "*");
  const [beg, end] = [e8.minibufferPromptEnd(), e8.pointMax()];
  if (beg === end) return;
  // One string for the whole input: E8 joins adjacent display strings
  // that are equal, where Emacs keeps each character's own string apart.
  e8.letBind({ "inhibit-read-only": true }, () => {
    if (hide) e8.putTextProperty(beg, end, "display", shown.repeat(end - beg));
    else e8.removeTextProperty(beg, end, "display");
    e8.putTextProperty(beg, end, "help-echo", "C-u: Clear password\nTAB: Toggle password visibility");
  });
}

e8.defineCommand({
  name: "read-passwd-toggle-visibility",
  doc: "Show the password being read as typed, or hide it again.",
  run: () => {
    e8.setVariable("read-passwd--hide-password", !truthy(e8.variable("read-passwd--hide-password")));
    hidePassword();
  },
});

e8.defineMinorMode({
  name: "read-passwd-mode",
  doc: "Hide the password being read in the minibuffer: C-u clears it and TAB shows or hides it.",
  bindings: { "C-u": "delete-minibuffer-contents", TAB: "read-passwd-toggle-visibility" },
  onChange: (on) => {
    e8.setVariable("read-passwd--hide-password", false);
    if (on) e8.call("read-passwd-toggle-visibility");
  },
});

/**
 * Reads a password in the minibuffer, as Emacs's read-passwd: what is
 * typed shows as read-hide-char, is kept in no history and is left out
 * of recent-keys, and the minibuffer is emptied afterwards. With
 * `confirm`, reads it twice and starts over until both agree.
 */
export async function readPasswd(prompt: string, confirm = false, def?: string): Promise<string> {
  return readPasswdSync(prompt, confirm, def);
}

/**
 * As readPasswd, giving the password itself rather than a promise of it,
 * for code that does not await, such as epg.ts answering gpg's request
 * for a passphrase, as Emacs's read-passwd returns its answer.
 */
export function readPasswdSync(prompt: string, confirm = false, def?: string): string {
  if (confirm) {
    for (;;) {
      const first = readPasswdSync(prompt, false, def);
      const second = readPasswdSync("Confirm password: ", false, def);
      if (first === second) return first;
      e8.message("Password not repeated accurately; please start over");
      e8.sitFor(1);
    }
  }
  const setup = () => {
    e8.removeHook("minibuffer-setup-hook", setup);
    for (const name of ["inhibit--record-char", "show-paren-mode"]) e8.makeLocalVariable(name);
    e8.setVariable("inhibit--record-char", true);
    e8.setVariable("show-paren-mode", false);
    e8.call("read-passwd-mode");
    e8.addHook("post-command-hook", hidePassword, { local: true });
  };
  e8.addHook("minibuffer-setup-hook", setup);
  try {
    return e8.letBind({ "enable-recursive-minibuffers": true }, () => e8.readString(prompt, { default: def, history: "t" }));
  } finally {
    e8.removeHook("minibuffer-setup-hook", setup);
  }
}

/**
 * A string that can be put in left-to-right text without the right-to-left
 * text in it taking the punctuation after it along, as Emacs's
 * bidi-string-mark-left-to-right: with an invisible left-to-right mark
 * after it if it has a right-to-left character.
 */
export function bidiStringMarkLeftToRight(str: string): string | e8.PropertizedString {
  if (typeof str !== "string") e8.signal("wrong-type-argument", "Wrong type argument: stringp", [str]);
  return e8.stringMatch("\\cR", str) === undefined ? str : e8.concat(str, e8.propertize("\u200e", { invisible: true }));
}

/**
 * State a package keeps for each buffer, as a buffer-local variable holds
 * it: found by the buffer, given as a name or a buffer object, through its
 * id, so it follows a buffer that is renamed, and forgotten when the
 * buffer is killed.
 */
/**
 * A global mode that turns a buffer's mode on in every buffer, and in those
 * made later as their major modes start, as easy-mmode's
 * define-globalized-minor-mode does with a function that turns MODE on.
 */
export function defineGlobalizedMinorMode(name: string, mode: e8.CommandName, doc: string): e8.DefinedCommand {
  const turnOn = () => {
    if (e8.variable(name) === true && !e8.bufferName().startsWith(" ") && e8.variable(mode) !== true) e8.callWithPrefix(1, mode);
  };
  return e8.defineMinorMode({
    name,
    global: true,
    doc,
    onChange: (enabled) => {
      for (const b of e8.bufferList()) {
        if (b.startsWith(" ")) continue;
        e8.withCurrentBuffer(b, () => {
          if (enabled) turnOn();
          else if (e8.variable(mode) === true) e8.callWithPrefix(-1, mode);
        });
      }
      if (enabled) e8.addHook("after-change-major-mode-hook", turnOn);
      else e8.removeHook("after-change-major-mode-hook", turnOn);
    },
  });
}

/**
 * Where a program is, as executable-find: the first file along exec-path,
 * with one of exec-suffixes, that can be run and is not a directory.
 */
export function executableFind(program: string): string | undefined {
  const path = e8.variable("exec-path");
  const suffixes = e8.variable("exec-suffixes");
  return e8.locateFileInternal(program, Array.isArray(path) ? (path as (string | null)[]) : [], Array.isArray(suffixes) ? (suffixes as string[]) : null, 1);
}

export class PerBuffer<T> {
  private readonly values = new Map<number, T>();

  constructor() {
    perBufferValues.push(this.values);
  }

  private static id(buffer: string | e8.Buffer): number | undefined {
    return typeof buffer === "string" ? e8.getBuffer(buffer)?.id : buffer.id;
  }

  get(buffer: string | e8.Buffer): T | undefined {
    const id = PerBuffer.id(buffer);
    return id === undefined ? undefined : this.values.get(id);
  }

  has(buffer: string | e8.Buffer): boolean {
    const id = PerBuffer.id(buffer);
    return id !== undefined && this.values.has(id);
  }

  set(buffer: string | e8.Buffer, value: T): void {
    const id = PerBuffer.id(buffer);
    if (id !== undefined) this.values.set(id, value);
  }

  delete(buffer: string | e8.Buffer): void {
    const id = PerBuffer.id(buffer);
    if (id !== undefined) this.values.delete(id);
  }

  /** Gives every buffer whose value is `from` the value `to` instead, or none if `to` is undefined. */
  replaceValue(from: T, to: T | undefined): void {
    for (const [id, v] of this.values) {
      if (v !== from) continue;
      if (to === undefined) this.values.delete(id);
      else this.values.set(id, to);
    }
  }

  /** Forgets every buffer's value. */
  clear(): void {
    this.values.clear();
  }
}

const perBufferValues: Map<number, unknown>[] = [];

e8.addHook("kill-buffer-hook", () => {
  const id = e8.currentBuffer().id;
  for (const values of perBufferValues) values.delete(id);
});

/**
 * What a key's binding stands for, as keymap.c's keymap--get-keyelt: a
 * menu item's definition, `["menu-item", label, definition, ...]`, and
 * anything else as it is, as E8's lookups already look through the menu
 * items keymaps hold (ADR 0082).
 */
export function keymapGetKeyelt(object: e8.Value, _autoload?: boolean): e8.Value {
  if (Array.isArray(object) && object[0] === "menu-item" && object.length >= 3) return object[2];
  return object;
}
e8.defun("keymap--get-keyelt", keymapGetKeyelt);

// The C core's primitives by their own names where Lisp code calls them
// with their arguments as Lisp gives them (ADR 0090).

/** Runs a function, then makes the buffer that was current current again, as save-current-buffer. */
export function saveCurrentBuffer<T>(fn: () => T): T {
  return e8.withCurrentBuffer(e8.currentBuffer(), fn);
}
e8.defun("save-current-buffer", saveCurrentBuffer);

// t whatever the arguments, as subr.el's always, for options that take a function, as org-table-fix-formulas-confirm.
e8.defun("always", (..._args: e8.Value[]) => true);

/** Inserts text before markers there, inheriting the properties around it, as insert-before-markers-and-inherit. */
export function insertBeforeMarkersAndInherit(...texts: (string | e8.PropertizedString)[]): void {
  for (const text of texts) {
    // The text takes the properties the inheriting insertion gives it, and
    // goes in again before the markers there, as insert-before-markers puts it.
    const start = e8.point();
    e8.insertAndInherit(text);
    const inherited = e8.bufferSubstring(start, e8.point());
    e8.deleteRegion(start, e8.point());
    e8.insertBeforeMarkers(inherited);
  }
}
e8.defun("insert-before-markers-and-inherit", insertBeforeMarkersAndInherit);

/** Calls a function for each event a keymap and its parents bind and its binding, as map-keymap. */
export function mapKeymap(fn: (event: string, binding: e8.Value) => void, keymap: string | e8.Keymap): void {
  const seen = new Set<string>();
  let at: string | e8.Keymap | undefined = keymap;
  for (let depth = 0; at !== undefined && at !== null && depth < 32; depth++) {
    e8.mapKeymapInternal((key, binding) => {
      if (seen.has(key)) return;
      seen.add(key);
      fn(key, binding);
    }, at);
    at = e8.keymapParent(at) ?? undefined;
  }
}
e8.defun("map-keymap", mapKeymap);

/** A new keymap, as make-keymap: E8's keymaps are all sparse, the full ones too. */
export function makeKeymap(prompt?: string | null): e8.Keymap {
  return e8.makeSparseKeymap(null, prompt ?? null);
}
e8.defun("make-keymap", makeKeymap);

// Internal functions by their Lisp names, which camelCase cannot write.
e8.defun("internal--labeled-narrow-to-region", (start: number, end: number, label: e8.Value) => e8.internalLabeledNarrowToRegion(start, end, label));
e8.defun("internal--labeled-widen", (label: e8.Value) => e8.internalLabeledWiden(label));
e8.defun("internal--set-buffer-modified-tick", (tick: number, buffer?: e8.Buffer | string | null) => e8.internalSetBufferModifiedTick(tick, buffer));
e8.defun("frame--set-was-invisible", (frame: e8.Frame | null, wasInvisible: boolean) => e8.frameSetWasInvisible(frame, wasInvisible));
// The rest of the C core's odds by their Lisp names (ADR 0093).
e8.defun("tty--output-buffer-size", (terminal?: e8.Terminal | null) => e8.ttyOutputBufferSize(terminal));
e8.defun("tty--set-output-buffer-size", (size: number, terminal?: e8.Terminal | null) => e8.ttySetOutputBufferSize(size, terminal));
e8.defun("menu-bar-menu-at-x-y", (x: number, y: number, frame?: e8.Frame | null) => e8.menuBarMenuAtXY(x, y, frame));
// What Emacs runs on mouse movement to update the mouse highlight; E8 works that out at redisplay.
e8.defun("display--update-for-mouse-movement", (_x: number, _y: number) => undefined);
// track-mouse's body, run with the mouse's movements reported, as internal--track-mouse.
e8.defun("internal--track-mouse", (body: () => unknown) => e8.trackMouse(() => e8.funcall(body)));
e8.defun("re--describe-compiled", (_regexp: string, _raw?: boolean) => e8.signal("error", "Not available: rebuild with --enable-checking"));
// Lisp's interactive spec, which called as a function does nothing, as Emacs's special form.
e8.defun("interactive", () => undefined);
e8.defun("match-data--translate", (n: number) => e8.matchDataTranslate(n));
e8.defun("value<", (a: e8.Value, b: e8.Value) => e8.valueLess(a, b));
e8.defun("log", (arg: number, base?: number | null) => e8.logarithm(arg, base));
// macOS's file panel, which E8 reads in the minibuffer as read-file-name does (ADR 0097).
e8.defun("ns-read-file-name", (prompt: string, dir?: string | null, mustmatch?: e8.Value, init?: string | null, _dirOnly?: e8.Value) =>
  e8.readFileName(prompt, { dir: dir ?? undefined, initial: init ?? undefined, mustMatch: mustmatch !== null && mustmatch !== undefined && mustmatch !== false }),
);

// Reading a character in the minibuffer, as subr.el's read-char-from-minibuffer.

e8.defineVariable({ name: "read-char-history", doc: "The default history for the `read-char-from-minibuffer' function.", value: [] });
e8.defineKeymap("read-char-from-minibuffer-map");
e8.setKeymapParent("read-char-from-minibuffer-map", "minibuffer-local-map");
e8.remapCommand(
  "read-char-from-minibuffer-map",
  "exit-minibuffer",
  e8.defineCommand({
    name: "read-char-from-minibuffer-insert-other",
    doc: "Reject a disallowed character typed into the minibuffer.\nThis command is intended to be bound to keys that users are not\nallowed to type into the minibuffer.  When the user types any\nsuch key, this command discard all minibuffer input and displays\nan error message.",
    run: () => {
      if (!e8.minibufferp()) return;
      e8.call("delete-minibuffer-contents");
      e8.ding();
      e8.discardInput();
      // Not logged, as minibuffer-message's is not.
      e8.message("Wrong answer", { log: false });
      e8.sitFor(2);
    },
  }),
);

const readCharInsertChar = e8.defineCommand({
  name: "read-char-from-minibuffer-insert-char",
  doc: "Insert the character you type into the minibuffer and exit minibuffer.\nDiscard all previous input before inserting and exiting the minibuffer.",
  run: () => {
    if (!e8.minibufferp()) return;
    e8.call("delete-minibuffer-contents");
    e8.call("self-insert-command", 1);
    e8.call("exit-minibuffer");
  },
});

/** The keymap taking only `chars`, made once for each set, as read-char-from-minibuffer-map-hash keeps them. */
function mapFor(chars: string[]): string {
  const name = `read-char-from-minibuffer-map ${chars.join("")}`;
  if (e8.keymapp(name)) return name;
  e8.defineKeymap(name);
  e8.setKeymapParent(name, "read-char-from-minibuffer-map");
  for (const c of chars) e8.bindKey(c === " " ? "SPC" : c, readCharInsertChar, name);
  e8.remapCommand(name, "self-insert-command", "read-char-from-minibuffer-insert-other");
  return name;
}

/**
 * Reads a character in the minibuffer, as read-char-from-minibuffer: the
 * first character typed ends it, M-p and M-n go through `history` (none
 * for "t"), and RET with nothing typed is a wrong answer; with `chars`,
 * any other character is a wrong answer too. The prompt is then shown
 * with the character after it.
 */
export function readCharFromMinibuffer(prompt: string, history = "read-char-history", chars?: string[]): string {
  const map = chars === undefined ? "read-char-from-minibuffer-map" : mapFor(chars);
  const setup = () => {
    e8.removeHook("minibuffer-setup-hook", setup);
    e8.useLocalMap(map);
    // Once something is in the minibuffer, as typed or brought by M-p, it is the answer.
    e8.addHook(
      "post-command-hook",
      () => {
        if (e8.minibufferPromptEnd() + 1 <= e8.pointMax()) e8.call("exit-minibuffer");
      },
      { local: true },
    );
  };
  e8.addHook("minibuffer-setup-hook", setup);
  let result: string;
  try {
    result = e8.readString(prompt, { history });
  } finally {
    e8.removeHook("minibuffer-setup-hook", setup);
  }
  const char = result === "" ? "\r" : [...result][0]!;
  e8.message(`${prompt}${char}`);
  return char;
}
e8.defun("read-char-from-minibuffer", (prompt: string, chars?: e8.Value, history?: string) => {
  const list = Array.isArray(chars) ? chars.map((c) => (typeof c === "number" ? String.fromCodePoint(c) : String(c))) : undefined;
  // No history unless one is given, as Emacs's (or history t).
  return readCharFromMinibuffer(prompt, typeof history === "string" ? history : "t", list);
});

e8.defineVariable({ name: "inhibit-auto-fill", doc: "Whether to do as if Auto Fill mode were off.", value: false });
e8.defineVariable({
  name: "comment-auto-fill-only-comments",
  doc: "Whether Auto Fill fills only comments, in a mode with comment syntax.",
  value: false,
  local: true,
});

/**
 * Whether Auto Fill may fill here, as internal-auto-fill decides: not with
 * inhibit-auto-fill, nor outside a comment when
 * comment-auto-fill-only-comments is on in a mode with comments.
 */
export function autoFillAllowed(): boolean {
  if (truthy(e8.variable("inhibit-auto-fill") ?? null)) return false;
  if (truthy(e8.variable("comment-auto-fill-only-comments") ?? null) && typeof e8.variable("comment-start") === "string") {
    return e8.syntaxPpss(e8.point()).inComment !== null;
  }
  return true;
}

// Warnings made before startup ends wait until it has, as subr.el's
// delay-warning keeps them (bug#20792 in Emacs).

e8.defineVariable({
  name: "after-init-time",
  doc: "The time startup ended, once init.ts had loaded, as current-time gives it; nil while E8 starts, when display-warning delays its warnings. An editor that runs no startup, as one made for code, has the time this was loaded.",
  value: e8.currentTime(),
});
e8.defineVariable({
  name: "delayed-warnings-list",
  doc: "Warnings to show once the command loop is reading keys, newest first, each as display-warning's arguments: type, message, level and buffer name.",
  value: null,
});

/** Keeps a warning to show once startup has ended, as delay-warning: display-warning's arguments, kept in delayed-warnings-list. */
export function delayWarning(type: e8.Value, message: string, level: e8.Value = null, bufferName: e8.Value = null): void {
  const list = e8.variable("delayed-warnings-list");
  e8.setDefault("delayed-warnings-list", [[type, message, level, bufferName], ...(Array.isArray(list) ? list : [])]);
}
e8.defun("delay-warning", (type: e8.Value, message: string, level?: e8.Value, bufferName?: e8.Value) => delayWarning(type, message, level ?? null, bufferName ?? null));

/** Shows the warnings in delayed-warnings-list, oldest first, and empties it, as display-delayed-warnings. */
e8.defun("display-delayed-warnings", () => {
  const list = e8.variable("delayed-warnings-list");
  e8.setDefault("delayed-warnings-list", null);
  for (const warning of Array.isArray(list) ? [...list].reverse() : []) if (Array.isArray(warning)) e8.funcall("display-warning", ...warning);
});

/** Makes a run of the same warning in delayed-warnings-list one, saying how many times, as collapse-delayed-warnings. */
e8.defun("collapse-delayed-warnings", () => {
  const list = e8.variable("delayed-warnings-list");
  if (!Array.isArray(list)) return;
  const collapsed: e8.Value[][] = [];
  let count = 1;
  list.forEach((warning, i) => {
    if (!Array.isArray(warning)) return;
    if (i + 1 < list.length && e8.prin1ToString(warning) === e8.prin1ToString(list[i + 1] ?? null)) {
      count++;
      return;
    }
    collapsed.push(count > 1 ? [warning[0], `${String(warning[1])} [${count} times]`, ...warning.slice(2)] : warning);
    count = 1;
  });
  e8.setDefault("delayed-warnings-list", collapsed);
});

// Run in this order, as the hook's value is in Emacs.
e8.addHook("delayed-warnings-hook", "display-delayed-warnings");
e8.addHook("delayed-warnings-hook", "collapse-delayed-warnings");
