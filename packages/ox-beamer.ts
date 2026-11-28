// Org's Beamer export backend, after ox-beamer.el: slides, derived from
// the LaTeX backend. Headings at org-beamer-frame-level become frames,
// those above them sections and those below blocks, their environment
// chosen by the BEAMER_env property (columns, notes, appendices and the
// rest), with overlays from BEAMER_act, options from BEAMER_opt, and the
// theme from #+BEAMER_THEME and its kin.
//
// org-beamer-select-environment chooses an environment by name with
// completion rather than by Org's single-key tag selection, and the B_
// tags are not drawn in the org-beamer-tag face.

import { type Datum, type Node, ancestor, lineage, mapFirst, property, typeOf } from "org-element-ast";
import { normalizeString } from "org-element";
import { EXPORT_PARAMS } from "org-loaddefs";
import { publishOrgTo } from "ox-publish";
import { type Heading, headingIndex, headings, toggleTag } from "org";
import { entryDelete, entryGet, entryPutHere } from "org-list";
import { lineAt } from "org-macs";
import {
  type Info,
  createBackend,
  customProtocolMaybe,
  data,
  defineDerivedBackend,
  firstSiblingP,
  flag,
  getDate,
  getNextElement,
  getPreviousElement,
  getReference,
  getRelativeLevel,
  lastSiblingP,
  mapOpts,
  nonNil,
  outputFileName,
  readAttribute,
  removeIndentation,
  resolveFuzzyLink,
  resolveIdLink,
  snippetBackend,
  toBuffer,
  toFile,
  varValue,
  withBackend,
} from "ox";
import {
  authorLine,
  compile,
  extPlistOf,
  fmt,
  formatSpec,
  generateEngravedPreamble,
  insertCompiler,
  item as latexItem,
  latexFormatSpec,
  makePreamble,
  nw,
  openFile,
  parentElement,
  publishToPdf,
  splitString,
  trim,
  unbracket,
  wrapLabel,
} from "ox-latex";

const defvar = (name: string, value: e8.Value, doc: string) => e8.defineVariable({ name, value, doc });

// The beamer class, added to org-latex-classes unless it is there, as Org adds it.
{
  const classes = e8.variable("org-latex-classes");
  const list = Array.isArray(classes) ? classes : [];
  if (!list.some((c: any) => Array.isArray(c) && c[0] === "beamer"))
    e8.setDefault("org-latex-classes", [
      ["beamer", "\\documentclass[presentation]{beamer}", ["\\section{%s}", "\\section*{%s}"], ["\\subsection{%s}", "\\subsection*{%s}"], ["\\subsubsection{%s}", "\\subsubsection*{%s}"]],
      ...list,
    ]);
}

defvar("org-beamer-frame-level", 1, "The level at which headlines become frames.");
defvar("org-beamer-frame-default-options", "", "Default options string to use for frames.");
defvar("org-beamer-column-view-format", "%45ITEM %10BEAMER_env(Env) %10BEAMER_act(Act) %4BEAMER_col(Col) %8BEAMER_opt(Opt)", "Column view format that should be used to fill the template.");
defvar("org-beamer-theme", "default", "Default theme used in Beamer presentations.");
defvar("org-beamer-environments-extra", [], "Environments triggered by tags in Beamer export: each a name, a selection key, the opening template and the closing string.");
defvar("org-beamer-outline-frame-title", "Outline", "Default title of a frame containing an outline.");
defvar("org-beamer-outline-frame-options", "", "Outline frame options appended after \\begin{frame}.");
defvar("org-beamer-subtitle-format", "\\subtitle{%s}", "Format string used for transcoded subtitle.");
defvar("org-beamer-frame-environment", "orgframe", "Name of the alternative beamer frame environment, for fragile frames that hold \\begin{frame} or \\end{frame}.");

e8.defineFace({ name: "org-beamer-tag", doc: "The special face for beamer tags.", attributes: { box: { lineWidth: 1, color: "grey40" } } });

const COLUMN_WIDTHS = "0.1 0.2 0.3 0.4 0.5 0.6 0.7 0.8 0.9 0.0 :ETC";

/** The environments the backend treats on its own, with their selection keys, as org-beamer-environments-special. */
const ENVIRONMENTS_SPECIAL: [string, string][] = [
  ["againframe", "A"], ["appendix", "x"], ["column", "c"], ["columns", "C"], ["frame", "f"], ["fullframe", "F"], ["ignoreheading", "i"], ["note", "n"], ["noteNH", "N"],
];

/** The environments properties trigger, as org-beamer-environments-default: name, key, opening and closing. */
const ENVIRONMENTS_DEFAULT: [string, string, string, string][] = [
  ["block", "b", "\\begin{block}%a{%h}", "\\end{block}"],
  ["alertblock", "a", "\\begin{alertblock}%a{%h}", "\\end{alertblock}"],
  ["verse", "v", "\\begin{verse}%a %% %h", "\\end{verse}"],
  ["quotation", "q", "\\begin{quotation}%a %% %h", "\\end{quotation}"],
  ["quote", "Q", "\\begin{quote}%a %% %h", "\\end{quote}"],
  ["structureenv", "s", "\\begin{structureenv}%a %% %h", "\\end{structureenv}"],
  ["theorem", "t", "\\begin{theorem}%a[%h]%l", "\\end{theorem}"],
  ["definition", "d", "\\begin{definition}%a[%h]%l", "\\end{definition}"],
  ["example", "e", "\\begin{example}%a[%h]%l", "\\end{example}"],
  ["exampleblock", "E", "\\begin{exampleblock}%a{%h}%l", "\\end{exampleblock}"],
  ["proof", "p", "\\begin{proof}%a[%h]", "\\end{proof}"],
  ["beamercolorbox", "o", "\\begin{beamercolorbox}%o{%h}", "\\end{beamercolorbox}"],
];

const VERBATIM_ELEMENTS = ["code", "example-block", "fixed-width", "inline-src-block", "src-block", "verbatim"];

// --- Helpers -------------------------------------------------------------------------

/** An argument with its brackets, as org-beamer--normalize-argument: <action>, [<default action>] or [option]. */
function normalizeArgument(argument: string, type: "action" | "defaction" | "option"): string {
  if (!/\S/.test(argument)) return "";
  if (type === "action") return `<${unbracket("<", ">", argument)}>`;
  if (type === "defaction") return `[<${unbracket("<", ">", unbracket("[", "]", argument)!)}>]`;
  return `[${unbracket("[", "]", argument)}]`;
}

/** The overlay an element starts with, as a beamer export snippet <...>, as org-beamer--element-has-overlay-p. */
function elementHasOverlayP(element: Datum): string | undefined {
  const first = typeof element === "string" ? undefined : element.contents[0];
  if (typeOf(first) !== "export-snippet") return undefined;
  const value = String(property("value", first));
  return value.startsWith("<") && value.endsWith(">") ? value : undefined;
}

/** A frame's label, as org-beamer--get-label: BEAMER_opt's label=, the CUSTOM_ID when preferred, or one of Org's. */
function getLabel(headline: Node, info: Info): string {
  const opt = headline.p.BEAMER_OPT;
  if (typeof opt === "string") {
    const m = /(?:^|,)label=(.*?)(?:$|,)/m.exec(opt);
    if (m) return /^\{.*\}$/.test(m[1]) ? m[1].slice(1, -1) : m[1];
  }
  if (nonNil(info["latex-prefer-user-labels"]) && headline.p.CUSTOM_ID) return headline.p.CUSTOM_ID;
  return `sec:${getReference(headline, info)}`;
}

const frameEnvP = (env: unknown) => typeof env === "string" && ["frame", "fullframe"].includes(env.toLowerCase());

/** The level frames are at in a heading's tree, as org-beamer--frame-level. */
function frameLevel(headline: Node, info: Info): number {
  for (const parent of lineage(headline).reverse()) if (frameEnvP(parent.p.BEAMER_ENV)) return getRelativeLevel(parent, info);
  if (frameEnvP(headline.p.BEAMER_ENV)) return getRelativeLevel(headline, info);
  const below = mapFirst(headline, "headline", (hl) => (frameEnvP(property("BEAMER_ENV", hl)) ? getRelativeLevel(hl as Node, info) : undefined), mapOpts(info));
  return below ?? info["headline-levels"];
}

const PROTECTED_TYPES = ["bold", "footnote-reference", "italic", "strike-through", "timestamp", "underline"];

/** A heading as a section, its overlay put in, as org-beamer--format-section. */
function formatSection(headline: Node, contents: string | undefined, info: Info): string {
  const protectedOutput = (object: Node, c: string | undefined, i: Info) => {
    const code = withBackend("beamer", object, c, i);
    return nw(code) ? "\\protect" + code : code;
  };
  const backend = createBackend({ parent: "latex", transcoders: Object.fromEntries(PROTECTED_TYPES.map((t) => [t, protectedOutput])) });
  const latexHeadline = withBackend(backend, headline, contents, info) ?? "";
  const modeSpecs = headline.p.BEAMER_ACT;
  const m = modeSpecs ? /^\\(.*?)(?:\*|\[.*\])?\{/.exec(latexHeadline) : null;
  if (!m) return latexHeadline;
  return "\\" + m[1] + `<${modeSpecs}>` + latexHeadline.slice(1 + m[1].length);
}

/** A heading as a frame, as org-beamer--format-frame. */
function formatFrame(headline: Node, contents: string | undefined, info: Info): string {
  const fragilep = nonNil(mapFirst(headline, VERBATIM_ELEMENTS, (x) => x, mapOpts(info)));
  const c = contents ?? "";
  let frame = "frame";
  if (fragilep && (c.includes("\\begin{frame}") || c.includes("\\end{frame}"))) frame = String(varValue("org-beamer-frame-environment"));
  if (frame !== "frame") info["beamer-define-frame"] = true;
  const action: string | undefined = headline.p.BEAMER_ACT;
  const actionString = !action ? "" : /^\[.*\]$/.test(action) ? normalizeArgument(action, "defaction") : normalizeArgument(action, "action");
  const beamerOpt: string | undefined = headline.p.BEAMER_OPT;
  const options = [
    ...splitString(String(info["beamer-frame-default-options"] ?? ""), /,/),
    ...(beamerOpt ? splitString(/^\[?(.*)\]?$/m.exec(beamerOpt)?.[1] ?? "", /,/) : []),
  ].filter(nw);
  const fragile = fragilep && !options.includes("fragile") ? ["fragile"] : [];
  const label =
    !options.includes("allowframebreaks") && !options.some((s) => /^label=/.test(s))
      ? (() => {
          const l = getLabel(headline, info);
          return [l.includes(":") ? `label={${l}}` : `label=${l}`];
        })()
      : [];
  const env = headline.p.BEAMER_ENV;
  const title = env && String(env).toLowerCase() === "fullframe" ? "" : data(headline.p.title, info);
  return (
    `\\begin{${frame}}` +
    actionString +
    normalizeArgument([...label, ...fragile, ...options].join(","), "option") +
    `{${title}}` +
    "\n" +
    (!fragilep ? c : c.replace(/^\n*/, "$& ")) +
    `\\end{${frame}}`
  );
}

/** The template of an environment, filled, as org-fill-template does. */
function fillTemplate(template: string, alist: [string, string][]): string {
  for (const [key, value] of [...alist].sort((a, b) => b[0].length - a[0].length)) template = template.split("%" + key).join(value ?? "");
  return template;
}

/** A heading as a block or a column, as org-beamer--format-block. */
function formatBlock(headline: Node, contents: string | undefined, info: Info): string {
  const columnWidth = headline.p.BEAMER_COL;
  const env = headline.p.BEAMER_ENV;
  const environment = !env && !columnWidth ? "block" : !env ? "column" : String(env);
  const rawTitle: string = headline.p["raw-value"] ?? "";
  let envFormat: any[] | undefined;
  if (!["column", "columns"].includes(environment)) {
    const extra = (info["beamer-environments-extra"] as any[]) || [];
    envFormat = [...extra, ...ENVIRONMENTS_DEFAULT].find((e: any) => Array.isArray(e) && e[0] === environment);
    if (!envFormat) e8.userError(`Wrong block type at a headline named "${rawTitle}"`);
  }
  const title = data(headline.p.title, info);
  const rawOptions: string | undefined = headline.p.BEAMER_OPT;
  const options = rawOptions ? normalizeArgument(rawOptions, "option") : "";
  const rawAction: string | undefined = headline.p.BEAMER_ACT;
  const action = rawAction ? normalizeArgument(rawAction, /^\[.*\]$/.test(rawAction) ? "defaction" : "action") : "";
  const parentEnv = (ancestor(headline, ["headline"]) as Node | undefined)?.p.BEAMER_ENV;
  const inColumns = parentEnv && String(parentEnv).toLowerCase() === "columns";
  const startColumnsP =
    environment === "columns" || (columnWidth && !inColumns && (firstSiblingP(headline, info) || !property("BEAMER_COL", getPreviousElement(headline, info))));
  const endColumnsP = environment === "columns" || (columnWidth && !inColumns && (lastSiblingP(headline, info) || !property("BEAMER_COL", getNextElement(headline, info))));
  let out = "";
  if (startColumnsP) out += environment !== "columns" ? "\\begin{columns}\n" : `\\begin{columns}${options}\n`;
  if (columnWidth) out += fmt("\\begin{column}%s%s{%s}\n", options, envFormat ? "" : action, `${columnWidth}\\columnwidth`);
  if (envFormat && envFormat[2]) {
    const actions: [string, string][] = !action
      ? [["a", ""], ["A", ""], ["R", ""]]
      : action.startsWith("[") && action.endsWith("]")
        ? [["A", normalizeArgument(action, "defaction")], ["a", ""], ["R", rawAction!]]
        : [["a", action], ["A", ""], ["R", rawAction!]];
    out +=
      fillTemplate(String(envFormat[2]), [
        ...actions,
        ["o", options],
        ["O", rawOptions ?? ""],
        ["h", title],
        ["r", rawTitle],
        ["l", `\\label{${getLabel(headline, info)}}`],
        ["H", rawTitle === "" ? "" : `{${rawTitle}}`],
        ["U", rawTitle === "" ? "" : `[${rawTitle}]`],
      ]) + "\n";
  }
  out += contents ?? "";
  if (envFormat && envFormat[3]) out += envFormat[3] + "\n";
  if (columnWidth) out += "\\end{column}\n";
  if (endColumnsP) out += "\\end{columns}";
  return out;
}

// --- Transcoders ------------------------------------------------------------------------

function headline(h: Node, contents: string | undefined, info: Info): string | undefined {
  if (nonNil(h.p["footnote-section-p"])) return undefined;
  const level = getRelativeLevel(h, info);
  const level0 = frameLevel(h, info);
  const environment = nw(h.p.BEAMER_ENV) ? String(h.p.BEAMER_ENV) : "block";
  const overlayOf = (overlay: string | undefined) => (overlay ? normalizeArgument(overlay, /^\[.*\]$/.test(overlay) ? "defaction" : "action") : "");
  if (environment === "againframe") {
    const ref: string | undefined = h.p.BEAMER_REF;
    if (!nw(ref)) return undefined;
    const idRef = /^(id:|#)/.exec(ref);
    const fake = { type: "link", p: { path: idRef ? ref.slice(idRef[0].length) : ref.startsWith("*") ? ref : "*" + ref }, contents: [] } as Node;
    const target = idRef ? resolveIdLink(fake, info) : resolveFuzzyLink(fake, info);
    return "\\againframe" + overlayOf(h.p.BEAMER_ACT) + (h.p.BEAMER_OPT ? normalizeArgument(h.p.BEAMER_OPT, "option") : "") + `{${getLabel(target as Node, info)}}`;
  }
  const preBlanks = "\n".repeat(h.p["pre-blank"] ?? 0);
  if (environment === "appendix") return "\\appendix" + (h.p.BEAMER_ACT ?? "") + "\n" + preBlanks + (contents ?? "");
  if (environment === "ignoreheading") return preBlanks + (contents ?? "");
  if (environment === "note" || environment === "noteNH")
    return "\\note" + overlayOf(h.p.BEAMER_ACT) + `{${(environment === "note" ? data(h.p.title, info) + "\n" : "") + trim(contents ?? "")}}`;
  if (level === level0) return formatFrame(h, contents, info);
  if (level < level0) return formatSection(h, contents, info);
  return formatBlock(h, contents, info);
}

function item(i: Node, contents: string | undefined, info: Info): string | undefined {
  const backend = createBackend({
    parent: "beamer",
    transcoders: {
      item: (it: Node) => {
        const first = it.contents[0];
        const action = typeOf(first) === "paragraph" ? elementHasOverlayP(first) : undefined;
        const output = latexItem(it, contents, info);
        return action && output.includes("\\item") ? output.replace("\\item", "\\item" + action) : output;
      },
    },
  });
  return withBackend(backend, i, contents, info);
}

function keyword(k: Node, contents: string | undefined, info: Info): string | undefined {
  const key = k.p.key;
  const value: string = k.p.value ?? "";
  if (key === "BEAMER") return value;
  if (key === "TOC" && /\bheadlines\b/.test(value)) {
    const n = /[0-9]+/.exec(value);
    const depth = n ? parseInt(n[0], 10) : info["with-toc"];
    const options = /\[.*?\]/.exec(value)?.[0];
    return (typeof depth === "number" && Number.isInteger(depth) && depth >= 0 ? `\\setcounter{tocdepth}{${depth}}\n` : "") + "\\tableofcontents" + (options ?? "");
  }
  return withBackend("latex", k, contents, info);
}

function link(l: Node, contents: string | undefined, info: Info): string | undefined {
  const custom = customProtocolMaybe(l, contents, "beamer", info);
  if (custom !== undefined) return custom;
  const latexLink = withBackend("latex", l, contents, info) ?? "";
  const parent = parentElement(l);
  const overlay = parent ? readAttribute("attr_beamer", parent, ":overlay") : undefined;
  const hyper = /^\\hyperref\[(.*?)\]/.exec(latexLink);
  if (hyper) return `\\hyperlink${elementHasOverlayP(l) ?? ""}{${hyper[1]}}` + latexLink.slice(hyper[0].length);
  const inc = /\\include(graphics|svg)([[{]?)/.exec(latexLink);
  if (inc) return latexLink.slice(0, inc.index) + `\\include${inc[1]}${overlay ?? ""}${inc[2]}` + latexLink.slice(inc.index + inc[0].length);
  return latexLink;
}

function plainList(l: Node, contents: string, info: Info): string | undefined {
  const type = l.p.type;
  const attributes = { ...(readAttribute("attr_latex", l) ?? {}), ...(readAttribute("attr_beamer", l) ?? {}) };
  const env = attributes[":environment"];
  const latexType = env ? String(env) : type === "ordered" ? "enumerate" : type === "descriptive" ? "description" : "itemize";
  return wrapLabel(
    l,
    `\\begin{${latexType}}` + normalizeArgument(String(attributes[":overlay"] ?? ""), "defaction") + normalizeArgument(String(attributes[":options"] ?? ""), "option") + `\n${contents}\\end{${latexType}}`,
    info,
  );
}

function template(contents: string, info: Info): string {
  const title = data(info["title"], info);
  const subtitle = data(info["subtitle"], info);
  let out = "";
  if (nonNil(info["time-stamp-file"])) out += e8.formatTimeString("%% Created %Y-%m-%d %a %H:%M\n");
  out += insertCompiler(info);
  out += makePreamble(info);
  if (nonNil(info["beamer-define-frame"]))
    out += fmt("\\newenvironment<>{%s}[1][]{\\begin{frame}#2[environment=%s,#1]}{\\end{frame}}\n", varValue("org-beamer-frame-environment"), varValue("org-beamer-frame-environment"));
  for (const [prop, command] of [
    ["beamer-theme", "\\usetheme"],
    ["beamer-color-theme", "\\usecolortheme"],
    ["beamer-font-theme", "\\usefonttheme"],
    ["beamer-inner-theme", "\\useinnertheme"],
    ["beamer-outer-theme", "\\useoutertheme"],
  ]) {
    const theme = info[prop];
    if (!nonNil(theme)) continue;
    const m = /\[.*\]/.exec(String(theme));
    out += command + (!m ? `{${theme}}\n` : `${m[0]}{${trim(String(theme).slice(0, m.index) + String(theme).slice(m.index + m[0].length))}}\n`);
  }
  const secNum = info["section-numbers"];
  if (typeof secNum === "number" && Number.isInteger(secNum)) out += `\\setcounter{secnumdepth}{${secNum}}\n`;
  out += authorLine(info);
  out += `\\date{${data(nonNil(info["with-date"]) ? getDate(info) : undefined, info)}}\n`;
  out += `\\title{${title}}\n`;
  if (nw(subtitle)) out += fmt(String(info["beamer-subtitle-format"]), subtitle) + "\n";
  const header = info["beamer-header"];
  if (nonNil(header)) out += `${header}\n`;
  const hyperref = info["latex-hyperref-template"];
  if (typeof hyperref === "string") out += formatSpec(hyperref, latexFormatSpec(info));
  if (info["latex-src-block-backend"] === "engraved" && nonNil(mapFirst(info["parse-tree"], ["src-block", "inline-src-block"], (x) => x, mapOpts(info)))) out += generateEngravedPreamble(info);
  out += "\\begin{document}\n\n";
  const titleCommand = varValue("org-latex-title-command");
  let t: string | undefined;
  if (!nonNil(info["with-title"]) || title === "" || typeof titleCommand !== "string") t = undefined;
  else if (/(?:[^%]|^)%s/.test(titleCommand)) t = fmt(titleCommand, title);
  else t = titleCommand;
  out += t === undefined ? "" : normalizeString(t);
  const depth = info["with-toc"];
  if (nonNil(depth))
    out +=
      `\\begin{frame}${normalizeArgument(String(info["beamer-outline-frame-options"] ?? ""), "option")}{${info["beamer-outline-frame-title"]}}\n` +
      (typeof depth === "number" && Number.isInteger(depth) && depth >= 0 ? `\\setcounter{tocdepth}{${depth}}\n` : "") +
      "\\tableofcontents\n\\end{frame}\n\n";
  out += contents;
  out += nonNil(info["with-creator"]) ? String(info["creator"]) + "\n" : "";
  return out + "\\end{document}";
}

defineDerivedBackend("beamer", "latex", {
  menu: [
    "l",
    1,
    [
      ["B", "As LaTeX buffer (Beamer)", exportAsLatex],
      ["b", "As LaTeX file (Beamer)", exportToLatex],
      ["P", "As PDF file (Beamer)", exportToPdf],
      ["O", "As PDF file and open (Beamer)", (a: boolean, s: boolean, v: boolean, b: boolean) => openFile(exportToPdf(a, s, v, b))],
    ],
  ],
  options: [
    ["headline-levels", undefined, "H", "org-beamer-frame-level"],
    ["latex-class", "LATEX_CLASS", undefined, () => "beamer", "replace"],
    ["beamer-subtitle-format", undefined, undefined, "org-beamer-subtitle-format"],
    ["beamer-column-view-format", "COLUMNS", undefined, "org-beamer-column-view-format"],
    ["beamer-theme", "BEAMER_THEME", undefined, "org-beamer-theme"],
    ["beamer-color-theme", "BEAMER_COLOR_THEME", undefined, undefined, "replace"],
    ["beamer-font-theme", "BEAMER_FONT_THEME", undefined, undefined, "replace"],
    ["beamer-inner-theme", "BEAMER_INNER_THEME", undefined, undefined, "replace"],
    ["beamer-outer-theme", "BEAMER_OUTER_THEME", undefined, undefined, "replace"],
    ["beamer-header", "BEAMER_HEADER", undefined, undefined, "newline"],
    ["beamer-environments-extra", undefined, undefined, "org-beamer-environments-extra"],
    ["beamer-frame-default-options", undefined, undefined, "org-beamer-frame-default-options"],
    ["beamer-outline-frame-options", undefined, undefined, "org-beamer-outline-frame-options"],
    ["beamer-outline-frame-title", undefined, undefined, "org-beamer-outline-frame-title"],
  ],
  translate: {
    bold: (b: Node, c: string) => `\\alert${elementHasOverlayP(b) ?? ""}{${c}}`,
    "export-block": (b: Node) => (["BEAMER", "LATEX"].includes(b.p.type) ? removeIndentation(b.p.value) : undefined),
    "export-snippet": (s: Node, _c: unknown, info: Info) => {
      const backend = snippetBackend(s);
      const value: string = s.p.value;
      if (backend === "latex") return value;
      if (backend === "beamer" && (getPreviousElement(s, info) || !/^<.*>$/s.test(value))) return value;
      return undefined;
    },
    headline,
    item,
    keyword,
    link,
    "plain-list": plainList,
    "radio-target": (r: Node, text: string | undefined, info: Info) => `\\hypertarget${elementHasOverlayP(r) ?? ""}{${getReference(r, info)}}{${text ?? ""}}`,
    template,
  } as any,
});

// --- Minor mode -----------------------------------------------------------------------------

e8.defineMinorMode({ name: "org-beamer-mode", doc: "Support for editing Beamer oriented Org mode files.", lighter: " Bm", bindings: { "C-c C-b": "org-beamer-select-environment" as e8.CommandName } });

/** The heading point is under. */
function headingHere(): Heading | undefined {
  const all = headings();
  const i = headingIndex(all, lineAt());
  return i === undefined ? undefined : all[i];
}

/** Track the BEAMER_env property with tags, as org-beamer-property-changed. */
function propertyChanged(prop: string, value: string): void {
  if (prop === "BEAMER_env") {
    e8.saveExcursion(() => {
      const h = headingHere();
      if (!h) return;
      for (const t of h.tags) if (/^B_/.test(t)) toggleTag(t, "off");
      if (nw(value)) toggleTag("B_" + value, "on");
    });
  } else if (prop === "BEAMER_col") toggleTag("BMCOL", nw(value) ? "on" : "off");
}
e8.addHook("org-property-changed-functions", ((p: string, v: string) => propertyChanged(p, v)) as any);

/** The allowed values of the BEAMER_ properties, as org-beamer-allowed-property-values. */
function allowedPropertyValues(prop: string): string[] | undefined {
  const h = headingHere();
  const inherited = (name: string) => h && entryGet(h.line, name);
  if (prop === "BEAMER_env" && !inherited("BEAMER_env_ALL"))
    return [...ENVIRONMENTS_SPECIAL.map((e) => e[0]), ...((varValue("org-beamer-environments-extra") as any[]) || []).map((e: any) => String(e[0])), ...ENVIRONMENTS_DEFAULT.map((e) => e[0])];
  if (prop === "BEAMER_col" && !inherited("BEAMER_col_ALL")) return COLUMN_WIDTHS.split(" ");
  return undefined;
}
e8.addHook("org-property-allowed-value-functions", ((p: string) => allowedPropertyValues(p)) as any);

// --- Commands -----------------------------------------------------------------------------------

function latexModeMaybe(): void {
  if (e8.fboundp("latex-mode")) e8.call("latex-mode" as any);
}

export function exportAsLatex(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toBuffer("beamer", "*Org BEAMER Export*", flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist), latexModeMaybe);
}

export function exportToLatex(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toFile("beamer", outputFileName(".tex", flag(subtreep)), flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist));
}

export function exportToPdf(_async?: unknown, subtreep?: unknown, visibleOnly?: unknown, bodyOnly?: unknown, extPlist?: unknown): string {
  return toFile("beamer", outputFileName(".tex", flag(subtreep)), flag(subtreep), flag(visibleOnly), flag(bodyOnly), extPlistOf(extPlist), (f) => compile(f));
}

e8.defineCommand({
  name: "org-beamer-export-as-latex",
  doc: "Export current buffer as a Beamer buffer, *Org BEAMER Export*.\n\nWith SUBTREEP, export the subtree at point; with VISIBLE-ONLY, only visible text; with BODY-ONLY, only what is between \\begin{document} and \\end{document}.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportAsLatex(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-beamer-export-to-latex",
  doc: "Export current buffer as a Beamer presentation (tex); return the file's name.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportToLatex(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-beamer-export-to-pdf",
  doc: "Export current buffer as a Beamer presentation (PDF), with org-latex-pdf-process; return the PDF's name.",
  params: EXPORT_PARAMS,
  run: (a, s, v, b, e) => {
    exportToPdf(a, s, v, b, e);
  },
});

e8.defineCommand({
  name: "org-beamer-select-environment",
  doc:
    "Select the environment to be used by beamer for this entry: it sets the entry's BEAMER_env property, and a B_ tag as a visual aid. " +
    "againframe asks for the frame to resume and the overlay; nothing removes the property.",
  run: () => {
    const h = headingHere();
    if (!h) e8.userError("Before first headline");
    const names = [...ENVIRONMENTS_SPECIAL.map((e) => e[0]), ...((varValue("org-beamer-environments-extra") as any[]) || []).map((e: any) => String(e[0])), ...ENVIRONMENTS_DEFAULT.map((e) => e[0])];
    const env = e8.completingRead("Beamer environment: ", names, { requireMatch: false });
    if (env === "againframe") {
      if (entryGet(h!.line, "BEAMER_env") === "againframe") {
        for (const p of ["BEAMER_env", "BEAMER_ref", "BEAMER_act"]) entryDelete(headingHere()!, p);
        propertyChanged("BEAMER_env", "");
      } else {
        entryPutHere("BEAMER_env", "againframe");
        entryPutHere("BEAMER_ref", e8.readString("Frame reference (*Title, #custom-id, id:...): "));
        entryPutHere("BEAMER_act", e8.readString("Overlay specification: "));
      }
    } else if (nw(env)) {
      entryPutHere("BEAMER_env", env);
      propertyChanged("BEAMER_env", env);
    } else {
      entryDelete(h!, "BEAMER_env");
      propertyChanged("BEAMER_env", "");
    }
  },
});

/** Publish an Org file to a Beamer presentation, as org-beamer-publish-to-latex; returns the file written. */
e8.defun("org-beamer-publish-to-latex", (plist: e8.Value[], filename: string, pubDir: string) => publishOrgTo("beamer", filename, ".tex", plist, pubDir));

/** Publish an Org file to a Beamer presentation as PDF, as org-beamer-publish-to-pdf; returns the PDF's copy. */
e8.defun("org-beamer-publish-to-pdf", (plist: e8.Value[], filename: string, pubDir: string) => publishToPdf("beamer", plist, filename, pubDir));
