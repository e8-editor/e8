// The natbib citation processor, after oc-natbib.el: citations exported
// to LaTeX as natbib's \citep, \citet and the rest, the bibliography as
// \bibliographystyle and \bibliography, and \usepackage{natbib} added to
// the preamble when it is not there.

import { type Node } from "org-element-ast";
import { getReferences, mainAffixes, registerProcessor } from "oc";
import { type Info, data } from "ox";

e8.defineVariable({ name: "org-cite-natbib-options", value: [], doc: "List of options added to \"natbib\" package: round, square, curly, angle, colon, comma, authoryear, numbers, super, sort, sort&compress, longnamesfirst, sectionbib or nonamebreak." });
e8.defineVariable({ name: "org-cite-natbib-bibliography-style", value: e8.intern("unsrtnat"), doc: "Default bibliography style." });

const trim = (s: string) => s.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
const symbolText = (v: unknown) => (typeof v === "symbol" ? e8.symbolName(v) : String(v));

/** The command for a style and variant, as org-cite-natbib--style-to-command. */
function styleToCommand([style, variant]: [string | undefined, string | undefined]): string {
  const v = (...names: string[]) => variant !== undefined && names.includes(variant);
  switch (style) {
    case "author":
    case "a":
      return v("caps", "c") ? "\\Citeauthor" : v("full", "f") ? "\\citeauthor*" : "\\citeauthor";
    case "noauthor":
    case "na":
      return v("bare", "b") ? "\\citeyear" : "\\citeyearpar";
    case "nocite":
    case "n":
      return "\\nocite";
    case "text":
    case "t":
      if (v("bare", "b")) return "\\citealt";
      if (v("caps", "c")) return "\\Citet";
      if (v("full", "f")) return "\\citet*";
      if (v("bare-caps", "bc")) return "\\Citealt";
      if (v("bare-full", "bf")) return "\\citealt*";
      if (v("caps-full", "cf")) return "\\Citet*";
      if (v("bare-caps-full", "bcf")) return "\\Citealt*";
      return "\\citet";
  }
  if (v("bare", "b")) return "\\citealp";
  if (v("caps", "c")) return "\\Citep";
  if (v("full", "f")) return "\\citep*";
  if (v("bare-caps", "bc")) return "\\Citealp";
  if (v("bare-full", "bf")) return "\\citealp*";
  if (v("caps-full", "cf")) return "\\Citep*";
  if (v("bare-caps-full", "bcf")) return "\\Citealp*";
  return "\\citep";
}

/** The optional arguments, prefix and suffix, as org-cite-natbib--build-optional-arguments. */
function optionalArguments(citation: Node, info: Info): string {
  const [prefix, suffix] = mainAffixes(citation);
  return (prefix ? `[${trim(data(prefix, info))}]` : "") + (suffix ? `[${trim(data(suffix, info))}]` : prefix ? "[]" : "");
}

registerProcessor("natbib", {
  exportBibliography: (_keys, files, style) =>
    `\\bibliographystyle{${style ?? symbolText(e8.variable("org-cite-natbib-bibliography-style"))}}\n` + `\\bibliography{${files.map((f) => f.replace(/\.[^./]*$/, "")).join(",")}}`,
  exportCitation: (citation, style, _backend, info) => styleToCommand(style) + optionalArguments(citation, info) + `{${getReferences(citation, true).join(",")}}`,
  exportFinalizer: (output) => {
    const begin = output.indexOf("\\begin{document}");
    if (begin < 0) return output;
    if (/\\usepackage(?:\[.*?\])?\{natbib\}/.test(output.slice(0, begin))) return output;
    const options = e8.variable("org-cite-natbib-options");
    const list = Array.isArray(options) ? options.map(symbolText) : [];
    return output.slice(0, begin) + `\\usepackage${list.length ? `[${list.join(",")}]` : ""}{natbib}\n` + output.slice(begin);
  },
  citeStyles: [
    [["author", "a"], ["caps", "a"], ["full", "f"]],
    [["noauthor", "na"], ["bare", "b"]],
    [["text", "t"], ["bare", "b"], ["caps", "c"], ["full", "f"], ["bare-caps", "bc"], ["bare-full", "bf"], ["caps-full", "cf"], ["bare-caps-full", "bcf"]],
    [["nil"], ["bare", "b"], ["caps", "c"], ["full", "f"], ["bare-caps", "bc"], ["bare-full", "bf"], ["caps-full", "cf"], ["bare-caps-full", "bcf"]],
  ],
});
