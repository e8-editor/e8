// SQLite source blocks, after Org's ob-sqlite.el: C-c C-c runs a block's
// SQL, and sqlite3's dot commands, in org-babel-sqlite3-command on its
// :db, or in memory without one. Each $NAME in it is a variable's value,
// a table written to a CSV file whose name it becomes, for .import. What
// sqlite3 prints is read back as a table, its first row column names
// with :colnames yes; :header, :echo, :bail, :column, :csv, :html, :line,
// :list, :separator and :nullvalue are passed to sqlite3 as its options.
// Loaded when a SQLite block first runs (ob-core.ts).

import { assq, babelEval, babelRead, fillTemplate, getVars, resultCond } from "ob-core";
import { convertRegion, parseRow } from "org-table";
import { truthy } from "subr";

e8.defineVariable({ name: "org-babel-default-header-args:sqlite", doc: "The header arguments sqlite blocks have unless they say otherwise.", value: [] });
e8.defineVariable({ name: "org-babel-sqlite3-command", doc: "The program SQLite blocks run in.", value: "sqlite3" });

const str = (v: e8.Value | undefined): string | undefined => (v === undefined || v === null || v === "" ? undefined : String(v));

/** Whether PARAMS have KEY at all, whatever its value, as (assq KEY params). */
const has = (params: e8.Value, key: string): boolean => Array.isArray(params) && (params as e8.Value[]).some((p) => Array.isArray(p) && p[0] === key);

/** A cell as orgtbl-to-generic writes it, as %s does. */
const cellText = (v: e8.Value): string => (v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "symbol" ? (Symbol.keyFor(v) ?? "") : String(v));

/** A field quoted for CSV, as org-quote-csv-field: in double quotes, its own doubled, if it holds one or a comma. */
const quoteCsvField = (s: string): string => (/[",]/.test(s) ? `"${s.split('"').join('""')}"` : s);

/** A table as CSV, as orgtbl-to-csv writes it: its rules left out. */
export function tableToCsv(table: e8.Value[]): string {
  return table
    .filter((row) => row !== "hline")
    .map((row) => (Array.isArray(row) ? (row as e8.Value[]) : [row]).map((c) => quoteCsvField(cellText(c))).join(","))
    .join("\n");
}

/**
 * BODY with each $NAME replaced by its variable's value, as
 * org-babel-sql-expand-vars does for SQLite: a table or a list by the
 * name of a CSV file holding it, anything else as it is written. $NAME
 * is a regexp, matched as case-fold-search says, as replace-regexp-in-string
 * matches it. The CSV files made are added to FILES.
 */
export function expandVars(body: string, vars: [string, e8.Value][], files: string[] = []): string {
  let out = body;
  const caseFold = truthy(e8.variable("case-fold-search"));
  for (const [name, value] of vars) {
    let text: string;
    if (Array.isArray(value) || value === null || value === undefined) {
      text = e8.makeTempFile("sql-data-", { text: tableToCsv((value ?? []) as e8.Value[]) });
      files.push(text);
    } else text = typeof value === "string" ? value : e8.prin1ToString(value);
    // Org's regexp is "$NAME", its $ literal as it does not end it; a name
    // is a word, with nothing in it a regexp reads otherwise.
    out = out.replace(new RegExp(`\\$${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, caseFold ? "gi" : "g"), () => text);
  }
  return out;
}

/** A block's SQL between its :prologue and :epilogue, its variables replaced, as org-babel-expand-body:sqlite; the CSV files made added to FILES. */
export function expandBody(body: string, params: e8.Value, files: string[] = []): string {
  const pro = assq(params, ":prologue");
  const epi = assq(params, ":epilogue");
  return [pro === undefined || pro === null ? "" : String(pro), expandVars(body, getVars(params), files), epi === undefined || epi === null ? "" : String(epi)].join("\n");
}

/** The options of sqlite3's that header arguments of the same name pass on. */
const OPTIONS = [":header", ":echo", ":bail", ":column", ":csv", ":html", ":line", ":list"];

/** What sqlite3 printed as a table, as org-table-convert-region and org-table-to-lisp read it, at commas for CSV or else as they guess. */
function readTable(text: string, csv: boolean): e8.Value[] {
  const buffer = e8.generateNewBufferName(" *org-babel-sqlite*");
  e8.getBufferCreate(buffer);
  try {
    return e8.withCurrentBuffer(buffer, () => {
      e8.insert(text);
      convertRegion(e8.pointMin(), e8.pointMax(), csv ? [4] : undefined);
      const rows: e8.Value[] = [];
      for (let l = 0; l < e8.lineCount(); l++) {
        const t = e8.lineText(l);
        if (/^[ \t]*\|/.test(t)) rows.push(parseRow(t));
      }
      return rows;
    });
  } finally {
    e8.call("kill-buffer", buffer);
  }
}

/** A table of one cell as that cell, else each cell read, as org-babel-sqlite-table-or-scalar. */
function tableOrScalar(result: e8.Value[]): e8.Value {
  if (result.length === 1 && Array.isArray(result[0]) && (result[0] as e8.Value[]).length === 1) return babelRead(String((result[0] as e8.Value[])[0]), true);
  return result.map((row) => (row === "hline" ? row : (row as e8.Value[]).map((c) => babelRead(String(c), true))));
}

/**
 * Runs a SQLite block, as org-babel-execute:sqlite: sqlite3 on its :db
 * with the options its header arguments ask for, CSV unless one of them
 * says how to print, the SQL its input; what it printed as :results want
 * it, a table read from it with its first row as column names with
 * :colnames yes.
 */
export function executeSqlite(body: string, params: e8.Value): e8.Value {
  const resultParams = String(assq(params, ":results") ?? "")
    .split(/[ \f\t\n\r\v]+/)
    .filter((w) => w !== "");
  const db = str(assq(params, ":db"));
  const separator = str(assq(params, ":separator"));
  const nullvalue = str(assq(params, ":nullvalue"));
  const headersP = assq(params, ":colnames") === "yes";
  const others = OPTIONS.filter((k) => has(params, k));
  const formatted = others.some((k) => [":csv", ":column", ":line", ":list", ":html"].includes(k)) || separator !== undefined;
  const command = fillTemplate("%cmd %header %separator %nullvalue %others %csv %db ", [
    ["cmd", String(e8.variable("org-babel-sqlite3-command") ?? "sqlite3")],
    ["header", headersP ? "-header" : "-noheader"],
    ["separator", separator !== undefined ? `-separator ${separator}` : ""],
    ["nullvalue", nullvalue !== undefined ? `-nullvalue ${nullvalue}` : ""],
    ["others", others.map((k) => `-${k.slice(1)}`).join(" ")],
    // For easy table parsing, CSV unless the output is asked for otherwise.
    ["csv", formatted ? "" : "-csv"],
    ["db", db ?? ""],
  ]);
  // The CSV files of tables deleted after, as E8 has no org-babel-temporary-directory to clean up at exit.
  const files: string[] = [];
  let output: string;
  try {
    output = babelEval(command, expandBody(body, params, files));
  } finally {
    for (const f of files) if (e8.fileExistsP(f)) e8.deleteFile(f);
  }
  const text = output;
  return resultCond(resultParams, text, () => {
    if (text === "") return "";
    const table = readTable(text, !formatted);
    // Its first row as column names, as org-babel-sqlite-offset-colnames.
    return tableOrScalar(headersP ? [table[0], "hline", ...table.slice(1)] : table);
  });
}

e8.defun("org-babel-execute:sqlite", executeSqlite);
e8.defun("org-babel-expand-body:sqlite", (body: string, params: e8.Value) => expandBody(body, params));
e8.defun("org-babel-prep-session:sqlite", () => e8.signal("error", "SQLite sessions not yet implemented"));
