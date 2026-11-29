// The biblatex citation processor, after oc-biblatex.el: citations
// exported to LaTeX as biblatex's \autocite, \textcite and the rest, with
// multicite commands where references have affixes, the bibliography as
// \printbibliography, and the preamble given \usepackage{biblatex} with
// the processor's style, and \addbibresource for each file.

import { type Node } from "org-element-ast";
import { getReferences, registerProcessor } from "oc";
import { type Info, data } from "ox";

e8.defineVariable({ name: "org-cite-biblatex-options", value: null, doc: "Options added to \"biblatex\" package, as key=value,key2=value2, or nil." });
e8.defineVariable({
  name: "org-cite-biblatex-styles",
  value: [
    ["author", "caps", "Citeauthor*", null, null],
    ["author", "full", "citeauthor", null, null],
    ["author", "caps-full", "Citeauthor", null, null],
    ["author", null, "citeauthor*", null, null],
    ["locators", "bare", "notecite", null, null],
    ["locators", "caps", "Pnotecite", null, null],
    ["locators", "bare-caps", "Notecite", null, null],
    ["locators", null, "pnotecite", null, null],
    ["noauthor", "bare", "cite*", null, null],
    ["noauthor", null, "autocite*", null, null],
    ["nocite", null, "nocite", null, true],
    ["text", "caps", "Textcite", "Textcites", null],
    ["text", null, "textcite", "textcites", null],
    [null, "bare", "cite", "cites", null],
    [null, "caps", "Autocite", "Autocites", null],
    [null, "bare-caps", "Cite", "Cites", null],
    [null, null, "autocite", "autocites", null],
  ],
  doc: "List of styles and variants, with associated BibLaTeX commands: (NAME VARIANT COMMAND MULTI-COMMAND NO-OPTION), nil for the default style or variant.",
});
e8.defineVariable({
  name: "org-cite-biblatex-style-shortcuts",
  value: [["a", "author"], ["b", "bare"], ["bc", "bare-caps"], ["c", "caps"], ["cf", "caps-full"], ["f", "full"], ["l", "locators"], ["n", "nocite"], ["na", "noauthor"], ["t", "text"]],
  doc: "List of shortcuts associated to style or variant names, as (NAME . STYLE-NAME).",
});

const trim = (s: string) => s.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
/** A value as a string, nil as undefined. */
const text = (v: unknown): string | undefined => (v === null || v === undefined || v === false ? undefined : typeof v === "symbol" ? (e8.symbolName(v) === "nil" ? undefined : e8.symbolName(v)) : String(v));

function styles(): (string | undefined | boolean)[][] {
  const v = e8.variable("org-cite-biblatex-styles");
  return (Array.isArray(v) ? v : []).map((e: any) => (Array.isArray(e) ? [text(e[0]), text(e[1]), text(e[2]), text(e[3]), e[4] === true || text(e[4]) !== undefined] : []));
}

function shortcuts(): [string, string][] {
  const v = e8.variable("org-cite-biblatex-style-shortcuts");
  return (Array.isArray(v) ? v : []).map((e: any) => [String(e[0]), String(e[1])] as [string, string]);
}

/** The options of the biblatex package, the style's in place of INITIAL's, as org-cite-biblatex--package-options. */
function packageOptions(initial: string | undefined, style: string | undefined): string {
  const unbracketed = initial && initial.startsWith("[") && initial.endsWith("]") ? initial.slice(1, -1) : initial;
  const optionsNoStyle = initial
    ? unbracketed!
        .split(",")
        .map((o) => o.replace(/^[ \t]+|[ \t]+$/g, ""))
        .filter((o) => o !== "" && !/^(?:bibstyle|citestyle|style)/.test(o))
    : [];
  const keyValues = typeof style === "string" && /^[^,=]+=[^,]+(,[^=]+=[^,]+)$/.test(style);
  let styleOptions: string[] = [];
  if (style !== undefined) {
    const slash = style.indexOf("/");
    styleOptions = slash < 0 ? [keyValues ? style : "style=" + style] : ["bibstyle=" + style.slice(0, slash), "citestyle=" + style.slice(slash + 1)];
  }
  const all = [...optionsNoStyle, ...styleOptions];
  return all.length ? `[${all.join(",")}]` : "";
}

function multiciteP(citation: Node): boolean {
  const references = getReferences(citation);
  return references.length > 1 && references.some((r) => r.p.prefix || r.p.suffix);
}

function atomicArguments(references: Node[], info: Info, noOpt = false): string {
  const mandatory = `{${references.map((r) => r.p.key).join(",")}}`;
  if (noOpt) return mandatory;
  const origin = references.length === 1 ? references[0] : references[0]?.parent;
  const suffix = origin?.p.suffix;
  const prefix = origin?.p.prefix;
  return (prefix ? `[${trim(data(prefix, info))}]` : "") + (suffix ? `[${trim(data(suffix, info))}]` : prefix ? "[]" : "") + mandatory;
}

function multiArguments(citation: Node, info: Info): string {
  const prefix = citation.p.prefix;
  const suffix = citation.p.suffix;
  return (
    (prefix ? `(${trim(data(prefix, info))})` : "") +
    (suffix ? `(${trim(data(suffix, info))})` : prefix ? "()" : "") +
    getReferences(citation)
      .map((r) => atomicArguments([r], info))
      .join("")
  );
}

function command(citation: Node, info: Info, name: string, multi?: string, noOpt = false): string {
  if (multi && multiciteP(citation)) return `\\${multi}${multiArguments(citation, info)}`;
  return `\\${name}${atomicArguments(getReferences(citation), info, noOpt)}`;
}

/** The styles and variants, as org-cite-biblatex-list-styles. */
function listStyles(): string[][][] {
  const short = new Map<string, string[]>();
  for (const [name, full] of shortcuts()) short.set(full, [name, ...(short.get(full) ?? [])]);
  const variants = new Map<string | undefined, string[]>();
  for (const [name, variant] of styles()) {
    if (!variants.has(name as string | undefined)) variants.set(name as string | undefined, []);
    if (variant !== undefined) variants.get(name as string | undefined)!.unshift(variant as string);
  }
  return [...variants].map(([name, vs]) => [[name ?? "nil", ...(short.get(name as string) ?? [])], ...vs.map((v) => [v, ...(short.get(v) ?? [])])]);
}

registerProcessor("biblatex", {
  exportBibliography: (_keys, _files, _style, props) => {
    if (!props || props.length === 0) return "\\printbibliography";
    const results: string[] = [];
    let key: string | undefined;
    for (const datum of props) {
      const s = typeof datum === "symbol" ? e8.symbolName(datum) : String(datum);
      if (s.startsWith(":")) {
        if (key !== undefined) results.push(key);
        key = s.slice(1);
      } else {
        results.push(
          s
            .split(",")
            .filter((v) => v !== "")
            .map((v) => `${key}=${v}`)
            .join(","),
        );
        key = undefined;
      }
    }
    return `\\printbibliography[${results.join(",")}]`;
  },
  exportCitation: (citation, style, _backend, info) => {
    const expand = (s: string | undefined) => (s === undefined ? undefined : shortcuts().find(([k]) => k === s)?.[1] ?? s);
    const name = expand(style[0]);
    const variant = expand(style[1]);
    let candidates: (string | undefined | boolean)[][] = [];
    let styleMatch = false;
    for (const s of styles()) {
      if (s[0] === name && s[1] === variant) {
        candidates = [s];
        break;
      }
      if (s[0] === undefined && s[1] === undefined) {
        if (candidates.length === 0) candidates.unshift(s);
      } else if (s[0] === name && s[1] === undefined) {
        candidates.unshift(s);
        styleMatch = true;
      } else if (s[0] === undefined && s[1] === variant) {
        if (!styleMatch) candidates.unshift(s);
      }
    }
    const chosen = candidates[0];
    if (!chosen) e8.userError("Missing default style or variant in `org-cite-biblatex-styles'");
    return command(citation, info, chosen![2] as string, chosen![3] as string | undefined, chosen![4] === true);
  },
  exportFinalizer: (output, _keys, files, style) => {
    const begin = output.indexOf("\\begin{document}");
    if (begin < 0) return output;
    const re = /\\usepackage(\[[\s\S]*?\])?\{biblatex\}/g;
    let last: RegExpExecArray | undefined;
    for (let m = re.exec(output); m && m.index < begin; m = re.exec(output)) last = m;
    // Where point is once the package is seen to, as Org's buffer has it.
    let out = output;
    let point: number;
    if (!last) {
      // Inserted before \begin{document}, point kept before it.
      out = out.slice(0, begin) + `\\usepackage${packageOptions(text(e8.variable("org-cite-biblatex-options")), style)}{biblatex}\n` + out.slice(begin);
      point = begin;
    } else if (last[1] === undefined) {
      // After the first brace, as Org's search-forward finds it.
      const at = out.indexOf("{", last.index) + 1;
      const options = packageOptions(undefined, style);
      out = out.slice(0, at) + options + out.slice(at);
      point = at + options.length;
    } else {
      const at = last.index + "\\usepackage".length;
      const options = packageOptions(last[1], style);
      out = out.slice(0, at) + options + out.slice(at + last[1].length);
      point = at + options.length;
    }
    // The resources at the start of the next line.
    const eol = out.indexOf("\n", point);
    const lineStart = eol < 0 ? out.length : eol + 1;
    const resources = files.map((f) => `\\addbibresource${/^[a-zA-Z][-a-zA-Z0-9+.]*:\/\//.test(f) ? "[location=remote]" : ""}{${f}}`).join("\n") + "\n";
    return out.slice(0, lineStart) + resources + out.slice(lineStart);
  },
  citeStyles: () => listStyles(),
});
