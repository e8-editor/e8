// Python source blocks, after Org's ob-python.el: C-c C-c runs a block of
// python in org-babel-python-command, its variables assigned first as
// Python literals, a table as a list of lists. With :results output its
// result is what it prints; with value, the default, the block runs as
// the body of a function, main(), whose return value, or :return's, is
// written to a file by Org's __org_babel_python_format_value and read
// back, a list or a tuple as a table, as org-babel-python-table-or-string
// reads it. With :session it runs in a Python of its own that lasts, in a
// comint buffer, *Python* or the session's name, as ob-python runs one
// through python.el's run-python; E8 has no python.el, so what of it
// sessions need is here: the interpreter, its first prompt, and the
// setup python.el gives it, __PYTHON_EL_eval and the echo turned off.
// Loaded when a Python block first runs (ob-core.ts).

import {
  approveSessionCode,
  assq,
  babelEval,
  babelRead,
  comintBufferLiveP,
  expandBodyGeneric,
  getVars,
  pairs,
  pickName,
  reassembleTable,
  resultCond,
  stringToNumber,
} from "ob-core";
import { makeComintInBuffer, sendInput } from "comint";
import { executableFind } from "subr";

const AUTO = e8.intern("auto");

e8.defineVariable({ name: "org-babel-default-header-args:python", doc: "The header arguments python blocks have unless they say otherwise.", value: [] });
e8.defineVariable({
  name: "org-babel-python-command",
  doc: "The command, with its arguments, Python blocks run in, with or without a session; auto leaves it to org-babel-python-command-session and -nonsession.",
  value: AUTO,
});
e8.defineVariable({
  name: "org-babel-python-command-session",
  doc: "The command, with its arguments, a Python session starts; auto takes python-shell-interpreter and python-shell-interpreter-args. org-babel-python-command overrides it.",
  value: AUTO,
});
e8.defineVariable({
  name: "org-babel-python-command-nonsession",
  doc: "The command, with its arguments, a Python block without a session runs in. org-babel-python-command overrides it.",
  value: "python",
});
e8.defineVariable({ name: "org-babel-python-hline-to", doc: "What a rule in a table becomes in Python.", value: "None" });
e8.defineVariable({ name: "org-babel-python-None-to", doc: "What None becomes as a row of a table a Python block returns.", value: e8.intern("hline") });
e8.defineVariable({ name: "org-babel-python-buffers", doc: "Each Python session's buffer, by the session's name, :default for a :session with none.", value: [[":default", "*Python*"]] });
e8.defineVariable({ name: "org-babel-python-eoe-indicator", doc: "What a session prints when a block has finished.", value: "org_babel_python_eoe" });
// python.el's, which a session starts as run-python does.
e8.defineVariable({
  name: "python-shell-interpreter",
  doc: "The Python interpreter for interactive use.",
  value: executableFind("python3") !== undefined ? "python3" : executableFind("python") !== undefined ? "python" : "python3",
});
e8.defineVariable({ name: "python-shell-interpreter-args", doc: "The arguments of the Python interpreter for interactive use.", value: "-i" });
e8.defineVariable({ name: "python-shell-unbuffered", doc: "Whether the interpreter's output is unbuffered, through PYTHONUNBUFFERED.", value: true });
e8.defineVariable({ name: "org-babel-python--initialized", doc: "Whether a Python session's buffer has had Babel's setup code.", value: false, local: true });

const isAuto = (v: e8.Value | undefined): boolean => v === AUTO || v === "auto";
const symbolName = (v: e8.Value | undefined): string => (typeof v === "symbol" ? (Symbol.keyFor(v) ?? v.description ?? "") : String(v ?? ""));

// --- Variables, as org-babel-variable-assignments:python ---------------------

/**
 * A value as Python source, as org-babel-python-var-to-python writes it:
 * a list as a list, a rule as org-babel-python-hline-to, and anything
 * else as Lisp's %S, a string of several lines in triple quotes.
 */
export function varToPython(v: e8.Value | undefined): string {
  if (Array.isArray(v)) return `[${(v as e8.Value[]).map(varToPython).join(", ")}]`;
  // nil is the empty list.
  if (v === null || v === undefined || v === false) return "[]";
  if (v === "hline") return String(e8.variable("org-babel-python-hline-to") ?? "None");
  if (typeof v === "string") {
    // A whole float, which Babel keeps written as Lisp writes it, 2.0, is a number.
    if (stringToNumber(v) === v) return v;
    const s = e8.prin1ToString(v);
    return /[\n\r]/.test(v) ? `""${s}""` : s;
  }
  if (v === true) return "t";
  if (typeof v === "symbol") return symbolName(v);
  return e8.prin1ToString(v);
}

/** The Python statements assigning a block's variables, as org-babel-variable-assignments:python. */
export function variableAssignments(params: e8.Value): string[] {
  return getVars(params).map(([name, value]) => `${name}=${varToPython(value)}`);
}

// --- Results, as org-babel-python-table-or-string ----------------------------

/** A Lisp symbol as read from a result, kept apart from a string of the same name until None is told from 'None'. */
class Sym {
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
}

type Datum = e8.Value | Sym | Datum[];

/**
 * Python's repr made Lisp, as org-babel--script-escape-inner: brackets
 * and braces made parentheses, commas spaces, and strings in double
 * quotes, their backslashes doubled where one layer of reading takes them.
 */
function scriptEscapeInner(str: string): string {
  let inSingle = false;
  let inDouble = false;
  let backslash = false;
  let out = "";
  for (const ch of str) {
    if (backslash) {
      backslash = false;
      if (inSingle && ch === "'") out += ch;
      else if (ch === '"') out += inSingle ? '\\\\\\"' : '\\"';
      else if (ch === "\\") out += "\\\\";
      else out += `\\\\${ch}`;
      continue;
    }
    switch (ch) {
      case "[":
      case "{":
        out += inDouble || inSingle ? ch : "(";
        break;
      case "]":
      case "}":
        out += inDouble || inSingle ? ch : ")";
        break;
      case ",":
        out += inDouble || inSingle ? "," : " ";
        break;
      case "'":
        if (inDouble) out += "'";
        else {
          inSingle = !inSingle;
          out += '"';
        }
        break;
      case '"':
        if (inSingle) out += '\\"';
        else {
          inDouble = !inDouble;
          out += '"';
        }
        break;
      case "\\":
        if (!inSingle && !inDouble) e8.signal("error", "Can't handle backslash outside string in `org-babel-script-escape'");
        backslash = true;
        break;
      default:
        out += ch;
    }
  }
  if (inSingle || inDouble) e8.signal("error", "Unterminated string in `org-babel-script-escape'");
  return out;
}

/** The atom a token is, as Lisp's reader reads it: a number, or a symbol. */
function readAtom(token: string): Datum {
  const n = stringToNumber(token);
  return n !== undefined ? n : new Sym(token);
}

/**
 * One Lisp datum read from TEXT at START, as `read' reads Babel's data:
 * lists, strings, numbers and symbols. Its value and where it ends. Not
 * e8.readFromString, which reads 2.0 as the number 2, where Babel keeps
 * the text Lisp prints, and a symbol as its name, where None must stay
 * apart from the string 'None' until org-babel-python-None-to is applied.
 */
function readDatum(text: string, start: number): [Datum, number] {
  let i = start;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text[i] !== ";") break;
    while (i < text.length && text[i] !== "\n") i++;
  }
  if (i >= text.length) throw new Error("End of file during parsing");
  const c = text[i];
  if (c === "(") {
    const list: Datum[] = [];
    i++;
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (i >= text.length) throw new Error("End of file during parsing");
      if (text[i] === ")") return [list, i + 1];
      const [d, end] = readDatum(text, i);
      list.push(d);
      i = end;
    }
  }
  if (c === ")") throw new Error("Invalid read syntax: )");
  if (c === '"') {
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
    if (j >= text.length) throw new Error("End of file during parsing");
    const [s] = e8.readFromString(text.slice(i, j + 1));
    return [s, j + 1];
  }
  if (c === "'") {
    const [d, end] = readDatum(text, i + 1);
    return [[new Sym("quote"), d], end];
  }
  let j = i;
  while (j < text.length && !/[\s()";']/.test(text[j])) j++;
  return [readAtom(text.slice(i, j)), j];
}

/**
 * A cell as org-babel-read reads what org-babel-script-escape made of a
 * result: a number, the data a quote holds, or a string's text; Lisp to
 * evaluate, which E8 has none of, stays the text it is. Undefined where
 * Emacs's reading fails, which keeps the text.
 */
function readEscaped(cell: string): Datum | undefined {
  // None of these is a number or blank, so org-babel-read's earlier branches never take them.
  if (cell.startsWith("'")) {
    try {
      return readDatum(cell, 1)[0];
    } catch {
      return undefined;
    }
  }
  if (/^[(`[]/.test(cell) || cell === "*this*") return undefined;
  // Blank, a number or one string, as org-babel-read with Lisp inhibited reads them.
  return babelRead(cell, true);
}

/** Python's literal as Lisp data, as org-babel-script-escape reads it, or the text itself where it is none. */
function scriptEscape(str: string): Datum {
  const bracketed = str.length >= 2 && ["[]", "{}", "()"].some((p) => str.startsWith(p[0]) && str.endsWith(p[1]));
  const quoted = str.length > 2 && ["'", '"'].some((q) => str.startsWith(q) && str.endsWith(q));
  const escaped = bracketed ? `'${scriptEscapeInner(str)}` : quoted ? scriptEscapeInner(str) : str;
  return readEscaped(escaped) ?? escaped;
}

/** Data with its symbols as their names, as Babel's values have them. */
const plain = (d: Datum): e8.Value => (d instanceof Sym ? d.name : Array.isArray(d) ? d.map(plain) : (d as e8.Value));

/**
 * A result as Lisp data, as org-babel-python-table-or-string reads it: a
 * list or a tuple as a list, each None in it org-babel-python-None-to,
 * a rule; a dict, or anything else, the text it is.
 */
export function tableOrString(results: string): e8.Value {
  const res = results.length > 0 && results[0] === "{" ? results : scriptEscape(results);
  if (Array.isArray(res)) {
    const noneTo = symbolName(e8.variable("org-babel-python-None-to"));
    return res.map((el) => (el instanceof Sym && el.name === "None" ? noneTo : plain(el)));
  }
  return plain(res);
}

// --- Running a block, as org-babel-execute:python ----------------------------

/** The Python command, as org-babel-python--command: undefined for a session left to python.el's interpreter. */
function pythonCommand(isSession: boolean): string | undefined {
  const command = e8.variable("org-babel-python-command");
  if (!isAuto(command) && command !== null && command !== undefined && command !== false) return String(command);
  if (isSession) {
    const s = e8.variable("org-babel-python-command-session");
    return isAuto(s) || s === null || s === undefined ? undefined : String(s);
  }
  return String(e8.variable("org-babel-python-command-nonsession") ?? "python");
}

/**
 * The function that writes a value to a file as :results wants it, as
 * org-babel-python--def-format-value defines it: its lines as Lisp reads
 * the string, a backslash before a newline joining two, so a traceback's
 * line numbers are Emacs's.
 */
const DEF_FORMAT_VALUE = `def __org_babel_python_format_value(result, result_file, result_params):
    with open(result_file, 'w') as f:
        if 'graphics' in result_params:
            result.savefig(result_file)
        elif 'pp' in result_params:
            import pprint
            f.write(pprint.pformat(result))
        elif 'list' in result_params and isinstance(result, dict):
            f.write(str(['{} :: {}'.format(k, v) for k, v in result.items()]))
        else:
            if not set(result_params).intersection(['scalar', 'verbatim', 'raw']):
                def dict2table(res):
                    if isinstance(res, dict):
                        return [(k, dict2table(v)) for k, v in res.items()]
                    elif isinstance(res, list) or isinstance(res, tuple):
                        return [dict2table(x) for x in res]
                    else:
                        return res
                if 'table' in result_params:
                    result = dict2table(result)
                try:
                    import pandas
                except ImportError:
                    pass
                else:
                    if isinstance(result, pandas.DataFrame) and 'table' in result_params:
                        result = [[result.index.name or ''] + list(result.columns)] + [None] + [[i] + list(row) for i, row in result.iterrows()]
                    elif isinstance(result, pandas.Series) and 'table' in result_params:
                        result = list(result.items())
                try:
                    import numpy
                except ImportError:
                    pass
                else:
                    if isinstance(result, numpy.ndarray):
                        if 'table' in result_params:
                            result = result.tolist()
                        else:
                            result = repr(result)
            f.write(str(result))`;

/** Code saving a plot of what CODE draws to FILE, as org-babel-python--output-graphics-wrapper. */
const graphicsWrapper = (code: string, file: string): string =>
  `import matplotlib.pyplot\nmatplotlib.pyplot.gcf().clear()\n${code}\nmatplotlib.pyplot.savefig('${file}')`;

/** The file a block's plot goes to, as org-babel-graphical-output-file: its :file with :results graphics. */
function graphicalOutputFile(params: e8.Value): string | undefined {
  const file = assq(params, ":file");
  if (file !== undefined && file !== null && file !== "") {
    const rp = assq(params, ":result-params");
    return Array.isArray(rp) && rp.includes("graphics") ? String(file) : undefined;
  }
  if (assq(params, ":file-ext") !== undefined) e8.userError(":file-ext given but no :file generated; did you forget to name a block?");
  return e8.userError("No :file header argument given; cannot create graphical result");
}

/** Whether a line of Python is a string's continuation, and the string open after it, as python-syntax-context finds one. */
function stringAfter(line: string, open: string | undefined): string | undefined {
  let quote = open;
  let i = 0;
  while (i < line.length) {
    const c = line[i];
    if (quote !== undefined) {
      if (c === "\\") i += 2;
      else if (line.startsWith(quote, i)) {
        i += quote.length;
        quote = undefined;
      } else i++;
    } else if (c === "#") break;
    else if (c === '"' || c === "'") {
      quote = line.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      i += quote.length;
    } else i++;
  }
  // A string in single quotes ends with its line unless a backslash continues it.
  if (quote !== undefined && quote.length === 1 && !/\\$/.test(line)) return undefined;
  return quote;
}

/** A column a line's indentation reaches, tabs to the next multiple of 8, as current-indentation counts it. */
function indentation(line: string): number {
  let col = 0;
  for (const c of line) {
    if (c === " ") col++;
    else if (c === "\t") col = (Math.floor(col / 8) + 1) * 8;
    else break;
  }
  return col;
}

/**
 * BODY's lines shifted right by COUNT columns, as org-babel-python--shift-right
 * does with python-indent-shift-right: in spaces, a blank line emptied,
 * and a line inside a string left alone.
 */
export function shiftRight(body: string, count = 4): string {
  let open: string | undefined;
  return body
    .split("\n")
    .map((line) => {
      const inString = open !== undefined;
      open = stringAfter(line, open);
      if (inString || line === "") return line;
      if (/^[ \t]*$/.test(line)) return "";
      return " ".repeat(Math.max(0, indentation(line) + count)) + line.replace(/^[ \t]*/, "");
    })
    .join("\n");
}

/**
 * A file's text, as org-babel-eval-read-file reads it. Not a plot's, which
 * is no text: Org reads it and then puts a link to the file in its place,
 * so with :results graphics nothing is read.
 */
const readFile = (file: string): string => (e8.fileExistsP(file) ? e8.readTextFile(file) : "");

/**
 * Runs BODY in a Python of its own, as org-babel-python-evaluate-external-process:
 * what it prints with :results output, else the value main() returns,
 * BODY its body, written to a file by __org_babel_python_format_value.
 */
function evaluateExternal(body: string, resultType: string, rp: string[], preamble: string | undefined, graphicsFile: string | undefined): e8.Value {
  const command = pythonCommand(false)!;
  const pre = preamble !== undefined ? `${preamble}\n` : "";
  let raw: string;
  if (resultType === "output") raw = babelEval(command, pre + (graphicsFile !== undefined ? graphicsWrapper(body, graphicsFile) : body));
  else {
    const resultsFile = graphicsFile ?? e8.makeTempFile("python-");
    try {
      babelEval(command, `${pre}${DEF_FORMAT_VALUE}\ndef main():\n${shiftRight(body)}\n\n__org_babel_python_format_value(main(), '${resultsFile}', ${varToPython(rp)})`);
      raw = graphicsFile === undefined ? readFile(resultsFile) : "";
    } finally {
      if (graphicsFile === undefined && e8.fileExistsP(resultsFile)) e8.deleteFile(resultsFile);
    }
  }
  return resultCond(rp, raw, () => tableOrString(raw));
}

/**
 * Runs a Python block, as org-babel-execute:python: in its :session's
 * Python or one of its own, with :python as org-babel-python-command,
 * its variables assigned first, and with :return, for a value, that
 * expression's value; its table's column and row names put back.
 */
export function executePython(body: string, params: e8.Value): e8.Value {
  const python = assq(params, ":python");
  const run = (): e8.Value => {
    const sessionArg = assq(params, ":session");
    const session = initiateSession(sessionArg === undefined || sessionArg === null || sessionArg === "" ? undefined : String(sessionArg));
    const rp = (assq(params, ":result-params") ?? []) as string[];
    const graphicsFile = rp.includes("graphics") ? graphicalOutputFile(params) : undefined;
    const resultType = String(assq(params, ":result-type") ?? "value");
    const ret = resultType === "value" ? assq(params, ":return") : undefined;
    const returnVal = ret === undefined || ret === null || ret === "" ? undefined : String(ret);
    const pre = assq(params, ":preamble");
    const preamble = pre === undefined || pre === null ? undefined : String(pre);
    const fullBody = expandBodyGeneric(body, params, variableAssignments(params)) + (returnVal !== undefined ? (session !== undefined ? `\n${returnVal}` : `\nreturn ${returnVal}`) : "");
    const result = session !== undefined ? evaluateSession(session, fullBody, resultType, rp, graphicsFile) : evaluateExternal(fullBody, resultType, rp, preamble, graphicsFile);
    // Org's execute-src-block links to the plot's file in place of what the
    // block gave; E8's does not do :file yet, so the file is given here.
    if (graphicsFile !== undefined) return graphicsFile;
    return reassembleTable(result, pickName(assq(params, ":colname-names"), assq(params, ":colnames")), pickName(assq(params, ":rowname-names"), assq(params, ":rownames")));
  };
  return python !== undefined && python !== null && python !== "" ? e8.letBind({ "org-babel-python-command": String(python) }, run) : run();
}

e8.defun("org-babel-execute:python", executePython);
e8.defun("org-babel-variable-assignments:python", variableAssignments);

// --- Sessions, as ob-python.el runs them through python.el -------------------

/** The buffer recorded for SESSION, as org-babel-python-session-buffer. */
const sessionBuffer = (session: string): string | undefined => pairs(e8.variable("org-babel-python-buffers")).find(([k]) => k === session)?.[1];

const earmuffed = (name: string): boolean => name.length > 0 && name.startsWith("*") && name.endsWith("*");

/** SESSION's name with stars around it, as org-babel-python-with-earmuffs. */
export const withEarmuffs = (name: string): string => (earmuffed(name) ? name : `*${name}*`);

/** SESSION's name without the stars around it, as org-babel-python-without-earmuffs. */
export const withoutEarmuffs = (name: string): string => (earmuffed(name) ? name.slice(1, -1) : name);

/** The buffer of SESSION, as org-babel-session-buffer:python. */
const sessionBufferName = (session: string): string => sessionBuffer(session) ?? withEarmuffs(session);
e8.defun("org-babel-session-buffer:python", (session: string) => sessionBufferName(session));

/** What ends the interpreter's output, a prompt for input, as python-shell-comint-end-of-output-p finds it. */
const END_OF_OUTPUT = /\r?\n?(?:>>> |\.\.\. |In \[[0-9]+\]: | {3}\.\.\.: |In : |\.\.\.: )$/;

/** python.el's setup, which turns the terminal's echo off, as python-shell-setup-code. */
const SETUP_CODE = `try:
    import termios
except ImportError:
    pass
else:
    attr = termios.tcgetattr(0)
    attr[3] &= ~termios.ECHO
    termios.tcsetattr(0, termios.TCSADRAIN, attr)`;

/** The function code is sent to the interpreter through, as python-shell-eval-setup-code. */
const EVAL_SETUP_CODE = `def __PYTHON_EL_eval(source, filename):
    import ast, sys
    if sys.version_info[0] == 2:
        from __builtin__ import compile, eval, globals
    else:
        from builtins import compile, eval, globals
    try:
        p, e = ast.parse(source, filename), None
    except SyntaxError:
        t, v, tb = sys.exc_info()
        sys.excepthook(t, v, tb.tb_next)
        return
    if p.body and isinstance(p.body[-1], ast.Expr):
        e = p.body.pop()
    try:
        g = globals()
        exec(compile(p, filename, 'exec'), g, g)
        if e:
            return eval(compile(ast.Expression(e.value), filename, 'eval'), g, g)
    except Exception:
        t, v, tb = sys.exc_info()
        sys.excepthook(t, v, tb.tb_next)`;

/** The function a file of code is sent through, as python-shell-eval-file-setup-code. */
const EVAL_FILE_SETUP_CODE = `def __PYTHON_EL_eval_file(filename, tempname, delete):
    import codecs, os, re
    pattern = r'^[ \\t\\f]*#.*?coding[:=][ \\t]*([-_.a-zA-Z0-9]+)'
    with codecs.open(tempname or filename, encoding='latin-1') as file:
        match = re.match(pattern, file.readline())
        match = match or re.match(pattern, file.readline())
        encoding = match.group(1) if match else 'utf-8'
    with codecs.open(tempname or filename, encoding=encoding) as file:
        source = file.read().encode(encoding)
    if delete and tempname:
        os.remove(tempname)
    return __PYTHON_EL_eval(source, filename)`;

/** The process of BUFFER, or an error if it has stopped. */
function processOf(buffer: string): e8.Process {
  const p = e8.getBufferProcess(buffer);
  if (p === undefined || !e8.processLiveP(p)) e8.signal("error", `Buffer ${buffer} does not exist or has no process`);
  return p!;
}

/** Where a process's output goes, its mark's position. */
const markPosition = (process: e8.Process): number => {
  const mark = e8.processMark(process);
  return (mark === undefined ? undefined : e8.markerPosition(mark)) ?? e8.pointMax();
};

/** A string as Python reads it, as python-shell--encode-string writes it, in JSON. */
const encode = (s: string): string => JSON.stringify(s);

/**
 * Sends CODE to BUFFER's Python, as python-shell-send-string: through
 * __PYTHON_EL_eval, or, longer than a terminal's line takes, from a file
 * through __PYTHON_EL_eval_file; a newline put before what it prints in
 * the buffer unless QUIET.
 */
function sendString(buffer: string, code: string, quiet = false): void {
  const process = processOf(buffer);
  if (!quiet)
    e8.withCurrentBuffer(buffer, () =>
      e8.saveExcursion(() => {
        e8.gotoChar(markPosition(process));
        e8.insertBeforeMarkers("\n");
      }),
    );
  const text = `__PYTHON_EL_eval(${encode(code)}, ${encode("<string>")})\n`;
  if (e8.processTtyName(process) === undefined || e8.stringBytes(text) <= 1024) e8.processSendString(process, text);
  else {
    // As python-shell--save-temp-file writes it, its trailing whitespace deleted.
    const temp = e8.makeTempFile("py", { text: code.replace(/[ \t]+$/gm, "").replace(/\n+$/, "\n") });
    e8.processSendString(process, `__PYTHON_EL_eval_file(${encode(temp)}, ${encode(temp)}, True)\n`);
  }
}

/** Waits until OUTPUT, as it comes, ends at a prompt, and MORE, if given, holds. */
function waitFor(buffer: string, output: () => string, more: (text: string) => boolean = () => true): void {
  for (;;) {
    const text = output();
    if (END_OF_OUTPUT.test(text) && more(text)) return;
    e8.acceptProcessOutput(processOf(buffer), 0.1);
  }
}

/**
 * Sends TEXT to BUFFER's Python and waits for its prompt, what it prints
 * kept out of the buffer, as python-shell-send-string-no-output; RAW
 * sends it as it is, as python.el sends its setup before __PYTHON_EL_eval
 * is defined. What it printed.
 */
function sendNoOutput(buffer: string, text: string, raw = false): string {
  const process = processOf(buffer);
  let out = "";
  // Taken before comint puts it in the buffer, as python.el's own filter takes it.
  const swallow = (s: string): string => {
    out += s;
    return "";
  };
  const [local, old] = e8.withCurrentBuffer(buffer, () => [e8.localVariableP("comint-preoutput-filter-functions"), e8.variable("comint-preoutput-filter-functions")] as const);
  e8.withCurrentBuffer(buffer, () => {
    e8.makeLocalVariable("comint-preoutput-filter-functions");
    e8.setVariable("comint-preoutput-filter-functions", [swallow as unknown as e8.Value, ...(Array.isArray(old) ? old : [])]);
  });
  try {
    if (raw) e8.processSendString(process, text);
    else sendString(buffer, text, true);
    waitFor(buffer, () => out);
  } finally {
    if (e8.bufferLiveP(e8.getBuffer(buffer)))
      e8.withCurrentBuffer(buffer, () => (local ? e8.setVariable("comint-preoutput-filter-functions", old ?? null) : e8.killLocalVariable("comint-preoutput-filter-functions")));
  }
  return out;
}

/** Splits a command into its program and arguments, as split-string-and-unquote. */
function splitCommand(command: string): string[] {
  const words: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|(\S+)/g;
  for (let m = re.exec(command); m !== null; m = re.exec(command)) words.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2]);
  return words;
}

/**
 * Starts BUFFER's Python, as run-python does: org-babel-python--command's
 * command or python-shell-interpreter's, in a comint buffer, unbuffered
 * as python-shell-unbuffered says. Its terminal is comint's, dumb, on
 * which Python 3.13 keeps its basic REPL, as python.el relies on.
 */
function runPython(buffer: string): void {
  const command = pythonCommand(true) ?? `${String(e8.variable("python-shell-interpreter") ?? "python3")} ${String(e8.variable("python-shell-interpreter-args") ?? "")}`;
  const [program, ...args] = splitCommand(command);
  const env = e8.variable("process-environment");
  const extra = e8.variable("python-shell-unbuffered") ? ["PYTHONUNBUFFERED=1"] : [];
  e8.letBind({ "process-environment": [...extra, ...(Array.isArray(env) ? env : [])] }, () => makeComintInBuffer("Python", buffer, program, undefined, ...args));
  e8.withCurrentBuffer(buffer, () => {
    e8.makeLocalVariable("comint-prompt-regexp");
    e8.setVariable("comint-prompt-regexp", "^\\(?:>>> \\|\\.\\.\\. \\)");
    // A new Python has had no setup, though the buffer's last one had: run-python's
    // inferior-python-mode kills the buffer's locals, which comint-mode, kept, does not.
    e8.setVariable("org-babel-python--initialized", false);
  });
}

/**
 * Gives BUFFER's Python, at its first prompt, python.el's setup and then
 * Babel's, __org_babel_python_format_value, as python.el's first prompt
 * hook and org-babel-python--setup-session do.
 */
function setupSession(buffer: string): void {
  const text = () => e8.withCurrentBuffer(buffer, () => e8.bufferSubstringNoProperties(e8.pointMin(), e8.pointMax()));
  waitFor(buffer, text);
  for (const code of [SETUP_CODE, EVAL_SETUP_CODE, EVAL_FILE_SETUP_CODE]) sendNoOutput(buffer, `exec(${encode(code)})\n`, true);
  sendNoOutput(buffer, DEF_FORMAT_VALUE);
  e8.withCurrentBuffer(buffer, () => e8.setVariable("org-babel-python--initialized", true));
}

/**
 * Starts SESSION's Python unless it runs, and gives it Babel's setup
 * unless it has had it, as org-babel-python-initiate-session-by-key: in
 * the session's buffer, *Python* for a session with no name. The session.
 */
function initiateSessionByKey(session: string | undefined): string {
  const key = session ?? ":default";
  const buffer = sessionBufferName(key);
  e8.saveWindowExcursion(() => {
    if (!comintBufferLiveP(buffer)) runPython(buffer);
    if (!e8.bufferLocalValue("org-babel-python--initialized", buffer)) setupSession(buffer);
  });
  e8.setVariable("org-babel-python-buffers", [[key, buffer], ...pairs(e8.variable("org-babel-python-buffers")).filter(([k]) => k !== key)]);
  return key;
}

/** SESSION's buffer, its Python started, or undefined for none, as org-babel-python-initiate-session. */
export function initiateSession(session: string | undefined): string | undefined {
  if (session === "none") return undefined;
  return sessionBuffer(initiateSessionByKey(session));
}

/** Asks, while an agent acts, the user's approval of running CODE in BUFFER's Python, before anything is sent. */
const approve = (buffer: string, code: string): void => approveSessionCode(`the Python of ${buffer}`, code);

/**
 * Runs BODY in SESSION's Python, as org-babel-python-send-string: in a
 * try whose finally prints org-babel-python-eoe-indicator, and gives what
 * it printed before that.
 */
function sendToSession(buffer: string, body: string): string {
  const eoe = String(e8.variable("org-babel-python-eoe-indicator") ?? "org_babel_python_eoe");
  let output = "";
  const collect = (text: e8.Value) => {
    output += String(text).replace(/\r\n/g, "\n");
  };
  // The indicator is a regexp, as string-match finds it, in the session's buffer's case-fold-search.
  const caseFold = Boolean(e8.withCurrentBuffer(buffer, () => e8.variable("case-fold-search")));
  const found = (text: string): number | undefined => e8.stringMatch(eoe, text, { caseFold });
  e8.withCurrentBuffer(buffer, () => e8.addHook("comint-output-filter-functions", collect, { local: true }));
  try {
    sendString(buffer, `try:\n${shiftRight(body, 4)}\nexcept:\n    raise\nfinally:\n    print('${eoe}')`);
    waitFor(buffer, () => output, (text) => found(text) !== undefined);
  } finally {
    if (e8.bufferLiveP(e8.getBuffer(buffer))) e8.withCurrentBuffer(buffer, () => e8.removeHook("comint-output-filter-functions", collect, { local: true }));
  }
  return output.slice(0, found(output)).replace(/[ \f\t\n\r\v]+$/, "");
}

/**
 * Runs BODY in SESSION, as org-babel-python-evaluate-session: from a
 * file, what it prints with :results output, else the value of its last
 * statement, if an expression, written to a file as :results wants it.
 */
function evaluateSession(buffer: string, body: string, resultType: string, rp: string[], graphicsFile: string | undefined): e8.Value {
  approve(buffer, body);
  const source = e8.makeTempFile("python-", { text: graphicsFile !== undefined && resultType === "output" ? graphicsWrapper(body, graphicsFile) : body });
  let results: string;
  try {
    if (resultType === "output") results = sendToSession(buffer, `with open('${source}') as f:\n    exec(compile(f.read(), f.name, 'exec'))`);
    else {
      const resultsFile = graphicsFile ?? e8.makeTempFile("python-");
      try {
        sendToSession(buffer, formatSessionValue(source, resultsFile, rp));
        results = graphicsFile === undefined ? readFile(resultsFile) : "";
      } finally {
        if (graphicsFile === undefined && e8.fileExistsP(resultsFile)) e8.deleteFile(resultsFile);
      }
    }
  } finally {
    if (e8.fileExistsP(source)) e8.deleteFile(source);
  }
  const text = results;
  return resultCond(rp, text, () => tableOrString(text));
}

/** Code running SOURCE's statements and writing its last expression's value to RESULTS, as org-babel-python-format-session-value. */
const formatSessionValue = (source: string, results: string, rp: string[]): string => `import ast
with open('${source}') as __org_babel_python_tmpfile:
    __org_babel_python_ast = ast.parse(__org_babel_python_tmpfile.read())
__org_babel_python_final = __org_babel_python_ast.body[-1]
if isinstance(__org_babel_python_final, ast.Expr):
    __org_babel_python_ast.body = __org_babel_python_ast.body[:-1]
    exec(compile(__org_babel_python_ast, '<string>', 'exec'))
    __org_babel_python_final = eval(compile(ast.Expression(
        __org_babel_python_final.value), '<string>', 'eval'))
else:
    exec(compile(__org_babel_python_ast, '<string>', 'exec'))
    __org_babel_python_final = None
__org_babel_python_format_value(__org_babel_python_final, '${results}', ${varToPython(rp)})`;

/**
 * SESSION's Python with the block's variables assigned in it, each typed
 * at its prompt, as org-babel-prep-session:python.
 */
export function prepSession(session: string, params: e8.Value): string | undefined {
  const buffer = initiateSession(session === "" ? undefined : session);
  if (buffer === undefined) return undefined;
  const lines = variableAssignments(params);
  if (lines.length) approve(buffer, lines.join("\n"));
  for (const line of lines) {
    e8.withCurrentBuffer(buffer, () => {
      e8.gotoChar(e8.pointMax());
      e8.insert(line);
      sendInput();
    });
    // As org-babel-comint-wait-for-output: until the buffer ends at a prompt.
    waitFor(buffer, () => e8.withCurrentBuffer(buffer, () => e8.bufferSubstringNoProperties(Math.max(e8.pointMin(), e8.pointMax() - 200), e8.pointMax())));
  }
  return buffer;
}

/** SESSION's Python with the block's variables assigned and BODY typed at its prompt, not sent, as org-babel-load-session:python. */
export function loadSession(session: string, body: string, params: e8.Value): string | undefined {
  return e8.saveWindowExcursion(() => {
    const buffer = prepSession(session, params);
    if (buffer !== undefined)
      e8.withCurrentBuffer(buffer, () => {
        e8.gotoChar(markPosition(processOf(buffer)));
        e8.insert(body.replace(/[ \f\t\n\r\v]+$/, ""));
      });
    return buffer;
  });
}

e8.defun("org-babel-prep-session:python", prepSession);
e8.defun("org-babel-load-session:python", loadSession);
