// Help: the *Help* buffer and its mode, describing keys, commands,
// variables, modes, faces and symbols, listing the keys, finding names by
// apropos, and help on help, after help.el, help-fns.el, help-mode.el and
// apropos.el (ADR 0064). Everything shown is made from E8's own
// definitions and keymaps, never from Emacs's text.

import { charToName } from "mule";
import { allMatches, eraseBuffer } from "subr";

// --- The *Help* buffer, with its history, after help-mode.el ---------------

e8.defineFace({ name: "button", doc: "A button, such as a name in *Help* that RET follows.", attributes: { inherit: "link" } });

/**
 * What a help button leads to, held in the text's help-xref property: a name
 * to describe; the major mode and minor modes whose description C-h m would
 * show; or a command to call, with an argument or none.
 */
export type Xref =
  | ["command" | "variable" | "face" | "key" | "symbol", string]
  | ["modes", string, ...string[]]
  | ["call", string, ...string[]];

/** One thing shown in *Help*: a function that inserts it, so l and r can show it again. */
interface HelpItem {
  render: () => void;
}

/** What *Help* has shown, oldest first, and which of them it shows now. */
const history: HelpItem[] = [];
let shown = -1;

/** Shows an item in *Help*, as with-help-window does: in another window, point at the top. */
function showItem(item: HelpItem): void {
  const buffer = e8.getBufferCreate("*Help*");
  e8.withCurrentBuffer(buffer, () => {
    if (e8.variable("major-mode") !== "help-mode") e8.call("help-mode");
    e8.letBind({ "inhibit-read-only": true }, () => {
      e8.deleteRegion(e8.pointMin(), e8.pointMax());
      item.render();
      e8.gotoChar(e8.pointMin());
    });
    e8.setBufferModified(false);
  });
  e8.call("display-buffer", "*Help*");
}

/** Shows new help, after what *Help* showed before, as help-setup-xref records it. */
export function withHelpWindow(render: () => void): void {
  history.length = shown + 1;
  history.push({ render });
  shown = history.length - 1;
  showItem(history[shown]);
}

/** A name RET follows and TAB finds, as help-mode's buttons. */
export function button(label: string, xref: Xref): e8.PropertizedString {
  return e8.propertize(label, { face: "button", button: true, "help-xref": xref });
}

/** A command's name as a button to its description. */
const commandButton = (name: string) => button(name, ["command", name]);

/** The first line of a doc string, its summary. */
function firstLine(doc: string | undefined): string {
  return (doc ?? "").split("\n")[0];
}

/** The keys of a listing, in Emacs's key order: by the string, prefixes together. */
function keyLess(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Inserts a table of keys and commands, as describe-bindings lays one out. */
function insertBindings(bindings: [string, string][]): void {
  e8.insert("Key             Binding\n---             -------\n");
  for (const [keys, command] of bindings) {
    e8.insert(`${keys.padEnd(15)} `);
    e8.insert(e8.commandExists(command) ? commandButton(command) : command);
    e8.insert("\n");
  }
}

// --- Commands and keys, after help-fns.el and help.el -----------------------

/** The keys that run a command now, as where-is lists them: in the window's buffer, its modes' first. */
function keysFor(command: string): string[] {
  return e8.whereIsInternal(command);
}

/** Inserts a command's description: where it is bound, its parameters, its doc string. */
function insertCommand(name: string): void {
  const info = e8.commandInfo(name);
  if (info === undefined) e8.signal("error", `No such command: ${name}`);
  e8.insert(button(name, ["command", name]));
  e8.insert(" is a command");
  if (info.source !== undefined) e8.insert(` defined in ${info.source}`);
  if (info.aliasOf !== undefined) {
    e8.insert(", an alias of ");
    e8.insert(commandButton(info.aliasOf));
  }
  e8.insert(".\n\n");
  const keys = keysFor(name);
  e8.insert(keys.length === 0 ? "It is not bound to any keys.\n\n" : `It is bound to ${keys.join(", ")}.\n\n`);
  if (info.params.length > 0) {
    e8.insert("Parameters:\n");
    for (const p of info.params) e8.insert(`  ${p.name} (${p.description})\n`);
    e8.insert("\n");
  }
  e8.insert(`${info.doc}\n`);
  if (info.shiftSelect) e8.insert("\nWith Shift held, it selects text as it moves (shift selection).\n");
}

/** A key sequence without Shift on each key, as typing a shifted key with no binding of its own falls back to. */
function unshifted(keys: string): string {
  return keys
    .split(" ")
    .map((k) => k.replace(/^((?:[CM]-)*)S-/, "$1"))
    .join(" ");
}

/** Whether a key is a character typing inserts, which runs self-insert-command when nothing binds it. */
function isPrintable(key: string): boolean {
  return key === "SPC" || ([...key].length === 1 && !/[\x00-\x1f\x7f]/.test(key));
}

/** The command a key sequence runs in the active keymaps, as key-binding; a keyboard macro as "Keyboard Macro". */
export function keyBinding(keys: string): string | undefined {
  for (const map of e8.currentActiveMaps()) {
    const binding = e8.lookupKey(map, keys);
    // The command it is remapped to, as key-binding gives it.
    if (typeof binding === "string") return e8.commandRemapping(binding) ?? binding;
    if (Array.isArray(binding)) return "Keyboard Macro";
  }
  return undefined;
}

/**
 * The active keymap that binds a key sequence, as help--key-binding-keymap:
 * for a key whose command is remapped, the keymap that remaps it.
 */
function keyBindingKeymap(keys: string): e8.Keymap | undefined {
  const maps = e8.currentActiveMaps();
  const map = maps.find((m) => {
    const binding = e8.lookupKey(m, keys);
    return typeof binding === "string" || Array.isArray(binding);
  });
  const binding = map === undefined ? undefined : e8.lookupKey(map, keys);
  return typeof binding === "string" ? remappingKeymap(binding, maps) ?? map : map;
}

/** The first of `maps` that remaps `command`, if one does, as help--key-binding-keymap looks for [remap COMMAND]. */
function remappingKeymap(command: string, maps = e8.currentActiveMaps()): e8.Keymap | undefined {
  if (e8.commandRemapping(command) === undefined) return undefined;
  return maps.find((m) => e8.commandRemapping(command, null, [m]) !== undefined);
}

/**
 * The name of the variable holding the keymap that binds a key sequence,
 * as help--binding-locus: first the overriding maps, the minor modes'
 * that are on, the global map and the major mode's, then any variable.
 */
function bindingLocus(keys: string): string | undefined {
  const map = keyBindingKeymap(keys);
  return map === undefined ? undefined : keymapLocus(map);
}

/** The name of the variable that holds a keymap, as help--binding-locus finds it. */
function keymapLocus(map: e8.Keymap): string | undefined {
  const advertised = [
    "overriding-terminal-local-map",
    "overriding-local-map",
    ...e8.enabledMinorModes().map((mode) => `${mode}-map`),
    "global-map",
    `${String(e8.variable("major-mode"))}-map`,
  ];
  return advertised.find((name) => e8.variable(name) === map) ?? e8.variableNames().find((name) => e8.variable(name) === map);
}

/** The command a typed key sequence runs: its binding, the unshifted keys' when it has none, or self-insert-command for a character. */
function commandForKeys(keys: string): string | undefined {
  const found = keyBinding(keys) ?? (unshifted(keys) !== keys ? keyBinding(unshifted(keys)) : undefined);
  if (found !== undefined) return found;
  // As Emacs's global map binds the characters, and key-binding remaps them.
  return isUnboundCharacter(keys) ? e8.commandRemapping("self-insert-command") ?? "self-insert-command" : undefined;
}

/** Whether a key is a character typing inserts that no keymap binds, which E8 runs as self-insert-command where Emacs's global map binds it so. */
function isUnboundCharacter(keys: string): boolean {
  const found = keyBinding(keys) ?? (unshifted(keys) !== keys ? keyBinding(unshifted(keys)) : undefined);
  return found === undefined && !keys.includes(" ") && isPrintable(keys);
}

/**
 * Where describe-key says a key sequence is bound: its keymap, the
 * unshifted keys' when it runs theirs, and for a character no keymap
 * binds, the keymap that remaps self-insert-command, else the global map,
 * which binds them all in Emacs.
 */
function keysLocus(keys: string): string | undefined {
  if (isUnboundCharacter(keys)) {
    const remapping = remappingKeymap("self-insert-command");
    return remapping === undefined ? "global-map" : keymapLocus(remapping);
  }
  return bindingLocus(keys) ?? (unshifted(keys) !== keys ? bindingLocus(unshifted(keys)) : undefined);
}

const describeCommand = e8.defineCommand({
  name: "describe-command",
  doc: "Show what a command does: the keys that run it, its parameters and its documentation.",
  params: [{ name: "command", kind: "command", prompt: "Describe command: " }],
  run: (name) => {
    if (!e8.commandExists(name)) e8.signal("error", `No such command: ${name}`);
    withHelpWindow(() => insertCommand(name));
  },
});

const describeFunction = e8.defineCommand({
  name: "describe-function",
  doc: "Show what a function does: a command as describe-command does, or that a name is a function scripts defined with e8.defun.",
  params: [{ name: "function", prompt: "Describe function: ", collection: () => e8.commandNames() }],
  run: (name) => {
    if (e8.commandExists(name)) {
      withHelpWindow(() => insertCommand(name));
    } else if (e8.fboundp(name)) {
      withHelpWindow(() => e8.insert(`${name} is a function defined with e8.defun, not a command: it runs when a variable names it or code calls it with e8.funcall.\n`));
    } else {
      e8.signal("error", `No such function: ${name}`);
    }
  },
});

const describeKey = e8.defineCommand({
  name: "describe-key",
  doc: "Show which command a key sequence runs, and what the command does.",
  params: [{ name: "key", kind: "keys", prompt: "Describe key: " }],
  run: (keys) => {
    const name = commandForKeys(keys);
    if (name === undefined) e8.signal("error", `${keys} is undefined`);
    const locus = keysLocus(keys);
    withHelpWindow(() => {
      e8.insert(`${keys} runs the command `);
      e8.insert(e8.commandExists(name) ? commandButton(name) : name);
      if (locus !== undefined) e8.insert(` (found in ${locus})`);
      e8.insert(".\n\n");
      if (e8.commandExists(name)) insertCommand(name);
    });
  },
});

const describeKeyBriefly = e8.defineCommand({
  name: "describe-key-briefly",
  doc: "Say in the echo area which command a key sequence runs.",
  params: [{ name: "key", kind: "keys", prompt: "Describe key briefly: " }],
  run: (keys) => {
    const name = commandForKeys(keys);
    e8.message(name === undefined ? `${keys} is undefined` : `${keys} runs the command ${name}`);
  },
});

const whereIs = e8.defineCommand({
  name: "where-is",
  doc: "Say which keys run a command, in the current buffer.",
  params: [{ name: "command", kind: "command", prompt: "Where is command: " }],
  run: (name) => {
    const keys = keysFor(name);
    e8.message(keys.length === 0 ? `${name} is not on any key` : `${name} is on ${keys.join(", ")}`);
  },
});

/** The keymap a mode's map variable holds, if it has one. */
export function modeMap(mode: string): string | undefined {
  const name = `${mode}-map`;
  return e8.keymapp(e8.variable(name)) ? name : undefined;
}

// --- Listing a buffer's keys, after keymap.c's describe-buffer-bindings
// and help.el's describe-map (ADR 0082) ------------------------------------

/** A binding as describe-map has it: a command, a prefix's keymap, or keys a key is translated to. */
type Definition = string | e8.Keymap | string[];

/** A key description's parts: its modifiers, and its base key, a function key keeping its brackets. */
function splitKey(key: string): [string[], string] {
  // A function key, its modifiers before the bracket or inside it: C-<f1>, <C-f1>, <mouse-1>.
  const fkey = /^((?:[AsHSCM]-)*)<((?:[AsHSCM]-)*)(.+)>$/.exec(key);
  if (fkey) return [(fkey[1] + fkey[2]).split("-").filter((m) => m !== ""), `<${fkey[3]}>`];
  const parts = key.split("-");
  // "C--" is C with "-", and "-" alone is "-".
  const base = parts.length > 1 && parts[parts.length - 1] === "" ? "-" : parts.pop()!;
  if (base === "-" && parts[parts.length - 1] === "") parts.pop();
  return [parts.filter((m) => m !== ""), base];
}

const NAMED_CHARS: Record<string, number> = { SPC: 32, TAB: 9, RET: 13, ESC: 27, DEL: 127, NUL: 0, LFD: 10 };
const MODIFIER_BITS: Record<string, number> = { A: 2 ** 22, s: 2 ** 23, H: 2 ** 24, S: 2 ** 25, C: 2 ** 26, M: 2 ** 27 };

/**
 * A key as Emacs orders events in describe-map: a character with its
 * modifiers as the integer Emacs reads it as, before any function key,
 * which sort by their symbols' names (help--describe-map-compare).
 */
function eventOrder(key: string): [number, number, string] {
  const [mods, base] = splitKey(key);
  const char = NAMED_CHARS[base] ?? ([...base].length === 1 ? base.codePointAt(0)! : undefined);
  if (char === undefined) return [1, 0, [...mods, base.replace(/^<|>$/g, "")].join("-")];
  let code = char;
  let bits = 0;
  for (const m of mods) {
    if (m === "C" && ((code >= 64 && code <= 95) || (code >= 97 && code <= 122))) code &= 31;
    else bits += MODIFIER_BITS[m] ?? 0;
  }
  return [0, code + bits, ""];
}

/** Version order, as string-version-lessp, for function keys' names. */
function versionLess(a: string, b: string): number {
  // Written out, as QuickJS's localeCompare knows no numeric option.
  const digit = (s: string, i: number) => i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (digit(a, i) && digit(b, j)) {
      let ei = i;
      let ej = j;
      while (digit(a, ei)) ei++;
      while (digit(b, ej)) ej++;
      const na = Number(a.slice(i, ei));
      const nb = Number(b.slice(j, ej));
      if (na !== nb) return na - nb;
      i = ei;
      j = ej;
    } else {
      const d = a.charCodeAt(i) - b.charCodeAt(j);
      if (d !== 0) return d;
      i++;
      j++;
    }
  }
  return a.length - i - (b.length - j);
}

function eventCompare(a: string, b: string): number {
  const [ka, na, sa] = eventOrder(a);
  const [kb, nb, sb] = eventOrder(b);
  if (ka !== kb) return ka - kb;
  return ka === 0 ? na - nb : versionLess(sa, sb);
}

/** Whether a key is a meta character, which Emacs keeps in the ESC map. */
function metaKey(key: string): boolean {
  const [mods, base] = splitKey(key);
  return mods.includes("M") && (NAMED_CHARS[base] !== undefined || [...base].length === 1);
}

/** The keys a keymap binds, its own first and then its parents' it does not shadow, as Emacs reads a keymap's list. */
function keymapEvents(map: e8.Keymap): [string, Definition][] {
  const seen = new Set<string>();
  const out: [string, Definition][] = [];
  let at: e8.Keymap | undefined = map;
  for (let depth = 0; at !== undefined && depth < 32; depth++) {
    at = e8.mapKeymapInternal((key, binding) => {
      if (seen.has(key)) return;
      seen.add(key);
      out.push([key, binding]);
    }, at);
  }
  return out;
}

/** Whether two definitions are the same, as equal compares them: a keymap only to itself. */
function sameDefinition(a: Definition, b: Definition): boolean {
  if (e8.keymapp(a) || e8.keymapp(b)) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

/** How a definition reads in a listing, as help--describe-command writes it. */
function describeDefinition(definition: Definition, translation: boolean): string {
  if (Array.isArray(definition)) {
    if (!translation) return "Keyboard Macro";
    // The first character's name after a tab, as help--describe-command writes it.
    const first = definition[0];
    const code = typeof first === "number" ? first : typeof first === "string" && [...first].length === 1 ? first.codePointAt(0) : undefined;
    const name = code === undefined ? undefined : charToName(code);
    return definition.join(" ") + (name === undefined ? "" : `\t${name}`);
  }
  if (e8.keymapp(definition)) return "Prefix Command";
  return String(definition);
}

/**
 * Pads each key out to the column every key in a block shares, as
 * describe-map--align-section does: 16, 24 or 32, with tabs where they
 * reach and spaces after; past that, one past the longest key, or a
 * definition too wide for the window on a line of its own.
 */
function alignBlock(rows: [string, string][]): string {
  const widest = Math.max(...rows.map(([key]) => key.length));
  const fill = (width: number) => (key: string) => {
    const tabs = Math.floor(width / 8) - Math.floor(key.length / 8);
    return tabs > 0 ? "\t".repeat(tabs) + " ".repeat(width % 8) : " ".repeat(width - key.length);
  };
  // A definition's width is its first line's, as a remap's note follows on the next.
  const defWidth = (definition: string) => definition.split("\n")[0].length;
  let pad: (key: string, definition: string) => string;
  if (widest < 32) {
    const f = fill(widest < 16 ? 16 : widest < 24 ? 24 : 32);
    pad = (key) => f(key);
  } else {
    const windowWidth = e8.windowTotalWidth();
    const maxDef = Math.max(...rows.map(([, d]) => defWidth(d)));
    if (maxDef + Math.max(16, widest) < windowWidth) {
      const f = fill(Math.max(16, widest) + 1);
      pad = (key) => f(key);
    } else {
      pad = (key, definition) =>
        key.length + defWidth(definition) < windowWidth ? " ".repeat(widest + 1 - key.length) : "\n\t\t";
    }
  }
  return rows.map(([key, definition]) => `${key}${pad(key, definition)}${definition}\n`).join("");
}

/** The first binding of a key among maps, as lookup-key in a list of keymaps finds it. */
function firstBinding(maps: e8.Keymap[], key: string): Definition | undefined {
  for (const map of maps) {
    const found = e8.lookupKey(map, key);
    if (found !== undefined && found !== null) return found;
  }
  return undefined;
}

/**
 * The lines describing one keymap reached by a prefix, as describe-map:
 * its keys in Emacs's order, a run of characters bound alike as one line,
 * prefix keys left out, and keys the shadowing maps, already narrowed to
 * this prefix, bind left out. With `metaOnly`, only the meta characters,
 * as the ESC map holds them.
 */
function describeMap(map: e8.Keymap, prefix: string, translation: boolean, shadow: e8.Keymap[], metaOnly = false): string {
  const events = keymapEvents(map).filter(([key, definition]) => {
    if (key === "t" || key === "<menu-bar>") return false;
    if (metaOnly && !metaKey(key)) return false;
    // `undefined' says a key is meant to do nothing; a partial listing leaves it out.
    if (!translation && definition === "undefined") return false;
    const there = firstBinding(shadow, key);
    return there === undefined || (e8.keymapp(definition) && e8.keymapp(there));
  });
  // Emacs keeps a meta character's binding in an ESC map, which lists as
  // a block of its own: the same keys, under their prefix, after the rest.
  const plain = events.filter(([key]) => !metaKey(key));
  const metas = events.filter(([key]) => metaKey(key));
  const blocks = [plain, metas].map((block) => describeBlock(block, prefix, translation)).filter((text) => text !== "");
  return blocks.map((text) => `\n${text}`).join("");
}

/** One block's lines, its keys in Emacs's order, a run of characters bound alike as one line, prefix keys left out. */
function describeBlock(events: [string, Definition][], prefix: string, translation: boolean): string {
  const full = (key: string) => (prefix === "" ? key : `${prefix} ${key}`);
  const sorted = events.map(([key, definition]) => ({ key, definition, order: eventOrder(key) }));
  sorted.sort((a, b) => eventCompare(a.key, b.key));
  const rows: [string, string][] = [];
  for (let i = 0; i < sorted.length; i++) {
    const { key, definition, order } = sorted[i];
    // A run of characters, each the next one up, bound to the same thing.
    let end = i;
    if (order[0] === 0) {
      while (end + 1 < sorted.length) {
        const next = sorted[end + 1];
        if (next.order[0] !== 0 || next.order[1] !== sorted[end].order[1] + 1 || !sameDefinition(next.definition, definition)) break;
        end++;
      }
    }
    // A prefix key shows only as the keys under it.
    if (end === i && e8.keymapp(definition)) continue;
    let text = describeDefinition(definition, translation);
    let shown = end === i ? full(key) : `${full(key)} .. ${full(sorted[end].key)}`;
    // Under <remap>, the key that runs the command remapped to, and the remapping after it.
    if (prefix === "<remap>" && typeof definition === "string" && definition !== "self-insert-command") {
      const keys = e8.whereIsInternal(definition).filter((k) => !k.startsWith("<remap>"));
      if (keys.length > 0) {
        text += `\n  (Remapped via ${full(key)})`;
        shown = keys[0];
      }
    }
    rows.push([shown, text]);
    i = end;
  }
  return rows.length === 0 ? "" : alignBlock(rows);
}

/**
 * What the shadowing map binds a prefix to, as lookup-key gives it: a
 * keymap or command, the number of keys that reach a command when the
 * prefix runs past one, or undefined.
 */
function shadowLookup(map: e8.Keymap, keys: string): Definition | number | undefined {
  const parts = keys.split(" ");
  for (let i = 1; i < parts.length; i++) {
    const at = e8.lookupKey(map, parts.slice(0, i).join(" "));
    if (at === undefined || at === null) return undefined;
    if (!e8.keymapp(at)) return i;
  }
  return e8.lookupKey(map, keys) ?? undefined;
}

/**
 * The bindings of a keymap and every keymap reached from it, under a
 * title, as help--describe-map-tree: nothing at all, title included,
 * where no line is left to show.
 */
function describeMapTree(map: e8.Keymap, title: string, prefix: string | undefined, shadow: e8.Keymap[], translation: boolean): string {
  // E8 keeps meta characters as M- keys, not in an ESC map: under ESC
  // are the meta keys and the maps they lead to.
  const esc = prefix === "ESC";
  const all = prefix === undefined || esc ? e8.accessibleKeymaps(map) : e8.accessibleKeymaps(map, prefix);
  const maps = all.filter(([keys]) => {
    const first = keys.split(" ")[0];
    // Menu bar bindings are left out, as describe-buffer-bindings asks.
    if (first === "<menu-bar>") return false;
    return !esc || keys === "" || metaKey(first);
  });
  let body = "";
  for (const [keys, sub] of maps) {
    // The shadowing maps' own maps under this prefix, as sub-shadows: a
    // command there shadows the whole map, and a prefix running past a
    // command leaves nothing to shadow it.
    let under: e8.Keymap[] = [];
    let hidden = false;
    for (const other of shadow) {
      const found = keys === "" ? other : shadowLookup(other, keys);
      if (found === undefined) continue;
      if (e8.keymapp(found)) {
        under.push(found);
        continue;
      }
      if (under.length === 0) {
        if (typeof found === "number") under = [];
        else hidden = true;
      }
      break;
    }
    if (hidden) continue;
    body += describeMap(sub, keys, translation, under, esc && keys === "");
  }
  if (body === "") return "";
  const width = Math.max(1, e8.windowTotalWidth() - 1);
  const heading = `${title}${prefix ? ` Starting With ${prefix}` : ""}:\n\nKey             Binding\n${"-".repeat(width)}\n`;
  return heading + body.replace(/^\n/, "");
}

/** The keymap a text property at point names, if it is one. */
function propertyMap(name: string): e8.Keymap | undefined {
  const value = e8.getTextProperty(e8.point(), name);
  return e8.keymapp(value) ? value : undefined;
}

/**
 * Inserts in the current buffer the keys `buffer` has and what they run,
 * as keymap.c's describe-buffer-bindings: the key translations, a keymap
 * at point, each minor mode's that is on, the
 * major mode's, the global map's, and the input translations, each
 * section after the first beginning with a page break, and a key an
 * earlier section binds left out of the later ones. With `prefix`, only
 * the keys under it.
 */
export function describeBufferBindings(buffer: string | e8.Buffer, prefix?: string | null): void {
  const pfx = prefix === null || prefix === "" ? undefined : prefix;
  const sections: [string, e8.Keymap, boolean][] = [];
  e8.withCurrentBuffer(buffer, () => {
    const keymapProp = propertyMap("keymap");
    if (keymapProp !== undefined) sections.push(["`keymap' Property Bindings", keymapProp, false]);
    // Each minor mode's map, named by the mode whose MODE-map holds it;
    // keymap objects are the same object for the same keymap.
    const modes = e8.enabledMinorModes();
    for (const map of e8.currentMinorModeMaps()) {
      const mode = modes.find((m) => e8.variable(`${m}-map`) === map);
      sections.push([mode === undefined ? "Minor Mode Bindings" : `\`${mode}' Minor Mode Bindings`, map, false]);
    }
    const local = propertyMap("local-map") ?? e8.currentLocalMap();
    if (local !== undefined) {
      const own = local === e8.currentLocalMap() && propertyMap("local-map") === undefined;
      sections.push([own ? `\`${String(e8.variable("major-mode"))}' Major Mode Bindings` : "`local-map' Property Bindings", local, false]);
    }
  });
  const shadow: e8.Keymap[] = [];
  const parts: string[] = [];
  // Every title but the key translations' starts with a page break, as
  // keymap.c writes them, whether or not a section came before.
  const add = (title: string, map: e8.Keymap, translation: boolean, shadows: boolean) => {
    const text = describeMapTree(map, title, pfx, translation ? [] : [...shadow], translation);
    if (text !== "") parts.push(text);
    if (shadows) shadow.push(map);
  };
  const translations = e8.variable("key-translation-map");
  if (e8.keymapp(translations)) add("Key translations", translations, true, false);
  for (const [title, map] of sections) add(`\f\n${title}`, map, false, true);
  add("\f\nGlobal Bindings", e8.currentGlobalMap(), false, true);
  const decoding = e8.variable("input-decode-map");
  if (e8.keymapp(decoding)) add("\f\nInput decoding map translations", decoding, true, false);
  e8.insert(parts.join(""));
}

e8.defun("describe-buffer-bindings", (buffer: string | e8.Buffer, prefix?: string | null) => {
  describeBufferBindings(buffer, prefix);
  return null;
});

const describeBindings = e8.defineCommand({
  name: "describe-bindings",
  doc: "List the keys and the commands they run in the current buffer: the major mode's, each minor mode's that is on, and the global ones.",
  run: () => {
    const buffer = e8.currentBuffer();
    withHelpWindow(() => describeBufferBindings(buffer));
  },
});

e8.defineCommand({
  name: "describe-prefix-bindings",
  doc:
    "List the keys that start with the prefix typed before C-h, and the commands they run.\n\n" +
    "The command loop runs this when C-h or <f1> follows a prefix key that does not bind it, as Emacs's prefix-help-command.",
  run: () => {
    // As Emacs's describe-prefix-bindings, describe-bindings with the
    // prefix typed before C-h.
    const typed = e8.thisCommandKeysVector();
    const prefix = typed.slice(0, -1).join(" ");
    const buffer = e8.currentBuffer();
    withHelpWindow(() => {
      describeBufferBindings(buffer, prefix);
      if (e8.bufferSize() < 10) e8.insert(`No commands with a binding that start with ${prefix}.`);
    });
  },
});

// --- Variables, modes, faces and symbols -------------------------------------

/** A value as a script would write it. */
function showValue(value: e8.Value | undefined): string {
  // Functions and symbols show by name, as Emacs shows a hook's symbols.
  const shown = (_: string, v: unknown) =>
    typeof v === "function" ? v.name || "anonymous function" : typeof v === "symbol" ? v.description : v;
  return value === undefined ? "void" : JSON.stringify(value, shown);
}

/** Whether a name is a variable, as boundp. */
const isVariable = (name: string) => e8.variableDocumentation(name) !== undefined;

/** A variable's value where the command ran, read before *Help* becomes the current buffer. */
interface VariableView {
  value: string;
  /** The buffer's own value: its name and the global value, when it has one. */
  local?: { buffer: string; global: string };
}

/** Reads a variable's value in the current buffer, for insertVariable to show. */
function variableView(name: string): VariableView {
  const view: VariableView = { value: showValue(e8.variable(name)) };
  if (e8.isLocalVariable(name)) view.local = { buffer: e8.bufferName(), global: showValue(e8.defaultValue(name)) };
  return view;
}

/** Inserts a variable's description: its kind, value, local value and doc string. */
function insertVariable(name: string, view: VariableView): void {
  const source = e8.variableSource(name);
  const kind = e8.isHook(name) ? "hook" : "variable";
  e8.insert(button(name, ["variable", name]));
  e8.insert(` is a ${kind}${source ? ` defined in ${source}` : ""}.\n\n`);
  e8.insert(`Its value is ${view.value}\n`);
  if (view.local !== undefined) {
    e8.insert(`  Local in buffer ${view.local.buffer}; global value is ${view.local.global}\n`);
  }
  e8.insert(`\n${e8.variableDocumentation(name)}\n`);
}

const describeVariable = e8.defineCommand({
  name: "describe-variable",
  doc: "Show a variable's documentation, its value in the current buffer, and its global value.",
  params: [{ name: "variable", kind: "variable", prompt: "Describe variable: " }],
  run: (name) => {
    if (!isVariable(name)) e8.signal("error", `No such variable: ${name}`);
    const view = variableView(name);
    withHelpWindow(() => insertVariable(name, view));
  },
});

/** "delete-selection-mode" is "Delete-Selection mode", as Emacs writes it. */
export function prettyModeName(name: string): string {
  return (
    name
      .replace(/-mode$/, "")
      .split("-")
      .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
      .join("-") + " mode"
  );
}

/** Inserts a mode's description: its name as a button, where it is defined, its doc string and its keys. */
function insertMode(title: string, name: string): void {
  const source = e8.commandSource(name);
  e8.insert(`${title} (`);
  e8.insert(commandButton(name));
  e8.insert(`)${source ? `, defined in ${source}` : ""}:\n\n${e8.documentation(name) ?? ""}\n`);
  const map = modeMap(name);
  if (map === undefined) return;
  const bindings = e8.keymapBindings(map).sort(([a], [b]) => keyLess(a, b));
  if (bindings.length === 0) return;
  e8.insert("\nKey bindings:\n");
  insertBindings(bindings);
}

/** Inserts what describe-mode shows: the major mode, then each minor mode that is on. */
function insertModes(major: string, modeName: string, minors: string[]): void {
  insertMode(`The major mode is ${modeName} mode`, major);
  if (minors.length > 0) {
    e8.insert(`\nMinor modes that are on: ${minors.map(prettyModeName).join(", ")}.\n`);
    for (const minor of minors) {
      e8.insert("\n");
      insertMode(prettyModeName(minor), minor);
    }
  }
}

/**
 * A button to what C-h m shows in the current buffer, for help shown about
 * it from elsewhere, as help-guide's cards link to it.
 */
export function describeModeButton(label: string): e8.PropertizedString {
  const xref: Xref = ["modes", String(e8.variable("major-mode")), String(e8.variable("mode-name")), ...e8.enabledMinorModes()];
  return button(label, xref);
}

const describeMode = e8.defineCommand({
  name: "describe-mode",
  doc: "Show the documentation of the current buffer's major mode and of the minor modes that are on, with their keys.",
  run: () => {
    const major = String(e8.variable("major-mode"));
    const modeName = String(e8.variable("mode-name"));
    const minors = e8.enabledMinorModes();
    withHelpWindow(() => insertModes(major, modeName, minors));
  },
});

/** Inserts a face's description: its doc string, its attributes and what it inherits. */
function insertFace(name: string): void {
  const info = e8.faceInfo(name);
  if (info === undefined) e8.signal("error", `No such face: ${name}`);
  const show = (attrs: e8.FaceAttributes) => (Object.keys(attrs).length === 0 ? "none" : JSON.stringify(attrs));
  e8.insert(button(name, ["face", name]));
  e8.insert(` is a face${info.source ? ` defined in ${info.source}` : ""}.\n\n${info.doc}\n\n`);
  e8.insert(`Its own attributes: ${show(info.attributes)}\n`);
  if (Object.keys(info.dark).length > 0) e8.insert(`  On a dark background: ${show(info.dark)}\n`);
  if (Object.keys(info.light).length > 0) e8.insert(`  On a light background: ${show(info.light)}\n`);
  e8.insert(`\nWith what it inherits, on a dark background: ${show(e8.faceAttributes(name, { dark: true }))}\n`);
  e8.insert(`On a light background: ${show(e8.faceAttributes(name, { dark: false }))}\n`);
}

const describeFace = e8.defineCommand({
  name: "describe-face",
  doc: "Show a face's documentation and attributes, and what it looks like on dark and light backgrounds.",
  params: [{ name: "face", kind: "face", prompt: "Describe face: " }],
  run: (name) => {
    if (e8.faceInfo(name) === undefined) e8.signal("error", `No such face: ${name}`);
    withHelpWindow(() => insertFace(name));
  },
});

/** The name at point: a run of the characters names are made of, as thing-at-point's symbol. */
function symbolAtPoint(): string | undefined {
  const bol = e8.lineBeginningPosition();
  const line = e8.bufferText(bol, e8.lineEndPosition());
  const at = e8.point() - bol;
  const isNameChar = (c: string) => /[A-Za-z0-9_*+<>:/.-]/.test(c);
  let start = at;
  while (start > 0 && isNameChar(line[start - 1])) start--;
  let end = at;
  while (end < line.length && isNameChar(line[end])) end++;
  return end > start ? line.slice(start, end) : undefined;
}

/** Whether a name is a command, a variable or a face, which describe-symbol can show. */
function isSymbol(name: string): boolean {
  return e8.commandExists(name) || isVariable(name) || e8.faceInfo(name) !== undefined;
}

/** Inserts everything a name is: a command, a variable, a face, each its section. */
function insertSymbol(name: string, variable: VariableView | undefined): void {
  const sections: (() => void)[] = [];
  if (e8.commandExists(name)) sections.push(() => insertCommand(name));
  if (variable !== undefined) sections.push(() => insertVariable(name, variable));
  if (e8.faceInfo(name) !== undefined) sections.push(() => insertFace(name));
  sections.forEach((section, i) => {
    if (i > 0) e8.insert("\n\n");
    section();
  });
}

const describeSymbol = e8.defineCommand({
  name: "describe-symbol",
  doc: "Show everything a name is: a command, a variable or a face, each described in turn. Empty input takes the name at point.",
  params: [
    {
      name: "symbol",
      prompt: () => {
        const at = symbolAtPoint();
        return at !== undefined && isSymbol(at) ? `Describe symbol (default ${at}): ` : "Describe symbol: ";
      },
      collection: () => [...e8.commandNames(), ...e8.variableNames(), ...e8.faceList()],
    },
  ],
  run: (name) => {
    if (name === "") {
      const at = symbolAtPoint();
      if (at === undefined || !isSymbol(at)) e8.userError("No symbol here");
      name = at;
    }
    if (!isSymbol(name)) e8.signal("error", `${name} is not a command, a variable or a face`);
    const symbol = name;
    const variable = isVariable(symbol) ? variableView(symbol) : undefined;
    withHelpWindow(() => insertSymbol(symbol, variable));
  },
});

// --- Following links in *Help*, after help-mode.el and button.el ------------

/** Shows what a button leads to. */
function followXref(xref: Xref): void {
  const [kind, name] = xref;
  switch (kind) {
    case "modes": {
      const [, major, modeName, ...minors] = xref;
      withHelpWindow(() => insertModes(major, modeName ?? major, minors));
      break;
    }
    case "call":
      (e8.call as (command: string, ...args: string[]) => unknown)(name, ...xref.slice(2));
      break;
    case "command":
      e8.call("describe-command", name);
      break;
    case "variable":
      e8.call("describe-variable", name);
      break;
    case "face":
      e8.call("describe-face", name);
      break;
    case "key":
      e8.call("describe-key", name);
      break;
    case "symbol":
      e8.call("describe-symbol", name);
      break;
  }
}

/** The link of the button at point, if point is on one. */
function xrefAt(position: number): Xref | undefined {
  const xref = e8.getTextProperty(position, "help-xref");
  return Array.isArray(xref) && xref.length >= 2 ? (xref.map(String) as Xref) : undefined;
}

const helpFollowSymbol = e8.defineCommand({
  name: "help-follow-symbol",
  doc: "Describe the name at point: a command, a variable or a face.",
  run: () => {
    const at = symbolAtPoint();
    if (at === undefined || !isSymbol(at)) e8.userError("No symbol here");
    e8.call("describe-symbol", at);
  },
});

const helpFollow = e8.defineCommand({
  name: "help-follow",
  doc: "Follow the link at point: the button there, or else the name point is on.",
  run: () => {
    const xref = xrefAt(e8.point());
    if (xref !== undefined) followXref(xref);
    else e8.call("help-follow-symbol");
  },
});

/** The start of the next button after a position, or undefined at the end. */
function nextButtonStart(position: number): number | undefined {
  let p: number | undefined = position;
  while (p !== undefined) {
    p = e8.nextSinglePropertyChange(p, "button");
    if (p !== undefined && e8.getTextProperty(p, "button")) return p;
  }
  return undefined;
}

/** The start of the button before a position, or undefined at the start. */
function previousButtonStart(position: number): number | undefined {
  let p: number | undefined = position;
  while (p !== undefined) {
    p = e8.previousSinglePropertyChange(p, "button");
    if (p !== undefined && e8.getTextProperty(p, "button") && !(p > 0 && e8.getTextProperty(p - 1, "button"))) return p;
  }
  return undefined;
}

/** Moves to the nth button on from point, wrapping round the buffer, as forward-button with WRAP. */
function moveToButton(n: number): void {
  const forward = n > 0;
  for (let i = 0; i < Math.abs(n); i++) {
    const found = forward ? nextButtonStart(e8.point()) : previousButtonStart(e8.point());
    if (found !== undefined) {
      e8.gotoChar(found);
      continue;
    }
    const wrapped = forward ? nextButtonStart(e8.pointMin()) : previousButtonStart(e8.pointMax());
    if (wrapped === undefined) e8.userError("No buttons");
    e8.gotoChar(wrapped);
  }
}

const forwardButton = e8.defineCommand({
  name: "forward-button",
  doc: "Move to the next button, going round to the first after the last; with a count, that many on.",
  params: [{ name: "n", kind: "count" }],
  run: (n) => moveToButton(n),
});

const backwardButton = e8.defineCommand({
  name: "backward-button",
  doc: "Move to the previous button, going round to the last before the first; with a count, that many back.",
  params: [{ name: "n", kind: "count" }],
  run: (n) => moveToButton(-n),
});

const helpGoBack = e8.defineCommand({
  name: "help-go-back",
  doc: "Show what *Help* showed before this.",
  run: () => {
    if (shown <= 0) e8.userError("No previous help buffer");
    shown--;
    showItem(history[shown]);
  },
});

const helpGoForward = e8.defineCommand({
  name: "help-go-forward",
  doc: "Show what *Help* showed after this, having gone back.",
  run: () => {
    if (shown >= history.length - 1) e8.userError("No next help buffer");
    shown++;
    showItem(history[shown]);
  },
});

const helpBindings = {
  RET: helpFollow,
  "C-c C-c": helpFollowSymbol,
  TAB: forwardButton,
  "<backtab>": backwardButton,
  l: helpGoBack,
  "C-c C-b": helpGoBack,
  r: helpGoForward,
  "C-c C-f": helpGoForward,
};

e8.defineMajorMode({
  name: "help-mode",
  modeName: "Help",
  parent: "special-mode",
  doc:
    "The major mode of the *Help* buffer. RET follows the name at point to its description, TAB and S-TAB move between the names, " +
    "l and r go back and forward through what was shown, and q goes back to the buffer before it.",
  bindings: helpBindings,
});

// --- Apropos, after apropos.el ------------------------------------------------

/** Whether a name matches an apropos pattern: words separated by spaces, any of which it contains, or an Emacs regexp. */
function aproposMatches(pattern: string, name: string): boolean {
  if (/\s/.test(pattern)) {
    const words = pattern.split(/\s+/).filter((w) => w !== "");
    return words.some((w) => name.includes(w));
  }
  return e8.stringMatch(pattern, name) !== undefined;
}

type AproposKind = "Command" | "Variable" | "Face";

/** Shows names matching a pattern in *Apropos*, each with its summary and, for a command, its keys. */
function apropos(pattern: string, kinds: AproposKind[]): void {
  const entries: [string, AproposKind, string][] = [];
  if (kinds.includes("Command")) {
    for (const name of e8.commandNames()) if (aproposMatches(pattern, name)) entries.push([name, "Command", firstLine(e8.documentation(name))]);
  }
  if (kinds.includes("Variable")) {
    for (const name of e8.variableNames()) if (aproposMatches(pattern, name)) entries.push([name, "Variable", firstLine(e8.variableDocumentation(name))]);
  }
  if (kinds.includes("Face")) {
    for (const name of e8.faceList()) if (aproposMatches(pattern, name)) entries.push([name, "Face", firstLine(e8.faceInfo(name)?.doc)]);
  }
  if (entries.length === 0) e8.userError(`No matches for "${pattern}"`);
  entries.sort(([a], [b]) => keyLess(a, b));
  const buffer = e8.getBufferCreate("*Apropos*");
  e8.withCurrentBuffer(buffer, () => {
    if (e8.variable("major-mode") !== "apropos-mode") e8.call("apropos-mode");
    e8.letBind({ "inhibit-read-only": true }, () => {
      e8.deleteRegion(e8.pointMin(), e8.pointMax());
      for (const [name, kind, summary] of entries) {
        const xref: Xref = kind === "Command" ? ["command", name] : kind === "Variable" ? ["variable", name] : ["face", name];
        e8.insert(button(name, xref));
        if (kind === "Command") {
          const keys = keysFor(name);
          e8.insert(`${" ".repeat(Math.max(1, 30 - name.length))}${keys.length === 0 ? `M-x ${name}` : keys.join(", ")}`);
        }
        e8.insert(`\n  ${kind}: ${summary === "" ? "(not documented)" : summary}\n`);
      }
      e8.gotoChar(e8.pointMin());
    });
    e8.setBufferModified(false);
  });
  e8.call("display-buffer", "*Apropos*");
}

e8.defineMajorMode({
  name: "apropos-mode",
  modeName: "Apropos",
  parent: "special-mode",
  doc: "The major mode of the *Apropos* buffer: RET on a name describes it, TAB and S-TAB move between the names, and q goes back.",
  bindings: helpBindings,
});

const aproposPrompt = (what: string) => `Search for ${what} (word list or regexp): `;

const aproposCommand = e8.defineCommand({
  name: "apropos-command",
  doc: "List the commands whose names match a pattern, with their keys and what they do: words separated by spaces, any of which a name contains, or an Emacs regexp.",
  params: [{ name: "pattern", prompt: aproposPrompt("command") }],
  run: (pattern) => apropos(pattern, ["Command"]),
});

e8.defineCommand({
  name: "apropos-variable",
  doc: "List the variables whose names match a pattern, with what they hold: words separated by spaces, any of which a name contains, or an Emacs regexp.",
  params: [{ name: "pattern", prompt: aproposPrompt("variable") }],
  run: (pattern) => apropos(pattern, ["Variable"]),
});

e8.defineCommand({
  name: "apropos",
  doc: "List the commands, variables and faces whose names match a pattern: words separated by spaces, any of which a name contains, or an Emacs regexp.",
  params: [{ name: "pattern", prompt: aproposPrompt("symbol") }],
  run: (pattern) => apropos(pattern, ["Command", "Variable", "Face"]),
});

// --- The message log and the keys typed lately -----------------------------

e8.defineCommand({
  name: "view-echo-area-messages",
  doc: "Show the *Messages* buffer: the messages shown in the echo area, newest last.",
  run: () => {
    e8.getBufferCreate("*Messages*");
    e8.withCurrentBuffer("*Messages*", () => {
      e8.setReadOnly(false);
      eraseBuffer();
      const lines = e8.messages();
      e8.insert(lines.length === 0 ? "" : lines.join("\n") + "\n");
      e8.setReadOnly(true);
      e8.setBufferModified(false);
      e8.gotoChar(e8.bufferSize());
    });
    e8.call("display-buffer", "*Messages*");
  },
});

// The keys typed lately, after help.el's view-lossage.

const viewLossage = e8.defineCommand({
  name: "view-lossage",
  doc:
    "Show the keys typed lately and the commands they ran, oldest first.\n\n" +
    "Each line is the keys of one command, with the command as a comment. lossage-size says how many keys are kept.",
  run: () => {
    // As view-lossage writes them: the keys separated by spaces, a line a
    // command, its name a comment indented to column 24 with tabs, as
    // comment-indent leaves it, or a space after keys that reach past it.
    let text = "";
    let line = "";
    for (const entry of e8.recentKeys(true)) {
      if (typeof entry === "string") {
        line += ` ${entry}`;
        continue;
      }
      const column = line.length;
      const indent = column >= 24 ? " " : "\t".repeat(3 - Math.floor(column / 8));
      text += `${line}${indent};; ${entry.command}\n`;
      line = "";
    }
    const whole = text + line;
    withHelpWindow(() => e8.insert(whole));
  },
});

// --- Help on help, after help.el's help-for-help -----------------------------

const helpForHelp = e8.defineCommand({
  name: "help-for-help",
  doc: "List the help commands: each key after C-h, its command and what it does.",
  run: () => {
    const bindings = e8.keymapBindings("help-map").sort(([a], [b]) => keyLess(a, b));
    withHelpWindow(() => {
      e8.insert("Help is on C-h (or <f1>) followed by one of these keys. C-h after a prefix key, such as C-x C-h, lists the keys under it.\n\n");
      for (const [keys, command] of bindings) {
        e8.insert(`C-h ${keys}`.padEnd(10));
        e8.insert(commandButton(command));
        e8.insert(`: ${firstLine(e8.documentation(command))}\n`);
      }
    });
  },
});

// --- News, after help.el's view-emacs-news and emacs-news-mode.el ------------

/**
 * A release's heading in a NEWS file, "* Changes in E8 0.5.15", its version
 * the first group. View-emacs-news takes the first number on the line, which
 * E8's name would be, so here it is the number that ends the line.
 */
const NEWS_HEADING = /^\* .* ([0-9]+\.[0-9]+(?:\.[0-9]+)?)$/gm;

/** The releases a NEWS file tells of, newest first, as view-emacs-news offers them. */
export function newsVersions(text: string): string[] {
  const versions = new Set<string>();
  for (const m of allMatches(NEWS_HEADING, text)) versions.add(m[1]);
  return [...versions].sort((a, b) => versionLess(b, a));
}

/**
 * Makes the names quoted 'like-this' that are commands, variables or faces
 * into buttons to their help, and gives headings their level's face, as
 * emacs-news--buttonize and outline-minor-mode-highlight do. Only styles
 * the text, so it is not a change to the buffer.
 */
export function fontifyNews(start: number, end: number): void {
  e8.withSilentModifications(() =>
    e8.letBind({ "inhibit-read-only": true }, () =>
      e8.saveExcursion(() => {
        e8.gotoChar(start);
        while (e8.reSearchForward("^\\(\\*+\\) .*$", { bound: end, noerror: true }) !== undefined) {
          const level = e8.matchEnd(1)! - e8.matchBeginning(1)!;
          e8.putTextProperty(e8.matchBeginning(0)!, e8.matchEnd(0)!, "face", `outline-${((level - 1) % 8) + 1}`);
        }
        e8.gotoChar(start);
        while (e8.reSearchForward("'\\([^- \t\n'][^ \t\n']*\\)'", { bound: end, noerror: true }) !== undefined) {
          const name = e8.matchString(1)!;
          if (!isSymbol(name)) continue;
          const [from, to] = [e8.matchBeginning(1)!, e8.matchEnd(1)!];
          e8.putTextProperty(from, to, "face", "button");
          e8.putTextProperty(from, to, "button", true);
          e8.putTextProperty(from, to, "help-xref", ["symbol", name]);
        }
      }),
    ),
  );
}

/** Whether point is on a heading line of a NEWS buffer. */
const onNewsHeading = () => e8.lookingAt("\\*+ ", e8.lineBeginningPosition());

const newsCycle = e8.defineCommand({
  name: "e8-news-cycle",
  doc: "On a heading, fold or unfold it as outline-cycle does; anywhere else, move to the next button.",
  run: () => e8.call(onNewsHeading() ? "outline-cycle" : "forward-button"),
});

const newsCycleBuffer = e8.defineCommand({
  name: "e8-news-cycle-buffer",
  doc: "On a heading, cycle the whole buffer between its top headings, all headings and everything, as outline-cycle-buffer does; anywhere else, move to the previous button.",
  run: () => e8.call(onNewsHeading() ? "outline-cycle-buffer" : "backward-button"),
});

e8.defineMajorMode({
  name: "e8-news-view-mode",
  modeName: "NEWS",
  parent: "special-mode",
  doc:
    "The major mode for reading a NEWS file, as Emacs's emacs-news-view-mode: a heading for each release, and under it one for each change. " +
    "TAB on a heading folds it, S-TAB folds them all, RET on a name describes it, C-c C-n and C-c C-p move between headings, and q quits.",
  bindings: {
    RET: helpFollow,
    TAB: newsCycle,
    "<backtab>": newsCycleBuffer,
    "C-c C-n": "outline-next-visible-heading",
    "C-c C-p": "outline-previous-visible-heading",
    "C-c C-u": "outline-up-heading",
  },
  setup: () => {
    e8.callWithPrefix(1, "outline-minor-mode");
    e8.setVariable("imenu-generic-expression", [[null, "^\\*+ .*$", 0]]);
  },
});

const viewE8News = e8.defineCommand({
  name: "view-e8-news",
  doc:
    "Show E8's news: the changes in each release, newest first, in a buffer of its own.\n\n" +
    "With a prefix argument, ask for a release and show only its changes, narrowed to them; C-x n w shows the rest again.",
  params: [{ name: "arg", kind: "prefix" }],
  run: (arg: e8.PrefixArg) => {
    const text = e8.dataFile("NEWS");
    if (text === undefined) e8.signal("error", "E8 carries no NEWS file");
    let version: string | undefined;
    if (arg !== null && arg !== undefined) {
      const versions = newsVersions(text);
      const current = versions[0];
      version = e8.completingRead(`Read NEWS for the version (default ${current}): `, versions, { default: current }) || current;
      if (!versions.includes(version)) e8.signal("error", `No news about version ${version}`);
    }
    const buffer = newsBuffer();
    e8.withCurrentBuffer(buffer, () => {
      e8.widen();
      e8.letBind({ "inhibit-read-only": true }, () => {
        e8.deleteRegion(e8.pointMin(), e8.pointMax());
        e8.insert(text);
      });
      if (e8.variable("major-mode") !== "e8-news-view-mode") e8.call("e8-news-view-mode");
      fontifyNews(e8.pointMin(), e8.pointMax());
      e8.setBufferModified(false);
      e8.gotoChar(e8.pointMin());
      if (version !== undefined) narrowToRelease(version);
    });
    e8.call("switch-to-buffer", e8.bufferName(buffer)!);
  },
});
e8.defalias("view-emacs-news", "view-e8-news");

/**
 * The buffer to show the news in: the one an earlier C-h n made, else a
 * new one, "NEWS" unless a buffer has that name, as find-file names the
 * buffer of a second file called NEWS "NEWS<2>". Never a buffer visiting a
 * file of its own, whose text and unsaved edits are the user's.
 */
function newsBuffer(): e8.Buffer {
  for (const name of e8.bufferList()) {
    if (name !== "NEWS" && !name.startsWith("NEWS<")) continue;
    const ours = e8.withCurrentBuffer(name, () => e8.variable("major-mode") === "e8-news-view-mode" && e8.bufferFileName() === undefined);
    if (ours) return e8.getBuffer(name)!;
  }
  const buffer = e8.getBufferCreate(e8.generateNewBufferName("NEWS"));
  // Its text is made again each time, never edited: nothing to undo.
  e8.bufferDisableUndo(buffer);
  return buffer;
}

/**
 * Narrows a NEWS buffer to what it says of one release: from its first
 * heading to the next heading of another release, as view-emacs-news does.
 */
function narrowToRelease(version: string): void {
  const quoted = version.replace(/\./g, "\\.");
  if (e8.reSearchForward(`^\\* .* ${quoted}$`, { noerror: true }) === undefined) return;
  const start = e8.lineBeginningPosition();
  let end = e8.pointMax();
  while (e8.reSearchForward("^\\* .* \\([0-9]+\\.[0-9]+\\(?:\\.[0-9]+\\)?\\)$", { noerror: true }) !== undefined) {
    if (e8.matchString(1) !== version) {
      end = e8.lineBeginningPosition();
      break;
    }
  }
  e8.narrowToRegion(start, end);
  e8.gotoChar(start);
}

// --- The keys, as help.el's help-map ----------------------------------------

e8.bindKey("C-h a", aproposCommand);
e8.bindKey("C-h b", describeBindings);
e8.bindKey("C-h c", describeKeyBriefly);
e8.bindKey("C-h e", "view-echo-area-messages");
e8.bindKey("C-h f", describeFunction);
e8.bindKey("C-h k", describeKey);
e8.bindKey("C-h l", viewLossage);
e8.bindKey("C-h m", describeMode);
e8.bindKey("C-h n", viewE8News);
e8.bindKey("C-h C-n", viewE8News);
e8.bindKey("C-h o", describeSymbol);
e8.bindKey("C-h v", describeVariable);
e8.bindKey("C-h w", whereIs);
e8.bindKey("C-h x", describeCommand);
e8.bindKey("C-h ?", helpForHelp);
e8.bindKey("C-h C-h", helpForHelp);
// <f1> is help too, as in Emacs: the same prefix map as C-h.
e8.bindKey("<f1>", e8.variable("help-map") as e8.Keymap);

// keymap.c's describe-vector and help--describe-vector, and syntax.c's
// internal-describe-syntax-value, which describe-syntax and
// describe-categories are written on (ADR 0088).

/** An event as key-description writes it alone: C-@ to C-z, TAB, RET, ESC, SPC, DEL, else the character. */
function eventDescription(n: number): string {
  const named: Record<number, string> = { 0: "C-@", 9: "TAB", 13: "RET", 27: "ESC", 32: "SPC", 127: "DEL" };
  if (named[n] !== undefined) return named[n];
  if (n < 32) return `C-${String.fromCodePoint(n + 96)}`;
  return String.fromCodePoint(n);
}

/** A vector's or char-table's entries as describe_vector walks them: each run of equal values, from the lowest index. */
function vectorRuns(vector: e8.Value[] | e8.CharTable): [number, number, e8.Value][] {
  if (Array.isArray(vector)) {
    const runs: [number, number, e8.Value][] = [];
    for (let i = 0; i < vector.length; i++) {
      const v = vector[i];
      if (v === null || v === undefined) continue;
      let j = i;
      while (j + 1 < vector.length && vector[j + 1] !== null && vector[j + 1] !== undefined && e8.prin1ToString(vector[j + 1]) === e8.prin1ToString(v)) j++;
      runs.push([i, j, v]);
      i = j;
    }
    return runs;
  }
  const ranges: [number, number, e8.Value][] = [];
  e8.mapCharTable((key, value) => {
    if (value === null || value === undefined) return;
    const [from, to] = typeof key === "number" ? [key, key] : key;
    ranges.push([from, to, value]);
  }, vector);
  ranges.sort((a, b) => a[0] - b[0]);
  // Adjacent ranges of one value are one run, as char_table_ref_and_range finds it.
  const runs: [number, number, e8.Value][] = [];
  for (const r of ranges) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last[1] + 1 === r[0] && last[2] === r[2]) last[1] = r[1];
    else runs.push([...r]);
  }
  return runs;
}

/**
 * Inserts a description of a vector's or char-table's entries, as
 * keymap.c's describe_vector: a newline first, then each run of equal
 * entries as its first key, " .. " and its last, and the entry described.
 */
function describeVectorWith(
  vector: e8.Value[] | e8.CharTable,
  prefix: string,
  describe: (value: e8.Value) => void,
  options: { partial?: boolean; shadow?: e8.Keymap[]; entireMap?: e8.Keymap; mentionShadow?: boolean; keymap?: boolean } = {},
): void {
  if (!Array.isArray(vector) && !e8.charTableP(vector)) e8.signal("wrong-type-argument", `Wrong type argument: vector-or-char-table-p, ${e8.prin1ToString(vector)}`, [Symbol.for("vector-or-char-table-p"), vector]);
  const elementPrefix = !options.keymap && prefix !== "" ? `${prefix} ` : "";
  const keyText = (n: number) => (options.keymap && prefix !== "" ? `${prefix} ${eventDescription(n)}` : elementPrefix + eventDescription(n));
  let first = true;
  for (const [start, end, definition] of vectorRuns(vector)) {
    if (options.partial && typeof definition === "string" && e8.get(definition, "suppress-keymap")) continue;
    let shadowedBy: e8.Value | undefined;
    if (options.shadow && options.shadow.length > 0) {
      for (const map of options.shadow) {
        shadowedBy = e8.lookupKey(map, eventDescription(start)) ?? undefined;
        if (shadowedBy !== undefined) break;
      }
      if (shadowedBy !== undefined && shadowedBy !== definition && !options.mentionShadow) continue;
    }
    if (options.entireMap && e8.lookupKey(options.entireMap, eventDescription(start)) !== definition) continue;
    if (first) {
      e8.insert("\n");
      first = false;
    }
    e8.insert(keyText(start));
    if (end !== start) e8.insert(` .. ${keyText(end)}`);
    describe(definition);
    if (shadowedBy !== undefined && shadowedBy !== definition) {
      e8.gotoChar(e8.point() - 1);
      e8.insert(typeof shadowedBy === "string" ? `  (currently shadowed by \`${shadowedBy}')` : "  (currently shadowed)");
      e8.gotoChar(e8.point() + 1);
    }
  }
}

/** Describe-vector's default describer: princ at column 16, then a newline, as describe_vector_princ. */
const princAt16 = (describer: (value: e8.Value) => void) => (value: e8.Value) => {
  // At column 16, or a space past the key, as indent-to with a minimum of 1.
  if (e8.currentColumn() >= 15) e8.insert(" ");
  else e8.indentTo(16);
  describer(value);
  e8.insert("\n");
};

const princ = (value: e8.Value) => e8.insert(e8.prin1ToString(value, true));

/** Inserts a description of a vector's or char-table's entries, each through DESCRIBER (princ by default), as describe-vector. */
export function describeVector(vector: e8.Value[] | e8.CharTable, describer?: ((value: e8.Value) => void) | string | null): void {
  const describe = describer === undefined || describer === null ? princ : (v: e8.Value) => e8.funcall(describer as any, v);
  describeVectorWith(vector, "", princAt16(describe));
}
e8.defun("describe-vector", describeVector);

/** Inserts a description of a keymap's vector or char-table under a prefix, as help--describe-vector, which describe-map uses. */
export function helpDescribeVector(
  vector: e8.Value[] | e8.CharTable,
  prefix: string | null,
  describer: ((value: e8.Value) => void) | string,
  partial: boolean,
  shadow: e8.Keymap[] | null,
  entireMap: e8.Keymap | null,
  mentionShadow: boolean,
): void {
  describeVectorWith(vector, prefix ?? "", (v) => e8.funcall(describer as any, v), {
    partial: Boolean(partial),
    shadow: shadow ?? undefined,
    entireMap: entireMap ?? undefined,
    mentionShadow: Boolean(mentionShadow),
    keymap: true,
  });
}
e8.defun("help--describe-vector", helpDescribeVector);

/** The letters of syntax classes, as syntax.c's syntax_code_spec, and what each means. */
const SYNTAX_SPEC = " .w_()'\"$\\/<>@!|";
const SYNTAX_MEANING = ["whitespace", "punctuation", "word", "symbol", "open", "close", "prefix", "string", "math", "escape", "charquote", "comment", "endcomment", "inherit", "comment fence", "string fence"];

/**
 * Inserts a description of a raw syntax descriptor, as syntax.c's
 * internal-describe-syntax-value: its class's letter, its match, its
 * flags, and what they mean; "default" for nil, "invalid" for what is none.
 */
export function internalDescribeSyntaxValue(syntax: e8.Value): e8.Value {
  if (syntax === null || syntax === undefined) {
    e8.insert("default");
    return syntax;
  }
  if (e8.charTableP(syntax)) {
    e8.insert("deeper char-table ...");
    return syntax;
  }
  const pair = syntax as [e8.Value, e8.Value];
  const [first, matchValue] = Array.isArray(pair) ? pair : [undefined, undefined];
  const match = typeof matchValue === "string" ? matchValue.codePointAt(0) : typeof matchValue === "number" ? matchValue : undefined;
  if (typeof first !== "number" || !Number.isInteger(first) || (matchValue !== null && matchValue !== undefined && match === undefined)) {
    e8.insert("invalid");
    return syntax;
  }
  const code = first & 0o377;
  if (code >= SYNTAX_MEANING.length) {
    e8.insert("invalid");
    return syntax;
  }
  const flag = (bit: number) => (first & (1 << bit)) !== 0;
  const [start1, start2, end1, end2, prefix, styleB, nested, styleC] = [16, 17, 18, 19, 20, 21, 22, 23].map(flag);
  const matchChar = match === undefined ? undefined : String.fromCodePoint(match);
  let text = SYNTAX_SPEC[code] + (matchChar ?? " ");
  text += (start1 ? "1" : "") + (start2 ? "2" : "") + (end1 ? "3" : "") + (end2 ? "4" : "") + (prefix ? "p" : "") + (styleB ? "b" : "") + (styleC ? "c" : "") + (nested ? "n" : "");
  text += `\twhich means: ${SYNTAX_MEANING[code]}`;
  if (matchChar !== undefined) text += `, matches ${matchChar}`;
  if (start1) text += ",\n\t  is the first character of a comment-start sequence";
  if (start2) text += ",\n\t  is the second character of a comment-start sequence";
  if (end1) text += ",\n\t  is the first character of a comment-end sequence";
  if (end2) text += ",\n\t  is the second character of a comment-end sequence";
  if (styleB) text += " (comment style b)";
  if (styleC) text += " (comment style c)";
  if (nested) text += " (nestable)";
  if (prefix) text += ",\n\t  is a prefix character for ‘backward-prefix-chars’";
  e8.insert(text);
  return syntax;
}
e8.defun("internal-describe-syntax-value", internalDescribeSyntaxValue);

// keyboard.c's and xdisp.c's internal functions by their Lisp names.
e8.defun("set--this-command-keys", (keys: string) => e8.setThisCommandKeysFromChars(keys));
e8.defun("display--line-is-continued-p", () => e8.displayLineIsContinuedP());
