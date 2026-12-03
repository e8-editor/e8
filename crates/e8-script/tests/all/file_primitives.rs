//! The file primitives scripts call: handlers in file-name-handler-alist,
//! lock files, and the predicates and names Emacs gives Lisp.

use crate::driven::Driven;
use e8_core::{Arg, Editor};
use e8_script::Scripting;

fn setup() -> (Editor, Scripting, tempfile::TempDir) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let cd = format!("(e8.makeLocalVariable(\"default-directory\"), e8.setVariable(\"default-directory\", {:?}))", format!("{}/", dir.path().display()));
    scripting.eval_expression(&mut ed, &cd).unwrap();
    (ed, scripting, dir)
}

fn eval(ed: &mut Editor, s: &Scripting, code: &str) -> String {
    s.eval_expression(ed, code).unwrap_or_else(|e| panic!("{code}: {e}"))
}

fn text(ed: &Editor) -> String {
    let b = ed.window_buffer();
    b.slice(0..b.len())
}

#[test]
fn a_handler_serves_names_of_its_own() {
    // A handler for /fake: names keeping files in memory, as TRAMP keeps
    // them on another machine; anything else it hands back to the real
    // operation, which it reaches by inhibiting itself.
    let (mut ed, s, _dir) = setup();
    s.eval_typescript(
        &mut ed,
        "handler.ts",
        r#"
        globalThis.store = new Map([["/fake:notes.txt", "remote text\n"]]);
        globalThis.seen = [];
        const handler = e8.defun("fake-file-handler", (op, ...args) => {
          const name = typeof op === "symbol" ? op.description : op;
          seen.push(name);
          switch (name) {
            case "file-exists-p": return store.has(args[0]);
            case "insert-file-contents": {
              const text = store.get(args[0]) ?? "";
              e8.insert(text);
              e8.gotoChar(e8.point() - text.length);
              return [args[0], text.length];
            }
            case "write-region": {
              store.set(args[2], e8.bufferSubstring(0, e8.bufferSize()).string);
              if (args[4] === true) e8.setBufferModified(false);
              return null;
            }
            default:
              return e8.letBind({ "inhibit-file-name-handlers": [handler], "inhibit-file-name-operation": name },
                () => e8.funcall(name, ...args));
          }
        });
        e8.setVariable("file-name-handler-alist", [["\\`/fake:", handler]]);
        "#
        .into(),
    )
    .unwrap();
    assert_eq!(eval(&mut ed, &s, r#"e8.fileExistsP("/fake:notes.txt")"#), "true");
    assert_eq!(eval(&mut ed, &s, r#"e8.fileExistsP("/fake:other.txt")"#), "false");
    ed.call("find-file", vec![Arg::Str("/fake:notes.txt".into())]).unwrap();
    assert_eq!(text(&ed), "remote text\n");
    assert!(!ed.window_buffer().is_modified());
    ed.type_text("more ");
    ed.call("save-buffer", vec![]).unwrap();
    assert_eq!(eval(&mut ed, &s, r#"store.get("/fake:notes.txt")"#), r#""more remote text\n""#);
    assert!(!ed.window_buffer().is_modified());
    assert_eq!(eval(&mut ed, &s, r#"e8.findFileNameHandler("/fake:x", "file-exists-p")"#), r#""fake-file-handler""#);
    assert_eq!(eval(&mut ed, &s, r#"e8.findFileNameHandler("/real/x", "file-exists-p") ?? "none""#), r#""none""#);
}

#[test]
fn a_lock_another_holds_is_asked_about() {
    // The question waits for its answer, so on the editor's own thread.
    let d = Driven::new("");
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, "one\n").unwrap();
    let lock = dir.path().join(".#a.txt");
    // Held by a process on another machine, which E8 cannot tell is gone.
    std::os::unix::fs::symlink("someone@elsewhere.1:0", &lock).unwrap();
    let visit = file.display().to_string();
    d.with(move |ed| ed.call("find-file", vec![Arg::Str(visit)]).unwrap());
    d.type_text("x");
    let prompt = d.prompt().unwrap_or_default();
    assert!(prompt.ends_with("a.txt locked by someone@elsewhere (pid 1): (s, q, p, ?)? "), "{prompt}");
    assert_eq!(d.text(), "one\n", "nothing typed yet");
    // q leaves the file alone.
    d.type_text("q");
    let echo = d.message().unwrap_or_default();
    assert!(echo.starts_with("File is locked: "), "{echo:?}");
    assert_eq!(d.text(), "one\n");
    // p edits without the lock, s takes it.
    d.type_text("x");
    d.type_text("p");
    assert_eq!(d.text(), "xone\n");
    assert_eq!(std::fs::read_link(&lock).unwrap().display().to_string(), "someone@elsewhere.1:0");
    d.press("C-/");
    d.type_text("x");
    d.type_text("s");
    assert_eq!(d.text(), "xone\n");
    let mine = std::fs::read_link(&lock).unwrap().display().to_string();
    assert!(mine.contains(&format!(".{}", std::process::id())), "{mine}");
    assert_eq!(d.eval_expression(&format!("e8.fileLockedP({:?})", file.display().to_string())), "true");
    // Saving gives it up.
    d.with(|ed| ed.call("save-buffer", vec![]).unwrap());
    assert!(std::fs::symlink_metadata(&lock).is_err());
}

#[test]
fn a_stale_lock_is_taken_over() {
    let (mut ed, _s, dir) = setup();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, "one\n").unwrap();
    let lock = dir.path().join(".#a.txt");
    // A process on this machine that is no longer running.
    std::os::unix::fs::symlink(format!("{}@{}.999999999", e8_core::filelock::user_login_name(), e8_core::filelock::system_name()), &lock).unwrap();
    ed.call("find-file", vec![Arg::Str(file.display().to_string())]).unwrap();
    ed.type_text("x");
    assert!(ed.prompt().is_none());
    assert_eq!(text(&ed), "xone\n");
    assert!(std::fs::read_link(&lock).unwrap().display().to_string().contains(&format!(".{}", std::process::id())));
    // Killing the buffer gives the lock up.
    ed.kill_buffer_unsaved("a.txt").unwrap();
    assert!(std::fs::symlink_metadata(&lock).is_err());
}

#[test]
fn a_lock_that_cannot_be_read_or_deleted_does_not_hang_editing() {
    let (mut ed, _s, dir) = setup();
    let file = dir.path().join("a.txt");
    std::fs::write(&file, "one\n").unwrap();
    // Neither a link nor a file to read, and not deleted as a stale lock is.
    std::fs::create_dir(dir.path().join(".#a.txt")).unwrap();
    ed.call("find-file", vec![Arg::Str(file.display().to_string())]).unwrap();
    ed.type_text("x");
    assert_eq!(text(&ed), "xone\n");
}

#[test]
fn names_and_predicates_as_emacs_gives_them() {
    // What Emacs 30.2 gives for the same names.
    let (mut ed, s, dir) = setup();
    std::fs::write(dir.path().join("a.txt"), "hello\nworld\n").unwrap();
    std::os::unix::fs::symlink("a.txt", dir.path().join("link")).unwrap();
    let got = eval(
        &mut ed,
        &s,
        r#"JSON.stringify([
          e8.fileExistsP("link"), e8.fileSymlinkP("link"), e8.fileRegularP("link"), e8.fileReadableP("a.txt"),
          e8.fileWritableP("new.txt"), e8.fileExecutableP("."), e8.fileModes("a.txt") === 0o644 || e8.fileModes("a.txt") === 0o664,
          e8.fileNewerThanFileP("a.txt", "nope"),
          e8.substituteInFileName("/a/b//c/d"), e8.substituteInFileName("/a/~/b$$c"),
          e8.fileNameConcat("a", "b/", "c"), e8.fileNameConcat("/x/", "", "y"),
          e8.fileNameAbsoluteP("/a"), e8.fileNameAbsoluteP("~/a"), e8.fileNameAbsoluteP("a"),
          e8.directoryFiles(".", { match: "\\.txt\\'" }),
          e8.fileTruename("link") === e8.fileTruename("a.txt"),
        ])"#,
    );
    assert_eq!(got, r#""[true,\"a.txt\",true,true,true,true,true,true,\"/c/d\",\"~/b$c\",\"a/b/c\",\"/x/y\",true,true,false,[\"a.txt\"],true]""#);
    let temp = eval(&mut ed, &s, r#"e8.makeTempFile("e8-", { suffix: ".txt", text: "made" })"#);
    let temp: String = serde_json::from_str(&temp).unwrap();
    assert!(temp.ends_with(".txt") && std::path::Path::new(&temp).file_name().unwrap().to_string_lossy().starts_with("e8-"));
    assert_eq!(std::fs::read_to_string(&temp).unwrap(), "made");
    std::fs::remove_file(temp).unwrap();
    // insert-file-contents leaves point before the text, and returns what it read.
    ed.window_buffer_mut().set_text("XY");
    ed.window_buffer_mut().set_point(1);
    let read = eval(&mut ed, &s, r#"JSON.stringify(e8.insertFileContents("a.txt").map((x) => typeof x === "string" ? x.replace(/.*\//, "") : x))"#);
    assert_eq!(read, r#""[\"a.txt\",12]""#);
    assert_eq!((text(&ed), ed.window_buffer().point()), ("Xhello\nworld\nY".to_string(), 1));
    let err = s.eval_expression(&mut ed, r#"e8.writeRegion("x", null, "a.txt", { mustbenew: true })"#).unwrap_err();
    assert!(err.to_string().contains("File exists"), "{err}");
}

#[test]
fn a_typed_file_name_starts_over_at_two_slashes_and_one_from_code_does_not() {
    // As Emacs: read-file-name gives what substitute-in-file-name makes of
    // the minibuffer's text, and expand-file-name only runs slashes together.
    let (mut ed, s, dir) = setup();
    let d = dir.path().display().to_string();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("sub/a.txt"), "inner").unwrap();
    std::fs::write(dir.path().join("a.txt"), "outer").unwrap();
    let got = eval(
        &mut ed,
        &s,
        r#"JSON.stringify([
          e8.expandFileName("/a//b"), e8.expandFileName("/a/~/b"), e8.expandFileName("b", "/d//e/"),
          e8.expandFileName("//a//b"), e8.expandFileName("sub//a.txt") === e8.expandFileName("sub/a.txt"),
        ])"#,
    );
    let got: String = serde_json::from_str(&got).unwrap();
    assert_eq!(got, r#"["/a/b","/a/~/b","/d/e/b","//a/b",true]"#);

    // It starts over in what a variable gave, too.
    ed.call("setenv", vec![Arg::Str("E8_TEST_ROOT".into()), Arg::Str(d.clone())]).unwrap();
    let got = eval(&mut ed, &s, r#"e8.substituteInFileName("/x/$E8_TEST_ROOT/a.txt")"#);
    assert_eq!(serde_json::from_str::<String>(&got).unwrap(), format!("{d}/a.txt"));

    // A name from code: the slashes are one, so this is the file in sub.
    ed.call("find-file", vec![Arg::Str(format!("{d}/sub//a.txt"))]).unwrap();
    assert_eq!(text(&ed), "inner");

    // The same text typed after the directory the minibuffer starts with:
    // everything before the two slashes is passed over.
    ed.press("C-x C-f").unwrap();
    ed.type_text(&format!("sub/{d}/a.txt"));
    ed.press("RET").unwrap();
    assert_eq!(text(&ed), "outer");
    assert_eq!(ed.window_buffer().path.as_deref(), Some(dir.path().join("a.txt").as_path()));
}

/// An editor on a driver in a directory of its own holding `a.txt`,
/// `note.txt` and `note.txt.bak`.
fn driven_in_a_directory() -> (Driven, tempfile::TempDir, String) {
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let name = dir.path().display().to_string();
    for file in ["a.txt", "note.txt", "note.txt.bak"] {
        std::fs::write(dir.path().join(file), file).unwrap();
    }
    let d = Driven::new("");
    d.eval(&format!("e8.makeLocalVariable(\"default-directory\"); e8.setVariable(\"default-directory\", {:?});", format!("{name}/")));
    (d, dir, name)
}

/// What a file name prompt answers when `typed` is typed there: after the
/// directory it starts with, or with that deleted first.
fn answer_typing(d: &Driven, options: &str, alone: bool, typed: &str) -> String {
    d.start_eval(&format!("globalThis.got = undefined; globalThis.got = e8.readFileName('F: ', {options});"));
    if alone {
        d.press("C-a C-k");
    }
    d.type_text(typed);
    d.press("RET");
    serde_json::from_str(&d.eval_expression("globalThis.got ?? null")).unwrap()
}

#[test]
fn a_file_prompts_answer_starts_over_however_it_is_finished() {
    let (d, _keep, dir) = driven_in_a_directory();
    // Typed after the directory, and kept in the history as it is given.
    assert_eq!(answer_typing(&d, "{}", false, &format!("sub/{dir}/a.txt")), format!("{dir}/a.txt"));
    let history: Vec<String> = serde_json::from_str(&d.eval_expression(r#"e8.variable("file-name-history")"#)).unwrap();
    assert_eq!(history.first(), Some(&format!("{dir}/a.txt")), "{history:?}");
    // Where it must match, RET completes note.t as far as it goes, which
    // is a file, and that answer starts over too.
    assert_eq!(answer_typing(&d, "{ mustMatch: true }", false, &format!("sub/{dir}/note.t")), format!("{dir}/note.txt"));
    // At a tilde that is the home directory, and at no other.
    assert_eq!(answer_typing(&d, "{}", true, "/tmp/~/zz-no-such-file"), "~/zz-no-such-file");
    assert_eq!(answer_typing(&d, "{}", true, "/tmp/~Shared/x"), "/tmp/~Shared/x");
    assert_eq!(answer_typing(&d, "{}", true, "/tmp/~no-such-user/x"), "/tmp/~no-such-user/x");
}

#[test]
fn a_url_typed_to_find_file_at_point_reaches_the_browser() {
    let (d, _keep, _dir) = driven_in_a_directory();
    d.eval(
        r#"globalThis.opened = [];
        e8.setVariable("browse-url-browser-function", e8.defun("test-browser", (url) => { globalThis.opened.push(String(url)); return null; }));"#,
    );
    d.mx("find-file-at-point");
    assert_eq!(d.prompt().as_deref(), Some("Find file or URL: "));
    assert!(d.minibuffer_input().ends_with('/'), "it starts in the directory: {:?}", d.minibuffer_input());
    d.press("C-a C-k");
    d.type_text("https://example.com/a//b");
    d.press("RET");
    assert_eq!(d.eval_expression("globalThis.opened"), r#"["https://example.com/a//b"]"#);
    // Typed after the directory the prompt starts with, it is found there,
    // as ffap's handler leaves the answer whole and ffap-url-p finds the
    // URL wherever it starts, as Emacs 30's ffap.el has them.
    d.mx("find-file-at-point");
    d.type_text("https://example.com/x");
    d.press("RET");
    assert_eq!(d.eval_expression("globalThis.opened"), r#"["https://example.com/a//b","https://example.com/x"]"#);
    // The handler is gone once the prompt is: at another file prompt a URL
    // starts over at its //, as in Emacs.
    assert_eq!(d.eval_expression(r#"JSON.stringify(e8.variable("file-name-handler-alist"))"#), r#""[]""#);
    assert_eq!(answer_typing(&d, "{}", true, "https://example.com/y"), "/example.com/y");
}

#[test]
fn ffaps_handler_touches_nothing_but_its_own_operations() {
    let (d, keep, dir) = driven_in_a_directory();
    let odd = keep.path().join("my-file:1.txt");
    std::fs::write(&odd, "x").unwrap();
    // While its prompt is open, a name its handler's regexp matches is
    // still a file to the other operations, as Emacs's handler hands them
    // on; and substitute-in-file-name is a function by name, for handlers
    // that hand it on.
    d.mx("find-file-at-point");
    assert_eq!(
        d.eval_expression(&format!("JSON.stringify([e8.fileExistsP({odd:?}), e8.fileReadableP({odd:?}), e8.funcall(\"substitute-in-file-name\", \"/a//b\")])", odd = odd.display().to_string())),
        r#""[true,true,\"/b\"]""#
    );
    d.press("C-g");
    // A buffer with an alist of its own: the handler goes in the global
    // value and comes out of it again.
    d.eval(r#"e8.makeLocalVariable("file-name-handler-alist"); e8.setVariable("file-name-handler-alist", []);"#);
    d.mx("find-file-at-point");
    d.press("C-g");
    assert_eq!(d.eval_expression(r#"JSON.stringify(e8.defaultValue("file-name-handler-alist"))"#), r#""[]""#);
    // Called from code with a file, it visits it without asking.
    let a = format!("{dir}/a.txt");
    d.eval(&format!("e8.call(\"find-file-at-point\", {a:?});"));
    assert_eq!(d.buffer_name(), "a.txt");
}

#[test]
fn default_directory_is_each_buffers_and_a_visited_files_directory() {
    let (mut ed, s, dir) = setup();
    let sub = dir.path().join("sub");
    std::fs::create_dir(&sub).unwrap();
    std::fs::write(sub.join("one.txt"), "one\n").unwrap();
    let file = sub.join("one.txt").display().to_string();
    let want = eval(&mut ed, &s, &format!("e8.fileNameAsDirectory(e8.abbreviateFileName({:?}))", sub.display().to_string()));
    // Visited without being shown, from a buffer whose own directory is
    // another: its default-directory is its file's, as Emacs's find-file
    // sets it, and relative names expand there.
    let b = eval(&mut ed, &s, &format!("e8.findFileNoselect({file:?})"));
    assert_eq!(eval(&mut ed, &s, &format!("e8.withCurrentBuffer({b}, () => e8.variable(\"default-directory\"))")), want);
    assert_eq!(eval(&mut ed, &s, &format!("e8.withCurrentBuffer({b}, () => e8.expandFileName(\"two.txt\"))")), format!("{:?}", sub.join("two.txt").display().to_string()));
    // A buffer may set its own, as Dired and shell do.
    eval(&mut ed, &s, &format!("e8.withCurrentBuffer({b}, () => e8.setVariable(\"default-directory\", \"/tmp/\"))"));
    assert_eq!(eval(&mut ed, &s, &format!("e8.withCurrentBuffer({b}, () => e8.variable(\"default-directory\"))")), r#""/tmp/""#);
    // Each buffer has its own, as in Emacs: a new buffer takes the current
    // buffer's, and setting it in one leaves the others.
    eval(&mut ed, &s, r#"e8.call("switch-to-buffer", "*other*")"#);
    eval(&mut ed, &s, r#"e8.setVariable("default-directory", "/var/")"#);
    eval(&mut ed, &s, r#"e8.call("switch-to-buffer", "*third*")"#);
    assert_eq!(eval(&mut ed, &s, r#"e8.variable("default-directory")"#), r#""/var/""#);
    eval(&mut ed, &s, r#"e8.setVariable("default-directory", "/usr/")"#);
    assert_eq!(eval(&mut ed, &s, r#"e8.withCurrentBuffer("*other*", () => e8.variable("default-directory"))"#), r#""/var/""#);
}
