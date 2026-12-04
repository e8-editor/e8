// Replacing, after Emacs's replace.el: query-replace (M-%) and
// query-replace-regexp (C-M-%) ask at each match, and replace-string and
// replace-regexp replace every match. All of them work from point to the
// end of the buffer, or on the region when it is active and they run from
// a key or M-x; with C-- they work backward, from point to the start.
//
// While query-replace asks, query-replace-map overrides other keymaps:
// y or SPC replaces and moves on, n or DEL skips, ! replaces the rest, . replaces
// and stops, "," replaces and stays, ^ goes back to the last match, and q or
// RET stops. Any other key stops and then runs.

import { barfIfBufferReadOnly, forwardLine, regexpQuote } from "subr";
import { readBuffer } from "minibuffer";

e8.defineFace({
  name: "query-replace",
  doc: "The match query-replace is asking about.",
  attributes: { inherit: "isearch" },
});

e8.defineVariable({
  name: "query-replace-history",
  doc: "Strings and replacements answered to query-replace and the other replace commands, newest first.",
  value: [],
});

e8.defineVariable({
  name: "case-replace",
  doc:
    "Whether replacing follows the case of the text replaced, when the search ignores case: " +
    "\"foo\" replacing \"Hello\" gives \"Foo\", and replacing \"HELLO\" gives \"FOO\".",
  value: true,
});

interface Replace {
  from: string;
  to: string;
  regexp: boolean;
  /** Whether the replacement is taken as it is, rather than with \\& and \\N. */
  literal: boolean;
  /** How the messages name what is replaced. */
  shown: string;
  caseFold: boolean;
  /** Whether the match asked about was already replaced, by ",". */
  replaced: boolean;
  /** Where the search goes on from. */
  next: number;
  /** Whether it goes from point toward the start, as C-- asks. */
  backward: boolean;
  /** Where a backward replacement stops, the start of the region or the accessible text. */
  limit: number;
  count: number;
  /** The match being asked about. */
  match?: { start: number; end: number };
  /** Positions of earlier matches, for ^. */
  history: number[];
  current?: number;
  others: number[];
  /** Whether it is one of several buffers, as fileloop replaces in, taking Y and N. */
  multi?: boolean;
}

let replacing: Replace | undefined;

/**
 * How the last query-replace ended, for fileloop: "stop" when quit, "all"
 * when Y said to replace in the remaining buffers without asking, "skip"
 * when N said to go on to the next, else "done".
 */
let outcome: "done" | "stop" | "all" | "skip" = "done";
/** Whether Y was typed, so the next buffers are replaced without asking, as automatic-all. */
let multiAll = false;

/** The range to work on: the active region from a key or M-x, else point to the end. */
function scope(fromPoint = false, backward = false): { start: number; endMarker: number; limit: number } {
  let start = e8.point();
  // To the end of the accessible text, as Emacs's searches stop there.
  let end = e8.pointMax();
  let limit = e8.pointMin();
  // An empty region counts as none, as use-region-p says.
  const mark = e8.mark() ?? start;
  if (!fromPoint && e8.calledInteractively() && e8.regionActive() && mark !== start) {
    end = Math.max(mark, start);
    // Backward, from the region's end to its start, as perform-replace does.
    if (backward) {
      limit = Math.min(mark, start);
      start = end;
    } else start = Math.min(mark, start);
    e8.deactivateMark();
  }
  // An overlay keeps the end in place as replacements change the text before it.
  const endMarker = e8.makeOverlay(end, end);
  return { start, endMarker, limit };
}

function endOf(marker: number): number {
  return e8.overlayStart(marker) ?? e8.pointMax();
}

/**
 * Whether a buffer's isearch-filter-predicate lets a match be replaced, as
 * perform-replace asks it; the default, which concerns invisible text, is
 * left to the search.
 */
function allowed(m: { start: number; end: number }): boolean {
  const p = e8.variable("isearch-filter-predicate");
  if (p === null || p === undefined || p === false || p === "isearch-filter-visible") return true;
  const ok = e8.saveExcursion(() => e8.funcall(p as string, m.start, m.end));
  return ok !== null && ok !== false && ok !== undefined;
}

/** Finds the next match from a position, stepping past empty matches where the last one ended, and past matches the filter refuses. */
function findFrom(r: Replace, from: number, end: number, lastEnd: number | undefined) {
  for (let at = from; ; ) {
    const m = findFromOnce(r, at, end, lastEnd);
    if (m === undefined || allowed(m)) return m;
    at = m.end > m.start ? m.end : m.end + 1;
    if (at > end) return undefined;
  }
}

function findFromOnce(r: Replace, from: number, end: number, lastEnd: number | undefined) {
  let m = e8.search(r.from, { from, regexp: r.regexp, bound: end, caseFold: r.caseFold });
  if (m && m.start === m.end && m.start === lastEnd) {
    if (from + 1 > end) return undefined;
    m = e8.search(r.from, { from: from + 1, regexp: r.regexp, bound: end, caseFold: r.caseFold });
  }
  // As in Emacs, nothing is replaced once the search reaches the end.
  if (m && m.start === m.end && m.start >= end) return undefined;
  return m;
}

/** Finds the match before a position, back to the limit, stepping past an empty match where the last one started, and past matches the filter refuses. */
function findBack(r: Replace, from: number, lastStart: number | undefined) {
  for (let at = from; ; ) {
    const m = findBackOnce(r, at, lastStart);
    if (m === undefined || allowed(m)) return m;
    at = m.end > m.start ? m.start : m.start - 1;
    if (at <= r.limit) return undefined;
  }
}

function findBackOnce(r: Replace, from: number, lastStart: number | undefined) {
  // As perform-replace stops at the limit or the start of the buffer.
  if (from <= r.limit) return undefined;
  let m = e8.search(r.from, { from, regexp: r.regexp, backward: true, bound: r.limit, caseFold: r.caseFold });
  if (m && m.start === m.end && m.start === lastStart) {
    if (from - 1 <= r.limit) return undefined;
    m = e8.search(r.from, { from: from - 1, regexp: r.regexp, backward: true, bound: r.limit, caseFold: r.caseFold });
  }
  return m;
}

/** The next match in the direction replacing goes. */
function findNext(r: Replace, from: number, last: number | undefined) {
  return r.backward ? findBack(r, from, last) : findFrom(r, from, endOf(endMarker), last);
}

function replaceCurrent(r: Replace): number {
  const fixedCase = !(r.caseFold && e8.variable("case-replace") === true);
  const replaced = e8.replaceMatch(r.to, { literal: r.literal, fixedCase });
  r.count += 1;
  return replaced.end;
}

function occurrences(n: number): string {
  return `Replaced ${n} occurrence${n === 1 ? "" : "s"}`;
}

/** Replaces every match from `start` up to the end marker, returning how many. */
function replaceAll(r: Replace, start: number, endMarker: number, last?: number): void {
  let pos = start;
  if (r.backward) {
    // Each match's start, where the next search back begins, as perform-replace leaves point.
    let lastStart = last;
    for (;;) {
      const m = findBack(r, pos, lastStart);
      if (m === undefined) break;
      replaceCurrent(r);
      pos = m.start;
      lastStart = pos;
    }
    e8.gotoChar(pos);
    return;
  }
  // Where the last match replaced ended, past which an empty match is not taken again.
  let lastEnd = last;
  for (;;) {
    const m = findFrom(r, pos, endOf(endMarker), lastEnd);
    if (m === undefined) break;
    pos = replaceCurrent(r);
    lastEnd = pos;
    if (m.start === m.end) {
      // Step past an empty match so the next search moves on.
      if (pos >= endOf(endMarker)) break;
    }
  }
  e8.gotoChar(pos);
}

function clearHighlights(r: Replace) {
  if (r.current !== undefined) e8.deleteOverlay(r.current);
  r.current = undefined;
  for (const id of r.others) e8.deleteOverlay(id);
  r.others = [];
}

function highlight(r: Replace, endMarker: number) {
  clearHighlights(r);
  if (r.match === undefined) return;
  r.current = e8.makeOverlay(r.match.start, r.match.end, { face: "query-replace", priority: 1001 });
  // The matches still to come, after it, or before it going backward.
  let pos = r.backward ? r.match.start : r.match.end;
  const bound = r.backward ? r.limit : endOf(endMarker);
  while (r.others.length < 200) {
    const m = e8.search(r.from, { from: pos, regexp: r.regexp, backward: r.backward, bound, caseFold: r.caseFold });
    if (m === undefined || m.end === m.start) break;
    r.others.push(e8.makeOverlay(m.start, m.end, { face: "lazy-highlight", priority: 1000 }));
    pos = r.backward ? m.start : m.end;
  }
}

let endMarker = -1;

/** Moves to the next match and asks about it, or finishes if there is none. */
function askNext(r: Replace) {
  const last = r.match === undefined ? undefined : r.next;
  const m = findNext(r, r.next, last);
  if (m === undefined) {
    finish(r);
    return;
  }
  r.match = { start: m.start, end: m.end };
  r.replaced = false;
  e8.gotoChar(r.backward ? m.start : m.end);
  highlight(r, endMarker);
  e8.message(`Query replacing ${r.shown} with ${r.to}: (? for help) `);
}

function finish(r: Replace) {
  clearHighlights(r);
  e8.deleteOverlay(endMarker);
  e8.setOverridingMap(null);
  replacing = undefined;
  e8.message(occurrences(r.count));
  if (r === waiting) {
    waiting = undefined;
    e8.call("exit-recursive-edit");
  }
}

/** The query-replace that queryReplace waits for, in a recursive edit. */
let waiting: Replace | undefined;

function start(
  from: string,
  to: string,
  regexp: boolean,
  query: boolean,
  options: { literal?: boolean; shown?: string; fromPoint?: boolean; delimited?: boolean; backward?: boolean; multi?: boolean } = {},
) {
  if (from === "") throw new Error("Empty search string");
  const caseFold = e8.foldCaseFor(from, true);
  // The messages say how it replaces, as perform-replace's: backward, word, regexp.
  const how = `${options.backward ? "backward " : ""}${options.delimited ? "word " : ""}${regexp ? "regexp " : ""}`;
  options = { ...options, shown: how + (options.shown ?? from) };
  // Whole words only, as perform-replace's delimited-flag puts \b round it.
  if (options.delimited) {
    options = { ...options, literal: options.literal ?? !regexp };
    from = `\\b${regexp ? from : regexpQuote(from)}\\b`;
    regexp = true;
  }
  const backward = options.backward === true;
  const { start, endMarker: marker, limit } = scope(options.fromPoint, backward);
  e8.pushMark(start);
  const r: Replace = {
    from,
    to,
    regexp,
    literal: options.literal ?? !regexp,
    shown: options.shown ?? from,
    caseFold,
    replaced: false,
    next: start,
    backward,
    limit,
    count: 0,
    history: [],
    others: [],
    multi: options.multi,
  };
  if (!query) {
    replaceAll(r, start, marker);
    e8.deleteOverlay(marker);
    e8.message(occurrences(r.count));
    return;
  }
  endMarker = marker;
  replacing = r;
  e8.setOverridingMap(options.multi ? "multi-query-replace-map" : "query-replace-map");
  askNext(r);
}

/**
 * Query-replaces from point to the end of the buffer and returns once it is
 * done, as query-replace does called from Lisp; `delimited` replaces only
 * whole words. ispell's R uses it.
 */
export function queryReplaceUntilDone(from: string, to: string, delimited = false): void {
  start(from, to, false, true, { literal: true, fromPoint: true, delimited });
  if (replacing === undefined) return;
  waiting = replacing;
  try {
    e8.recursiveEdit();
  } finally {
    if (waiting !== undefined) {
      waiting = undefined;
      if (replacing !== undefined) finish(replacing);
    }
  }
}

/** Forgets that Y was typed, for a new round over several buffers. */
export function resetMultiBuffer(): void {
  multiAll = false;
}

/**
 * Query-replaces `from` with `to` from point to the end of the buffer and
 * returns once done, as perform-replace does for fileloop with
 * multi-query-replace-map: Y replaces the rest here and in the buffers
 * after without asking, N goes on to the next buffer. Returns whether to go
 * on to the next buffer: not if quit.
 */
export function performReplaceUntilDone(from: string, to: string, regexp: boolean, delimited = false): boolean {
  if (multiAll) {
    start(from, to, regexp, false, { fromPoint: true, delimited });
    return true;
  }
  outcome = "done";
  start(from, to, regexp, true, { fromPoint: true, delimited, multi: true });
  if (replacing !== undefined) {
    waiting = replacing;
    try {
      e8.recursiveEdit();
    } finally {
      if (waiting !== undefined) {
        waiting = undefined;
        if (replacing !== undefined) {
          outcome = "stop";
          finish(replacing);
        }
      }
    }
  }
  if ((outcome as string) === "all") multiAll = true;
  return outcome !== "stop";
}

function asking(): Replace {
  if (replacing === undefined) throw new Error("Not replacing");
  return replacing;
}

/** Replaces the match being asked about; the search goes on after it. */
function replaceHere(r: Replace) {
  if (r.match === undefined || r.replaced) return;
  // The match data may have moved on while highlighting; find this match again.
  e8.search(r.from, { from: r.match.start, regexp: r.regexp, bound: r.match.end, caseFold: r.caseFold });
  r.history.push(r.backward ? r.match.end : r.match.start);
  const end = replaceCurrent(r);
  // Backward, the search goes on from the match's start, as perform-replace moves there.
  r.next = r.backward ? r.match.start : end;
  r.match = { start: r.match.start, end };
}

e8.defineKeymap("query-replace-map");

const actions: [string[], string, string, (r: Replace) => void][] = [
  [["y", "SPC"], "query-replace-act", "Replace this match and go on to the next.", (r) => {
    replaceHere(r);
    askNext(r);
  }],
  [["n", "DEL", "<delete>"], "query-replace-skip", "Leave this match and go on to the next.", (r) => {
    if (r.match && !r.replaced) {
      r.history.push(r.backward ? r.match.end : r.match.start);
      r.next = r.backward ? r.match.start : r.match.end;
    }
    askNext(r);
  }],
  [["!"], "query-replace-automatic", "Replace this match and all the rest without asking.", (r) => {
    replaceHere(r);
    // An empty match just replaced, or replaced by ",", is not taken again.
    replaceAll(r, r.next, endMarker, r.match === undefined ? undefined : r.next);
    finish(r);
  }],
  [["."], "query-replace-act-and-exit", "Replace this match and stop.", (r) => {
    replaceHere(r);
    // A round over several buffers stops too, as perform-replace's keep-going is nil.
    outcome = "stop";
    finish(r);
  }],
  [[","], "query-replace-act-and-stay", "Replace this match and stay here; y or n then moves on.", (r) => {
    replaceHere(r);
    r.replaced = true;
    clearHighlights(r);
    e8.gotoChar(r.next);
    e8.message(`Query replacing ${r.shown} with ${r.to}: (? for help) `);
  }],
  [["^"], "query-replace-backup", "Go back to the last match asked about.", (r) => {
    const back = r.history.pop();
    if (back === undefined) {
      e8.message("No previous match");
      return;
    }
    r.next = back;
    r.match = undefined;
    askNext(r);
  }],
  [["q", "RET"], "query-replace-exit", "Stop replacing.", (r) => {
    outcome = "stop";
    finish(r);
  }],
  [["?", "C-h"], "query-replace-help", "Say what the keys do while query-replace asks.", (r) => {
    e8.message(
      "y or SPC: replace, n or DEL: skip, !: replace the rest, .: replace and stop, " +
        ",: replace and stay, ^: back, q or RET: stop",
    );
  }],
];

for (const [keys, name, doc, act] of actions) {
  const command = e8.defineCommand({ name, doc, run: () => act(asking()) });
  for (const key of keys) e8.bindKey(key, command, "query-replace-map");
}

// Replacing in several buffers, as multi-query-replace-map adds: Y for
// all the rest without asking, N for the next buffer.
e8.defineKeymap("multi-query-replace-map");
e8.setKeymapParent("multi-query-replace-map", "query-replace-map");
e8.bindKey(
  "Y",
  e8.defineCommand({
    name: "query-replace-automatic-all",
    doc: "Replace this match and all the rest, in this buffer and the next ones, without asking.",
    run: () => {
      const r = asking();
      replaceHere(r);
      replaceAll(r, r.next, endMarker, r.match === undefined ? undefined : r.next);
      outcome = "all";
      finish(r);
    },
  }),
  "multi-query-replace-map",
);
e8.bindKey(
  "N",
  e8.defineCommand({
    name: "query-replace-exit-current",
    doc: "Leave the rest of this buffer and go on to the next one.",
    run: () => {
      outcome = "skip";
      finish(asking());
    },
  }),
  "multi-query-replace-map",
);

const quit = e8.defineCommand({
  name: "query-replace-quit",
  doc: "Stop replacing, keeping what has been replaced.",
  run: () => {
    outcome = "stop";
    finish(asking());
    e8.message("Quit");
  },
});
e8.bindKey("C-g", quit, "query-replace-map");

const otherKey = e8.defineCommand({
  name: "query-replace-other-key",
  doc: "Stop replacing and run the key typed, as query-replace does for keys it does not know.",
  run: () => {
    const key = e8.lastKey();
    // Another key stops the round, as perform-replace's keep-going is then nil.
    outcome = "stop";
    finish(asking());
    if (key !== undefined) e8.unreadKeys(key);
  },
});
e8.setKeymapDefault("query-replace-map", otherKey);

/**
 * The pairs replaced before, newest first, as Emacs's query-replace-defaults:
 * empty input at the first prompt replaces the newest again.
 */
let defaults: [string, string][] = [];

/**
 * The parameters the replace commands read, as query-replace-read-args: the
 * string, offering the last pair as the default, then its replacement,
 * not asked for when the default is taken, and C-u for whole words only.
 */
function replaceParams(base: string, fromName: string): e8.Param[] {
  // "backward" for C--, "word" for another prefix argument, and "in region", as the commands' interactive specs add.
  const named = (): string => {
    const arg = e8.prefixArg();
    const how = arg === null || arg === undefined ? "" : arg === "-" ? " backward" : " word";
    return `${base}${how}${e8.regionActive() && e8.mark() !== e8.point() ? " in region" : ""}`;
  };
  return [
    {
      name: fromName,
      prompt: () => (defaults.length > 0 ? `${named()} (default ${defaults[0][0]} → ${defaults[0][1]}): ` : `${named()}: `),
      history: "query-replace-history",
    },
    {
      name: "to",
      prompt: (from: string) => `${named()} ${from} with: `,
      value: (from: string) => (from === "" && defaults.length > 0 ? defaults[0][1] : undefined),
      history: "query-replace-history",
    },
    { name: "delimited", kind: "prefix" },
  ];
}

/** Takes the default pair for empty input, or remembers a pair typed, as query-replace-read-args. */
function readPair(from: string, to: string): [string, string] {
  if (from === "" && defaults.length > 0) return defaults[0];
  if (from !== "" && e8.calledInteractively()) defaults = [[from, to], ...defaults.filter(([f, t]) => f !== from || t !== to)];
  return [from, to];
}

/** Whether a raw prefix argument asks for whole words, as anything but C-- does. */
const delimitedBy = (arg: e8.PrefixArg | undefined): boolean => arg !== null && arg !== undefined && arg !== "-";

const queryReplace = e8.defineCommand({
  name: "query-replace",
  doc:
    "Replace a string with another, asking at each match.\n\n" +
    "At each match: y or SPC replaces it, n or DEL skips it, ! replaces the rest, . replaces it and stops, " +
    "q or RET stops. Case is ignored unless the string has a capital letter, and then replacements follow " +
    "the case of what they replace. Works from point to the end of the buffer, or on the region if it is active. " +
    "C-u replaces whole words only, and C-- works backward, from point to the start.",
  params: replaceParams("Query replace", "from"),
  run: (input: string, replacement: string, arg: e8.PrefixArg) => {
    const [from, to] = readPair(input, replacement);
    start(from, to, false, true, { delimited: delimitedBy(arg), backward: arg === "-" });
  },
});

const queryReplaceRegexp = e8.defineCommand({
  name: "query-replace-regexp",
  doc:
    "Replace matches of a regular expression, asking at each one.\n\n" +
    "In the replacement, \\& is the whole match and \\1 to \\9 its groups. See query-replace for the keys, and for C-u and C--.",
  params: replaceParams("Query replace regexp", "regexp"),
  run: (input: string, replacement: string, arg: e8.PrefixArg) => {
    const [from, to] = readPair(input, replacement);
    start(from, to, true, true, { delimited: delimitedBy(arg), backward: arg === "-" });
  },
});

e8.defineCommand({
  name: "replace-string",
  doc: "Replace every match of a string from point to the end of the buffer, or in the active region; C-u for whole words only, C-- backward to the start.",
  params: replaceParams("Replace string", "from"),
  run: (input: string, replacement: string, arg: e8.PrefixArg) => {
    const [from, to] = readPair(input, replacement);
    start(from, to, false, false, { delimited: delimitedBy(arg), backward: arg === "-" });
  },
});

e8.defineCommand({
  name: "replace-regexp",
  doc:
    "Replace every match of a regular expression from point to the end of the buffer, or in the active region.\n\n" +
    "In the replacement, \\& is the whole match and \\1 to \\9 its groups. C-u replaces whole words only, and C-- works backward to the start.",
  params: replaceParams("Replace regexp", "regexp"),
  run: (input: string, replacement: string, arg: e8.PrefixArg) => {
    const [from, to] = readPair(input, replacement);
    start(from, to, true, false, { delimited: delimitedBy(arg), backward: arg === "-" });
  },
});

e8.bindKey("M-%", queryReplace);
e8.bindKey("C-M-%", queryReplaceRegexp);

// Lines matching a regexp, after replace.el: keep-lines, flush-lines,
// kill-matching-lines, copy-matching-lines and how-many, from point to the
// end, or in the region when it is active.

/**
 * Whether a regexp search folds case, as these commands decide: with
 * case-fold-search and search-upper-case, only if the regexp has no
 * capital letter that is not after a backslash, as isearch-no-upper-case-p.
 */
function regexpFoldsCase(regexp: string): boolean {
  const on = (v: e8.Value | undefined) => v !== null && v !== undefined && v !== false;
  if (!on(e8.variable("case-fold-search"))) return false;
  if (!on(e8.variable("search-upper-case"))) return true;
  return !/(^|[^\\])(\\\\)*[A-Z]/u.test(regexp.replace(/\\[A-Za-z]/g, ""));
}

/** Reads the regexp for keep-lines and the rest, as keep-lines-read-args. */
const readLinesRegexp = (prompt: string) => e8.readString(`${prompt}: `, { history: "regexp-history" });

/**
 * The stretch these commands work on: the region if it is active, else
 * from point to the end; with `wholeLines`, the end goes back to the start
 * of its line, as keep-lines has it. Point goes to the start.
 */
function linesRange(wholeLines: boolean): [number, e8.Marker] {
  const mark = e8.mark();
  let [start, end] = e8.regionActive() && mark !== undefined ? [Math.min(mark, e8.point()), Math.max(mark, e8.point())] : [e8.point(), e8.pointMax()];
  if (wholeLines && e8.regionActive()) {
    const bol = e8.lineBeginningPosition(end);
    if (end !== bol && end !== e8.pointMax()) end = bol;
  }
  e8.gotoChar(start);
  return [start, e8.makeMarker(end)];
}

const forwardLineFrom = (pos: number): number => {
  const line = e8.lineOf(pos) + 1;
  return line >= e8.lineCount() ? e8.pointMax() : Math.min(e8.pointMax(), e8.lineStart(line));
};

e8.defineCommand({
  name: "keep-lines",
  barfIfReadOnly: true,
  doc: "Delete the lines after point, or in the region, that have no match for a regexp. A match across lines keeps them all.",
  run: async () => {
    barfIfBufferReadOnly();
    const regexp = await readLinesRegexp("Keep lines containing match for regexp");
    const [, rend] = linesRange(true);
    const caseFold = regexpFoldsCase(regexp);
    e8.saveExcursion(() => {
      if (e8.point() !== e8.lineBeginningPosition()) e8.gotoChar(forwardLineFrom(e8.point()));
      let start = e8.point();
      while (e8.point() < e8.markerPosition(rend)!) {
        if (e8.reSearchForward(regexp, { bound: e8.markerPosition(rend)!, noerror: true, caseFold }) === undefined) {
          e8.deleteRegion(start, e8.markerPosition(rend)!);
          e8.gotoChar(e8.markerPosition(rend)!);
        } else {
          const end = e8.lineBeginningPosition(e8.matchBeginning(0)!);
          if (start < end) e8.deleteRegion(start, end);
        }
        start = forwardLineFrom(e8.point());
        if (e8.point() < e8.markerPosition(rend)! && e8.matchBeginning(0) === e8.matchEnd(0)) e8.gotoChar(e8.point() + 1);
      }
    });
    e8.deleteMarker(rend);
  },
});

/** Runs `act` on each line after point, or in the region, with a match for `regexp`, and says how many, as flush-lines and its kin. */
function matchingLines(regexp: string, act: (from: number, to: number, first: boolean) => void, verb: string): void {
  const [, rend] = linesRange(false);
  const caseFold = regexpFoldsCase(regexp);
  let count = 0;
  e8.saveExcursion(() => {
    while (e8.point() < e8.markerPosition(rend)! && e8.reSearchForward(regexp, { bound: e8.markerPosition(rend)!, noerror: true, caseFold }) !== undefined) {
      const from = e8.lineBeginningPosition(e8.matchBeginning(0)!);
      const to = forwardLineFrom(e8.point());
      e8.gotoChar(to);
      act(from, to, count === 0);
      count++;
    }
  });
  e8.deleteMarker(rend);
  e8.message(`${verb} ${count} matching line${count === 1 ? "" : "s"}`);
}

e8.defineCommand({
  name: "flush-lines",
  barfIfReadOnly: true,
  doc: "Delete the lines after point, or in the region, that have a match for a regexp.",
  run: async () => {
    barfIfBufferReadOnly();
    const regexp = await readLinesRegexp("Flush lines containing match for regexp");
    matchingLines(regexp, (from, to) => e8.deleteRegion(from, to), "Deleted");
  },
});

e8.defineCommand({
  name: "kill-matching-lines",
  barfIfReadOnly: true,
  doc: "Kill the lines after point, or in the region, that have a match for a regexp, together as one kill.",
  run: async () => {
    barfIfBufferReadOnly();
    const regexp = await readLinesRegexp("Kill lines containing match for regexp");
    matchingLines(regexp, (from, to, first) => {
      if (!first) e8.setLastCommand("kill-region");
      e8.killRegion(from, to);
    }, "Killed");
  },
});

e8.defineCommand({
  name: "copy-matching-lines",
  doc: "Copy the lines after point, or in the region, that have a match for a regexp to the kill ring, together as one kill.",
  run: async () => {
    const regexp = await readLinesRegexp("Copy lines containing match for regexp");
    matchingLines(regexp, (from, to, first) => {
      if (!first) e8.setLastCommand("kill-region");
      // As copy-region-as-kill, through M-w's command, the mark put back after.
      const mark = e8.mark();
      e8.setMark(from);
      e8.gotoChar(to);
      e8.call("kill-ring-save");
      if (mark !== undefined) e8.setMark(mark);
    }, "Copied");
  },
});

e8.defineCommand({
  name: "how-many",
  doc: "Say how many matches for a regexp there are after point, or in the region.",
  run: async () => {
    const regexp = await readLinesRegexp("How many matches for regexp");
    let count = 0;
    e8.saveExcursion(() => {
      const mark = e8.mark();
      const [start, end] = e8.regionActive() && mark !== undefined ? [Math.min(mark, e8.point()), Math.max(mark, e8.point())] : [e8.point(), e8.pointMax()];
      e8.gotoChar(start);
      const caseFold = regexpFoldsCase(regexp);
      while (e8.point() < end && e8.reSearchForward(regexp, { bound: end, noerror: true, caseFold }) !== undefined) {
        if (e8.matchBeginning(0) === e8.matchEnd(0) && e8.point() < e8.pointMax()) e8.gotoChar(e8.point() + 1);
        count++;
      }
    });
    e8.message(`${count} occurrence${count === 1 ? "" : "s"}`);
  },
});

for (const [alias, name] of [
  ["delete-non-matching-lines", "keep-lines"],
  ["delete-matching-lines", "flush-lines"],
  ["count-matches", "how-many"],
] as const) {
  e8.defalias(alias, name);
}

// occur, after replace.el: the lines of the buffer matching a regexp, listed
// in *Occur* with their line numbers, the matches highlighted; RET or a
// click goes to one, and next-error goes through them.

for (const [name, doc, value] of [
  ["list-matching-lines-face", "The face occur shows matches in.", "match"],
  ["list-matching-lines-buffer-name-face", "The face of occur's line naming the buffer.", "underline"],
  ["list-matching-lines-prefix-face", "The face of the line numbers occur shows.", "shadow"],
  ["occur-hook", "Functions run after occur makes *Occur*.", null],
  [
    "list-matching-lines-default-context-lines",
    "Default number of context lines included around `list-matching-lines' matches.\nA negative number means to include that many lines before the match.\nA positive number means to include that many lines both before and after.",
    0,
  ],
  ["occur-collect-regexp-history", "The replacements answered at occur's prompt for what to collect, newest first.", ["\\1"]],
] as const) {
  e8.defineVariable({ name, doc, value: value as e8.Value });
}

/** Where each line of an *Occur* buffer goes: the buffer, and markers at the start and end of each match on the line. */
const occurTargets = new Map<number, { buffer: string; matches: [e8.Marker, e8.Marker][]; occur?: number }>();
let nextOccurTarget = 0;

/** Frees the markers of the lines an *Occur* buffer listed, as it is made again or killed. */
function forgetOccurTargets(occur: number): void {
  for (const [id, target] of occurTargets) {
    if (target.occur !== occur) continue;
    for (const [s, f] of target.matches) {
      e8.deleteMarker(s);
      e8.deleteMarker(f);
    }
    occurTargets.delete(id);
  }
}

e8.addHook("kill-buffer-hook", () => {
  if (e8.variable("major-mode") === "occur-mode") forgetOccurTargets(e8.currentBuffer().id);
});

/** A buffer occur searches, the buffer itself rather than its name, with the region it searches if not all of it. */
type OccurTarget = { buffer: e8.Buffer; region?: [number, number] };

/**
 * What occur lists around its matches: a number of context lines, as
 * occur-1's NLINES, or a replacement to collect for each match, as `C-u`
 * gives it.
 */
type OccurLines = number | string;

/** What occur was last asked, to make *Occur* again with g. */
let occurArgs: { regexp: string; targets: OccurTarget[]; nlines: OccurLines | undefined } | undefined;

/** A line occur lists: a matching line, a line of context around one, or the line between context lines that do not meet. */
type OccurItem = { line: number; text: string; spans: [number, number][]; target: number } | { context: string } | { separator: true };

/** A buffer's lines that match, each with its matches and the context around it, and how many lines and matches. */
interface OccurSection {
  target: OccurTarget;
  items: OccurItem[];
  lines: number;
  matches: number;
}

/**
 * The text of `count` lines from the one at `pos`, forward or, if negative,
 * back, stopping at the ends of the accessible text, as
 * occur-accumulate-lines.
 */
function accumulateLines(count: number, pos: number): string[] {
  return e8.saveExcursion(() => {
    e8.gotoChar(pos);
    const forward = count > 0;
    const result: string[] = [];
    let moved = false;
    while (count !== 0 && !(forward ? e8.point() === e8.pointMax() : e8.point() === e8.pointMin() && !moved)) {
      count += forward ? -1 : 1;
      result.push(e8.bufferSubstringNoProperties(e8.lineBeginningPosition(), e8.lineEndPosition()));
      moved = forwardLine(forward ? 1 : -1) === 0;
    }
    return result;
  });
}

/** The lines matching `regexp` in a buffer, with `nlines` lines of context, as occur-engine finds them for one buffer. */
function occurSection(regexp: string, { buffer: bufferObject, region }: OccurTarget, caseFold: boolean, nlines: number): OccurSection {
  const buffer = e8.bufferName(bufferObject)!;
  const items: OccurItem[] = [];
  let lines = 0;
  let matches = 0;
  e8.withCurrentBuffer(buffer, () =>
    e8.saveExcursion(() =>
      e8.saveRestriction(() => {
        // Context may go outside the region, as occur-engine searches it
        // without narrowing, but not outside the buffer's own narrowing.
        const [outerMin, outerMax] = [e8.pointMin(), e8.pointMax()];
        const outside = <T>(f: () => T): T =>
          e8.saveRestriction(() => {
            e8.narrowToRegion(outerMin, outerMax);
            return f();
          });
        // A region is searched from the start of its first line, as
        // occur-engine goes to it with forward-line 0.
        if (region !== undefined) e8.narrowToRegion(e8.lineBeginningPosition(region[0]), region[1]);
        e8.gotoChar(e8.pointMin());
        let lastLine = -1;
        // The last line of the match before, and the context after it,
        // as occur-engine's prev-line and prev-after-lines.
        let prevLine: number | undefined;
        let prevAfter: string[] = [];
        while (e8.point() < e8.pointMax() && e8.reSearchForward(regexp, { noerror: true, caseFold }) !== undefined) {
          const [b, e] = [e8.matchBeginning(0)!, e8.matchEnd(0)!];
          // The match's lines, from the start of its first to the end of
          // its last, which may be past the region, as occur-engine takes them.
          const [bol, eol, text] = outside(() => {
            const [bol, eol] = [e8.lineBeginningPosition(b), e8.lineEndPosition(e)];
            return [bol, eol, e8.bufferSubstringNoProperties(bol, eol)] as const;
          });
          // Counted from the start of the buffer's own narrowing, not of
          // the region, as occur-engine counts.
          const line = e8.saveRestriction(() => {
            e8.widen();
            return e8.lineOf(b) - e8.lineOf(outerMin) + 1;
          });
          // Every match in the lines, empty ones too, counted and
          // highlighted as occur-engine does: an empty match at where it
          // looks from moves it on a character, an empty line is a match.
          const spans: [number, number][] = [];
          let count = text.length === 0 ? 1 : 0;
          let from = 0;
          while (from < text.length) {
            const st = e8.stringMatch(regexp, text, { caseFold, start: from });
            if (st === undefined) break;
            const f = e8.matchEnd(0)!;
            spans.push([st, f]);
            count++;
            from = from === f ? from + 1 : f;
          }
          if (spans.length === 0) spans.push([b - bol, b - bol]);
          matches += count;
          if (line !== lastLine) {
            const id = nextOccurTarget++;
            occurTargets.set(id, { buffer, matches: spans.map(([a, f]) => [e8.makeMarker(bol + a), e8.makeMarker(bol + f)]) });
            lines++;
            const item = { line, text, spans, target: id };
            if (nlines === 0) items.push(item);
            else {
              // As occur-context-lines: the context before and after the
              // match, but not again what the match before showed, with a
              // line of dashes where the context does not meet.
              let before = outside(() => accumulateLines(-(1 + Math.abs(nlines)), bol))
                .slice(1)
                .reverse();
              const after = outside(() => accumulateLines(1 + nlines, eol)).slice(1);
              let separator = false;
              if (prevLine !== undefined && prevAfter.length > 0) {
                if (prevLine + prevAfter.length >= line - before.length) prevAfter = prevAfter.slice(0, Math.max(0, line - prevLine - before.length - 1));
                else separator = true;
              }
              if (prevLine !== undefined) {
                if (line - before.length <= prevLine) before = before.slice(before.length - (line - prevLine - 1));
                else if (nlines < 0) separator = true;
              }
              for (const context of prevAfter) items.push({ context });
              if (separator) items.push({ separator: true });
              for (const context of before) items.push({ context });
              items.push(item);
              prevAfter = nlines > 0 ? after : [];
            }
            prevLine = e8.saveRestriction(() => {
              e8.widen();
              // Counted as `line` is, from the buffer's own narrowing.
              return e8.lineOf(eol) - e8.lineOf(outerMin) + 1;
            });
            lastLine = line;
          }
          // On from the line after the match's last, as occur-engine goes.
          e8.gotoChar(Math.min(eol, e8.pointMax()));
          if (e8.point() < e8.pointMax()) e8.gotoChar(e8.point() + 1);
        }
        // The context after the last match.
        for (const context of prevAfter) items.push({ context });
      }),
    ),
  );
  return { target: { buffer: bufferObject, region }, items, lines, matches };
}

/** How many groups a regexp has, as regexp-opt.el's regexp-opt-depth: its `\(`, but not shy or numbered ones, nor any inside brackets. */
function regexpOptDepth(regexp: string): number {
  // An error for a regexp that is not one, as its string-match gives.
  e8.stringMatch(regexp, "");
  let count = 0;
  for (let i = 0; i < regexp.length; i++) {
    if (regexp[i] === "\\") {
      if (regexp[i + 1] === "(" && !/^\?[0-9]*:/.test(regexp.slice(i + 2))) count++;
      i++;
    } else if (regexp[i] === "[") {
      // A bracket expression: a ] first is one of its characters, and a [:class:] is one item.
      let j = i + 1;
      if (regexp[j] === "^") j++;
      if (regexp[j] === "]") j++;
      while (j < regexp.length && regexp[j] !== "]") {
        const end = regexp[j] === "[" && regexp[j + 1] === ":" ? regexp.indexOf(":]", j + 2) : -1;
        j = end >= 0 ? end + 2 : j + 1;
      }
      i = j;
    }
  }
  return count;
}

/** *Occur*, made anew when it is one of the buffers searched, which keeps its lines under another name, as occur-1 renames it. */
function occurBuffer(live: OccurTarget[]): void {
  const old = e8.getBuffer("*Occur*");
  if (old !== undefined && live.some((t) => t.buffer === old)) e8.withCurrentBuffer(old, () => e8.call("rename-uniquely"));
  e8.getBufferCreate("*Occur*");
}

/**
 * Puts in *Occur* what `template` makes of each match of `regexp`, a line
 * each, as occur-1 collects with match-substitute-replacement. Returns how
 * many matches there are.
 */
function occurCollect(regexp: string, template: string, targets: OccurTarget[]): number {
  const live = targets.filter((t) => e8.bufferLiveP(t.buffer));
  occurBuffer(live);
  const collected: e8.PropertizedString[] = [];
  // The replacement is made on the match's own text, with the match's
  // data moved to it, as match-substitute-replacement does.
  const scratch = e8.generateNewBufferName(" *occur-collect*");
  e8.getBufferCreate(scratch);
  try {
    for (const { buffer, region } of live) {
      e8.withCurrentBuffer(buffer, () =>
        e8.saveExcursion(() => {
          e8.gotoChar(region?.[0] ?? e8.pointMin());
          while (e8.reSearchForward(regexp, { bound: region?.[1], noerror: true }) !== undefined) {
            const [b, e] = [e8.matchBeginning(0)!, e8.matchEnd(0)!];
            const text = e8.bufferSubstring(b, e);
            collected.push(
              // A string, in Emacs: no read-only text refuses the
              // replacement, and no change hook sees it.
              e8.withCurrentBuffer(scratch, () =>
                e8.letBind({ "inhibit-read-only": true, "inhibit-modification-hooks": true }, () => {
                  e8.deleteRegion(e8.pointMin(), e8.pointMax());
                  e8.insert(text);
                  e8.matchDataTranslate(e8.pointMin() - b);
                  e8.replaceMatch(template);
                  return e8.bufferSubstring(e8.pointMin(), e8.pointMax());
                }),
              ),
            );
            // An empty match goes on from the next character, where Emacs's would find itself again for ever.
            if (e === b) {
              if (e8.point() >= (region?.[1] ?? e8.pointMax())) break;
              e8.gotoChar(e8.point() + 1);
            }
          }
        }),
      );
    }
  } finally {
    e8.call("kill-buffer", scratch);
  }
  e8.withCurrentBuffer("*Occur*", () => {
    if (e8.variable("major-mode") === "occur-mode") forgetOccurTargets(e8.currentBuffer().id);
    e8.call("fundamental-mode");
    e8.letBind({ "inhibit-read-only": true }, () => {
      e8.deleteRegion(e8.pointMin(), e8.pointMax());
      // A line each, unless what was collected ends one.
      for (const str of collected) {
        e8.insert(str);
        if (e8.currentColumn() !== 0) e8.insert("\n");
      }
    });
  });
  return collected.length;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);
/** "N matches", and " in M lines" when there are more matches than lines, as occur-engine counts them. */
const countDescr = (matches: number, lines: number) =>
  `${matches} ${plural(matches, "match", "matches")}${lines === matches ? "" : ` in ${lines} ${plural(lines, "line", "lines")}`}`;

/**
 * Lists the lines matching `regexp` in each buffer in *Occur*, as occur-1
 * does: a buffer's lines under a line saying how many matched there, and
 * for several buffers the total first. Returns how many matches there are.
 */
function occurIn(regexp: string, targets: OccurTarget[], nlines: number | undefined): number {
  // Case folds as the buffer occur was asked from says, as occur-1 works it out once.
  const caseFold = regexpFoldsCase(regexp);
  const live = targets.filter((t) => e8.bufferLiveP(t.buffer));
  occurBuffer(live);
  // The default as *Occur* sees it, where occur-1 reads it.
  const context = nlines ?? e8.withCurrentBuffer("*Occur*", () => Number(e8.variable("list-matching-lines-default-context-lines") ?? 0));
  const sections = live.map((t) => occurSection(regexp, t, caseFold, Math.trunc(context) || 0));
  // Several buffers as the live ones count them, as occur-engine gets them.
  const multi = live.length > 1;
  e8.withCurrentBuffer("*Occur*", () => {
    // The lines it listed before go, and their markers with them.
    const occur = e8.currentBuffer().id;
    forgetOccurTargets(occur);
    for (const section of sections) for (const item of section.items) if ("target" in item) occurTargets.get(item.target)!.occur = occur;
    if (e8.variable("major-mode") !== "occur-mode") e8.call("occur-mode");
    const titleFace = String(e8.variable("list-matching-lines-buffer-name-face") ?? "underline");
    const prefixFace = String(e8.variable("list-matching-lines-prefix-face") ?? "shadow");
    e8.letBind({ "inhibit-read-only": true }, () => {
      e8.deleteRegion(e8.pointMin(), e8.pointMax());
      const found = sections.filter((sec) => sec.lines > 0);
      if (multi && found.length > 0) {
        const total = found.reduce((n, sec) => n + sec.matches, 0);
        const lines = found.reduce((n, sec) => n + sec.lines, 0);
        e8.insert(e8.propertize(`${countDescr(total, lines)} total for "${regexp}":`, { face: titleFace }));
        e8.insert("\n");
      }
      // The last buffer first, as occur-engine puts each buffer's lines at the top.
      for (const { target, items, lines, matches } of [...found].reverse()) {
        const { region } = target;
        const buffer = e8.bufferName(target.buffer);
        const header =
          `${countDescr(matches, lines)}` +
          // The regexp only for one buffer, as the total says it for several.
          (multi ? "" : ` for "${regexp}"`) +
          ` in buffer: ${buffer}` +
          (region === undefined ? "" : ` within region: ${region[0] + 1}-${region[1] + 1}`);
        e8.insert(e8.propertize(header, { face: titleFace, "read-only": true }));
        e8.insert("\n");
        for (const item of items) {
          // Context lines and the dashes between them, as occur-engine-add-prefix gives them.
          if ("separator" in item) {
            e8.insert(e8.propertize("-------\n", { face: prefixFace }));
            continue;
          }
          if ("context" in item) {
            e8.insert(e8.propertize("       :", { face: prefixFace }));
            e8.insert(`${item.context}\n`);
            continue;
          }
          const { line, text, spans, target: id } = item;
          const start = e8.point();
          e8.insert(e8.propertize(String(line).padStart(7) + ":", { face: prefixFace, "occur-prefix": true, "read-only": true }));
          // The lines, their matches in list-matching-lines-face and marked
          // occur-match, for n and p. A match's lines after its first start
          // with a prefix of their own, without the mouse highlight, as
          // occur-engine replaces their newlines.
          const face = String(e8.variable("list-matching-lines-face") ?? "match");
          let highlightFrom = start;
          const put = (str: string, props?: Record<string, e8.Value>) =>
            str.split("\n").forEach((part, i) => {
              if (i > 0) {
                e8.putTextProperty(highlightFrom, e8.point(), "mouse-face", "highlight");
                e8.insert(e8.propertize("\n       :", { face: prefixFace }));
                highlightFrom = e8.point();
              }
              if (part !== "") e8.insert(props === undefined ? part : e8.propertize(part, props));
            });
          let at = 0;
          for (const [b, f] of spans) {
            if (f <= b) continue;
            put(text.slice(at, b));
            put(text.slice(b, f), { face, "occur-match": true });
            at = f;
          }
          put(text.slice(at));
          e8.putTextProperty(highlightFrom, e8.point(), "mouse-face", "highlight");
          e8.insert("\n");
          e8.putTextProperty(start, e8.point(), "occur-target", id);
        }
      }
    });
    e8.gotoChar(e8.pointMin());
    e8.setBufferModified(false);
  });
  return sections.reduce((n, sec) => n + sec.matches, 0);
}

/**
 * Makes *Occur* for a regexp in some buffers, with `nlines` lines of
 * context, list-matching-lines-default-context-lines if not given, or what
 * a replacement collects, shows it and says how many matches, as occur-1.
 */
function runOccur(regexp: string, targets: OccurTarget[], nlines?: OccurLines): void {
  if (regexp === "") e8.signal("error", "Occur doesn't work with the empty regexp");
  occurArgs = { regexp, targets, nlines };
  const count = typeof nlines === "string" ? occurCollect(regexp, nlines, targets) : occurIn(regexp, targets, nlines);
  const live = targets.filter((t) => e8.bufferLiveP(t.buffer)).length;
  const killed = targets.length - live;
  e8.message(
    `Searched ${live} ${plural(live, "buffer", "buffers")}${killed === 0 ? "" : ` (${killed} killed)`}; ${count === 0 ? "no" : String(count)} ${plural(count, "match", "matches")} for "${regexp}"`,
  );
  if (count === 0) {
    e8.call("kill-buffer", "*Occur*");
    return;
  }
  e8.call("display-buffer", "*Occur*");
  e8.setVariable("next-error-last-buffer", e8.getBuffer("*Occur*") ?? null);
  e8.withCurrentBuffer("*Occur*", () => {
    e8.setVariable("buffer-read-only", true);
    e8.setBufferModified(false);
    e8.runHooks("occur-hook");
  });
}

/** Reads a regexp, the first of a history by default, as read-regexp does with a default from it. */
async function readRegexpFrom(prompt: string, history: string): Promise<string> {
  const past = e8.variable(history);
  const def = Array.isArray(past) && typeof past[0] === "string" ? past[0] : undefined;
  const answer = await e8.readString(def === undefined ? `${prompt}: ` : `${prompt} (default ${def}): `, { history });
  return answer === "" && def !== undefined ? def : answer;
}

/**
 * Reads what occur and its kin are asked, as occur-read-primary-args: the
 * regexp, and how many lines of context a numeric prefix argument gives,
 * or, with `C-u`, what to collect for each match, the whole match if the
 * regexp has no groups.
 */
export async function readOccurArgs(prefix: e8.PrefixArg): Promise<[string, OccurLines | undefined]> {
  const collect = Array.isArray(prefix);
  const regexp = await readRegexpFrom(collect ? "Collect strings matching regexp" : "List lines matching regexp", "regexp-history");
  if (regexp === "") e8.userError("Empty regexp");
  if (collect) return [regexp, regexpOptDepth(regexp) === 0 ? "\\&" : await readRegexpFrom("Regexp to collect", "occur-collect-regexp-history")];
  return [regexp, prefix === null ? undefined : e8.prefixNumericValue(prefix)];
}

/** The buffers occur is given as targets, those killed already left out, so that they count as killed, as occur-1 counts them. */
function targetsOf(buffers: (string | e8.Value)[]): OccurTarget[] {
  return buffers.flatMap((b) => {
    const buffer = typeof b === "string" ? e8.getBuffer(b) : (b as e8.Buffer);
    return buffer === undefined ? [] : [{ buffer }];
  });
}

/** Lists the lines matching a regexp in several buffers in *Occur*, as multi-occur, with `nlines` as occur-1 takes it. */
export function multiOccur(buffers: (string | e8.Buffer)[], regexp: string, nlines?: OccurLines): void {
  runOccur(regexp, targetsOf(buffers), nlines);
}

// For code, as Emacs's occur-1: the regexp, the lines of context or what to collect, and the buffers.
e8.defun("occur-1", (regexp: string, nlines: e8.Value, buffers: e8.Value[]) =>
  runOccur(regexp, targetsOf(buffers), typeof nlines === "number" || typeof nlines === "string" ? nlines : undefined),
);

e8.defineCommand({
  name: "multi-occur",
  doc: "Show all lines in buffers BUFS containing a match for REGEXP.\nThis function acts on multiple buffers; otherwise, it is exactly like\n`occur'.  When you invoke this command interactively, you must specify\nthe buffer names that you want, one by one.",
  params: [{ name: "arg", kind: "prefix" }],
  run: async (arg: e8.PrefixArg) => {
    const bufs = [readBuffer("First buffer to search: ", e8.bufferName(), true)];
    // A buffer named twice is searched twice, as Emacs's cl-pushnew of new strings leaves it.
    for (;;) {
      const next = readBuffer("Next buffer to search (RET to end): ", null, true);
      if (next === "") break;
      bufs.push(next);
    }
    multiOccur(bufs, ...(await readOccurArgs(arg)));
  },
});

e8.defineCommand({
  name: "multi-occur-in-matching-buffers",
  doc: "Show all lines matching REGEXP in buffers specified by BUFREGEXP.\nNormally BUFREGEXP matches against each buffer's visited file name,\nbut with a prefix argument it matches against the buffer name and includes also buffers that\ndon't visit files.",
  params: [{ name: "allbufs", kind: "prefix" }],
  run: async (allbufs: e8.PrefixArg) => {
    const history = e8.variable("regexp-history");
    const def = Array.isArray(history) && typeof history[0] === "string" ? history[0] : undefined;
    const input = await e8.readString(
      allbufs !== null ? "List lines in buffers whose names match regexp: " : "List lines in buffers whose filenames match regexp: ",
      { history: "regexp-history" },
    );
    const bufregexp = input === "" ? def : input;
    // Asked as occur asks, though what it gives for the lines is taken
    // for ALLBUFS in Emacs, so it collects nothing and lists the default
    // context, list-matching-lines-default-context-lines.
    const [regexp] = await readOccurArgs(allbufs);
    if (bufregexp === undefined) return;
    const buffers = e8.bufferList().filter((b) => {
      const name = allbufs !== null ? b : e8.withCurrentBuffer(b, () => e8.bufferFileName());
      // As string-match, which follows case-fold-search.
      return typeof name === "string" && e8.stringMatch(bufregexp, name, { caseFold: e8.variable("case-fold-search") !== false && e8.variable("case-fold-search") !== null }) !== undefined;
    });
    multiOccur(buffers, regexp);
  },
});

e8.defineVariable({ name: "regexp-history", doc: "Regexps answered at prompts that ask for one, newest first.", value: [] });

e8.defineCommand({
  name: "occur",
  doc:
    "List the lines of the buffer, or of the region if it is active, that match a regexp, in *Occur*.\n\n" +
    "There RET goes to a line's match, C-o shows it, n and p go through them, and M-g n does from anywhere.\n\n" +
    "A numeric prefix argument shows that many lines of context around each match, or before it only if negative; " +
    "list-matching-lines-default-context-lines does without one. With C-u, each match is collected instead, " +
    "as a regexp's replacement asked for, \\1 by default, or the whole match if the regexp has no groups.",
  params: [{ name: "arg", kind: "prefix" }],
  run: async (arg: e8.PrefixArg) => {
    const [regexp, nlines] = await readOccurArgs(arg);
    const mark = e8.mark();
    const region: [number, number] | undefined =
      e8.regionActive() && mark !== undefined ? [Math.min(mark, e8.point()), Math.max(mark, e8.point())] : undefined;
    runOccur(regexp, [{ buffer: e8.currentBuffer(), region }], nlines);
  },
});
e8.bindKey("M-s o", "occur");

/** The *Occur* line's target at point, or an error, as occur-mode--find-occurrences. */
function occurTargetAt(pos: number): { buffer: string; matches: [e8.Marker, e8.Marker][] } {
  const id = e8.getTextProperty(pos, "occur-target");
  const target = typeof id === "number" ? occurTargets.get(id) : undefined;
  if (target === undefined) throw new Error("No occurrence on this line");
  if (!e8.getBuffer(target.buffer)) throw new Error("Buffer for this occurrence was killed");
  return target;
}

/** Goes to the occurrence on this *Occur* line, in another window with `other`, or only shows it with `display`. */
function gotoOccurrence(how: "pop" | "other" | "display"): void {
  const target = occurTargetAt(e8.point());
  const pos = e8.markerPosition(target.matches[0]![0])!;
  if (how === "display") {
    const occur = e8.selectedWindow();
    e8.call("display-buffer", target.buffer);
    const window = e8.windowList().find((w) => e8.windowBuffer(w) === target.buffer);
    if (window !== undefined) {
      e8.selectWindow(window);
      e8.gotoChar(pos);
      e8.selectWindow(occur);
    }
    return;
  }
  e8.call(how === "other" ? "switch-to-buffer-other-window" : "pop-to-buffer", target.buffer);
  e8.gotoChar(pos);
}

e8.defineCommand({ name: "occur-mode-goto-occurrence", doc: "Go to the occurrence on this line.", run: () => gotoOccurrence("pop") });
e8.defineCommand({ name: "occur-mode-goto-occurrence-other-window", doc: "Go to the occurrence on this line, in another window.", run: () => gotoOccurrence("other") });
e8.defineCommand({ name: "occur-mode-display-occurrence", doc: "Show the occurrence on this line in another window, staying in *Occur*.", run: () => gotoOccurrence("display") });

/**
 * Moves to the end of the `n`th next highlighted match, back if negative,
 * as occur-find-match: from where the occur-match property next changes,
 * on to where it changes again if that is a match's start.
 */
function occurFindMatch(n: number, message: string): void {
  const search = (pos: number) =>
    n > 0 ? e8.nextSinglePropertyChange(pos, "occur-match") : e8.previousSinglePropertyChange(pos, "occur-match");
  for (let i = 0; i < Math.abs(n); i++) {
    let r = search(e8.point());
    if (r !== undefined && e8.getTextProperty(r, "occur-match") !== undefined) r = search(r);
    if (r === undefined) throw new Error(message);
    e8.gotoChar(r);
  }
}

e8.defineCommand({
  name: "occur-next",
  doc: "Move to the next occurrence in *Occur*; with a prefix argument, that many.",
  params: [{ name: "n", kind: "count" }],
  run: (n: number) => occurFindMatch(n, "No more matches"),
});
e8.defineCommand({
  name: "occur-prev",
  doc: "Move to the occurrence before in *Occur*; with a prefix argument, that many back.",
  params: [{ name: "n", kind: "count" }],
  run: (n: number) => occurFindMatch(-n, "No earlier matches"),
});

e8.defun("occur-next-error", (n: number, reset: boolean) => {
  if (reset) e8.gotoChar(e8.pointMin());
  else if (n < 0) e8.gotoChar(e8.lineBeginningPosition());
  else if (n > 0) e8.gotoChar(e8.lineEndPosition());
  occurFindMatch(n === 0 ? 1 : n, "No more matches");
  const occur = e8.bufferName();
  const p = e8.point();
  // In case *Occur* shows in a window that is not selected.
  const window = e8.windowList().find((w) => e8.windowBuffer(w) === occur);
  if (window !== undefined) {
    const selected = e8.selectedWindow();
    e8.selectWindow(window);
    e8.gotoChar(p);
    e8.selectWindow(selected);
  }
  e8.withCurrentBuffer(occur, () => e8.gotoChar(p));
  const target = e8.withCurrentBuffer(occur, () => occurTargetAt(p));
  e8.call("pop-to-buffer", target.buffer);
  e8.gotoChar(e8.markerPosition(target.matches[0]![0])!);
});

e8.defineCommand({
  name: "occur-revert-buffer",
  doc: "Make *Occur* again, for the same regexp in the same buffer.",
  run: () => {
    if (occurArgs !== undefined) runOccur(occurArgs.regexp, occurArgs.targets, occurArgs.nlines);
  },
});

e8.defineMajorMode({
  name: "occur-mode",
  modeName: "Occur",
  doc: "The mode of *Occur*: the lines matching a regexp. RET goes to one, o in another window, C-o shows it, n and p and M-n and M-p move, g lists them again.",
  bindings: {
    RET: "occur-mode-goto-occurrence",
    "C-c C-c": "occur-mode-goto-occurrence",
    o: "occur-mode-goto-occurrence-other-window",
    "C-o": "occur-mode-display-occurrence",
    n: "next-error-no-select",
    p: "previous-error-no-select",
    "M-n": "occur-next",
    "M-p": "occur-prev",
    g: "occur-revert-buffer",
    q: "quit-window",
  } as Record<string, e8.CommandName>,
  setup: () => {
    e8.setVariable("next-error-function", "occur-next-error");
    e8.setReadOnly(true);
  },
});
