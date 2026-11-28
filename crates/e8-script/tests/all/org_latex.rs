//! Org's LaTeX and Beamer export, ox-latex and ox-beamer: what the
//! oracle's cases in `org-export-latex.json` cannot show, as the
//! dispatcher's keys, files written, PDFs made by pdflatex through the
//! agent's permission, publishing, a region converted and a class whose
//! sectioning is a function. Each expected text is what Emacs 30's Org 9.7
//! exports from the same document.

use e8_core::{Editor, Value};
use e8_script::Scripting;

use crate::driven::Driven;

fn editor() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    ed.set_variable("user-full-name", Value::Str("A. Writer".into()));
    ed.set_variable("org-export-timestamp-file", Value::Bool(false));
    ed.set_variable("org-export-creator-string", Value::Str("Org Test".into()));
    ed.set_variable("org-export-copy-to-kill-ring", Value::Bool(false));
    ed.set_variable("e8--export-sequential-references", Value::Bool(true));
    (ed, scripting)
}

fn org(text: &str) -> (Editor, Scripting) {
    let (mut ed, s) = editor();
    ed.window_buffer_mut().set_text(text);
    ed.call("org-mode", vec![]).unwrap();
    (ed, s)
}

fn text(ed: &Editor) -> String {
    let b = ed.window_buffer();
    b.slice(0..b.len())
}

/// A visited Org file in a directory of its own.
fn visit(name: &str, contents: &str) -> (tempfile::TempDir, Editor, Scripting) {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().canonicalize().unwrap().join(name);
    std::fs::write(&file, contents).unwrap();
    let (mut ed, s) = editor();
    ed.call("find-file", vec![e8_core::Arg::Str(file.display().to_string())]).unwrap();
    (dir, ed, s)
}

/// Whether a TeX installation can make PDFs here: pdflatex and the packages
/// `few_packages` keeps, and with `beamer`, the beamer class.
fn tex_installed(beamer: bool) -> bool {
    let ok = std::process::Command::new("pdflatex").arg("--version").output().is_ok_and(|o| o.status.success());
    let has = |file: &str| std::process::Command::new("kpsewhich").arg(file).output().is_ok_and(|o| o.status.success() && !o.stdout.is_empty());
    ok && ["inputenc.sty", "fontenc.sty", "graphicx.sty", "amsmath.sty", "hyperref.sty"].iter().all(|f| has(f)) && (!beamer || has("beamer.cls"))
}

/// Only the default packages a small TeX installation has, as not every
/// one has wrapfig, rotating, capt-of and the rest.
fn few_packages(ed: &mut Editor, s: &Scripting) {
    s.eval_expression(
        ed,
        r#"e8.setVariable("org-latex-default-packages-alist", [["AUTO", "inputenc", true, ["pdflatex"]], ["T1", "fontenc", true, ["pdflatex"]], ["", "graphicx", true], ["", "amsmath", true], ["", "hyperref", false]])"#,
    )
    .unwrap();
}

/// What the LaTeX compiler wrote, in its log buffer.
fn log(ed: &mut Editor) -> String {
    let Some(id) = ed.find_buffer("*Org PDF LaTeX Output*") else { return "(no log buffer)".into() };
    let b = &ed.buffers()[id];
    b.slice(0..b.len())
}

/// The end of the compiler's log, where its error is, for a failure's message.
fn log_tail(ed: &mut Editor) -> String {
    let log = log(ed);
    log.chars().rev().take(1500).collect::<Vec<_>>().into_iter().rev().collect()
}

/// The preamble every default export starts with, up to \author.
const PREAMBLE: &str = "% Intended LaTeX compiler: pdflatex\n\\documentclass[11pt]{article}\n\\usepackage[utf8]{inputenc}\n\\usepackage[T1]{fontenc}\n\\usepackage{graphicx}\n\\usepackage{longtable}\n\\usepackage{wrapfig}\n\\usepackage{rotating}\n\\usepackage[normalem]{ulem}\n\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{capt-of}\n\\usepackage{hyperref}\n";

fn hypersetup(title: &str) -> String {
    format!("\\hypersetup{{\n pdfauthor={{A. Writer}},\n pdftitle={{{title}}},\n pdfkeywords={{}},\n pdfsubject={{}},\n pdfcreator={{Org Test}}, \n pdflang={{English}}}}\n")
}

#[test]
fn the_dispatcher_exports_to_a_latex_buffer() {
    let (mut ed, _s) = org("#+TITLE: T\n#+OPTIONS: toc:nil\n* One\nText with *bold*.\n");
    ed.press("C-c C-e l L").unwrap();
    assert_eq!(ed.window_buffer().name, "*Org LATEX Export*");
    let expected = format!(
        "{PREAMBLE}\\author{{A. Writer}}\n\\date{{\\today}}\n\\title{{T}}\n{}\\begin{{document}}\n\n\\maketitle\n\\section{{One}}\n\\label{{sec:org0000001}}\nText with \\textbf{{bold}}.\n\\end{{document}}",
        hypersetup("T")
    );
    assert_eq!(text(&ed), expected);
}

#[test]
fn the_dispatcher_offers_latex_and_beamer_once_loaded() {
    let d = Driven::new("e8.require(\"ox-beamer\");");
    d.with(|ed| {
        ed.set_variable("user-full-name", Value::Str("A. Writer".into()));
        ed.set_variable("e8--export-sequential-references", Value::Bool(true));
        ed.window_buffer_mut().set_text("* One\n");
        ed.call("org-mode", vec![]).unwrap();
    });
    // The help lists LaTeX's entries under [l], Beamer's after them, as Org sorts them.
    d.press("C-c C-e");
    let help = d.with(|ed| {
        let id = ed.find_buffer("*Org Export Dispatcher*").unwrap();
        let b = &ed.buffers()[id];
        b.slice(0..b.len())
    });
    // Two to a line, the first in 26 columns, as Org's "    [%s] %-26s[%s] %s\n".
    let line = |a: (&str, &str), b: (&str, &str)| format!("    [{}] {:<26}[{}] {}\n", a.0, a.1, b.0, b.1);
    let menu = "\n[l] Export to LaTeX\n".to_string()
        + &line(("L", "As LaTeX buffer"), ("l", "As LaTeX file"))
        + &line(("p", "As PDF file"), ("o", "As PDF file and open"))
        + &line(("B", "As LaTeX buffer (Beamer)"), ("b", "As LaTeX file (Beamer)"))
        + &line(("P", "As PDF file (Beamer)"), ("O", "As PDF file and open (Beamer)"));
    assert!(help.contains(&menu), "{help}");
    d.press("l B");
    assert_eq!(d.buffer_name(), "*Org BEAMER Export*");
    assert!(d.text().contains("\\begin{frame}[label={sec:org0000001}]{One}\n\\end{frame}\n"), "{}", d.text());
}

#[test]
fn exporting_to_a_latex_file_writes_it_beside_the_org_file() {
    let (dir, mut ed, _s) = visit("notes.org", "#+OPTIONS: toc:nil author:nil\n* Note\nBody.\n");
    ed.press("C-c C-e l l").unwrap();
    let tex = std::fs::read_to_string(dir.path().join("notes.tex")).unwrap();
    // As Emacs writes it, with a newline at the end.
    let expected = format!(
        "{PREAMBLE}\\date{{\\today}}\n\\title{{}}\n{}\\begin{{document}}\n\n\\section{{Note}}\n\\label{{sec:org0000001}}\nBody.\n\\end{{document}}\n",
        hypersetup("")
    );
    assert_eq!(tex, expected);
}

#[test]
fn exporting_to_pdf_runs_the_compiler_and_cleans_up() {
    if !tex_installed(false) {
        eprintln!("pdflatex is not installed: skipped");
        return;
    }
    let (dir, mut ed, s) = visit("paper.org", "#+TITLE: Paper\n#+OPTIONS: toc:nil\n* Section\nSome $x^2$ text.\n");
    few_packages(&mut ed, &s);
    ed.press("C-c C-e l p").unwrap();
    let pdf = std::fs::read(dir.path().join("paper.pdf")).unwrap_or_else(|e| panic!("{e}: {:?}\n{}", ed.messages(), log_tail(&mut ed)));
    assert!(pdf.starts_with(b"%PDF"));
    assert!(dir.path().join("paper.tex").exists());
    // The log files are gone, as org-latex-remove-logfiles has it.
    for ext in ["aux", "log", "out"] {
        assert!(!dir.path().join(format!("paper.{ext}")).exists(), "paper.{ext} is left");
    }
    // What pdflatex wrote, in its log buffer.
    let log = log(&mut ed);
    assert!(log.contains("pdfTeX"), "{log}");
    assert!(ed.messages().iter().any(|m| m == "Processing LaTeX file paper.tex..."), "{:?}", ed.messages());
}

#[test]
fn an_agent_needs_approval_to_run_the_latex_compiler() {
    let (dir, mut ed, _s) = visit("paper.org", "#+OPTIONS: toc:nil\nText.\n");
    ed.set_agent_acting(true);
    // Writing the .tex file is asked first.
    let _ = ed.call("org-latex-export-to-pdf", vec![]);
    let write = ed.take_permission_request().expect("writing the file is asked");
    assert!(write.starts_with("write ") && write.ends_with("paper.tex"), "{write}");
    ed.allow_effect(&write);
    // Then running the compiler, which the agent may not do without the user.
    let err = ed.call("org-latex-export-to-pdf", vec![]).unwrap_err().to_string();
    assert!(err.contains("Needs the user's approval"), "{err}");
    let run = ed.take_permission_request().expect("running the compiler is asked");
    // pdflatex three times, or latexmk where it is installed, as org-latex-pdf-process's default.
    assert!(run.starts_with("run ") && run.contains("paper.tex") && (run.contains("pdflatex") || run.contains("latexmk")), "{run}");
    assert!(dir.path().join("paper.tex").exists());
    assert!(!dir.path().join("paper.pdf").exists());
}

#[test]
fn beamer_exports_to_pdf() {
    if !tex_installed(true) {
        eprintln!("pdflatex or beamer is not installed: skipped");
        return;
    }
    let (dir, mut ed, s) = visit("slides.org", "#+TITLE: S\n#+OPTIONS: toc:nil\n* Frame\nHello.\n");
    // As Emacs exports it.
    s.eval_expression(&mut ed, "e8.call(\"org-beamer-export-as-latex\")").unwrap();
    let expected = "% Intended LaTeX compiler: pdflatex\n\\documentclass[presentation]{beamer}\n\\usepackage[utf8]{inputenc}\n\\usepackage[T1]{fontenc}\n\\usepackage{graphicx}\n\\usepackage{longtable}\n\\usepackage{wrapfig}\n\\usepackage{rotating}\n\\usepackage[normalem]{ulem}\n\\usepackage{amsmath}\n\\usepackage{amssymb}\n\\usepackage{capt-of}\n\\usepackage{hyperref}\n\\usetheme{default}\n\\author{A. Writer}\n\\date{\\today}\n\\title{S}\n".to_string()
        + &hypersetup("S")
        + "\\begin{document}\n\n\\maketitle\n\\begin{frame}[label={sec:org0000001}]{Frame}\nHello.\n\\end{frame}\n\\end{document}";
    assert_eq!(text(&ed), expected);
    ed.press("C-x o").unwrap();
    few_packages(&mut ed, &s);
    ed.press("C-c C-e l P").unwrap();
    let pdf = std::fs::read(dir.path().join("slides.pdf")).unwrap_or_else(|e| panic!("{e}: {:?}\n{}", ed.messages(), log_tail(&mut ed)));
    assert!(pdf.starts_with(b"%PDF"));
}

#[test]
fn a_project_publishes_to_latex() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::write(root.join("page.org"), "#+TITLE: Page\n#+OPTIONS: toc:nil\n* Part\nBody.\n").unwrap();
    let (mut ed, s) = editor();
    ed.set_variable("org-publish-timestamp-directory", Value::Str(format!("{}/ts/", root.display())));
    s.eval_expression(
        &mut ed,
        &format!(
            "(e8.setVariable(\"org-publish-project-alist\", [[\"tex\", \":base-directory\", \"{0}/\", \":publishing-directory\", \"{0}/out/\", \":publishing-function\", \"org-latex-publish-to-latex\"]]), e8.call(\"org-publish\", \"tex\", true))",
            root.display()
        ),
    )
    .unwrap();
    let tex = std::fs::read_to_string(root.join("out/page.tex")).unwrap();
    let expected = format!(
        "{PREAMBLE}\\author{{A. Writer}}\n\\date{{\\today}}\n\\title{{Page}}\n{}\\begin{{document}}\n\n\\maketitle\n\\section{{Part}}\n\\label{{sec:org0000001}}\nBody.\n\\end{{document}}\n",
        hypersetup("Page")
    );
    assert_eq!(tex, expected);
}

#[test]
fn a_project_publishes_to_pdf_compiled_beside_its_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::write(root.join("page.org"), "#+TITLE: Page\n#+OPTIONS: toc:nil\nBody.\n").unwrap();
    let (mut ed, s) = editor();
    ed.set_variable("org-publish-timestamp-directory", Value::Str(format!("{}/ts/", root.display())));
    // The compiler says where it runs, as pdflatex finds a document's images from there.
    fake_compiler(&mut ed, &s, "This is pdfTeX, Version 3.14\\n");
    s.eval_expression(&mut ed, "e8.setVariable(\"org-latex-pdf-process\", [\"pwd > %b.cwd; cp %f %b.pdf\"])").unwrap();
    s.eval_expression(
        &mut ed,
        &format!(
            "(e8.setVariable(\"org-publish-project-alist\", [[\"pdf\", \":base-directory\", \"{0}/\", \":publishing-directory\", \"{0}/out/\", \":publishing-function\", \"org-latex-publish-to-pdf\"]]), e8.call(\"org-publish\", \"pdf\", true))",
            root.display()
        ),
    )
    .unwrap();
    assert!(root.join("out/page.pdf").exists());
    assert_eq!(std::fs::read_to_string(root.join("page.cwd")).unwrap().trim_end(), root.display().to_string());
}

#[test]
fn a_region_is_converted_to_latex_in_place() {
    let (mut ed, _s) = org("Before.\n*bold* and /it/\n- a\n- b\nAfter.\n");
    ed.window_buffer_mut().set_point(8);
    ed.press("C-SPC C-n C-n C-n").unwrap();
    ed.call("org-latex-convert-region-to-latex", vec![]).unwrap();
    assert_eq!(text(&ed), "Before.\n\\textbf{bold} and \\emph{it}\n\\begin{itemize}\n\\item a\n\\item b\n\\end{itemize}\nAfter.\n");
}

#[test]
fn org_beamer_mode_sets_a_heading_s_environment() {
    let d = Driven::new("");
    d.with(|ed| {
        ed.window_buffer_mut().set_text("* Slide\nText.\n");
        ed.call("org-mode", vec![]).unwrap();
    });
    // Autoloaded, as Org's is.
    d.mx("org-beamer-mode");
    assert_eq!(d.variable("org-beamer-mode").as_deref(), Some("true"), "{:?}", d.message());
    d.press("C-c C-b");
    d.type_text("frame\n");
    let t = d.text();
    assert!(t.contains(":B_frame:"), "{t}");
    assert!(t.contains(":PROPERTIES:\n:BEAMER_env: frame\n:END:\n"), "{t}");
    // Nothing removes it again.
    d.press("C-c C-b RET");
    let t = d.text();
    assert!(!t.contains("B_frame") && !t.contains("BEAMER_env"), "{t}");
}

#[test]
fn a_class_s_sectioning_can_be_a_function() {
    let (mut ed, s) = org("#+LATEX_CLASS: fn\n#+OPTIONS: toc:nil author:nil num:1\n* A\n** B\ntext\n");
    // As (defun e8-test-sections (level numbered) ...) and ("fn" "\\documentclass{report}" e8-test-sections) in Lisp.
    s.eval_expression(
        &mut ed,
        "(e8.require(\"ox-latex\"), \
         e8.defun(\"e8-test-sections\", (level, numbered) => `\\\\${[\"chapter\", \"section\", \"subsection\"][level - 1]}${numbered ? \"\" : \"*\"}{%s}`), \
         e8.setVariable(\"org-latex-classes\", [[\"fn\", \"\\\\documentclass{report}\", \"e8-test-sections\"], ...e8.variable(\"org-latex-classes\")]))",
    )
    .unwrap();
    ed.call("org-latex-export-as-latex", vec![]).unwrap();
    let expected = PREAMBLE.replace("\\documentclass[11pt]{article}", "\\documentclass{report}")
        + "\\setcounter{secnumdepth}{1}\n\\date{\\today}\n\\title{}\n"
        + &hypersetup("")
        + "\\begin{document}\n\n\\chapter{A}\n\\label{sec:org0000002}\n\\section*{B}\n\\label{sec:org0000001}\ntext\n\\end{document}";
    assert_eq!(text(&ed), expected);
}

/// A PDF "made" by a shell command that writes LOG as a TeX run's output
/// and copies the .tex file, so no TeX installation is needed.
fn fake_compiler(ed: &mut Editor, s: &Scripting, log: &str) {
    ed.set_variable("shell-file-name", Value::Str("/bin/sh".into()));
    s.eval_expression(ed, &format!("e8.setVariable(\"org-latex-pdf-process\", [{:?}])", format!("printf '{log}'; cp %f %b.pdf"))).unwrap();
}

fn exists(dir: &tempfile::TempDir, name: &str) -> bool {
    dir.path().join(name).exists()
}

#[test]
fn no_log_file_extensions_delete_nothing() {
    let (dir, mut ed, s) = visit("paper.org", "#+OPTIONS: toc:nil\nText.\n");
    std::fs::write(dir.path().join("paper.log"), "old log\n").unwrap();
    std::fs::write(dir.path().join("mypaper.bib"), "@book{x}\n").unwrap();
    fake_compiler(&mut ed, &s, "This is pdfTeX, Version 3.14\\n");
    ed.set_variable("org-latex-remove-logfiles", Value::Bool(true));
    // Org's (regexp-opt nil) matches no file, so none goes.
    s.eval_expression(&mut ed, "e8.setVariable(\"org-latex-logfiles-extensions\", [])").unwrap();
    ed.call("org-latex-export-to-pdf", vec![]).unwrap();
    for name in ["paper.org", "paper.tex", "paper.pdf", "paper.log", "mypaper.bib"] {
        assert!(exists(&dir, name), "{name} was deleted");
    }
    // With Org's extensions, only the log goes.
    s.eval_expression(&mut ed, "e8.setVariable(\"org-latex-logfiles-extensions\", [\"aux\", \"log\"])").unwrap();
    ed.call("org-latex-export-to-pdf", vec![]).unwrap();
    assert!(!exists(&dir, "paper.log"));
    for name in ["paper.org", "paper.tex", "paper.pdf", "mypaper.bib"] {
        assert!(exists(&dir, name), "{name} was deleted");
    }
}

#[test]
fn warnings_are_looked_for_after_a_unicode_error_as_org_does() {
    let (_dir, mut ed, s) = visit("paper.org", "#+OPTIONS: toc:nil\nText.\n");
    // A Unicode error alone is no warning: Org looks for them after its line.
    fake_compiler(&mut ed, &s, "This is pdfTeX, Version 3.14\\n! Package inputenc Error: Unicode character x\\n");
    ed.call("org-latex-export-to-pdf", vec![]).unwrap();
    assert!(ed.messages().iter().any(|m| m == "PDF file produced."), "{:?}", ed.messages());
    // Another error is one.
    fake_compiler(&mut ed, &s, "This is pdfTeX, Version 3.14\\n! Undefined control sequence.\\n");
    ed.call("org-latex-export-to-pdf", vec![]).unwrap();
    let warnings = s.eval_expression(&mut ed, "e8.withCurrentBuffer('*Warnings*', () => e8.bufferText(e8.pointMin(), e8.pointMax()))").unwrap();
    assert!(warnings.contains("PDF file produced with errors."), "{warnings}");
}

#[test]
fn a_file_name_beyond_the_basic_plane_is_quoted_for_the_shell_whole() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    std::fs::write(root.join("notes📄.txt"), "x\n").unwrap();
    std::fs::write(root.join("here.org"), "").unwrap();
    let (mut ed, s) = editor();
    // In a buffer whose directory is that one, as a command run from it is.
    ed.call("find-file", vec![e8_core::Arg::Str(root.join("here.org").display().to_string())]).unwrap();
    ed.set_variable("shell-file-name", Value::Str("/bin/sh".into()));
    let out = s.eval_expression(&mut ed, "e8.funcall(\"org-compile-file\", \"notes📄.txt\", [\"cp %f %b.out\"], \"out\")").unwrap();
    assert_eq!(out, "\"notes📄.out\"");
    assert_eq!(std::fs::read_to_string(root.join("notes📄.out")).unwrap(), "x\n");
}

#[test]
fn a_long_source_block_exports_with_listings() {
    // More lines than an engine passes as arguments to one call.
    let code: String = (0..150_000).map(|i| format!("x{i}\n")).collect();
    let (mut ed, s) = org(&format!("#+OPTIONS: toc:nil author:nil\n#+BEGIN_SRC sh\n{code}#+END_SRC\n"));
    // Babel's own reading of the block (ob-core's blockBody) is not LaTeX's to test.
    ed.set_variable("org-export-use-babel", Value::Bool(false));
    s.eval_expression(&mut ed, "e8.setVariable(\"org-latex-src-block-backend\", e8.intern(\"listings\"))").unwrap();
    ed.call("org-latex-export-as-latex", vec![]).unwrap();
    let t = text(&ed);
    assert!(t.contains("\\begin{lstlisting}[language=sh,numbers=none]\nx0\nx1\n"), "{}", &t[..t.len().min(2000)]);
    assert!(t.contains("x149999\n\\end{lstlisting}"));
}

#[test]
fn a_backend_that_will_not_load_leaves_the_others_in_the_dispatcher() {
    let (mut ed, s) = org("#+OPTIONS: toc:nil author:nil\n* One\n");
    s.eval_expression(&mut ed, "e8.setVariable(\"org-export-backends\", [e8.intern(\"ascii\"), e8.intern(\"nosuch\")])").unwrap();
    ed.press("C-c C-e t A").unwrap();
    assert_eq!(ed.window_buffer().name, "*Org ASCII Export*");
    assert!(ed.messages().iter().any(|m| m.starts_with("Cannot load the nosuch export backend")), "{:?}", ed.messages());
}
