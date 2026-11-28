// Org's LaTeX export backend, after ox-latex.el: an Org document as a
// LaTeX one, in a class of org-latex-classes, its headings as sectioning
// commands, with tables, figures, source code in verbatim, listings or
// minted, footnotes, cross-references and the preamble's packages; and
// the PDF made from it by org-latex-pdf-process.
//
// Settings Org writes as Lisp are read as data (ADR 0116): a class's
// sectioning is strings and lists of strings, or a function E8 knows by
// name; a pair of strings is (numbered . unnumbered) when the second has a
// %s, else an environment's opening and closing. Source blocks coloured
// by engrave-faces are not there, as E8 has no engrave-faces, and remote
// images are not downloaded.

import { type Datum, type Node, ancestor, create, extract, insertBefore, adoptElements, map, mapFirst, property, typeOf, SKIP, ALL_OBJECTS } from "org-element-ast";
import { interpretData, normalizeString } from "org-element";
import { EXPORT_PARAMS } from "org-loaddefs";
import { browseUrl } from "browse-url";
import { displayWarning } from "warnings";
import { executableFind } from "subr";
import { fileRelativeName } from "files";
import { publishAttachment, publishOrgTo } from "ox-publish";
import {
  type Backend,
  type Info,
  activateSmartQuotes,
  createBackend,
  customProtocolMaybe,
  data,
  dataWithBackend,
  defineBackend,
  fileUri,
  firstSiblingP,
  flag,
  footnoteFirstReferenceP,
  formatCode,
  formatCodeDefault,
  getAltTitle,
  getCaption,
  getCoderefFormat,
  getDate,
  getFootnoteDefinition,
  getFootnoteNumber,
  getLoc,
  getNextElement,
  getNextElements,
  getPreviousElement,
  getReference,
  getRelativeLevel,
  getTags,
  inlineImageP,
  insertImageLinks,
  lastSiblingP,
  lowLevelP,
  mapOpts,
  nonNil,
  numberedHeadlineP,
  outputFileName,
  readAttribute,
  removeIndentation,
  resolveCoderef,
  resolveFuzzyLink,
  resolveIdLink,
  resolveRadioLink,
  snippetBackend,
  stringAs,
  tableCellAlignment,
  tableCellBorders,
  tableDimensions,
  tableRowEndsHeaderP,
  tableRowInHeaderP,
  tableRowStartsHeaderP,
  timestampTranslate,
  toBuffer,
  toFile,
  translate,
  unravelCode,
  varValue,
} from "ox";

const S = (name: string) => e8.intern(name);
const defvar = (name: string, value: e8.Value, doc: string) => e8.defineVariable({ name, value, doc });

// --- Helpers -------------------------------------------------------------------------

/** Whether a string has a character that is not blank, as org-string-nw-p. */
export const nw = (s: unknown): s is string => typeof s === "string" && /\S/.test(s);

/** The text with blanks around it removed, as org-trim; with `keepLead`, the first line's indentation kept. */
export function trim(s: string, keepLead = false): string {
  return (keepLead ? s.replace(/^(?:[ \t]*\n)+/, "") : s.replace(/^[ \t\n\r]+/, "")).replace(/[ \t\n\r]+$/, "");
}

/** A value as Lisp's format writes it with %s: nil as "nil". */
const str = (v: unknown): string => (v === undefined || v === null || v === false ? "nil" : v === true ? "t" : String(v));

/** Format with %s, %d and %c, as Lisp's format, for the templates users set. */
export function fmt(template: string, ...args: unknown[]): string {
  let i = 0;
  return template.replace(/%(-?\d*)([sdc%])/g, (_m, width: string, c: string) => {
    if (c === "%") return "%";
    const v = args[i++];
    const s = c === "c" ? String.fromCodePoint(Number(v)) : c === "d" ? String(Math.trunc(Number(v))) : str(v);
    const w = parseInt(width || "0", 10);
    return w < 0 ? s.padEnd(-w) : s.padStart(w);
  });
}

/** A template filled from a spec, as format-spec: %% a percent, %X the spec's X, with flags, width and precision. */
export function formatSpec(template: string, spec: { [k: string]: string }): string {
  return template.replace(/%(?:%|([-0 ^_<>]*)(\d*)(?:\.(\d+))?([A-Za-z]))/g, (m, flags: string | undefined, width: string, precision: string | undefined, c: string | undefined) => {
    if (c === undefined) return "%";
    if (!(c in spec)) e8.signal("error", `Invalid format character: \`%${c}'`);
    let v = spec[c] ?? "";
    if (precision !== undefined) v = v.slice(0, parseInt(precision, 10));
    if (flags?.includes("^")) v = v.toUpperCase();
    if (flags?.includes("_")) v = v.toLowerCase();
    const w = parseInt(width || "0", 10);
    if (v.length < w) v = flags?.includes("-") ? v.padEnd(w) : v.padStart(w, flags?.includes("0") ? "0" : " ");
    void m;
    return v;
  });
}

/** The entry of an alist whose key is `key`. */
const assoc = (list: any, key: unknown): any[] | undefined => (Array.isArray(list) ? list.find((e: any) => Array.isArray(e) && e[0] === key) : undefined);

/** Whether a value names or is a function. */
const functionP = (v: unknown): boolean => typeof v === "function" || (typeof v === "string" && v !== "" && e8.fboundp(v)) || (typeof v === "symbol" && e8.fboundp(e8.symbolName(v)));

/** Call a function a variable holds: E8's own default directly, else what it names or is. */
export function callFunction(fn: any, defaults: { [name: string]: (...args: any[]) => any }, ...args: any[]): any {
  if (typeof fn === "function") return fn(...args);
  const name = typeof fn === "symbol" ? e8.symbolName(fn) : String(fn);
  if (defaults[name]) return defaults[name](...args);
  return e8.funcall(name, ...args);
}

/** Remove PRE and POST around a string, when it has both, as org-unbracket-string. */
export function unbracket(pre: string, post: string, s: string | undefined): string | undefined {
  if (s === undefined) return undefined;
  return s.startsWith(pre) && s.endsWith(post) ? s.slice(pre.length, post === "" ? undefined : s.length - post.length) : s;
}

/** A string split at a separator's matches, those at its ends ignored, as org-split-string. */
export function splitString(s: string, separators: RegExp = /[ \f\t\n\r\v]+/): string[] {
  const re = new RegExp(separators.source, "g");
  const out: string[] = [];
  let m = re.exec(s);
  if (!m) return [s];
  let i = m.index + m[0].length;
  if (m.index !== 0) out.push(s.slice(0, m.index));
  for (;;) {
    re.lastIndex = i;
    if (m[0] === "") re.lastIndex++;
    m = re.exec(s);
    if (!m) break;
    out.push(s.slice(i, m.index));
    i = m.index + m[0].length;
  }
  if (i !== s.length) out.push(s.slice(i));
  return out;
}

/** The text with its blank lines removed, as org-remove-blank-lines. */
const removeBlankLines = (s: string) => s.replace(/\n(?:\s*\n)+/g, "\n");

/** A word for the shell, as shell-quote-argument: each character that is not plain gets a backslash. */
export function shellQuoteArgument(arg: string): string {
  if (arg === "") return "''";
  return arg.replace(/[^-0-9a-zA-Z_./\n]/g, "\\$&").replace(/\n/g, "'\n'");
}

/** A string with each word capitalized, as Lisp's capitalize. */
const capitalize = (s: string) => s.replace(/[\p{L}\p{N}]+/gu, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());

/** The element a datum is in, as org-element-parent-element: the closest ancestor that is not an object. */
export function parentElement(d: Datum, parent?: Node): Node | undefined {
  let up = parent ?? (typeof d === "string" ? undefined : d.parent);
  while (up && ALL_OBJECTS.includes(up.type)) up = up.parent;
  return up;
}

/** A list of data standing as one datum, for the references made to a footnote's definition, as Org takes its contents. */
const anonymous = new WeakMap<object, Node>();
function asDatum(d: Datum | Datum[] | string): Datum {
  if (!Array.isArray(d)) return d;
  let node = anonymous.get(d);
  if (!node) {
    node = { type: "anonymous", p: {}, contents: d };
    anonymous.set(d, node);
  }
  return node;
}

// --- Variables, with Org 9.7's defaults ---------------------------------------------

/** Each language's names for Babel and Polyglossia, as org-latex-language-alist: code, babel, babel-ini-only, babel-ini-alt, polyglossia, polyglossia-variant, lang-name. */
const LANGUAGES: string[] = [
  "af|afrikaans|||afrikaans||Afrikaans", "am||amharic||amharic||Amharic", "ar||arabic||arabic||Arabic", "ast||asturian||asturian||Asturian",
  "bg|bulgarian|||bulgarian||Bulgarian", "bn||bengali||bengali||Bengali", "bo||tibetan||tibetan||Tibetan", "br|breton|||breton||Breton",
  "ca|catalan|||catalan||Catalan", "cop||coptic||coptic||Coptic", "cs|czech|||czech||Czech", "cy|welsh|||welsh||Welsh", "da|danish|||danish||Danish",
  "de|ngerman||german|german|german|German", "de-de|ngerman||german|german|german|German", "de-at|naustrian||german-austria|german|austrian|German",
  "dsb|lowersorbian||lsorbian|sorbian|lower|Lower Sorbian", "dv||||divehi||Dhivehi", "el|greek|||greek||Greek",
  "el-polyton|polutonikogreek||polytonicgreek|greek|polytonic|Polytonic Greek", "grc|greek.ancient||ancientgreek|greek|ancient|Ancient Greek",
  "en|english|||english|usmax|English", "en-au|australian|||english|australian|English", "en-ca|canadian|||english|canadian|English",
  "en-gb|british|||english|uk|English", "en-nz|newzealand|||english|newzealand|English", "en-us|american|||english|usmax|English",
  "eo|esperanto|||esperanto||Esperanto", "es|spanish|||spanish||Spanish", "es-mx|spanishmx|||spanish|mexican|Spanish", "et|estonian|||estonian||Estonian",
  "eu|basque|||basque||Basque", "fa|persian|||persian||Persian", "fi|finnish|||finnish||Finnish", "fr|french|||french||French",
  "fr-ca|canadien||canadian|french|canadian|French", "fur|friulian|||friulian||Friulian", "ga|irish|||gaelic|irish|Irish Gaelic",
  "gd|scottish|||gaelic|scottish|Scottish Gaelic", "gl|galician|||galician||Galician", "he|hebrew|||hebrew||Hebrew", "hi|hindi|||hindi||Hindi",
  "hr|croatian|||croatian||Croatian", "hsb|uppersorbian|||sorbian|upper|Upper Sorbian", "hu|magyar|||magyar||Magyar", "hy||armenian||armenian||Armenian",
  "ia|interlingua|||interlingua||Interlingua", "id|indonesian|||malay|indonesian|Indonesian", "is|icelandic|||icelandic||Icelandic",
  "it|italian|||italian||Italian", "kn||kannada||kannada||Kannada", "la|latin|||latin||Latin", "la-classic|classiclatin|||latin|classic|Classic Latin",
  "la-medieval|medievallatin|||latin|medieval|Medieval Latin", "la-ecclesiastic|ecclesiasticlatin|||latin|ecclesiastic|Ecclesiastic Latin",
  "lo||lao||lao||Lao", "lt|lithuanian|||lithuanian||Lithuanian", "lv|latvian|||latvian||Latvian", "ml||malayalam||malayalam||Malayalam",
  "mr||marathi||marathi||Marathi", "ms|malay|||malay|malaysian|Malay", "nb|norsk|||norwegian|bokmal|Norwegian Bokmål", "nl|dutch|||dutch||Dutch",
  "nn|nynorsk|||norwegian|nynorsk|Norwegian Nynorsk", "no|norsk|||norsk||Norwegian", "oc|occitan|||occitan||Occitan", "pl|polish|||polish||Polish",
  "pms|piedmontese|||piedmontese||Piedmontese", "pt|portuges|||portuges||Portuges", "pt-br|brazilian|||brazilian||Portuges", "rm||romansh||romansh||Romansh",
  "ro|romanian|||romanian||Romanian", "ru|russian|||russian||Russian", "sa||sanskrit||sanskrit||Sanskrit", "sk|slovak|||slovak||Slovak",
  "sl|slovene|||slovene||Slovene", "sq|albanian|||albanian||Albanian", "sr|serbian|||serbian||Serbian", "sr-cyrl||serbian-cyrl||serbian||Serbian",
  "sr-latn||serbian-latin||serbian||Serbian", "sv|swedish|||swedish||Swedish", "syr||syriac||syriac||Syriac", "ta||tamil||tamil||Tamil",
  "te||telugu||telugu||Telugu", "th|thai|||thai||Thai", "tk|turkmen|||turkmen||Turkmen", "tr|turkish|||turkish||Turkish", "uk|ukrainian|||ukrainian||Ukrainian",
  "ur||urdu||urdu||Urdu", "vi|vietnamese|||vietnamese||Vietnamese", "zh||chinese||chinese|simplified|Chinese Simplified",
  "zh-cn||chinese||chinese|simplified|Chinese Simplified", "zh-tw||chinese-traditional||chinese|traditional|Chinese Traditional",
];

export interface Language {
  babel?: string;
  babelIniOnly?: string;
  babelIniAlt?: string;
  polyglossia?: string;
  polyglossiaVariant?: string;
  langName?: string;
}

/** A language code's names, from org-latex-language-alist. */
export function languageOf(code: unknown): Language | undefined {
  if (typeof code !== "string") return undefined;
  const line = LANGUAGES.find((l) => l.slice(0, l.indexOf("|")) === code);
  if (!line) return undefined;
  const [, babel, babelIniOnly, babelIniAlt, polyglossia, polyglossiaVariant, langName] = line.split("|").map((x) => x || undefined);
  return { babel, babelIniOnly, babelIniAlt, polyglossia, polyglossiaVariant, langName };
}

const TABLE_MATRIX_MACROS: [string, string][] = [["bordermatrix", "\\cr"], ["qbordermatrix", "\\cr"], ["kbordermatrix", "\\\\"]];

/** LaTeX's math environments, as org-latex-math-environments-re. */
export const MATH_ENVIRONMENTS_RE =
  /^[ \t]*\\begin\{(?:equation|eqnarray|math|displaymath|align|gather|multline|flalign|alignat|xalignat|xxalignat|subequations|dmath|dseries|dgroup|darray|empheq)\*?\}/;

const sectioning = (...levels: string[]) => levels.map((l) => [`\\${l}{%s}`, `\\${l}*{%s}`]);

defvar("org-latex-caption-above", [S("table")], "When non-nil, place caption string at the beginning of elements: t for all, nil for none, or a list of image, table, src-block and special-block.");
defvar("org-latex-prefer-user-labels", false, "Use user-provided labels instead of internal ones when non-nil.");
defvar("org-latex-reference-command", "\\ref{%s}", "Format string that takes a reference to produce a LaTeX reference command.");
defvar("org-latex-default-class", "article", "The default LaTeX class.");
defvar(
  "org-latex-classes",
  [
    ["article", "\\documentclass[11pt]{article}", ...sectioning("section", "subsection", "subsubsection", "paragraph", "subparagraph")],
    ["report", "\\documentclass[11pt]{report}", ...sectioning("part", "chapter", "section", "subsection", "subsubsection")],
    ["book", "\\documentclass[11pt]{book}", ...sectioning("part", "chapter", "section", "subsection", "subsubsection")],
  ],
  "Alist of LaTeX classes and associated header and structure: each a name, the header, and for each level a pair (numbered unnumbered) of section commands, or the opening and closing strings of an environment, or instead of the levels a function of the level and whether it is numbered that returns a format string.",
);
defvar("org-latex-inputenc-alist", [], "Alist of inputenc coding system names, and what should really be used.");
defvar("org-latex-title-command", "\\maketitle", "The command used to insert the title just after \\begin{document}; %a, %t, %s, %k, %d, %c, %l, %L and %D stand for the author, title, subtitle, keywords, description, creator, language, capitalized language and date.");
defvar("org-latex-subtitle-format", "\\\\\\medskip\n\\large %s", "Format string used for transcoded subtitle.");
defvar("org-latex-subtitle-separate", false, "Non-nil means the subtitle is not typeset as part of title.");
defvar("org-latex-toc-command", "\\tableofcontents\n\n", "LaTeX command to set the table of contents, list of figures, etc.");
defvar("org-latex-hyperref-template", "\\hypersetup{\n pdfauthor={%a},\n pdftitle={%t},\n pdfkeywords={%k},\n pdfsubject={%d},\n pdfcreator={%c}, \n pdflang={%L}}\n", "Template for hyperref package options, with the escapes org-latex-title-command has; nil for none.");
defvar("org-latex-format-headline-function", S("org-latex-format-headline-default-function"), "Function for formatting the headline's text.");
defvar("org-latex-default-footnote-command", "\\footnote{%s%s}", "Default command used to insert footnotes.");
defvar("org-latex-footnote-separator", "\\textsuperscript{,}\\,", "Text used to separate footnotes.");
defvar("org-latex-footnote-defined-format", "\\textsuperscript{\\ref{%s}}", "Format string used to format reference to footnote already defined.");
defvar("org-latex-active-timestamp-format", "\\textit{%s}", "A printf format string to be applied to active timestamps.");
defvar("org-latex-inactive-timestamp-format", "\\textit{%s}", "A printf format string to be applied to inactive timestamps.");
defvar("org-latex-diary-timestamp-format", "\\textit{%s}", "A printf format string to be applied to diary timestamps.");
defvar("org-latex-images-centered", true, "When non-nil, images are centered.");
defvar("org-latex-image-default-option", "", "Default option for images.");
defvar("org-latex-image-default-width", ".9\\linewidth", "Default width for images.");
defvar("org-latex-image-default-scale", "", "Default scale for images.");
defvar("org-latex-image-default-height", "", "Default height for images.");
defvar("org-latex-default-figure-position", "htbp", "Default position for LaTeX figures.");
defvar(
  "org-latex-inline-image-rules",
  [
    ["file", "\\.\\(?:eps\\|jp\\(?:e?g\\)\\|p\\(?:df\\|gf\\|ng\\|s\\)\\|svg\\|tikz\\)\\'"],
    ["https", "\\.\\(?:eps\\|jp\\(?:e?g\\)\\|p\\(?:gf\\|ng\\|s\\)\\|svg\\|tikz\\)\\'"],
  ],
  "Rules characterizing image files that can be inlined into LaTeX: a link type and a regexp its path matches.",
);
defvar("org-latex-link-with-unknown-path-format", "\\texttt{%s}", "Format string for links with unknown path type.");
defvar("org-latex-default-table-environment", "tabular", "Default environment used to build tables.");
defvar("org-latex-default-quote-environment", "quote", "Default environment used to `quote' blocks.");
defvar("org-latex-default-table-mode", S("table"), "Default mode for tables: table, math, inline-math or verbatim.");
defvar("org-latex-tables-centered", true, "When non-nil, tables are exported in a center environment.");
defvar("org-latex-tables-booktabs", false, "When non-nil, display tables in a formal \"booktabs\" style.");
defvar("org-latex-table-scientific-notation", false, "Format string to display numbers in scientific notation, or nil.");
defvar(
  "org-latex-text-markup-alist",
  [[S("bold"), "\\textbf{%s}"], [S("code"), S("protectedtexttt")], [S("italic"), "\\emph{%s}"], [S("strike-through"), "\\sout{%s}"], [S("underline"), "\\uline{%s}"], [S("verbatim"), S("protectedtexttt")]],
  "Alist of LaTeX expressions to convert text markup: a format string, or verb or protectedtexttt.",
);
defvar("org-latex-format-drawer-function", S("org-latex-format-drawer-default-function"), "Function called to format a drawer in LaTeX code, given its name and contents.");
defvar("org-latex-format-inlinetask-function", S("org-latex-format-inlinetask-default-function"), "Function called to format an inlinetask in LaTeX code.");
defvar("org-latex-src-block-backend", S("verbatim"), "Backend used to generate source code listings: verbatim, listings, minted or engraved.");
defvar(
  "org-latex-listings-langs",
  [
    [S("emacs-lisp"), "Lisp"], [S("lisp"), "Lisp"], [S("clojure"), "Lisp"], [S("c"), "C"], [S("cc"), "C++"], [S("fortran"), "fortran"], [S("perl"), "Perl"],
    [S("cperl"), "Perl"], [S("python"), "Python"], [S("ruby"), "Ruby"], [S("html"), "HTML"], [S("xml"), "XML"], [S("tex"), "TeX"], [S("latex"), "[LaTeX]TeX"],
    [S("shell-script"), "bash"], [S("gnuplot"), "Gnuplot"], [S("ocaml"), "[Objective]Caml"], [S("caml"), "Caml"], [S("sql"), "SQL"], [S("sqlite"), "sql"],
    [S("makefile"), "make"], [S("R"), "r"],
  ],
  "Alist mapping languages to their listing language counterpart.",
);
defvar("org-latex-listings-src-omit-language", false, "Discard src block language parameter in listings.");
defvar("org-latex-listings-options", [], "Association list of options for the latex listings package.");
defvar("org-latex-minted-langs", [[S("emacs-lisp"), "common-lisp"], [S("cc"), "c++"], [S("cperl"), "perl"], [S("shell-script"), "bash"], [S("caml"), "ocaml"]], "Alist mapping languages to their minted language counterpart.");
defvar("org-latex-minted-options", [], "Association list of options for the latex minted package.");
defvar("org-latex-custom-lang-environments", [], "Alist mapping languages to language-specific LaTeX environments.");
defvar(
  "org-latex-engraved-preamble",
  "\\usepackage{fvextra}\n\n[FVEXTRA-SETUP]\n\n% Make line numbers smaller and grey.\n\\renewcommand\\theFancyVerbLine{\\footnotesize\\color{black!40!white}\\arabic{FancyVerbLine}}\n\n\\usepackage{xcolor}\n\n% In case engrave-faces-latex-gen-preamble has not been run.\n\\providecolor{EfD}{HTML}{f7f7f7}\n\\providecolor{EFD}{HTML}{28292e}\n\n% Define a Code environment to prettily wrap the fontified code.\n\\usepackage[breakable,xparse]{tcolorbox}\n\\DeclareTColorBox[]{Code}{o}%\n{colback=EfD!98!EFD, colframe=EfD!95!EFD,\n  fontupper=\\footnotesize\\setlength{\\fboxsep}{0pt},\n  colupper=EFD,\n  IfNoValueTF={#1}%\n  {boxsep=2pt, arc=2.5pt, outer arc=2.5pt,\n    boxrule=0.5pt, left=2pt}%\n  {boxsep=2.5pt, arc=0pt, outer arc=0pt,\n    boxrule=0pt, leftrule=1.5pt, left=0.5pt},\n  right=2pt, top=1pt, bottom=0.5pt,\n  breakable}\n\n[LISTINGS-SETUP]",
  "Preamble content injected when using engrave-faces-latex for source blocks.",
);
defvar(
  "org-latex-engraved-options",
  [["commandchars", "\\\\\\{\\}"], ["highlightcolor", "white!95!black!80!blue"], ["breaklines", "true"], ["breaksymbol", "\\color{white!60!black}\\tiny\\ensuremath{\\hookrightarrow}"]],
  "Association list of options for the latex fvextra package when engraving code.",
);
defvar("org-latex-engraved-theme", false, "The theme that should be used for engraved code, when non-nil.");
defvar("org-latex-compiler-file-string", "%% Intended LaTeX compiler: %s\n", "LaTeX compiler format-string.");
defvar("org-latex-compiler", "pdflatex", "LaTeX compiler to use: pdflatex, xelatex, lualatex or \"\".");
defvar("org-latex-bib-compiler", "bibtex", "Command to process a LaTeX file's bibliography.");
defvar(
  "org-latex-pdf-process",
  executableFind("latexmk")
    ? ["latexmk -f -pdf -%latex -interaction=nonstopmode -output-directory=%o %f"]
    : ["%latex -interaction nonstopmode -output-directory %o %f", "%latex -interaction nonstopmode -output-directory %o %f", "%latex -interaction nonstopmode -output-directory %o %f"],
  "Commands to process a LaTeX file to a PDF file: shell commands, in which %f is the file's relative name, %F its absolute name, %b its base name, %o its directory, %O the output file's absolute name, %latex the compiler and %bib the bibliography's; or a function of the file name.",
);
defvar("org-latex-logfiles-extensions", ["aux", "bcf", "blg", "fdb_latexmk", "fls", "figlist", "idx", "log", "nav", "out", "ptc", "run.xml", "snm", "toc", "vrb", "xdv"], "The list of file extensions to consider as LaTeX logfiles.");
defvar("org-latex-remove-logfiles", true, "Non-nil means remove the logfiles produced by PDF production.");
defvar(
  "org-latex-known-warnings",
  [
    ["Reference.*?undefined", "[undefined reference]"],
    ["Runaway argument", "[runaway argument]"],
    ["Underfull \\hbox", "[underfull hbox]"],
    ["Overfull \\hbox", "[overfull hbox]"],
    ["Citation.*?undefined", "[undefined citation]"],
    ["^!.+Unicode character", "[unicode character(s) not set up for use with pdflatex. You can run lualatex or xelatex instead]"],
    ["Missing character: There is no", "[Missing character(s): please load an appropriate font with the fontspec package]"],
    ["Undefined control sequence", "[undefined control sequence]"],
  ],
  "Alist of regular expressions and associated messages for the user.",
);
// org.el's, which LaTeX previews share with export.
defvar(
  "org-latex-default-packages-alist",
  [
    ["", "amsmath", true, ["lualatex", "xetex"]],
    ["", "fontspec", true, ["lualatex", "xetex"]],
    ["AUTO", "inputenc", true, ["pdflatex"]],
    ["T1", "fontenc", true, ["pdflatex"]],
    ["", "graphicx", true],
    ["", "longtable", false],
    ["", "wrapfig", false],
    ["", "rotating", false],
    ["normalem", "ulem", true],
    ["", "amsmath", true, ["pdflatex"]],
    ["", "amssymb", true, ["pdflatex"]],
    ["", "capt-of", false],
    ["", "hyperref", false],
  ],
  "Alist of default packages to be inserted in the header: (\"options\" \"package\" SNIPPET-FLAG COMPILERS), or a line of LaTeX.",
);
defvar("org-latex-packages-alist", [], "Alist of packages to be inserted in every LaTeX header, as org-latex-default-packages-alist.");

const COMPILERS = ["pdflatex", "xelatex", "lualatex"];

// --- Internal functions -------------------------------------------------------------

/** Whether the caption goes above an element, as org-latex--caption-above-p. */
function captionAboveP(element: Datum, info: Info): boolean {
  const above = info["latex-caption-above"];
  if (!Array.isArray(above) || above.length === 0) return nonNil(above);
  const type = typeOf(element) === "link" ? "image" : typeOf(element);
  return above.includes(type);
}

/** A datum's #+RESULTS: name. */
function resultsName(d: Datum): string | undefined {
  const r = property("results", d);
  return typeof r === "string" ? r : Array.isArray(r) ? r[0] : r?.value;
}

/** A label for a datum, as org-latex--label: its user label, or with `force` a unique one; with `full`, in \label{}. */
export function latexLabel(datum: Datum | Datum[] | string, info: Info, force = false, full = false): string | undefined {
  const d = asDatum(datum);
  const type = typeof d === "string" ? undefined : typeOf(d);
  const node = typeof d === "string" || type === "anonymous" ? undefined : d;
  const userLabel = !node
    ? undefined
    : type === "headline" || type === "inlinetask"
      ? property("CUSTOM_ID", node)
      : type === "target"
        ? property("value", node)
        : property("name", node) ?? resultsName(node);
  let label: string | undefined;
  if (userLabel || force) {
    if (userLabel && nonNil(info["latex-prefer-user-labels"])) label = userLabel;
    else {
      let prefix = "";
      if (type === "headline") prefix = "sec:";
      else if (type === "table") prefix = "tab:";
      else if (type === "latex-environment") prefix = MATH_ENVIRONMENTS_RE.test(String(property("value", node))) ? "eq:" : "";
      else if (type === "latex-matrices") prefix = "eq:";
      else if (type === "paragraph") prefix = nonNil(property("caption", node)) ? "fig:" : "";
      else if (type === "src-block") prefix = "lst:";
      label = prefix + getReference(d, info);
    }
  }
  if (!full) return label;
  if (label) return `\\label{${label}}${type === "target" ? "" : "\n"}`;
  return "";
}

const verbatimBackendP = (info: Info) => {
  const b = info["latex-src-block-backend"];
  return b === "verbatim" || !nonNil(b);
};

/** An element's caption and label, as org-latex--caption/label-string. */
export function captionLabelString(element: Node, info: Info): string {
  const lbl = latexLabel(element, info, false, true) ?? "";
  const main = getCaption(element);
  const attr = readAttribute("attr_latex", element) ?? {};
  const type = typeOf(element);
  const nonfloat = (":float" in attr && !nonNil(attr[":float"]) && main) || (type === "src-block" && !nonNil(attr[":float"]) && verbatimBackendP(info));
  const short = getCaption(element, true);
  const fromAttr = attr[":caption"];
  if (nw(fromAttr)) return fromAttr + "\n";
  if (!main && lbl === "") return "";
  if (!main) return lbl;
  const typeStar = type === "latex-environment" ? environmentType(element) : type;
  let env = "";
  if (nonfloat) {
    if (typeStar === "paragraph" || typeStar === "image" || typeStar === "special-block") env = "figure";
    else if (typeStar === "src-block") env = verbatimBackendP(info) ? "figure" : "listing";
    else env = String(typeStar);
  }
  return fmt(nonfloat ? "\\captionof{%s}%s{%s%s}\n" : "\\caption%s%s{%s%s}\n", env, short ? `[${data(short, info)}]` : "", trim(lbl), data(main, info));
}

/** The coding the export is written in as inputenc names it, as latexenc-coding-system-to-inputenc. */
function inputencOf(): string {
  const cs = String(varValue("org-export-coding-system") || varValue("buffer-file-coding-system") || "utf-8")
    .replace(/-(unix|dos|mac)$/, "")
    .replace(/^(prefer-|mule-)?utf-8.*/, "utf-8");
  if (cs === "utf-8" || cs === "undecided") return "utf8";
  const alist = (varValue("latex-inputenc-coding-alist") as [string, string][]) || [];
  return alist.find(([, c]) => c === cs)?.[0] ?? "utf8";
}

/** Set inputenc's AUTO option to the export's coding, as org-latex-guess-inputenc. */
export function guessInputenc(header: string): string {
  let cs = inputencOf();
  cs = assoc(varValue("org-latex-inputenc-alist"), cs)?.[1] ?? cs;
  return header.replace(/\\usepackage\[(AUTO)\]\{inputenc\}/g, (m) => m.replace("AUTO", cs));
}

/** Set Babel's language from the LANGUAGE keyword, as org-latex-guess-babel-language. */
export function guessBabelLanguage(header: string, info: Info): string {
  const code = info["language"];
  const lang = languageOf(code);
  const language = lang?.babel;
  const iniOnly = lang?.babelIniOnly;
  const iniAlt = lang?.babelIniAlt;
  const m = /\\usepackage\[(.*)\]\{babel\}/.exec(header);
  if (!iniOnly && typeof code === "string" && m) {
    const options = splitString(m[1], /,[ \t]*/);
    const chosen = language !== undefined && options.includes(language) ? options.filter((o) => o !== "AUTO") : options.includes("AUTO") ? options : [...options, language];
    const start = m.index + m[0].indexOf("[") + 1;
    // A language Org does not know is nil, which mapconcat writes as nothing.
    header = header.slice(0, start) + chosen.map((o) => (o === "AUTO" ? language ?? "" : o ?? "")).join(", ") + header.slice(start + m[1].length);
  }
  const p = /\\babelprovide\[.*\]\{(.+)\}/.exec(header);
  if (!p || p[1] !== "AUTO") return header;
  const name = iniAlt ?? language ?? iniOnly;
  return header.replace(/(\\babelprovide\[.*\])(\{)AUTO\}/g, (_m, a: string, b: string) => `${a}${b}${str(name)}}`);
}

/** Set Polyglossia's languages from the LANGUAGE keyword, as org-latex-guess-polyglossia-language. */
export function guessPolyglossiaLanguage(header: string, info: Info): string {
  const language = info["language"];
  const m = /\\usepackage(?:\[([^\]]+?)\])\{polyglossia\}\n/.exec(header);
  if (typeof language !== "string" || !m) return header;
  const options = nw(m[1]) ? m[1] : undefined;
  const languages = options ? [...new Set(splitString(options.replace(/AUTO/g, language), /,[ \t]*/))].reverse() : [];
  let mainSet = /\\setmainlanguage\{.*?\}/.test(header);
  const lang = languageOf(language);
  const replacement =
    "\\usepackage{polyglossia}\n" +
    languages
      .map((l) => {
        const name = l === language ? lang?.polyglossia : l;
        const variant = lang?.polyglossiaVariant;
        if (mainSet) return `\\setotherlanguage{${str(name)}}\n`;
        mainSet = true;
        return fmt("\\setmainlanguage%s{%s}\n", variant ? `[variant=${variant}]` : "", name);
      })
      .join("");
  return header.slice(0, m.index) + replacement + header.slice(m.index + m[0].length);
}

/** Packages kept for the export's compiler, as org-latex--remove-packages. */
function removePackages(pkgs: any, info: Info): any[] {
  const list: any[] = Array.isArray(pkgs) ? pkgs : [];
  const compiler = String(info["latex-compiler"] || "");
  if (!COMPILERS.includes(compiler.toLowerCase())) return list;
  return list.filter((p) => {
    if (!Array.isArray(p) || p.length !== 4) return true;
    const compilers = p[3];
    if (!nonNil(compilers)) return true;
    return Array.isArray(compilers) && compilers.some((c: any) => String(c).toLowerCase() === compiler.toLowerCase());
  });
}

/** \usepackage lines for packages, as org-latex-packages-to-string. */
export function packagesToString(pkgs: any[], snippetsP = false, newline = false): string {
  const s = pkgs
    .map((p) => {
      if (typeof p === "string") return p;
      if (snippetsP && p.length >= 3 && !nonNil(p[2])) return `% Package ${p[1]} omitted`;
      if (p[0] === "") return `\\usepackage{${p[1]}}`;
      return `\\usepackage[${p[0]}]{${p[1]}}`;
    })
    .join("\n");
  return newline ? s + "\n" : s;
}

/** Fill a header template's [DEFAULT-PACKAGES], [PACKAGES] and [EXTRA], as org-splice-latex-header. */
export function spliceLatexHeader(tpl: string, defPkg: any[], pkg: any[], snippetsP: boolean, extra?: string): string {
  let end = "";
  let m = /^[ \t]*\[(NO-)?DEFAULT-PACKAGES\][ \t]*\n?/m.exec(tpl);
  if (m) tpl = tpl.slice(0, m.index) + (m[1] || defPkg.length === 0 ? "" : packagesToString(defPkg, snippetsP, true)) + tpl.slice(m.index + m[0].length);
  else if (defPkg.length) end = packagesToString(defPkg, snippetsP);
  m = /\[(NO-)?PACKAGES\][ \t]*\n?/.exec(tpl);
  if (m) tpl = tpl.slice(0, m.index) + (m[1] || pkg.length === 0 ? "" : packagesToString(pkg, snippetsP, true)) + tpl.slice(m.index + m[0].length);
  else if (pkg.length) end = end + "\n" + packagesToString(pkg, snippetsP);
  m = /\[(NO-)?EXTRA\][ \t]*\n?/.exec(tpl);
  if (m) tpl = tpl.slice(0, m.index) + (m[1] || extra === undefined ? "" : extra + "\n") + tpl.slice(m.index + m[0].length);
  else if (extra !== undefined && /\S/.test(extra)) end = end + "\n" + extra;
  return /\S/.test(end) ? tpl + "\n" + end : tpl;
}

/** A character a string does not hold, for \verb, as org-latex--find-verb-separator. */
function findVerbSeparator(s: string): string | undefined {
  for (const c of "~,./?;':\"|!@#%^&-_=+abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ<>()[]{}") if (!s.includes(c)) return c;
  return undefined;
}

/** Options as key=value, separated by commas or SEPARATOR, as org-latex--make-option-string. */
export function makeOptionString(options: any, separator = ","): string {
  const list: any[] = Array.isArray(options) ? options : [];
  return list
    .map((pair) => {
      const keyword = String(pair[0]);
      const value = pair.length > 1 && pair[1] !== undefined && pair[1] !== null && pair[1] !== false ? String(pair[1]) : undefined;
      return keyword + (value !== undefined ? "=" + (/[[\]]/.test(value) ? `{${value}}` : value) : "");
    })
    .join(separator);
}

/** OUTPUT with the element's label before it, as org-latex--wrap-label. */
export function wrapLabel(element: Datum, output: string | undefined, info: Info): string | undefined {
  const label = latexLabel(element, info);
  if (!(nw(output) && label)) return output;
  return `\\phantomsection\n\\label{${label}}\n` + output;
}

/** Text with LaTeX's special characters protected, as org-latex--protect-text. */
export const protectText = (text: string) => text.replace(/[\\{}$%&_#~^]/g, "\\$&");

/** Text in \texttt, its special characters protected, as org-latex--protect-texttt. */
export function protectTexttt(text: string): string {
  return `\\texttt{${text.replace(/--|<<|>>|[\\{}$%&_#~^]/g, (m) =>
    m === "--" ? "-{}-{}" : m === "<<" ? "<{}<{}" : m === ">>" ? ">{}>{}" : m === "\\" ? "\\textbackslash{}" : m === "~" ? "\\textasciitilde{}" : m === "^" ? "\\textasciicircum{}" : protectText(m),
  )}}`;
}

/** Text in a markup's form, as org-latex--text-markup. */
export function textMarkup(text: string, markup: string, info: Info): string {
  const f = assoc(info["latex-text-markup-alist"], markup)?.[1];
  if (f === undefined || f === false || f === null) return text;
  if (f === "verb") {
    const sep = findVerbSeparator(text) ?? "";
    return "\\verb" + sep + text.replace(/\n/g, " ") + sep;
  }
  if (f === "protectedtexttt") return protectTexttt(text);
  return fmt(String(f), text);
}

/** The definitions of the footnotes referred to in an element, as \footnotetext, as org-latex--delayed-footnotes-definitions. */
export function delayedFootnotesDefinitions(element: Datum | Datum[], info: Info): string {
  const all: Node[] = [];
  const search = (d: Datum | Datum[] | string): void => {
    if (typeof d === "string") return;
    map(
      d,
      "footnote-reference",
      (r) => {
        const ref = r as Node;
        if (footnoteFirstReferenceP(ref, info)) {
          all.push(ref);
          if (ref.p.type === "standard") search(getFootnoteDefinition(ref, info));
        }
        return undefined;
      },
      mapOpts(info),
    );
  };
  search(element);
  return all
    .map((ref) => {
      const def = getFootnoteDefinition(ref, info);
      return fmt("\\footnotetext[%d]{%s%s}", getFootnoteNumber(ref, info), trim(latexLabel(def, info, true, true) ?? ""), trim(data(def as any, info)));
    })
    .join("");
}

export const translateLatex = (s: string, info: Info) => translate(s, "latex", info);

/** The values the title and hyperref templates take, as org-latex--format-spec. */
export function latexFormatSpec(info: Info): { [k: string]: string } {
  const code = info["language"];
  const language = String(languageOf(code)?.langName ?? code);
  return {
    a: data(info["author"], info),
    t: data(info["title"], info),
    s: data(info["subtitle"], info),
    k: data(wrapLatexMathBlock(info["keywords"], info), info),
    d: data(wrapLatexMathBlock(info["description"], info), info),
    c: str(info["creator"]),
    l: language,
    L: capitalize(language),
    D: data(getDate(info), info),
  };
}

/** The line naming the compiler the document is for, as org-latex--insert-compiler. */
export function insertCompiler(info: Info): string {
  const compiler = info["latex-compiler"];
  const f = varValue("org-latex-compiler-file-string");
  return nw(f) && COMPILERS.includes(String(compiler || "")) ? fmt(f, compiler) : "";
}

// --- Filters --------------------------------------------------------------------------

function mathBlockValidP(d: Datum): boolean {
  const t = typeOf(d);
  if (t === "entity") return nonNil(property("latex-math-p", d));
  if (t === "latex-fragment") {
    const v = String(property("value", d));
    return v.startsWith("\\(") || /^\$[^$]/.test(v);
  }
  return false;
}

/**
 * Merge contiguous math objects into latex-math-block pseudo-objects, as
 * org-latex--wrap-latex-math-block: in a tree, or a secondary string.
 */
export function wrapLatexMathBlock(d: any, info: Info): any {
  if (d === undefined || d === null || d === false) return d;
  const ignore: Set<Datum> | undefined = mapOpts(info).ignore as Set<Datum> | undefined;
  const walkList = (list: Datum[], parent: Node | undefined) => {
    for (let i = 0; i < list.length; i++) {
      const object = list[i];
      if (typeof object === "string") continue;
      if (ignore?.has(object)) continue;
      if (mathBlockValidP(object) && object.parent?.type !== "latex-math-block") {
        const block: Node = { type: "latex-math-block", p: {}, contents: [], parent };
        list[i] = block;
        block.contents.push(object);
        object.parent = block;
        let last = object;
        if ((property("post-blank", object) ?? 0) === 0) {
          let j = i + 1;
          while (j < list.length) {
            const next = list[j];
            if (typeof next !== "string" && ignore?.has(next)) {
              j++;
              continue;
            }
            if (!mathBlockValidP(next)) break;
            list.splice(j, 1);
            block.contents.push(next);
            (next as Node).parent = block;
            last.p["post-blank"] = 1;
            last = next as Node;
            if ((property("post-blank", next) ?? 0) > 0) break;
          }
        }
        block.p["post-blank"] = property("post-blank", last);
        continue;
      }
      if (object.type === "latex-math-block") continue;
      walkNode(object);
    }
  };
  const walkNode = (n: Node) => {
    for (const name of ["caption"]) {
      const cap = n.p[name];
      if (Array.isArray(cap)) for (const c of cap) for (const k of ["value", "secondary"]) if (Array.isArray(c?.[k])) walkList(c[k], n);
    }
    for (const name of ["title", "tag", "prefix", "suffix"]) if (Array.isArray(n.p[name])) walkList(n.p[name], n);
    walkList(n.contents, n);
  };
  // A secondary string of its own, as the title, holds objects: a block in it is one, as Org takes it.
  if (Array.isArray(d)) walkList(d, { type: "anonymous", p: {}, contents: d });
  else walkNode(d);
  return d;
}

/**
 * A table's mode as org-latex--wrap-latex-matrices compares it with
 * "math": the attribute's only, as Org compares the default, a symbol,
 * with strings, which never matches.
 */
function matrixMode(table: Node, _info: Info): string | undefined {
  return readAttribute("attr_latex", table, ":mode");
}

/** Merge contiguous tables of math mode into latex-matrices pseudo-elements, as org-latex--wrap-latex-matrices. */
function wrapLatexMatrices(tree: any, info: Info): any {
  map(
    tree,
    "table",
    (t) => {
      const table = t as Node;
      if (table.p.type !== "org") return undefined;
      const mode = matrixMode(table, info);
      if (!(mode === "inline-math" || mode === "math") || table.parent?.type === "latex-matrices") return undefined;
      const caption = mode !== "inline-math" ? table.p.caption : undefined;
      const name = mode !== "inline-math" ? table.p.name : undefined;
      const matrices = create("latex-matrices", { name, markup: mode === "inline-math" ? "inline" : nonNil(caption) || name ? "equation" : "math" });
      let previous: Node = table;
      insertBefore(matrices, table);
      for (;;) {
        if ((previous.p["post-blank"] ?? 0) !== 0) break;
        const next = getNextElement(previous, info) as Node | undefined;
        if (!next || next.type !== "table" || next.p.type !== "org") break;
        if ((readAttribute("attr_latex", next, ":mode") ?? info["latex-default-table-mode"]) !== mode) break;
        table.p.name = undefined;
        table.p.caption = undefined;
        extract(previous);
        adoptElements(matrices, previous);
        previous = next;
      }
      matrices.p["post-blank"] = previous.p["post-blank"];
      previous.p["post-blank"] = 0;
      table.p.name = undefined;
      table.p.caption = undefined;
      extract(previous);
      adoptElements(matrices, previous);
      return undefined;
    },
    mapOpts(info),
  );
  return tree;
}

function mathBlockOptionsFilter(info: Info): Info {
  for (const prop of ["author", "date", "title"]) info[prop] = wrapLatexMathBlock(info[prop], info);
  return info;
}

/** Line breaks that would be an error removed, as org-latex-clean-invalid-line-breaks. */
function cleanInvalidLineBreaks(d: string): string {
  return d.replace(/(\\end\{[A-Za-z0-9*]+\}|^)[ \t]*\\\\[ \t]*$/gm, "$1");
}

// --- Template ----------------------------------------------------------------------------

/** The preamble: the class, its packages and the header keywords, as org-latex-make-preamble. */
export function makePreamble(info: Info, template?: string, snippetP = false): string {
  const cls = info["latex-class"];
  let classTemplate = template;
  if (classTemplate === undefined) {
    const options = info["latex-class-options"];
    const header = assoc(info["latex-classes"], cls)?.[1];
    if (typeof header === "string")
      classTemplate = !nonNil(options) ? header : header.replace(/^([ \t]*\\documentclass)((?:\[[^\]]*\])?)/gm, (_m, a: string) => a + String(options));
  }
  if (classTemplate === undefined) e8.userError(`Unknown LaTeX class \`${str(cls)}'`);
  const extra = [info["latex-header"], !snippetP ? info["latex-header-extra"] : undefined].map((h) => (typeof h === "string" ? normalizeString(h) : "")).join("");
  const spliced = spliceLatexHeader(
    classTemplate!,
    removePackages(varValue("org-latex-default-packages-alist"), info),
    removePackages(varValue("org-latex-packages-alist"), info),
    snippetP,
    extra,
  );
  return guessPolyglossiaLanguage(guessBabelLanguage(guessInputenc(normalizeString(spliced)), info), info);
}

/** The source blocks' engrave-faces preamble, as org-latex-generate-engraved-preamble: E8 has no engrave-faces, so its warning. */
export function generateEngravedPreamble(info: Info): string {
  let preamble = String(info["latex-engraved-preamble"] ?? "");
  const fv = /^[ \t]*\[FVEXTRA-SETUP\][ \t]*\n?/m.exec(preamble);
  if (fv) preamble = preamble.slice(0, fv.index) + "\\fvset{%\n  " + makeOptionString(info["latex-engraved-options"], ",\n  ") + "}\n" + preamble.slice(fv.index + fv[0].length);
  const ls = /^[ \t]*\[LISTINGS-SETUP\][ \t]*\n?/m.exec(preamble);
  if (ls)
    preamble =
      preamble.slice(0, ls.index) +
      fmt(
        "%% Support listings with captions\n\\usepackage{float}\n\\floatstyle{%s}\n\\newfloat{listing}{htbp}{lst}\n\\newcommand{\\listingsname}{Listing}\n\\floatname{listing}{\\listingsname}\n\\newcommand{\\listoflistingsname}{List of Listings}\n\\providecommand{\\listoflistings}{\\listof{listing}{\\listoflistingsname}}\n",
        captionAboveP(create("src-block"), info) ? "plaintop" : "plain",
      ) +
      preamble.slice(ls.index + ls[0].length);
  displayWarning(S("emacs"), "Cannot engrave source blocks.  Consider installing `engrave-faces'.");
  return "\n% Setup for code blocks [1/2]\n\n" + preamble + "\n\n% Setup for code blocks [2/2]: syntax highlighting colors\n\n" + "% WARNING syntax highlighting unavailable as engrave-faces-latex was missing.\n" + "\n";
}

const hasSrcBlocks = (info: Info) => nonNil(mapFirst(info["parse-tree"], ["src-block", "inline-src-block"], (x) => x, mapOpts(info)));

/** The title command, as the template writes it after \begin{document}. */
export function titleCommand(command: unknown, title: string, info: Info): string {
  let out: string | undefined;
  if (!nonNil(info["with-title"])) out = undefined;
  else if (title === "") out = undefined;
  else if (typeof command !== "string") out = undefined;
  else if (/(?:[^%]|^)%s/.test(command)) out = fmt(command, title);
  else out = command;
  return out === undefined ? "" : normalizeString(out);
}

/** The author line, as the template writes it. */
export function authorLine(info: Info): string {
  const author = nonNil(info["with-author"]) && nonNil(info["author"]) ? data(info["author"], info) : undefined;
  const email = nonNil(info["with-email"]) ? data(info["email"], info) : undefined;
  if (author !== undefined && email !== undefined && email !== "") return `\\author{${author}\\thanks{${email}}}\n`;
  if (author !== undefined || email !== undefined) return `\\author{${author ?? email}}\n`;
  return "";
}

function template(contents: string, info: Info): string {
  const title = data(info["title"], info);
  const spec = latexFormatSpec(info);
  let out = "";
  if (nonNil(info["time-stamp-file"])) out += e8.formatTimeString("%% Created %Y-%m-%d %a %H:%M\n");
  out += insertCompiler(info);
  out += makePreamble(info);
  const secNum = info["section-numbers"];
  if (typeof secNum === "number" && Number.isInteger(secNum)) out += `\\setcounter{secnumdepth}{${secNum}}\n`;
  out += authorLine(info);
  const date = nonNil(info["with-date"]) ? getDate(info) : undefined;
  out += `\\date{${data(date, info)}}\n`;
  const subtitle = info["subtitle"];
  const formattedSubtitle = nonNil(subtitle) ? fmt(String(info["latex-subtitle-format"]), data(subtitle, info)) : undefined;
  const separate = nonNil(info["latex-subtitle-separate"]);
  out += `\\title{${title}${separate ? "" : formattedSubtitle ?? ""}}\n`;
  if (separate && nonNil(subtitle)) out += formattedSubtitle + "\n";
  const hyperref = info["latex-hyperref-template"];
  if (typeof hyperref === "string") out += formatSpec(hyperref, spec);
  if (info["latex-src-block-backend"] === "engraved" && hasSrcBlocks(info)) out += generateEngravedPreamble(info);
  out += "\\begin{document}\n\n";
  const titleCmd = info["latex-title-command"];
  out += titleCommand(typeof titleCmd === "string" ? formatSpec(titleCmd, spec) : undefined, title, info);
  const depth = info["with-toc"];
  if (nonNil(depth)) out += (typeof depth === "number" ? `\\setcounter{tocdepth}{${depth}}\n` : "") + String(info["latex-toc-command"] ?? "");
  out += contents;
  if (nonNil(info["with-creator"])) out += str(info["creator"]) + "\n";
  return out + "\\end{document}";
}

// --- Transcoders ----------------------------------------------------------------------

function clock(c: Node, _x: unknown, info: Info): string {
  const time = c.p.duration;
  return (
    "\\noindent" +
    fmt("\\textbf{%s} ", varValue("org-clock-string") || "CLOCK:") +
    fmt(info["latex-inactive-timestamp-format"], timestampTranslate(c.p.value) + (time ? ` (${time})` : "")) +
    "\\\\"
  );
}

function drawer(d: Node, contents: string | undefined, info: Info): string | undefined {
  const output = callFunction(info["latex-format-drawer-function"], { "org-latex-format-drawer-default-function": (_n: string, c: string) => c }, d.p["drawer-name"], contents);
  return wrapLabel(d, output, info);
}

function exampleBlock(b: Node, _c: unknown, info: Info): string | undefined {
  if (!nw(b.p.value)) return undefined;
  const environment = readAttribute("attr_latex", b, ":environment") ?? "verbatim";
  return wrapLabel(b, `\\begin{${environment}}\n${formatCodeDefault(b, info)}\\end{${environment}}`, info);
}

function footnoteReference(ref: Node, _c: unknown, info: Info): string {
  const label = ref.p.label;
  const prev = getPreviousElement(ref, info);
  let out = typeOf(prev) === "footnote-reference" ? str(info["latex-footnote-separator"]) : "";
  if (!footnoteFirstReferenceP(ref, info)) return out + fmt(info["latex-footnote-defined-format"], latexLabel(getFootnoteDefinition(ref, info), info, true));
  const pe = parentElement(ref);
  if (ancestor(ref, ["footnote-reference", "footnote-definition", "table-cell", "verse-block"]) || pe?.type === "item") return out + "\\footnotemark";
  const def = getFootnoteDefinition(ref, info);
  let labelPart = "";
  if (label) {
    const other = mapFirst(
      info["parse-tree"],
      "footnote-reference",
      (f) => (f !== ref && property("label", f) === label ? trim(latexLabel(def, info, true, true) ?? "") || undefined : undefined),
      mapOpts(info),
    );
    if (other) labelPart = other;
  }
  out += fmt(info["latex-default-footnote-command"], trim(data(def as any, info)), labelPart);
  return out + delayedFootnotesDefinitions(def as any, info);
}

/** The heading format, as org-latex-format-headline-default-function. */
export function formatHeadlineDefault(todo: string | undefined, _todoType: unknown, priority: any, text: string, tags: string[] | undefined, _info?: Info): string {
  return (
    (todo ? `{\\bfseries\\sffamily ${todo}} ` : "") +
    (priority !== undefined && priority !== null && priority !== false ? fmt("\\framebox{\\#%c} ", typeof priority === "number" ? priority : String(priority).codePointAt(0)) : "") +
    text +
    (tags && tags.length ? `\\hfill{}\\textsc{${tags.map(protectText).join(":")}}` : "")
  );
}
e8.defun("org-latex-format-headline-default-function", (...args: any[]) => (formatHeadlineDefault as any)(...args));
e8.defun("org-latex-format-drawer-default-function", (_name: string, contents: string) => contents);

const HEADLINE_FUNCTIONS = { "org-latex-format-headline-default-function": formatHeadlineDefault };

/** A backend like LaTeX in which \underline is kept and code is \texttt, for section titles. */
const SECTION_BACKEND: Backend = createBackend({
  parent: "latex",
  transcoders: {
    underline: (_o: Node, c: string) => `\\underline{${c}}`,
    code: (o: Node) => protectTexttt(o.p.value),
    verbatim: (o: Node) => protectTexttt(o.p.value),
  },
});
const SECTION_NO_FOOTNOTE_BACKEND: Backend = createBackend({ parent: SECTION_BACKEND, transcoders: { "footnote-reference": () => undefined } });

/** The format of a heading's section, from its class, as org-latex-headline works it out. */
function sectionFormat(level: number, numberedp: boolean, info: Info): string | undefined {
  const classSectioning = assoc(info["latex-classes"], info["latex-class"]);
  const third = classSectioning?.[2];
  const sec = functionP(third) ? callFunction(third, {}, level, numberedp) : classSectioning?.[level + 1];
  if (!nonNil(sec)) return undefined;
  if (typeof sec === "string") return sec + "\n%s";
  if (!Array.isArray(sec)) return undefined;
  if (sec.length === 2 && String(sec[1]).includes("%s")) return (numberedp ? sec[0] : sec[1]) + "\n%s";
  if (sec.length === 2) return numberedp ? sec[0] + "\n%s" + sec[1] : undefined;
  if (sec.length === 4) return numberedp ? sec[0] + "\n%s" + sec[1] : sec[2] + "\n%s" + sec[3];
  return undefined;
}

export function headline(h: Node, contents: string | undefined, info: Info): string | undefined {
  if (nonNil(h.p["footnote-section-p"])) return undefined;
  const level = getRelativeLevel(h, info);
  const numberedp = numberedHeadlineP(h, info);
  const sectionFmt = sectionFormat(level, numberedp, info);
  const text = dataWithBackend(h.p.title, SECTION_BACKEND, info);
  const textNoFootnote = dataWithBackend(h.p.title, SECTION_NO_FOOTNOTE_BACKEND, info);
  const todo = nonNil(info["with-todo-keywords"]) && h.p["todo-keyword"] ? data(h.p["todo-keyword"], info) : undefined;
  const todoType = todo ? h.p["todo-type"] : undefined;
  const tagList = nonNil(info["with-tags"]) ? getTags(h, info) : [];
  const tags = tagList.length ? tagList : undefined;
  const priority = nonNil(info["with-priority"]) ? h.p.priority : undefined;
  const formatFn = info["latex-format-headline-function"];
  const fullText: string = callFunction(formatFn, HEADLINE_FUNCTIONS, todo, todoType, priority, text, tags, info);
  const fullTextNoFootnote: string = callFunction(formatFn, HEADLINE_FUNCTIONS, todo, todoType, priority, textNoFootnote, tags, info);
  const headlineLabel = latexLabel(h, info, true, true)!;
  const preBlanks = "\n".repeat(h.p["pre-blank"] ?? 0);
  if (!sectionFmt || lowLevelP(h, info) !== undefined) {
    const env = numberedp ? "enumerate" : "itemize";
    const body =
      (firstSiblingP(h, info) ? `\\begin{${env}}\n` : "") +
      "\\item" +
      (fullText && /^[ \t]*\[/.test(fullText) ? "\\relax" : "") +
      " " +
      fullText +
      "\n" +
      headlineLabel +
      preBlanks +
      (contents ?? "");
    if (!lastSiblingP(h, info)) return body;
    return body.replace(/[ \t\n]*$/, `\n\\end{${env}}`);
  }
  let optTitle: string | undefined = callFunction(
    formatFn,
    HEADLINE_FUNCTIONS,
    todo,
    todoType,
    priority,
    dataWithBackend(getAltTitle(h, info), SECTION_BACKEND, info),
    info["with-tags"] === true ? tags : undefined,
    info,
  );
  const first = h.contents[0];
  const section = typeOf(first) === "section" ? (first as Node) : undefined;
  const stop = section
    ? mapFirst(
        section,
        "keyword",
        (k) => {
          if (property("key", k) !== "TOC") return undefined;
          const v = String(property("value", k));
          return /\bheadlines\b/i.test(v) && /\blocal\b/i.test(v) ? `\\stopcontents[level-${level}]` : undefined;
        },
        mapOpts(info),
      )
    : undefined;
  const body = (contents ?? "") + (stop ?? "");
  const m = /^\\(.+?)\{/.exec(sectionFmt);
  let useOpt = false;
  if (optTitle !== undefined && optTitle !== null && optTitle !== fullText) useOpt = true;
  else if (fullTextNoFootnote !== fullText) {
    optTitle = fullTextNoFootnote;
    useOpt = true;
  }
  if (useOpt && m) {
    const f = "\\" + m[1] + "[%s]" + sectionFmt.slice(1 + m[1].length);
    return fmt(f, optTitle!.replace(/\]/g, ")").replace(/\[/g, "("), fullText, headlineLabel + preBlanks + body);
  }
  return fmt(sectionFmt, fullText, headlineLabel + preBlanks + body);
}

function horizontalRule(hr: Node, _c: unknown, info: Info): string | undefined {
  const attr = readAttribute("attr_latex", hr) ?? {};
  const prev = getPreviousElement(hr, info);
  const prevBlank = property("post-blank", prev);
  return (
    (prev && !prevBlank ? "\n" : "") + (wrapLabel(hr, fmt("\\noindent\\rule{%s}{%s}", attr[":width"] ?? "\\textwidth", attr[":thickness"] ?? "0.5pt"), info) ?? "")
  );
}

function inlineSrcBlock(b: Node, _c: unknown, info: Info): string {
  const code: string = b.p.value;
  const lang: string | undefined = b.p.language;
  const backend = info["latex-src-block-backend"];
  if (backend === "verbatim" || !lang) return textMarkup(code, "code", info);
  if (backend === "minted") {
    const mintLang = assoc(info["latex-minted-langs"], lang)?.[1] ?? lang.toLowerCase();
    const options = makeOptionString(info["latex-minted-options"]);
    return fmt("\\mintinline%s{%s}{%s}", options === "" ? "" : `[${options}]`, mintLang, code);
  }
  if (backend === "engraved") return engraveCode(code, lang);
  if (backend !== "listings") warnBackend(backend);
  if (backend === "listings" || nonNil(backend)) {
    const lstLang = assoc(info["latex-listings-langs"], lang)?.[1] ?? lang;
    const sep = findVerbSeparator(code) ?? "";
    const options = makeOptionString([...(Array.isArray(info["latex-listings-options"]) ? info["latex-listings-options"] : []), ["language", lstLang]]);
    return `\\lstinline[${options}]` + sep + code + sep;
  }
  return textMarkup(code, "code", info);
}

function warnBackend(old: unknown): void {
  displayWarning(S("emacs"), `Please update \`org-latex-src-block-backend' to ${nonNil(old) ? "listings" : "verbatim"}`);
}

function engraveCode(_code: string, _lang?: string): never {
  return e8.userError("Cannot engrave code as `engrave-faces-latex' is unavailable");
}

/** An inline task, as org-latex-format-inlinetask-default-function. */
function formatInlinetaskDefault(todo: string | undefined, _type: unknown, priority: any, title: string, tags: string[] | undefined, contents: string | undefined, _info: Info): string {
  const fullTitle =
    (todo ? `\\textbf{\\textsf{\\textsc{${todo}}}} ` : "") +
    (priority !== undefined && priority !== null && priority !== false ? fmt("\\framebox{\\#%c} ", typeof priority === "number" ? priority : String(priority).codePointAt(0)) : "") +
    title +
    (tags && tags.length ? `\\hfill{}\\textsc{:${tags.map(protectText).join(":")}:}` : "");
  return (
    "\\begin{center}\n\\fbox{\n\\begin{minipage}[c]{.6\\linewidth}\n" +
    fullTitle +
    "\n\n" +
    (nw(contents) ? "\\rule[.8em]{\\linewidth}{2pt}\n\n" + contents : "") +
    "\\end{minipage}\n}\n\\end{center}"
  );
}
e8.defun("org-latex-format-inlinetask-default-function", (...args: any[]) => (formatInlinetaskDefault as any)(...args));

function inlinetask(t: Node, contents: string | undefined, info: Info): string {
  const title = data(t.p.title, info);
  const todo = nonNil(info["with-todo-keywords"]) && t.p["todo-keyword"] ? data(t.p["todo-keyword"], info) : undefined;
  const tagList = nonNil(info["with-tags"]) ? getTags(t, info) : [];
  const priority = nonNil(info["with-priority"]) ? t.p.priority : undefined;
  const c = (latexLabel(t, info) ?? "") + (contents ?? "");
  return callFunction(
    info["latex-format-inlinetask-function"],
    { "org-latex-format-inlinetask-default-function": formatInlinetaskDefault },
    todo,
    t.p["todo-type"],
    priority,
    title,
    tagList.length ? tagList : undefined,
    c,
    info,
  );
}

export function item(i: Node, contents: string | undefined, info: Info): string {
  const orderedp = i.parent?.p.type === "ordered";
  let level = 0;
  for (let parent = i.parent; parent && (parent.type === "plain-list" || parent.type === "item"); parent = parent.parent) {
    if (parent.type === "plain-list" && parent.p.type === "ordered") level++;
  }
  const count = i.p.counter;
  const counter = typeof count === "number" && level < 5 ? fmt("\\setcounter{enum%s}{%s}\n", ["i", "ii", "iii", "iv"][Math.max(level - 1, 0)], count - 1) : "";
  const checkbox = { on: "$\\boxtimes$", off: "$\\square$", trans: "$\\boxminus$" }[String(i.p.checkbox) as "on"];
  const tag = i.p.tag ? data(i.p.tag, info) : undefined;
  const tagFootnotes = tag !== undefined ? delayedFootnotesDefinitions(i.p.tag, info) : "";
  let middle: string;
  if (checkbox && tag !== undefined) middle = fmt(orderedp ? "{%s %s} %s" : "[{%s %s}] %s", checkbox, tag, tagFootnotes);
  else if (checkbox || tag !== undefined) middle = fmt(orderedp ? "{%s} %s" : "[{%s}] %s", checkbox ?? tag, tagFootnotes);
  else if (
    contents &&
    /^[ \t]*\[/.test(contents) &&
    !(() => {
      const e = i.contents[0];
      if (typeOf(e) !== "paragraph") return false;
      const o = (e as Node).contents[0];
      return typeOf(o) === "export-snippet" && snippetBackend(o) === "latex";
    })()
  )
    middle = "\\relax ";
  else middle = " ";
  return counter + "\\item" + middle + (contents ? trim(contents) : "");
}

export function keyword(k: Node, _c: unknown, info: Info): string | undefined {
  const key = k.p.key;
  const value: string = k.p.value ?? "";
  if (key === "LATEX") return value;
  if (key === "INDEX") return `\\index{${value}}`;
  if (key === "TOC") {
    if (/\bheadlines\b/i.test(value)) {
      const localp = /\blocal\b/i.test(value);
      const parent = ancestor(k, ["headline"]) as Node | undefined;
      const level = !(localp && parent) ? 0 : getRelativeLevel(parent!, info);
      const d = /\b[0-9]+\b/.exec(value);
      const depth = d ? `\\setcounter{tocdepth}{${parseInt(d[0], 10) + level}}` : undefined;
      if (localp && parent) return `\\startcontents[level-${level}]\n\\printcontents[level-${level}]{}{0}{${depth ?? ""}}`;
      return (depth ?? "") + (depth ? "\n" : "") + "\\tableofcontents";
    }
    if (/\btables\b/i.test(value)) return "\\listoftables";
    if (/\blistings\b/i.test(value)) {
      const backend = info["latex-src-block-backend"];
      if (!nonNil(backend)) return "\\listoffigures";
      if (backend === "minted" || backend === "engraved") return "\\listoflistings";
      return "\\lstlistoflistings";
    }
  }
  return undefined;
}

/** What kind of thing a LaTeX environment is, as org-latex--environment-type. */
function environmentType(env: Node): string {
  const value = removeIndentation(String(env.p.value));
  const name = /\\begin\{([A-Za-z0-9*]+)\}/.exec(value)?.[1] ?? "";
  if (MATH_ENVIRONMENTS_RE.test(value)) return "math";
  if (/table|longtable|tabular|tabu|longtabu/.test(name)) return "table";
  if (name.includes("figure")) return "image";
  if (/lstlisting|listing|verbatim|minted/.test(name)) return "src-block";
  return "special-block";
}

/** Insert text at the start of a string's second line, or of its last, as with-temp-buffer and forward-line do. */
function insertAtLine(value: string, text: string, second: boolean): string {
  let at: number;
  if (second) {
    const nl = value.indexOf("\n");
    at = nl < 0 ? value.length : nl + 1;
  } else {
    // From the end, back to the start of the line before.
    const end = value.length;
    const lineStart = value.lastIndexOf("\n", end - 1) + 1;
    at = lineStart === end ? value.lastIndexOf("\n", end - 2) + 1 : value.lastIndexOf("\n", Math.max(lineStart - 2, -1)) + 1;
    if (lineStart === 0) at = 0;
  }
  return value.slice(0, at) + text + value.slice(at);
}

function latexEnvironment(env: Node, _c: unknown, info: Info): string | undefined {
  if (!nonNil(info["with-latex"])) return undefined;
  const value = removeIndentation(String(env.p.value));
  const type = environmentType(env);
  const caption = type === "math" ? latexLabel(env, info, false, true)! : captionLabelString(env, info);
  const above = type === "math" || captionAboveP(env, info);
  if (!(env.p.name || nonNil(env.p.caption))) return value;
  return insertAtLine(value, caption, above);
}

function latexFragment(f: Node): string {
  const value: string = f.p.value;
  if (/^\$[^$]/.test(value)) return value.slice(1, -1);
  if (value.startsWith("\\(")) return value.slice(2, -2);
  return value;
}

// Links.

function imageLinkFilter(tree: any, _backend: string | undefined, info: Info): any {
  return insertImageLinks(tree, info, varValue("org-latex-inline-image-rules"));
}

type FloatKind = { kind: "wrap" | "sideways" | "multicolumn" | "figure" | "nonfloat" | "env" | "none"; env?: string };

/** LaTeX for an inline image, as org-latex--inline-image. */
export function inlineImage(link: Node, info: Info): string {
  const parent = parentElement(link)!;
  const rawPath: string = link.p.path;
  const path = !e8.fileNameAbsoluteP(rawPath) ? rawPath : e8.expandFileName(rawPath);
  const nondir = e8.fileNameNondirectory(path);
  const dot = nondir.lastIndexOf(".");
  const filetype = dot > 0 ? nondir.slice(dot + 1) : undefined;
  const caption = captionLabelString(parent, info);
  const above = captionAboveP(link, info);
  const attr = readAttribute("attr_latex", parent) ?? {};
  const floatAttr = attr[":float"];
  const notAlone = mapFirst(
    parent.contents,
    true,
    (node) => {
      if (typeof node === "string" && !nw(node)) return undefined;
      if (node === link) throw SKIP;
      return "not-a-float";
    },
    mapOpts(info),
  );
  let float: FloatKind;
  if (notAlone) float = { kind: "none" };
  else if (floatAttr === "wrap") float = { kind: "wrap" };
  else if (floatAttr === "sideways") float = { kind: "sideways" };
  else if (floatAttr === "multicolumn") float = { kind: "multicolumn" };
  else if (floatAttr === "t") float = { kind: "figure" };
  else if (":float" in attr && !nonNil(floatAttr)) float = { kind: "nonfloat" };
  else if (nonNil(floatAttr)) float = { kind: "env", env: String(floatAttr) };
  else if (nonNil(parent.p.caption) || nw(attr[":caption"])) float = { kind: "figure" };
  else float = { kind: "nonfloat" };
  const place = attr[":placement"];
  const placement = nonNil(place) ? String(place) : float.kind === "wrap" ? "{l}{0.5\\textwidth}" : float.kind === "figure" ? `[${info["latex-default-figure-position"]}]` : "";
  const center = link.parent?.type === "link" ? false : ":center" in attr ? nonNil(attr[":center"]) : nonNil(info["latex-images-centered"]);
  const commentInclude = nonNil(attr[":comment-include"]) ? "%" : "";
  const scale: string = float.kind === "wrap" ? "" : attr[":scale"] ?? info["latex-image-default-scale"];
  const width: string = nw(scale) ? "" : attr[":width"] ?? (nonNil(attr[":height"]) ? "" : float.kind === "wrap" ? "0.48\\textwidth" : info["latex-image-default-width"]);
  const height: string = nw(scale) ? "" : attr[":height"] ?? (nonNil(attr[":width"]) || float.kind === "figure" || float.kind === "wrap" ? "" : info["latex-image-default-height"]);
  let options: string = String(attr[":options"] ?? info["latex-image-default-option"] ?? "");
  const bracketed = /^\[(.*)\]$/s.exec(options);
  if (bracketed) options = bracketed[1];
  let imageCode: string;
  if (filetype === "tikz" || filetype === "pgf") {
    imageCode = `\\input{${path}}`;
    if (nw(options)) imageCode = `\\begin{tikzpicture}[${options}]\n${imageCode}\n\\end{tikzpicture}`;
    if (nw(scale)) imageCode = `\\scalebox{${scale}}{${imageCode}}`;
    else if (nw(width) || nw(height)) imageCode = `\\resizebox{${nw(width) ? width : "!"}}{${nw(height) ? height : "!"}}{${imageCode}}`;
  } else {
    if (nw(scale)) options += ",scale=" + scale;
    else {
      if (nw(width)) options += ",width=" + width;
      if (nw(height)) options += ",height=" + height;
    }
    const search: string | undefined = link.p["search-option"];
    if (search && filetype === "pdf" && /^[0-9]+$/.test(search) && !options.includes("page=")) options += ",page=" + search;
    imageCode = fmt(
      "\\includegraphics%s{%s}",
      !nw(options) ? "" : options.startsWith(",") ? `[${options.slice(1)}]` : `[${options}]`,
      /[^\x00-\x7f]/.test(path) && filetype === "svg" ? "\\detokenize{" + path + "}" : path,
    );
    if (filetype === "svg") imageCode = imageCode.replace(/^\\includegraphics/gm, "\\includesvg").replace(/\.svg\}/g, "}");
  }
  const capAbove = above ? caption : "";
  const capBelow = above ? "" : caption;
  const centering = center ? "\\centering" : "";
  switch (float.kind) {
    case "env":
    case "figure": {
      const env = float.kind === "env" ? float.env! : "figure";
      return `\\begin{${env}}${placement}\n${capAbove}${centering}\n${commentInclude}${imageCode}\n${capBelow}\\end{${env}}`;
    }
    case "wrap":
      return `\\begin{wrapfigure}${placement}\n${capAbove}${centering}\n${commentInclude}${imageCode}\n${capBelow}\\end{wrapfigure}`;
    case "sideways":
      return `\\begin{sidewaysfigure}\n${capAbove}${centering}\n${commentInclude}${imageCode}\n${capBelow}\\end{sidewaysfigure}`;
    case "multicolumn":
      return `\\begin{figure*}${placement}\n${capAbove}${centering}\n${commentInclude}${imageCode}\n${capBelow}\\end{figure*}`;
  }
  if (center) return `\\begin{center}\n${capAbove}${imageCode}\n${capBelow}\\end{center}`;
  // As Org writes it: the caption above, or nowhere.
  return capAbove + imageCode + capAbove;
}

export function link(l: Node, desc: string | undefined, info: Info): string | undefined {
  const type: string = l.p.type;
  const rawPath: string = l.p.path;
  const d = desc !== undefined && desc !== "" ? desc : undefined;
  const imagep = inlineImageP(l, info["latex-inline-image-rules"]);
  const path = protectText(type === "file" ? fileUri(rawPath) : type + ":" + rawPath);
  const custom = customProtocolMaybe(l, d, "latex", info);
  if (custom !== undefined) return custom;
  if (imagep) return inlineImage(l, info);
  if (type === "radio") {
    const destination = resolveRadioLink(l, info);
    return !destination ? d : `\\hyperref[${getReference(destination, info)}]{${str(d)}}`;
  }
  if (type === "custom-id" || type === "fuzzy" || type === "id") {
    const destination = type === "fuzzy" ? resolveFuzzyLink(l, info, "latex-matrices") : resolveIdLink(l, info);
    if (typeof destination === "string") return d ? `\\href{${destination}}{${d}}` : `\\url{${destination}}`;
    if (!destination) return fmt(info["latex-link-with-unknown-path-format"], d ?? data(l.p["raw-link"], info));
    const refCommand = String(varValue("org-latex-reference-command"));
    if (typeOf(destination) === "headline") {
      const label = latexLabel(destination, info, true);
      if (!d && numberedHeadlineP(destination as Node, info)) return fmt(refCommand, label);
      return `\\hyperref[${label}]{${d ?? data((destination as Node).p.title, info)}}`;
    }
    const ref = latexLabel(destination, info, true);
    return !d ? fmt(refCommand, ref) : `\\hyperref[${ref}]{${d}}`;
  }
  if (type === "coderef") return fmt(getCoderefFormat(path, d), resolveCoderef(rawPath, info));
  if (path && d) return `\\href{${path}}{${d}}`;
  if (path) return `\\url{${path}}`;
  return fmt(info["latex-link-with-unknown-path-format"], d);
}

export function plainList(l: Node, contents: string, info: Info): string | undefined {
  const type = l.p.type;
  const attr = readAttribute("attr_latex", l) ?? {};
  const env = attr[":environment"];
  const latexType = env ? String(env) : type === "ordered" ? "enumerate" : type === "descriptive" ? "description" : "itemize";
  return wrapLabel(l, `\\begin{${latexType}}${attr[":options"] ?? ""}\n${contents}\\end{${latexType}}`, info);
}

export function plainText(text: string, info: Info): string {
  const specialp = nonNil(info["with-special-strings"]);
  let output = text.replace(specialp ? /[%$#&{}_~^]|\\([^-]|$)/g : /[%$#&{}_~^]|\\/g, (m: string, g1?: string) => {
    switch (m[0]) {
      case "\\":
        return "$\\backslash$" + (g1 ?? "");
      case "~":
        return "\\textasciitilde{}";
      case "^":
        return "\\^{}";
      default:
        return "\\" + m;
    }
  });
  output = output.replace(/(?<![\p{L}\p{N}])(?:La)?TeX(?![\p{L}\p{N}])/gu, "\\$&{}");
  if (nonNil(info["with-smart-quotes"])) output = activateSmartQuotes(output, "latex", info);
  if (specialp) output = output.replace(/\.\.\./g, "\\ldots{}");
  if (nonNil(info["preserve-breaks"])) output = output.replace(/(?:[ \t]*\\\\)?[ \t]*\n/g, "\\\\\n");
  return output.replace(/^(\s*)\[/gm, "$1{[}");
}

function planning(p: Node, _c: unknown, info: Info): string {
  const parts: string[] = [];
  if (p.p.closed) parts.push(fmt("\\textbf{%s} ", varValue("org-closed-string") || "CLOSED:") + fmt(info["latex-inactive-timestamp-format"], timestampTranslate(p.p.closed)));
  if (p.p.deadline) parts.push(fmt("\\textbf{%s} ", varValue("org-deadline-string") || "DEADLINE:") + fmt(info["latex-active-timestamp-format"], timestampTranslate(p.p.deadline)));
  if (p.p.scheduled) parts.push(fmt("\\textbf{%s} ", varValue("org-scheduled-string") || "SCHEDULED:") + fmt(info["latex-active-timestamp-format"], timestampTranslate(p.p.scheduled)));
  return "\\noindent" + parts.join(" ") + "\\\\";
}

function matrices(m: Node, contents: string, info: Info): string {
  const markup = m.p.markup;
  if (markup === "inline") return `\\(${contents}\\)`;
  if (markup === "equation") {
    const caption = captionLabelString(m, info);
    const above = captionAboveP(m, info);
    return "\\begin{equation}\n" + (above ? caption : "") + contents + (!above ? caption : "") + "\\end{equation}";
  }
  return `\\[\n${contents}\\]`;
}

function quoteBlock(q: Node, contents: string | undefined, info: Info): string | undefined {
  const environment = readAttribute("attr_latex", q, ":environment") ?? info["latex-default-quote-environment"];
  const options = readAttribute("attr_latex", q, ":options") ?? "";
  return wrapLabel(q, `\\begin{${environment}}${options}\n${contents ?? ""}\\end{${environment}}`, info);
}

function specialBlock(b: Node, contents: string | undefined, info: Info): string {
  const type = b.p.type;
  const opt = readAttribute("attr_latex", b, ":options");
  const caption = captionLabelString(b, info);
  const above = captionAboveP(b, info);
  return `\\begin{${type}}${opt ?? ""}\n` + (above ? caption : "") + (contents ?? "") + (!above ? caption : "") + `\\end{${type}}`;
}

// Source blocks.

interface SrcArgs {
  srcBlock: Node;
  info: Info;
  lang: string;
  caption: any;
  captionAboveP: boolean;
  label: string | undefined;
  numStart: number | undefined;
  retainLabels: boolean;
  attributes: Info;
  float: any;
  customEnv: string | undefined;
}

/** The code of a block with its labels flushed right, as the listings and minted transcoders lay it out. */
function codeWithRefs(b: Node, retainLabels: boolean): string {
  const [code, refs] = unravelCode(b);
  const maxWidth = Math.max(...splitString(code, /\n/).map((l) => e8.stringWidth(l)));
  return formatCode(code, (loc, _n, ref) => loc + (ref ? " ".repeat(maxWidth - loc.length + 6) + `(${ref})` : ""), undefined, retainLabels ? refs : []);
}

function srcBlockVerbatim(a: SrcArgs): string {
  const captionStr = captionLabelString(a.srcBlock, a.info);
  const verbatim = `\\begin{verbatim}\n${formatCodeDefault(a.srcBlock, a.info)}\\end{verbatim}`;
  if (a.float === "multicolumn")
    return fmt("\\begin{figure*}[%s]\n%s%s\n%s\\end{figure*}", a.info["latex-default-figure-position"], a.captionAboveP ? captionStr : "", verbatim, a.captionAboveP ? "" : captionStr);
  if (nonNil(a.caption)) return (a.captionAboveP ? captionStr : "") + verbatim + (a.captionAboveP ? "" : "\n" + captionStr);
  return verbatim;
}

function srcBlockCustom(a: SrcArgs): string {
  const captionStr = captionLabelString(a.srcBlock, a.info);
  const formatted = formatCodeDefault(a.srcBlock, a.info);
  const env = a.customEnv!;
  if (/^[a-zA-Z0-9]+$/.test(env)) return `\\begin{${env}}\n${(a.captionAboveP ? captionStr : "") + formatted + (!a.captionAboveP ? captionStr : "")}\\end{${env}}\n`;
  return formatSpec(env, { s: formatted, c: printCaption(a.caption), f: str(a.float), l: str(latexLabel(a.srcBlock, a.info)), o: String(a.attributes[":options"] ?? "") });
}

/** A caption property as Lisp's format prints it with %s: each line (VALUE . SECONDARY) in a list, as Org passes it to a custom environment. */
function printCaption(caption: any): string {
  if (!Array.isArray(caption) || caption.length === 0) return "nil";
  const princ = (list: Datum[]) => "(" + list.map((x) => (typeof x === "string" ? x : interpretData(x))).join(" ") + ")";
  return "(" + caption.map((line: any) => "(" + princ(line.value ?? []) + (line.secondary ? " " + line.secondary.map((x: Datum) => (typeof x === "string" ? x : interpretData(x))).join(" ") : "") + ")").join(" ") + ")";
}

function floatEnv(a: SrcArgs, captionStr: string): [string, string] {
  const placement = unbracket("[", "]", a.attributes[":placement"]) ?? a.info["latex-default-figure-position"];
  const multicolumnP = a.float === "multicolumn";
  if (nonNil(a.caption) || multicolumnP) {
    const star = multicolumnP ? "*" : "";
    return [`\\begin{listing${star}}[${placement}]\n` + (a.captionAboveP ? captionStr : ""), "\n" + (a.captionAboveP ? "" : captionStr) + `\\end{listing${star}}`];
  }
  if (a.float === "t") return [`\\begin{listing}[${placement}]\n`, "\n\\end{listing}"];
  return ["", ""];
}

function srcBlockMinted(a: SrcArgs): string {
  const captionStr = captionLabelString(a.srcBlock, a.info);
  const [open, close] = floatEnv(a, captionStr);
  const options: any[] = Array.isArray(a.info["latex-minted-options"]) ? a.info["latex-minted-options"] : [];
  const local = a.attributes[":options"];
  const body = fmt(
    "\\begin{minted}[%s]{%s}\n%s\\end{minted}",
    makeOptionString(a.numStart === undefined || assoc(options, "linenos") ? options : [["linenos"], ["firstnumber", String(a.numStart + 1)], ...options]) + (local ? "," + local : ""),
    assoc(a.info["latex-minted-langs"], a.lang)?.[1] ?? a.lang.toLowerCase(),
    codeWithRefs(a.srcBlock, a.retainLabels),
  );
  return open + body + close;
}

function srcBlockListings(a: SrcArgs): string {
  const info = a.info;
  const lstLang = assoc(info["latex-listings-langs"], a.lang)?.[1] ?? a.lang;
  let captionStr: string | undefined;
  if (nonNil(a.caption)) {
    const main = getCaption(a.srcBlock);
    const secondary = getCaption(a.srcBlock, true);
    captionStr = !secondary ? `{${data(main, info)}}` : `{[${data(secondary, info)}]${data(main, info)}}`;
  }
  const lstOpt: any[] = Array.isArray(info["latex-listings-options"]) ? info["latex-listings-options"] : [];
  const float = a.float;
  const options: any[] = [...lstOpt];
  if (nonNil(float) || !(":float" in a.attributes)) {
    if (float === "multicolumn") options.push(["float", "*"]);
    else if (nonNil(float) && !assoc(lstOpt, "float")) options.push(["float", info["latex-default-figure-position"]]);
  }
  if (!nonNil(info["latex-listings-src-omit-language"])) options.push(["language", lstLang]);
  if (a.label) options.push(["label", latexLabel(a.srcBlock, info)]);
  if (captionStr) options.push(["caption", captionStr], ["captionpos", a.captionAboveP ? "t" : "b"]);
  if (!assoc(lstOpt, "numbers")) {
    if (a.numStart === undefined) options.push(["numbers", "none"]);
    else options.push(["firstnumber", String(a.numStart + 1)], ["numbers", "left"]);
  }
  const local = a.attributes[":options"];
  return fmt("\\begin{lstlisting}[%s]\n%s\\end{lstlisting}", makeOptionString(options) + (local ? "," + local : ""), codeWithRefs(a.srcBlock, a.retainLabels));
}

function srcBlock(b: Node, _c: unknown, info: Info): string | undefined {
  if (!nw(b.p.value)) return undefined;
  const lang: string | undefined = b.p.language;
  const attributes = readAttribute("attr_latex", b) ?? {};
  const args: SrcArgs = {
    srcBlock: b,
    info,
    lang: lang ?? "",
    caption: b.p.caption,
    captionAboveP: captionAboveP(b, info),
    label: b.p.name,
    numStart: getLoc(b, info),
    retainLabels: nonNil(b.p["retain-labels"]),
    attributes,
    float: attributes[":float"],
    customEnv: lang ? assoc(varValue("org-latex-custom-lang-environments"), lang)?.[1] : undefined,
  };
  const backend = info["latex-src-block-backend"];
  if (backend === "verbatim" || !lang) return srcBlockVerbatim(args);
  if (backend === "minted") return srcBlockMinted(args);
  if (backend === "engraved") return engraveCode(String(b.p.value), lang);
  if (backend === "listings") return srcBlockListings(args);
  if (args.customEnv) return srcBlockCustom(args);
  warnBackend(backend);
  return nonNil(backend) ? srcBlockListings(args) : srcBlockVerbatim(args);
}

// Tables.

function table(t: Node, contents: string | undefined, info: Info): string | undefined {
  if (t.p.type === "table.el") return e8.userError("E8 cannot export table.el tables to LaTeX yet");
  const type = readAttribute("attr_latex", t, ":mode") ?? info["latex-default-table-mode"];
  if (type === "verbatim") return `\\begin{verbatim}\n${trim(interpretData({ type: "table", p: { type: "org" }, contents: t.contents }))}\n\\end{verbatim}`;
  if (type === "math" || type === "inline-math") return mathTable(t, info);
  if (type === "tabbing") return `\\begin{tabbing}\n${alignStringTabbing(t, info)}\n${contents ?? ""}\\end{tabbing}`;
  return orgTable(t, contents ?? "", info) + delayedFootnotesDefinitions(t, info);
}

function firstStandardRow(t: Node, info: Info): Node | undefined {
  return mapFirst(t, "table-row", (r) => (property("type", r) === "standard" ? (r as Node) : undefined), mapOpts(info));
}

/** A table's column specification, as org-latex--align-string. */
function alignString(t: Node, info: Info, math = false): string {
  const given = readAttribute("attr_latex", t, ":align");
  if (given !== undefined) return given;
  const align: string[] = [];
  map(
    firstStandardRow(t, info),
    "table-cell",
    (c) => {
      const borders = tableCellBorders(c as Node, info);
      if (borders.includes("left") && align.length === 0) align.push("|");
      align.push(math ? "c" : { left: "l", right: "r", center: "c" }[tableCellAlignment(c as Node, info)]);
      if (borders.includes("right")) align.push("|");
      return undefined;
    },
    mapOpts(info),
  );
  return align.join("");
}

function alignStringTabbing(t: Node, info: Info): string {
  const given = readAttribute("attr_latex", t, ":align");
  if (given !== undefined) return given;
  const count = map(firstStandardRow(t, info), "table-cell", (c) => c).length;
  const width = 1.0 / count - 0.01;
  // As Lisp prints a float.
  const shown = Number.isInteger(width) ? width.toFixed(1) : String(width);
  return `\\hspace{${shown}\\textwidth} \\= `.repeat(count) + "\\kill";
}

/** A table in its float or centre environment, with its caption, as org-latex--decorate-table. */
function decorateTable(t: string, attributes: Info, caption: string | undefined, above: boolean, info: Info): string {
  const float = attributes[":float"];
  let floatEnvironment: string | undefined;
  if (!nonNil(float) && ":float" in attributes) floatEnvironment = undefined;
  else if (float === "sidewaystable" || float === "sideways") floatEnvironment = "sidewaystable";
  else if (float === "multicolumn") floatEnvironment = "table*";
  else if (float === "t") floatEnvironment = "table";
  else if (nonNil(float)) floatEnvironment = String(float);
  else if (nw(caption)) floatEnvironment = "table";
  const placement = attributes[":placement"] ?? `[${info["latex-default-figure-position"]}]`;
  const center = ":center" in attributes ? nonNil(attributes[":center"]) : nonNil(info["latex-tables-centered"]);
  const font = attributes[":font"];
  const fontsize = font ? font + "\n" : undefined;
  let out = "";
  if (floatEnvironment) out += `\\begin{${floatEnvironment}}${placement}\n` + (above ? caption ?? "" : "") + (center ? "\\centering\n" : "") + (fontsize ?? "");
  else if (caption) out += (center ? "\\begin{center}\n" : "") + (above ? caption : "") + (fontsize && center ? fontsize : fontsize ? "{" + fontsize : "");
  else if (center) out += "\\begin{center}\n" + (fontsize ?? "");
  else if (fontsize) out += "{" + fontsize;
  out += t;
  if (floatEnvironment) out += (above ? "" : "\n" + (caption ?? "")) + `\n\\end{${floatEnvironment}}`;
  else if (caption) out += (above ? "" : "\n" + caption) + (center ? "\n\\end{center}" : "") + (fontsize && !center ? "}" : "");
  else if (center) out += "\n\\end{center}";
  else if (fontsize) out += "}";
  return out;
}

function orgTable(t: Node, contents: string, info: Info): string {
  const attr = readAttribute("attr_latex", t) ?? {};
  const alignment = alignString(t, info);
  const opt = attr[":options"];
  const tableEnv = attr[":environment"] ?? info["latex-default-table-environment"];
  const w = attr[":width"];
  const width = !w ? "" : ["tabular", "longtable"].includes(tableEnv) ? "" : ["tabu", "longtabu"].includes(tableEnv) ? fmt(nonNil(attr[":spread"]) ? " spread %s " : " to %s ", w) : `{${w}}`;
  const caption = captionLabelString(t, info);
  const above = captionAboveP(t, info);
  if (tableEnv === "longtable" || tableEnv === "longtabu") {
    const font = attr[":font"];
    const fontsize = font ? font + "\n" : undefined;
    return (
      (fontsize ? "{" + fontsize : "") +
      `\\begin{${tableEnv}}${width}{${alignment}}\n` +
      (above && nw(caption) ? caption + "\\\\\n" : "") +
      contents +
      (!above && nw(caption) ? caption + "\\\\\n" : "") +
      `\\end{${tableEnv}}` +
      (fontsize ? "}" : "")
    );
  }
  const output = `\\begin{${tableEnv}}${opt !== undefined ? `[${opt}]` : ""}${width}{${alignment}}\n${contents}\\end{${tableEnv}}`;
  return decorateTable(output, attr, caption, above, info);
}

function mathTable(t: Node, info: Info): string {
  const attr = readAttribute("attr_latex", t) ?? {};
  const env = attr[":environment"] ?? info["latex-default-table-environment"];
  const rowEnd = TABLE_MATRIX_MACROS.find(([m]) => m === env)?.[1] ?? "\\\\";
  const contents = map(t, "table-row", (r) => r as Node, mapOpts(info))
    .map((row) =>
      row.p.type === "rule"
        ? "\\hline"
        : map(row, "table-cell", (c) => c as Node, mapOpts(info))
            .map((c) => interpretData(c).slice(0, -1))
            .join("&") +
          rowEnd +
          "\n",
    )
    .join("");
  let body: string;
  if (env === "array" || env === "tabular") body = `\\begin{${env}}{${alignString(t, info, true)}}\n${contents}\\end{${env}}`;
  else if (TABLE_MATRIX_MACROS.some(([m]) => m === env)) body = `\\${env}${attr[":math-arguments"] ?? ""}{\n${contents}}`;
  else body = `\\begin{${env}}\n${contents}\\end{${env}}`;
  return (attr[":math-prefix"] ?? "") + body + (attr[":math-suffix"] ?? "");
}

const ORGTBL_EXP_REGEXP = /^([-+]?[0-9][0-9.]*)[eE]([-+]?[0-9]+)$/m;

function tableCell(cell: Node, contents: string | undefined, info: Info): string {
  const type = readAttribute("attr_latex", ancestor(cell, ["table"])!, ":mode");
  const scientific = info["latex-table-scientific-notation"];
  const m = contents && nonNil(scientific) ? ORGTBL_EXP_REGEXP.exec(contents) : null;
  return (m ? fmt(scientific, m[1], m[2]) : contents ?? "") + (getNextElement(cell, info) ? (type === "tabbing" ? " \\> " : " & ") : "");
}

function tableRow(row: Node, contents: string | undefined, info: Info): string {
  const table = row.parent!;
  const attr = readAttribute("attr_latex", table) ?? {};
  const booktabsp = ":booktabs" in attr ? nonNil(attr[":booktabs"]) : nonNil(info["latex-tables-booktabs"]);
  const longtablep = ["longtable", "longtabu"].includes(attr[":environment"] ?? info["latex-default-table-environment"]);
  if (row.p.type === "rule") {
    if (!booktabsp) return "\\hline";
    const prev = getPreviousElement(row, info);
    if (!prev) return "\\toprule";
    if (!getNextElement(row, info)) return "\\bottomrule";
    if (longtablep && tableRowEndsHeaderP(prev as Node, info)) return "";
    return "\\midrule";
  }
  if (tableRowInHeaderP(row, info)) {
    let cache: Map<Node, string> = info["org-latex-table-head-cache"];
    if (!cache) {
      cache = new Map();
      info["org-latex-table-head-cache"] = cache;
    }
    const head = cache.get(table);
    cache.set(table, head ? head + "\\\\\n" + (contents ?? "") : contents ?? "");
  }
  let out = (booktabsp && !getPreviousElement(row, info) ? "\\toprule\n" : "") + (contents ?? "") + "\\\\\n";
  if (longtablep && tableRowEndsHeaderP(row, info)) {
    const columns = tableDimensions(ancestor(row, ["table"]) as Node, info)[1];
    const rule = booktabsp ? "\\midrule" : "\\hline";
    out += fmt(
      "%s\n\\endfirsthead\n\\multicolumn{%d}{l}{%s} \\\\\n%s\n%s \\\\\n\n%s\n\\endhead\n%s\\multicolumn{%d}{r}{%s} \\\\\n\\endfoot\n\\endlastfoot",
      rule,
      columns,
      translateLatex("Continued from previous page", info),
      !tableRowStartsHeaderP(row, info) ? "" : booktabsp ? "\\toprule\n" : "\\hline\n",
      (info["org-latex-table-head-cache"] as Map<Node, string>).get(table),
      rule,
      rule,
      columns,
      translateLatex("Continued on next page", info),
    );
  } else if (booktabsp && !getNextElement(row, info)) out += "\\bottomrule";
  return out;
}

function timestamp(ts: Node, _c: unknown, info: Info): string {
  const value = plainText(timestampTranslate(ts), info);
  const type = ts.p.type;
  const key = type === "active" || type === "active-range" ? "latex-active-timestamp-format" : type === "inactive" || type === "inactive-range" ? "latex-inactive-timestamp-format" : "latex-diary-timestamp-format";
  return fmt(info[key], value);
}

function verseBlock(v: Node, contents: string | undefined, info: Info): string {
  const attr = readAttribute("attr_latex", v) ?? {};
  const lin = attr[":lines"];
  const latcode = attr[":latexcode"];
  const cent = attr[":center"];
  const lit = attr[":literal"];
  const options = (cent ? "[\\versewidth]" : "") + (lin ? `\n\\poemlines{${lin}}` : "") + (latcode ? `\n${latcode}` : "");
  const versewidth = attr[":versewidth"];
  const vwidth = versewidth ? `\\settowidth{\\versewidth}{${versewidth}}\n` : "";
  const linreset = lin ? "\n\\poemlines{0}" : "";
  const c = contents ?? "";
  let body = (lit ? c : trim(c, true) + "\n").replace(/([ \t]*\\\\)?[ \t]*\n/g, "\\\\\n");
  // A line of one backslash, as Org's regexp has it.
  body = lit ? body.replace(/^[ \t]*\\$/gm, "\\vspace*{\\baselineskip}") : body.replace(/\\\\\n(?:^\s*\\\\\n)+/gm, lin ? "\\\\!\n\n" : "\n\n");
  body = body.replace(/^[ \t]+/gm, (m) => `\\hspace*{${m.length}\\fontdimen2\\font}`);
  return (wrapLabel(v, `${vwidth}\\begin{verse}${options}\n${body}\\end{verse}${linreset}`, info) ?? "") + delayedFootnotesDefinitions(v, info);
}

// --- The backend ------------------------------------------------------------------------

const T = (fn: (...args: any[]) => any) => fn;

export const LATEX_TRANSCODERS: Backend["transcoders"] = {
  bold: T((_b, c, info) => textMarkup(c, "bold", info)),
  "center-block": T((b, c, info) => wrapLabel(b, `\\begin{center}\n${c ?? ""}\\end{center}`, info)),
  clock: T(clock),
  code: T((c: Node, _x, info) => textMarkup(c.p.value, "code", info)),
  drawer: T(drawer),
  "dynamic-block": T((d, c, info) => wrapLabel(d, c, info)),
  entity: T((e: Node) => e.p.latex),
  "example-block": T(exampleBlock),
  "export-block": T((b: Node) => (["LATEX", "TEX"].includes(b.p.type) ? removeIndentation(b.p.value) : undefined)),
  "export-snippet": T((s: Node) => (snippetBackend(s) === "latex" ? s.p.value : undefined)),
  "fixed-width": T((f: Node, _c, info) => wrapLabel(f, `\\begin{verbatim}\n${removeIndentation(f.p.value)}\n\\end{verbatim}`, info)),
  "footnote-reference": T(footnoteReference),
  headline: T(headline),
  "horizontal-rule": T(horizontalRule),
  "inline-src-block": T(inlineSrcBlock),
  inlinetask: T(inlinetask),
  italic: T((_i, c, info) => textMarkup(c, "italic", info)),
  item: T(item),
  keyword: T(keyword),
  "latex-environment": T(latexEnvironment),
  "latex-fragment": T(latexFragment),
  "line-break": T(() => "\\\\\n"),
  link: T(link),
  "node-property": T((p: Node) => fmt("%s:%s", p.p.key, p.p.value ? " " + p.p.value : "")),
  paragraph: T((_p, c) => removeBlankLines(c)),
  "plain-list": T(plainList),
  "plain-text": T(plainText),
  planning: T(planning),
  "property-drawer": T((_p, c) => (nw(c) ? `\\begin{verbatim}\n${c}\\end{verbatim}` : undefined)),
  "quote-block": T(quoteBlock),
  "radio-target": T((r: Node, text, info) => `\\label{${getReference(r, info)}}${text ?? ""}`),
  section: T((_s, c) => c),
  "special-block": T(specialBlock),
  "src-block": T(srcBlock),
  "statistics-cookie": T((s: Node) => String(s.p.value).replace(/%/g, "\\%")),
  "strike-through": T((_s, c, info) => textMarkup(c, "strike-through", info)),
  subscript: T((_s, c) => `\\textsubscript{${c}}`),
  superscript: T((_s, c) => `\\textsuperscript{${c}}`),
  table: T(table),
  "table-cell": T(tableCell),
  "table-row": T(tableRow),
  target: T((t: Node, _c, info) => `\\label{${latexLabel(t, info)}}`),
  template: T(template),
  timestamp: T(timestamp),
  underline: T((_u, c, info) => textMarkup(c, "underline", info)),
  verbatim: T((v: Node, _c, info) => textMarkup(v.p.value, "verbatim", info)),
  "verse-block": T(verseBlock),
  "latex-math-block": T((_m, c) => (nw(c) ? `\\(${trim(c)}\\)` : undefined)),
  "latex-matrices": T(matrices),
};

defineBackend("latex", LATEX_TRANSCODERS, {
  filters: {
    "filter-options": ((info: Info) => mathBlockOptionsFilter(info)) as any,
    "filter-paragraph": (d: string) => cleanInvalidLineBreaks(d),
    "filter-parse-tree": [(tree: any, _b: any, info: Info) => wrapLatexMathBlock(tree, info), (tree: any, _b: any, info: Info) => wrapLatexMatrices(tree, info), imageLinkFilter],
    "filter-verse-block": (d: string) => cleanInvalidLineBreaks(d),
  },
  menu: [
    "l",
    "Export to LaTeX",
    [
      ["L", "As LaTeX buffer", exportAsLatex],
      ["l", "As LaTeX file", exportToLatex],
      ["p", "As PDF file", exportToPdf],
      ["o", "As PDF file and open", (a: boolean, s: boolean, v: boolean, b: boolean) => openFile(exportToPdf(a, s, v, b))],
    ],
  ],
  options: [
    ["latex-class", "LATEX_CLASS", undefined, "org-latex-default-class", "replace"],
    ["latex-class-options", "LATEX_CLASS_OPTIONS", undefined, undefined, "replace"],
    ["latex-header", "LATEX_HEADER", undefined, undefined, "newline"],
    ["latex-header-extra", "LATEX_HEADER_EXTRA", undefined, undefined, "newline"],
    ["description", "DESCRIPTION", undefined, undefined, "parse"],
    ["keywords", "KEYWORDS", undefined, undefined, "parse"],
    ["subtitle", "SUBTITLE", undefined, undefined, "parse"],
    ["latex-active-timestamp-format", undefined, undefined, "org-latex-active-timestamp-format"],
    ["latex-caption-above", undefined, undefined, "org-latex-caption-above"],
    ["latex-classes", undefined, undefined, "org-latex-classes"],
    ["latex-default-figure-position", undefined, undefined, "org-latex-default-figure-position"],
    ["latex-default-table-environment", undefined, undefined, "org-latex-default-table-environment"],
    ["latex-default-quote-environment", undefined, undefined, "org-latex-default-quote-environment"],
    ["latex-default-table-mode", undefined, undefined, "org-latex-default-table-mode"],
    ["latex-default-footnote-command", "LATEX_FOOTNOTE_COMMAND", undefined, "org-latex-default-footnote-command"],
    ["latex-diary-timestamp-format", undefined, undefined, "org-latex-diary-timestamp-format"],
    ["latex-engraved-options", undefined, undefined, "org-latex-engraved-options"],
    ["latex-engraved-preamble", undefined, undefined, "org-latex-engraved-preamble"],
    ["latex-engraved-theme", "LATEX_ENGRAVED_THEME", undefined, "org-latex-engraved-theme"],
    ["latex-footnote-defined-format", undefined, undefined, "org-latex-footnote-defined-format"],
    ["latex-footnote-separator", undefined, undefined, "org-latex-footnote-separator"],
    ["latex-format-drawer-function", undefined, undefined, () => e8.variable("org-latex-format-drawer-function")],
    ["latex-format-headline-function", undefined, undefined, () => e8.variable("org-latex-format-headline-function")],
    ["latex-format-inlinetask-function", undefined, undefined, () => e8.variable("org-latex-format-inlinetask-function")],
    ["latex-hyperref-template", undefined, undefined, "org-latex-hyperref-template", "replace"],
    ["latex-image-default-scale", undefined, undefined, "org-latex-image-default-scale"],
    ["latex-image-default-height", undefined, undefined, "org-latex-image-default-height"],
    ["latex-image-default-option", undefined, undefined, "org-latex-image-default-option"],
    ["latex-image-default-width", undefined, undefined, "org-latex-image-default-width"],
    ["latex-images-centered", undefined, undefined, "org-latex-images-centered"],
    ["latex-inactive-timestamp-format", undefined, undefined, "org-latex-inactive-timestamp-format"],
    ["latex-inline-image-rules", undefined, undefined, "org-latex-inline-image-rules"],
    ["latex-link-with-unknown-path-format", undefined, undefined, "org-latex-link-with-unknown-path-format"],
    ["latex-src-block-backend", undefined, undefined, "org-latex-src-block-backend"],
    ["latex-listings-langs", undefined, undefined, "org-latex-listings-langs"],
    ["latex-listings-options", undefined, undefined, "org-latex-listings-options"],
    ["latex-listings-src-omit-language", undefined, undefined, "org-latex-listings-src-omit-language"],
    ["latex-minted-langs", undefined, undefined, "org-latex-minted-langs"],
    ["latex-minted-options", undefined, undefined, "org-latex-minted-options"],
    ["latex-prefer-user-labels", undefined, undefined, "org-latex-prefer-user-labels"],
    ["latex-subtitle-format", undefined, undefined, "org-latex-subtitle-format"],
    ["latex-subtitle-separate", undefined, undefined, "org-latex-subtitle-separate"],
    ["latex-table-scientific-notation", undefined, undefined, "org-latex-table-scientific-notation"],
    ["latex-tables-booktabs", undefined, undefined, "org-latex-tables-booktabs"],
    ["latex-tables-centered", undefined, undefined, "org-latex-tables-centered"],
    ["latex-text-markup-alist", undefined, undefined, "org-latex-text-markup-alist"],
    ["latex-title-command", undefined, undefined, "org-latex-title-command"],
    ["latex-toc-command", undefined, undefined, "org-latex-toc-command"],
    ["latex-compiler", "LATEX_COMPILER", undefined, "org-latex-compiler"],
    ["date", "DATE", undefined, () => "\\today", "parse"],
  ],
});

// --- Commands ----------------------------------------------------------------------------

/** The buffer's mode for LaTeX, if E8 has one. */
function latexModeMaybe(): void {
  if (e8.fboundp("latex-mode")) e8.call("latex-mode" as any);
}

/** An export command's ext-plist argument as an object: nothing when it was not given. */
export function extPlistOf(v: unknown): Info {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Info;
  if (Array.isArray(v)) {
    const out: Info = {};
    for (let i = 0; i + 1 < v.length; i += 2) out[(typeof v[i] === "symbol" ? e8.symbolName(v[i]) : String(v[i])).replace(/^:/, "")] = v[i + 1];
    return out;
  }
  return {};
}

/** Open a file, as org-open-file does a PDF: with the program the system opens it with. */
export function openFile(file: string): void {
  browseUrl("file://" + e8.expandFileName(file));
}

export function exportAsLatex(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toBuffer("latex", "*Org LATEX Export*", flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist), latexModeMaybe);
}

export function exportToLatex(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toFile("latex", outputFileName(".tex", flag(subtreep)), flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist));
}

export function exportToPdf(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toFile("latex", outputFileName(".tex", flag(subtreep)), flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist), (f) => compile(f));
}

/** Replace the active region, as Org text, by its export, as org-export-replace-region-by. */
export function replaceRegionBy(backend: string): void {
  const mark = e8.mark();
  if (mark === undefined || !e8.regionActive()) e8.userError("No active region to replace");
  const from = Math.min(e8.point(), mark!);
  const to = Math.max(e8.point(), mark!);
  const text = e8.deleteRegion(from, to);
  e8.gotoChar(from);
  e8.insert(stringAs(text, backend, true));
}

// Compiling.

/** A file's modification time, its name relative to default-directory, or undefined. */
const mtime = (file: string): number | undefined => e8.fileAttributes(e8.expandFileName(file))?.modified;

/** The commands that compile a file, as org-compile-file-commands. */
export function compileFileCommands(source: string, process: any, ext: string, spec: { [k: string]: string } = {}, errMsg?: string): any[] {
  const base = e8.fileNameNondirectory(source).replace(/\.[^.]*$/, "");
  const pwd = e8.fileTruename(String(e8.variable("default-directory") ?? "./"));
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

/** Run a shell command, its output at the end of a buffer, as shell-command does with a buffer. */
function shellCommand(command: string, logBuf?: string): void {
  const shell = String(e8.variable("shell-file-name") || "/bin/sh");
  const switchArg = String(e8.variable("shell-command-switch") || "-c");
  if (logBuf) e8.withCurrentBuffer(logBuf, () => e8.gotoChar(e8.pointMax()));
  e8.callProcess(shell, null, logBuf ?? null, false, switchArg, command);
}

/** Compile a file with a process, as org-compile-file: returns the file made, or fails. */
export function orgCompileFile(source: string, process: any, ext: string, errMsg?: string, logBuf?: string, spec?: { [k: string]: string }): string {
  const commands = compileFileCommands(source, process, ext, spec, errMsg);
  const output = source.replace(/\.[^./]*$/, "") + "." + ext;
  const relname = e8.fileNameAbsoluteP(source) ? fileRelativeName(source, e8.fileTruename(String(e8.variable("default-directory") ?? "./"))) : source;
  if (logBuf) e8.getBufferCreate(logBuf);
  const time = mtime(output);
  e8.saveWindowExcursion(() => {
    for (const command of commands) {
      if (typeof command === "string" && !functionP(command)) shellCommand(command, logBuf);
      else callFunction(command, {}, shellQuoteArgument(relname));
    }
  });
  const after = mtime(output);
  if (after === undefined || (time !== undefined && !(after > time)))
    e8.signal("error", `File "${output}" wasn't produced${nw(errMsg) ? "  " + trim(errMsg) : str(errMsg)}`);
  return output;
}

const LOG_BUFFER = "*Org PDF LaTeX Output*";

/** Compile a LaTeX file to PDF with org-latex-pdf-process, as org-latex-compile: returns the PDF's name. */
export function compile(texfile: string, snippet = false): string {
  if (!snippet) e8.message(`Processing LaTeX file ${texfile}...`);
  let compiler: string | undefined;
  const name = e8.generateNewBufferName(" *Org LaTeX compiler*");
  const absolute = e8.expandFileName(texfile);
  e8.getBufferCreate(name);
  try {
    compiler = e8.withCurrentBuffer(name, () => {
      e8.insertFileContents(absolute);
      const text = e8.bufferText();
      const lines = text.split("\n");
      const firstTwo = lines.slice(0, 2).join("\n");
      const m = /(?:lua|pdf|xe)latex/.exec(firstTwo);
      if (!m) return undefined;
      const lineStart = firstTwo.lastIndexOf("\n", m.index) + 1;
      return firstTwo[lineStart] === "%" ? m[0] : undefined;
    });
  } finally {
    e8.call("kill-buffer", name);
  }
  compiler ??= String(varValue("org-latex-compiler") ?? "");
  const pdfProcess = e8.variable("org-latex-pdf-process");
  const process = functionP(pdfProcess)
    ? pdfProcess
    : (varValue("org-latex-pdf-process") as any[]).map((command) => String(command).replace(/%(?:(?:bib|la)tex|bib)\b/g, (m) => m.slice(0, 2).toUpperCase()));
  const spec = { B: shellQuoteArgument(String(varValue("org-latex-bib-compiler") ?? "")), L: shellQuoteArgument(compiler) };
  const logBuf = snippet ? undefined : LOG_BUFFER;
  if (logBuf) {
    e8.getBufferCreate(logBuf);
    e8.withCurrentBuffer(logBuf, () => e8.letBind({ "inhibit-read-only": true }, () => e8.deleteRegion(e8.pointMin(), e8.pointMax())));
  }
  const outfile = orgCompileFile(texfile, process, "pdf", `See "${LOG_BUFFER}" for details`, logBuf, spec);
  compilePostprocess(outfile, logBuf, snippet);
  return outfile;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Remove the log files and report the warnings, as org-latex-compile--postprocess. */
function compilePostprocess(outfile: string, logBuf: string | undefined, snippet: boolean): void {
  if (snippet) return;
  if (nonNil(varValue("org-latex-remove-logfiles"))) {
    const dir = e8.expandFileName(e8.fileNameDirectory(outfile) ?? String(e8.variable("default-directory") ?? "./"));
    const base = e8.fileNameNondirectory(outfile).replace(/\.[^.]*$/, "");
    const exts = (varValue("org-latex-logfiles-extensions") as string[]) || [];
    const re = new RegExp(escapeRegExp(base) + "(?:\\.[0-9]+)?\\.(?:" + exts.map(escapeRegExp).join("|") + ")");
    for (const f of e8.directoryFiles(dir, { full: true, nosort: true })) if (re.test(e8.fileNameNondirectory(f)) && e8.fileAttributes(f)?.type === "file") e8.deleteFile(f);
  }
  const warnings = logBuf ? collectWarnings(logBuf) : undefined;
  const text = "PDF file produced" + (warnings === "error" ? " with errors." : warnings ? " with warnings: " + warnings : ".");
  if (warnings) displayWarning(S("ox-latex"), text);
  else e8.message(text);
}

/** The warnings in a LaTeX run's output, "error" for an error, as org-latex--collect-warnings. */
function collectWarnings(buffer: string): string | undefined {
  const text = e8.withCurrentBuffer(buffer, () => e8.bufferText());
  let start = -1;
  const version = /^[ \t]*This is .*?TeX.*?Version/gm;
  for (let m = version.exec(text); m; m = version.exec(text)) start = m.index;
  if (start < 0) return undefined;
  const rest = text.slice(start);
  const err = /^!(.+)/m.exec(rest);
  if (err && !/Unicode character/.test(err[1])) return "error";
  let warnings = "";
  for (const [re, message] of (varValue("org-latex-known-warnings") as [string, string][]) || []) if (e8.stringMatch(re, rest, { caseFold: true }) !== undefined) warnings += " " + message;
  return nw(trim(warnings)) ? trim(warnings) : undefined;
}

e8.defineCommand({
  name: "org-latex-export-as-latex",
  doc: "Export current buffer as a LaTeX buffer, *Org LATEX Export*.\n\nWith SUBTREEP, export the subtree at point; with VISIBLE-ONLY, only visible text; with BODY-ONLY, only what is between \\begin{document} and \\end{document}.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportAsLatex(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-latex-export-to-latex",
  doc: "Export current buffer to a LaTeX file, named after the buffer's file with .tex; return its name.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportToLatex(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-latex-export-to-pdf",
  doc: "Export current buffer to LaTeX then process through to PDF, with org-latex-pdf-process; return the PDF file's name.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportToPdf(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-latex-convert-region-to-latex",
  doc: "Assume the current region has Org syntax, and convert it to LaTeX.",
  run: () => replaceRegionBy("latex"),
});

e8.defineCommand({
  name: "org-export-region-to-latex",
  doc: "Assume the current region has Org syntax, and convert it to LaTeX, as org-latex-convert-region-to-latex.",
  run: () => replaceRegionBy("latex"),
});

e8.defun("org-latex-compile", (texfile: string, snippet?: unknown) => compile(texfile, nonNil(snippet)));
e8.defun("org-compile-file", (source: string, process: any, ext: string, errMsg?: string, logBuf?: string, spec?: any) =>
  orgCompileFile(source, process, ext, errMsg, logBuf ?? undefined, Array.isArray(spec) ? Object.fromEntries(spec.map((e: any) => [String(e[0]), String(e[1])])) : spec ?? undefined),
);
e8.defun("org-latex-make-preamble", (info: Info, tpl?: string, snippet?: unknown) => makePreamble(info, tpl ?? undefined, nonNil(snippet)));
e8.defun("org-splice-latex-header", (tpl: string, defPkg: any[], pkg: any[], snippetsP?: unknown, extra?: string) =>
  spliceLatexHeader(tpl, Array.isArray(defPkg) ? defPkg : [], Array.isArray(pkg) ? pkg : [], nonNil(snippetsP), extra ?? undefined),
);
e8.defun("org-latex-packages-to-string", (pkg: any[], snippetsP?: unknown, newline?: unknown) => packagesToString(Array.isArray(pkg) ? pkg : [], nonNil(snippetsP), nonNil(newline)));

/** Publish an Org file to LaTeX, as org-latex-publish-to-latex; returns the file written. */
e8.defun("org-latex-publish-to-latex", (plist: e8.Value[], filename: string, pubDir: string) => publishOrgTo("latex", filename, ".tex", plist, pubDir));

/** Publish an Org file to PDF, through LaTeX beside it, as org-latex-publish-to-pdf; returns the PDF's copy. */
export function publishToPdf(backend: string, plist: e8.Value[], filename: string, pubDir: string): string {
  const dir = e8.fileNameDirectory(filename) ?? "./";
  const pdf = e8.letBind({ "default-directory": dir }, () => compile(publishOrgTo(backend, filename, ".tex", plist, dir)));
  return publishAttachment(plist, pdf, pubDir);
}
e8.defun("org-latex-publish-to-pdf", (plist: e8.Value[], filename: string, pubDir: string) => publishToPdf("latex", plist, filename, pubDir));
