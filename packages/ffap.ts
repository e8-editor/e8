// Finding the file named at point, after Emacs's ffap.el. find-file-at-point
// (also ffap) takes the file name around point, if it names a file that is
// there, as the starting input of a find-file prompt. Emacs also guesses
// from URLs, mail addresses and library names; E8 only from file names.

import { browseUrl } from "browse-url";

/** The characters a file name at point may have, as ffap-string-at-point-mode-alist's file entry, for skip-chars. */
const FILE_CHARS = "-~/A-Za-z0-9_.${}#%,:+@*?<>[]";

/** The text around point that could be a file name, without punctuation around it, as ffap-string-at-point. */
function stringAtPoint(): string {
  let s = e8.saveExcursion(() => {
    const point = e8.point();
    const start = point + e8.skipCharsBackward(FILE_CHARS);
    e8.gotoChar(point);
    const end = point + e8.skipCharsForward(FILE_CHARS);
    return e8.bufferText(start, end);
  });
  s = s.replace(/^[<@]+/, "").replace(/[@>;.,!:]+$/, "");
  return s;
}

/** The file named at point, if it is there, as ffap-file-at-point: a line number after a colon is left off. */
function fileAtPoint(): string | undefined {
  const s = stringAtPoint();
  if (s === "") return undefined;
  for (const candidate of [s, s.replace(/:\d+(:\d+)?$/, "")]) {
    const file = e8.expandFileName(candidate);
    if (e8.fileExists(file)) return file;
  }
  return undefined;
}

e8.defineVariable({
  name: "ffap-url-regexp",
  doc: "Regexp matching the beginning of a URI, for ffap.\nIf the value is nil, disable URL-matching features in ffap.",
  value: "\\(news\\(post\\)?:\\|mailto:\\|file:\\|\\(ftp\\|https?\\|telnet\\|gopher\\|gemini\\|www\\|wais\\)://\\)",
});

/** The URL in a string, from where ffap-url-regexp matches to its end, as ffap-url-p. */
export function ffapUrlP(s: string): string | undefined {
  const regexp = e8.variable("ffap-url-regexp");
  if (typeof regexp !== "string" || regexp === "") return undefined;
  const at = e8.stringMatch(regexp, s, { caseFold: true });
  return at === undefined ? undefined : s.slice(at);
}

/**
 * The handler ffap's prompt binds for a name holding a URL, as
 * ffap--url-file-handler: substitute-in-file-name and expand-file-name
 * leave it as it is, so the URL is not lost to starting over at its //;
 * anything else is done as without it.
 */
const urlFileHandler = e8.defun("ffap--url-file-handler", (operation: e8.Value, ...args: e8.Value[]) => {
  const name = typeof operation === "symbol" ? (operation.description ?? "") : String(operation);
  if (name === "substitute-in-file-name" || name === "expand-file-name") return args[0];
  return e8.letBind({ "inhibit-file-name-handlers": [urlFileHandler], "inhibit-file-name-operation": name }, () => e8.funcall(name, ...args));
});
// Offered only these, so other operations on a name holding a URL, many of
// which E8 has no function by name for, are done as without it.
e8.put("ffap--url-file-handler", "operations", ["substitute-in-file-name", "expand-file-name"]);

/**
 * Reads a file name or URL, starting from `guess`, with a handler for
 * names holding a URL bound meanwhile, as ffap-read-file-or-url: the
 * handler is put first in file-name-handler-alist and taken out again,
 * rather than bound, so a change made meanwhile is kept, as Emacs does.
 */
async function readFileOrUrl(prompt: string, guess: string | undefined): Promise<string> {
  const regexp = e8.variable("ffap-url-regexp");
  const elem = typeof regexp === "string" && regexp !== "" ? [regexp, urlFileHandler] : undefined;
  // The global value, read as it is written, though a buffer has its own.
  const handlers = () => {
    const alist = e8.defaultValue("file-name-handler-alist");
    return Array.isArray(alist) ? (alist as e8.Value[]) : [];
  };
  if (elem) e8.setDefault("file-name-handler-alist", [elem, ...handlers()]);
  try {
    if (guess !== undefined && ffapUrlP(guess) !== undefined) return await e8.readFileName(prompt, { initial: guess, default: guess });
    // The guess, or the directory, as the input to start with, as Emacs
    // starts read-file-name in its directory with its name after it.
    const name = guess ?? e8.fileNameAsDirectory(e8.expandFileName("."));
    const shown = e8.abbreviateFileName(e8.expandFileName(name));
    return await e8.readFileName(prompt, { initial: name.endsWith("/") ? e8.fileNameAsDirectory(shown) : shown });
  } finally {
    // The entry put there, the first like it: the alist's entries come back
    // as new arrays, so it is found by what it holds.
    if (elem) {
      const all = handlers();
      const at = all.findIndex((h) => Array.isArray(h) && h[0] === elem[0] && String(h[1]) === "ffap--url-file-handler");
      if (at >= 0) e8.setDefault("file-name-handler-alist", [...all.slice(0, at), ...all.slice(at + 1)]);
    }
  }
}

const findFileAtPoint = e8.defineCommand({
  name: "find-file-at-point",
  doc:
    "Visit a file, starting from the name of the file at point, if there is one, or a URL.\n\n" +
    "The name may be relative to the buffer's directory, and a line number after a colon is left off. " +
    "A URL, wherever it starts in the answer, opens in a browser. Called from code, it visits FILENAME, if given, without asking.",
  params: [{ name: "filename", value: () => "" }],
  run: async (filename: string) => {
    const read = async () => {
      const at = fileAtPoint();
      const guess = at === undefined ? undefined : e8.fileDirectoryP(at) ? e8.fileNameAsDirectory(at) : at;
      return await readFileOrUrl("Find file or URL: ", guess);
    };
    const file = typeof filename === "string" && filename !== "" ? filename : await read();
    // A URL opens in a browser, as ffap-url-fetcher's browse-url.
    const url = ffapUrlP(file);
    if (url !== undefined) {
      browseUrl(url);
      return;
    }
    e8.call("find-file", file);
  },
});

e8.defineCommand({
  name: "ffap",
  doc: "Visit a file, starting from the name of the file at point, as find-file-at-point does.",
  run: () => e8.callInteractively(findFileAtPoint),
});
