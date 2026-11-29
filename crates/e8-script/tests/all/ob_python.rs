//! Python and SQLite source blocks, ob-python.ts and ob-sqlite.ts: what the
//! Emacs oracle cannot drive, sessions, failing programs' error output and
//! the agent's permission, each expected result what Emacs 30's Org gives
//! on the same text, with org-babel-python-command "python3".

use e8_core::{Editor, Value};
use e8_script::Scripting;

fn org(text: &str) -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    ed.window_buffer_mut().set_text(text);
    ed.call("org-mode", vec![]).unwrap();
    ed.set_variable("org-confirm-babel-evaluate", Value::Bool(false));
    ed.set_variable("org-babel-python-command", Value::Str("python3".into()));
    // CSV rows ending in a newline whatever SQLite's version (3.54 ends
    // them in CRLF, which Org keeps), as the oracle's SQLite cases have it.
    ed.set_variable("org-babel-sqlite3-command", Value::Str(r#"bash -c 'set -o pipefail; sqlite3 "$@" | tr -d "\r"' sqlite3"#.into()));
    ed.window_buffer_mut().set_point(0);
    (ed, scripting)
}

fn text(ed: &Editor) -> String {
    let b = ed.window_buffer();
    b.slice(0..b.len())
}

fn buffer_text(ed: &Editor, name: &str) -> String {
    let b = &ed.buffers()[ed.find_buffer(name).unwrap()];
    b.slice(0..b.len())
}

/// Runs C-c C-c on each block from the first, as a person would one after the other.
fn run_each(ed: &mut Editor) {
    let mut from = 0;
    while let Some(at) = text(ed)[from..].find("#+begin_src").map(|i| i + from) {
        let chars = text(ed)[..at].chars().count();
        ed.window_buffer_mut().set_point(chars);
        ed.press("C-c C-c").unwrap();
        from = at + 1;
    }
}

#[test]
fn blocks_in_a_session_share_its_python() {
    let (mut ed, _s) = org(
        "#+begin_src python :session zzpy1 :results output\nx = 5\nprint(x)\n#+end_src\n\n\
         #+begin_src python :session zzpy1\nx * 2\n#+end_src\n\n\
         #+begin_src python :session zzpy1\ny = [[1, 2], [3, 4]]\ny\n#+end_src\n\n\
         #+begin_src python :session zzpy1 :var z=7 :results output\nprint(x + z)\n#+end_src\n\n\
         #+begin_src python :session zzpy1 :return x\nx = 11\n#+end_src\n\n\
         #+begin_src python :session zzpy1\nx = 1\n#+end_src\n",
    );
    run_each(&mut ed);
    assert_eq!(
        text(&ed),
        "#+begin_src python :session zzpy1 :results output\nx = 5\nprint(x)\n#+end_src\n\n#+RESULTS:\n: 5\n\n\
         #+begin_src python :session zzpy1\nx * 2\n#+end_src\n\n#+RESULTS:\n: 10\n\n\
         #+begin_src python :session zzpy1\ny = [[1, 2], [3, 4]]\ny\n#+end_src\n\n#+RESULTS:\n| 1 | 2 |\n| 3 | 4 |\n\n\
         #+begin_src python :session zzpy1 :var z=7 :results output\nprint(x + z)\n#+end_src\n\n#+RESULTS:\n: 12\n\n\
         #+begin_src python :session zzpy1 :return x\nx = 11\n#+end_src\n\n#+RESULTS:\n: 11\n\n\
         #+begin_src python :session zzpy1\nx = 1\n#+end_src\n\n#+RESULTS:\n: None\n",
    );
    // The session's Python runs in *zzpy1*, its prompts and Babel's end marks there as in Emacs's.
    let session = buffer_text(&ed, "*zzpy1*");
    assert!(session.ends_with("\n5\norg_babel_python_eoe\n>>> \norg_babel_python_eoe\n>>> \norg_babel_python_eoe\n>>> \n12\norg_babel_python_eoe\n>>> \norg_babel_python_eoe\n>>> \norg_babel_python_eoe\n>>> "), "{session:?}");
}

#[test]
fn a_session_with_no_name_is_python_s_own() {
    let (mut ed, _s) = org("#+begin_src python :session\n\"default\"\n#+end_src\n");
    ed.press("C-c C-c").unwrap();
    assert_eq!(text(&ed), "#+begin_src python :session\n\"default\"\n#+end_src\n\n#+RESULTS:\n: default\n");
    assert!(ed.find_buffer("*Python*").is_some());
}

#[test]
fn an_error_in_a_session_keeps_what_was_printed_before_it() {
    let (mut ed, _s) = org(
        "#+begin_src python :session zzpy2 :results output\nprint(\"before\")\nraise ValueError(\"bad\")\n#+end_src\n\n\
         #+begin_src python :session zzpy2\n1/0\n#+end_src\n\n\
         #+begin_src python :session zzpy2\n\"still here\"\n#+end_src\n",
    );
    run_each(&mut ed);
    assert_eq!(
        text(&ed),
        "#+begin_src python :session zzpy2 :results output\nprint(\"before\")\nraise ValueError(\"bad\")\n#+end_src\n\n#+RESULTS:\n: before\n\n\
         #+begin_src python :session zzpy2\n1/0\n#+end_src\n\n#+RESULTS:\n\n\
         #+begin_src python :session zzpy2\n\"still here\"\n#+end_src\n\n#+RESULTS:\n: still here\n",
    );
    // The traceback is in the session's buffer, after Babel's end mark.
    let session = buffer_text(&ed, "*zzpy2*");
    assert!(session.contains("org_babel_python_eoe\nTraceback (most recent call last):\n"), "{session:?}");
    assert!(session.contains("ZeroDivisionError: division by zero\n>>> "), "{session:?}");
}

#[test]
fn code_longer_than_a_terminal_line_reaches_the_session() {
    let long = "a".repeat(1100);
    let (mut ed, _s) = org(&format!(
        "#+begin_src python :session zzpy3\nx = \"{long}\"\nlen(x)\n#+end_src\n\n#+begin_src python :session zzpy3 :results output\nprint(x[:3])\n#+end_src\n"
    ));
    run_each(&mut ed);
    assert_eq!(
        text(&ed),
        format!(
            "#+begin_src python :session zzpy3\nx = \"{long}\"\nlen(x)\n#+end_src\n\n#+RESULTS:\n: 1100\n\n\
             #+begin_src python :session zzpy3 :results output\nprint(x[:3])\n#+end_src\n\n#+RESULTS:\n: aaa\n"
        )
    );
}

#[test]
fn a_failing_block_shows_python_s_traceback() {
    let (mut ed, _s) = org(
        "#+begin_src python :results output\nprint(\"out\")\nraise ValueError(\"bad\")\n#+end_src\n\n#+begin_src python\nreturn 1/0\n#+end_src\n",
    );
    // Each run empties the error buffer first, so look after each.
    ed.press("C-c C-c").unwrap();
    assert_eq!(
        buffer_text(&ed, "*Org-Babel Error Output*"),
        "Traceback (most recent call last):\n  File \"<stdin>\", line 2, in <module>\nValueError: bad\n[ Babel evaluation exited with code 1 ]"
    );
    assert!(ed.messages().iter().any(|m| m == "Babel evaluation exited with code 1"));
    let at = text(&ed).rfind("#+begin_src").unwrap();
    let chars = text(&ed)[..at].chars().count();
    ed.window_buffer_mut().set_point(chars);
    ed.press("C-c C-c").unwrap();
    // The lines are the wrapper's, which is Org's: main() is called on line 44.
    assert_eq!(
        buffer_text(&ed, "*Org-Babel Error Output*"),
        "Traceback (most recent call last):\n  File \"<stdin>\", line 44, in <module>\n  File \"<stdin>\", line 42, in main\nZeroDivisionError: division by zero\n[ Babel evaluation exited with code 1 ]"
    );
    assert_eq!(
        text(&ed),
        "#+begin_src python :results output\nprint(\"out\")\nraise ValueError(\"bad\")\n#+end_src\n\n#+RESULTS:\n: out\n\n#+begin_src python\nreturn 1/0\n#+end_src\n\n#+RESULTS:\n"
    );
}

#[test]
fn an_agent_needs_approval_to_run_a_python_block() {
    let (mut ed, _s) = org("#+begin_src python\nreturn 1\n#+end_src\n");
    ed.set_agent_acting(true);
    let _ = ed.press("C-c C-c");
    assert!(ed.permission_requested());
    assert_eq!(text(&ed), "#+begin_src python\nreturn 1\n#+end_src\n");
}

#[test]
fn an_agent_needs_approval_to_send_code_to_a_running_session() {
    let (mut ed, _s) = org(
        "#+begin_src python :session zzpy4 :results output\nprint('first')\n#+end_src\n\n#+begin_src python :session zzpy4 :results output\nprint('second')\n#+end_src\n",
    );
    ed.press("C-c C-c").unwrap();
    assert!(text(&ed).contains("#+RESULTS:\n: first\n"));
    let python = buffer_text(&ed, "*zzpy4*");
    // Python runs already; the second block would only send code to it.
    ed.set_agent_acting(true);
    let at = text(&ed).rfind("#+begin_src").unwrap();
    let chars = text(&ed)[..at].chars().count();
    ed.window_buffer_mut().set_point(chars);
    let _ = ed.press("C-c C-c");
    assert!(ed.permission_requested());
    assert!(!text(&ed).contains("second')\n#+end_src\n\n#+RESULTS:"));
    assert_eq!(buffer_text(&ed, "*zzpy4*"), python, "nothing was sent to Python");
}

#[test]
fn preparing_a_session_assigns_the_variables_at_its_prompt() {
    let (mut ed, s) = org("#+begin_src python :session zzpy5\nq * 2\n#+end_src\n");
    let buffer = s
        .eval_expression(&mut ed, r#"(e8.require("ob-python"), e8.funcall("org-babel-prep-session:python", "zzpy5", [[":var", ["q", 21]]]))"#)
        .unwrap();
    assert_eq!(buffer.to_string(), "\"*zzpy5*\"");
    assert!(buffer_text(&ed, "*zzpy5*").ends_with(">>> q=21\n>>> "), "{:?}", buffer_text(&ed, "*zzpy5*"));
    ed.press("C-c C-c").unwrap();
    assert_eq!(text(&ed), "#+begin_src python :session zzpy5\nq * 2\n#+end_src\n\n#+RESULTS:\n: 42\n");
}

#[test]
fn a_session_whose_python_died_starts_a_new_one_with_babel_s_setup() {
    let (mut ed, s) = org("#+begin_src python :session zzpy6\nx = 1\nx\n#+end_src\n\n#+begin_src python :session zzpy6\n'x' in globals()\n#+end_src\n");
    ed.press("C-c C-c").unwrap();
    assert!(text(&ed).contains("#+RESULTS:\n: 1\n"));
    s.eval_expression(&mut ed, r#"(() => { const p = e8.getBufferProcess("*zzpy6*"); e8.deleteProcess(p); while (e8.processLiveP(p)) e8.acceptProcessOutput(undefined, 0.05); })()"#)
        .unwrap();
    let at = text(&ed).rfind("#+begin_src").unwrap();
    let chars = text(&ed)[..at].chars().count();
    ed.window_buffer_mut().set_point(chars);
    ed.press("C-c C-c").unwrap();
    // A new Python, which has no x, as Emacs's run-python starts one.
    assert_eq!(
        text(&ed),
        "#+begin_src python :session zzpy6\nx = 1\nx\n#+end_src\n\n#+RESULTS:\n: 1\n\n#+begin_src python :session zzpy6\n'x' in globals()\n#+end_src\n\n#+RESULTS:\n: False\n"
    );
}

#[test]
fn a_plot_is_linked_not_read() {
    // A stand-in for matplotlib's figure, writing bytes that are no text, as a PNG's are.
    let dir = tempfile::tempdir().unwrap();
    let plot = dir.path().join("plot.png");
    let plot2 = dir.path().join("plot2.png");
    let figure = "class F:\n    def savefig(self, f):\n        open(f, 'wb').write(bytes([0xff, 0xfe, 0x00, 0x89]))\n";
    let text0 = format!(
        "#+begin_src python :results value graphics file :file {}\n{figure}return F()\n#+end_src\n\n\
         #+begin_src python :session zzpy7 :results value graphics file :file {}\n{figure}F()\n#+end_src\n",
        plot.display(),
        plot2.display()
    );
    let (mut ed, _s) = org(&text0);
    run_each(&mut ed);
    assert_eq!(
        text(&ed),
        format!(
            "#+begin_src python :results value graphics file :file {p}\n{figure}return F()\n#+end_src\n\n#+RESULTS:\n[[file:{p}]]\n\n\
             #+begin_src python :session zzpy7 :results value graphics file :file {p2}\n{figure}F()\n#+end_src\n\n#+RESULTS:\n[[file:{p2}]]\n",
            p = plot.display(),
            p2 = plot2.display()
        )
    );
    assert_eq!(std::fs::read(&plot).unwrap(), [0xff, 0xfe, 0x00, 0x89]);
    assert_eq!(std::fs::read(&plot2).unwrap(), [0xff, 0xfe, 0x00, 0x89]);
}

#[test]
fn a_sqlite_table_s_csv_file_is_deleted_after_the_run() {
    let dir = tempfile::tempdir().unwrap();
    let (mut ed, _s) = org(
        "#+name: tbl\n| 1 |\n| 2 |\n\n#+begin_src sqlite :var data=tbl\ncreate table t(n);\n.mode csv\n.import $data t\nselect sum(n) from t;\n#+end_src\n",
    );
    ed.set_variable("temporary-file-directory", Value::Str(format!("{}/", dir.path().display())));
    run_each(&mut ed);
    assert!(text(&ed).ends_with("#+RESULTS:\n: 3\n"), "{}\n{:?}", text(&ed), ed.echo());
    let left: Vec<_> = std::fs::read_dir(dir.path()).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert!(left.is_empty(), "{left:?}");
}

#[test]
fn a_failing_sqlite_block_shows_its_error_and_keeps_what_it_printed() {
    let (mut ed, _s) = org("#+begin_src sqlite\nselect 1;\nselect * from nosuch;\n#+end_src\n");
    ed.press("C-c C-c").unwrap();
    assert_eq!(text(&ed), "#+begin_src sqlite\nselect 1;\nselect * from nosuch;\n#+end_src\n\n#+RESULTS:\n: 1\n");
    assert_eq!(
        buffer_text(&ed, "*Org-Babel Error Output*"),
        "Parse error near line 3: no such table: nosuch\n[ Babel evaluation exited with code 1 ]"
    );
}

#[test]
fn an_agent_needs_approval_to_run_a_sqlite_block() {
    let (mut ed, _s) = org("#+begin_src sqlite\nselect 1;\n#+end_src\n");
    ed.set_agent_acting(true);
    let _ = ed.press("C-c C-c");
    assert!(ed.permission_requested());
    assert_eq!(text(&ed), "#+begin_src sqlite\nselect 1;\n#+end_src\n");
}

#[test]
fn sqlite_has_no_sessions() {
    let (mut ed, s) = org("");
    let err = s.eval_expression(&mut ed, r#"(e8.require("ob-sqlite"), e8.funcall("org-babel-prep-session:sqlite", "s", []))"#).unwrap_err();
    assert!(err.to_string().contains("SQLite sessions not yet implemented"), "{err}");
}
