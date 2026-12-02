//! The minibuffer: history with M-p and M-n, and completion styles.

use crate::driven::Driven;
use e8_core::{Editor, Value};
use e8_script::Scripting;

fn setup() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    (ed, scripting)
}

fn input(ed: &Editor) -> String {
    ed.minibuffer_input()
}

fn strings(ed: &Editor, variable: &str) -> Vec<String> {
    match ed.variable(variable) {
        Some(Value::List(items)) => items.iter().filter_map(|v| v.as_str().map(str::to_string)).collect(),
        other => panic!("{variable} is {other:?}"),
    }
}

#[test]
fn m_x_remembers_commands() {
    let (mut ed, _scripting) = setup();
    for command in ["forward-char", "move-end-of-line", "forward-char"] {
        ed.press("M-x").unwrap();
        ed.type_text(&format!("{command}\n"));
    }
    assert_eq!(strings(&ed, "extended-command-history"), ["forward-char", "move-end-of-line", "forward-char"]);
    // Again straight away does not add it twice.
    ed.press("M-x").unwrap();
    ed.type_text("forward-char\n");
    assert_eq!(strings(&ed, "extended-command-history").len(), 3);

    ed.press("M-x").unwrap();
    ed.type_text("beg");
    ed.press("M-p").unwrap();
    assert_eq!(input(&ed), "forward-char");
    ed.press("M-p").unwrap();
    assert_eq!(input(&ed), "move-end-of-line");
    ed.press("<up> M-p").unwrap();
    assert_eq!(input(&ed), "forward-char", "no further back than the oldest");
    assert_eq!(ed.echo(), Some("Beginning of history; no preceding item"));
    ed.press("M-n").unwrap();
    assert_eq!(input(&ed), "move-end-of-line");
    ed.press("M-n <down>").unwrap();
    assert_eq!(input(&ed), "beg", "back to what was typed");
    ed.press("M-n").unwrap();
    assert_eq!(ed.echo(), Some("End of history; no default available"));
    ed.press("C-g").unwrap();
}

/// M-n past the input typed brings the prompt's default, as Emacs's
/// goto-history-element takes it as the "future history": C-x b's default is
/// the other buffer.
#[test]
fn m_n_brings_the_default() {
    let (mut ed, _scripting) = setup();
    ed.press("C-x b").unwrap();
    ed.type_text("other\n");
    ed.press("C-x b").unwrap();
    ed.type_text("sc");
    ed.press("M-n").unwrap();
    assert_eq!(input(&ed), "*scratch*");
    ed.press("M-n").unwrap();
    assert_eq!(ed.echo(), Some("End of defaults; no next item"));
    ed.press("M-p").unwrap();
    assert_eq!(input(&ed), "sc", "back to what was typed");
    ed.press("C-g").unwrap();
}

#[test]
fn prompts_keep_separate_histories() {
    let (mut ed, _scripting) = setup();
    ed.press("C-x b").unwrap();
    ed.type_text("notes\n");
    ed.call("query-replace", vec![]).ok();
    ed.press("M-%").unwrap();
    ed.type_text("old\nnew\n");
    assert_eq!(strings(&ed, "buffer-name-history"), ["notes"]);
    assert_eq!(strings(&ed, "query-replace-history"), ["new", "old"]);
    ed.press("C-x b M-p").unwrap();
    assert_eq!(input(&ed), "notes");
    ed.press("C-g M-% M-p").unwrap();
    assert_eq!(input(&ed), "new");
}

#[test]
fn partial_completion_completes_word_by_word() {
    let (mut ed, _scripting) = setup();
    ed.press("M-x").unwrap();
    // split-root-window-below matches s-w-be too, as in Emacs 29.
    ed.type_text("s-w-be");
    assert_eq!(ed.minibuffer_completions(), ["split-root-window-below", "split-window-below"]);
    ed.press("C-g M-x").unwrap();
    ed.type_text("sw-t-b-o-w");
    assert_eq!(ed.minibuffer_completions(), ["switch-to-buffer-other-window"]);
    ed.press("TAB").unwrap();
    assert_eq!(input(&ed), "switch-to-buffer-other-window");
    ed.press("C-g").unwrap();
    // RET runs the only command the input matches.
    ed.window_buffer_mut().set_text("abc");
    ed.press("M-x").unwrap();
    ed.type_text("e-o-l\n");
    assert_eq!(ed.window_buffer().point(), 3);
}

#[test]
fn completion_styles_can_change() {
    let (mut ed, _scripting) = setup();
    ed.press("M-x").unwrap();
    ed.type_text("window-below");
    assert!(ed.minibuffer_completions().is_empty(), "no prefix or partial match");
    ed.press("C-g").unwrap();
    let styles = ["basic", "substring"].map(|s| Value::Str(s.into())).to_vec();
    ed.set_variable("completion-styles", Value::List(styles));
    ed.press("M-x").unwrap();
    ed.type_text("it-window-below");
    assert_eq!(ed.minibuffer_completions(), ["split-window-below"]);
    ed.press("TAB").unwrap();
    assert_eq!(input(&ed), "split-window-below");
}

#[test]
fn tab_says_when_completion_is_not_unique() {
    let (mut ed, _scripting) = setup();
    ed.press("M-x").unwrap();
    ed.type_text("isearch-forward");
    ed.press("TAB").unwrap();
    assert_eq!(ed.echo(), Some("[Complete, but not unique]"));
    ed.press("C-g").unwrap();
    ed.press("M-x").unwrap();
    ed.type_text("zzz");
    ed.press("TAB").unwrap();
    assert_eq!(ed.echo(), Some("[No match]"));
}

/// An editor with `pick`, which reads one of some fruit and keeps the
/// answer in `picked`, on a driver, as the prompt waits for its answer.
fn driven_pick(options: &str) -> Driven {
    Driven::new(&format!(
        r#"e8.defineVariable({{ name: "picked", value: null }});
        e8.defineCommand({{ name: "pick", run: () => e8.setVariable("picked", e8.completingRead("Fruit: ",
          ["apple", "apricot", "banana", "avocado"], {options})) }});"#
    ))
}

fn picked(d: &Driven) -> Option<String> {
    d.variable("picked").map(|v| v.trim_matches('"').to_string()).filter(|v| v != "null")
}

/// What icomplete shows after the input, on a driven editor.
fn shown_by(d: &Driven) -> String {
    d.with(|ed| ed.minibuffer_strings().1)
}

#[test]
fn icomplete_shows_what_the_input_completes_to() {
    let d = driven_pick("{ requireMatch: true }");
    d.press("M-x");
    d.type_text("pick\n");
    assert_eq!(d.prompt().as_deref(), Some("Fruit: "));
    assert_eq!(shown_by(&d), "", "nothing until something is typed");
    d.type_text("ap");
    assert_eq!(shown_by(&d), "{ple | ricot}", "the part they share is left out");
    d.type_text("r");
    assert_eq!(shown_by(&d), "(icot) [Matched]", "parentheses: the answer must match");
    d.press("DEL DEL DEL");
    d.type_text("x");
    assert_eq!(shown_by(&d), " (No matches)");
    d.press("DEL");
    d.type_text("a");
    assert_eq!(shown_by(&d), "{pple | pricot | vocado}", "shortest first, then alphabetical");
    d.press("C-.");
    assert_eq!(shown_by(&d), "{pricot | vocado | pple}");
    d.press("C-,");
    assert_eq!(shown_by(&d), "{pple | pricot | vocado}");
    d.press("C-. C-j");
    assert_eq!(picked(&d).as_deref(), Some("apricot"), "C-j takes the first shown");
    assert_eq!(d.prompt(), None);
}

#[test]
fn icomplete_waits_before_completing_a_short_input_over_many_names() {
    use std::time::Duration;
    let d = Driven::new(
        r#"e8.defineCommand({ name: "zqa-one", run: () => {} });
        e8.defineCommand({ name: "zqb-two", run: () => {} });
        e8.defineCommand({ name: "pick-many", run: () =>
          e8.completingRead("Name: ", [...Array(400).keys()].map((i) => `n${String(i).padStart(3, "0")}`)) });
        // Long enough that no test machine, however loaded, takes it between
        // two steps: only advancing the clock ends the wait.
        e8.setVariable("icomplete-compute-delay", 30);"#,
    );
    let advance = |secs: u64| {
        d.with(move |ed| ed.advance_clock(Duration::from_secs(secs)));
        d.0.settle();
    };
    // M-x completes with a function, as Emacs's does: up to two characters
    // wait icomplete-compute-delay, and a key typed meanwhile skips them.
    d.press("M-x");
    d.type_text("zq");
    assert_eq!(shown_by(&d), "", "z was skipped, and zq waits");
    advance(20);
    assert_eq!(shown_by(&d), "");
    advance(10);
    assert_eq!(shown_by(&d), "{a-one | b-two}");
    // Kept completions show at once, as after C-. rotates them.
    d.press("C-.");
    assert_eq!(shown_by(&d), "{b-two | a-one}");
    // A third character does not wait.
    d.type_text("a");
    assert_eq!(shown_by(&d), "(-one) [Matched]");
    // Back to two, it waits again, what was shown staying meanwhile.
    d.press("DEL");
    assert_eq!(shown_by(&d), "(-one) [Matched]");
    advance(30);
    assert_eq!(shown_by(&d), "{a-one | b-two}");
    d.press("C-g");

    // C-h f's thousands of names wait too.
    d.press("C-h f");
    d.type_text("zq");
    assert_eq!(shown_by(&d), "");
    advance(30);
    assert_ne!(shown_by(&d), "");
    d.press("C-g");

    // A list waits only from icomplete-delay-completions-threshold names.
    d.mx("pick-many");
    d.type_text("n1");
    assert_eq!(shown_by(&d), "");
    advance(30);
    assert!(shown_by(&d).starts_with("{00 | 01 | "), "{}", shown_by(&d));
    d.press("C-g");
    d.eval(r#"e8.setVariable("icomplete-delay-completions-threshold", 401);"#);
    d.mx("pick-many");
    d.type_text("n1");
    assert!(shown_by(&d).starts_with("{00 | 01 | "), "{}", shown_by(&d));
    d.press("C-g");
    // And not at all with no delay.
    d.eval(r#"e8.setVariable("icomplete-compute-delay", 0);"#);
    d.press("M-x");
    d.type_text("zq");
    assert_eq!(shown_by(&d), "{a-one | b-two}");
}

#[test]
fn a_c_g_while_icomplete_waits_quits_the_minibuffer() {
    // The wait runs in a hook, and a C-g typed meanwhile is read as a key,
    // as Emacs's read_char hands it back while inhibit-quit is bound: it
    // quits the minibuffer, not the hook.
    let d = Driven::new(r#"e8.setVariable("icomplete-compute-delay", 30);"#);
    d.press("M-x");
    d.type_text("f");
    d.press("C-g");
    assert_eq!(d.prompt(), None, "C-g left the minibuffer");
    assert_eq!(d.message().as_deref(), Some("Quit"));
    // fido waits as the minibuffer opens, in minibuffer-setup-hook.
    d.mx("fido-mode");
    d.press("M-x");
    assert_eq!(d.prompt().as_deref(), Some("M-x "));
    d.press("C-g");
    assert_eq!(d.prompt(), None, "C-g left the minibuffer");
    assert_eq!(d.message().as_deref(), Some("Quit"));
}

#[test]
fn icomplete_without_a_command_loop_waits_as_batch_emacs_sleeps() {
    // No key can come while it waits, so the time passes, as batch Emacs's
    // sit-for sleeps, and the completions show; keys typed ahead skip it.
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "test.ts",
        r#"e8.defineCommand({ name: "zqa-one", run: () => {} });
        e8.defineCommand({ name: "zqb-two", run: () => {} });"#
            .to_string(),
    )
    .unwrap();
    ed.press("M-x").unwrap();
    let started = std::time::Instant::now();
    ed.type_text("zq");
    assert!(started.elapsed() >= std::time::Duration::from_millis(150), "zq waited");
    assert_eq!(ed.minibuffer_strings().1, "{a-one | b-two}");
}

#[test]
fn answers_that_must_match_complete_before_they_finish() {
    let d = driven_pick("{ requireMatch: true }");
    d.press("M-x");
    d.type_text("pick\nap\n");
    assert_eq!(d.prompt().as_deref(), Some("Fruit: "), "ap could be either");
    d.press("C-a C-k");
    d.type_text("q\n");
    assert_eq!(d.message().as_deref(), Some("[No match]"));
    d.press("DEL");
    d.type_text("b\n");
    assert_eq!(picked(&d).as_deref(), Some("banana"), "the only match");
    // Earlier answers come first.
    d.press("M-x");
    d.type_text("pick\na");
    assert_eq!(shown_by(&d), "{pple | pricot | vocado}");
    d.press("C-g");
    d.mx("pick");
    d.type_text("avocado\n");
    d.mx("pick");
    d.type_text("a");
    assert_eq!(shown_by(&d), "{vocado | pple | pricot}");
}

#[test]
fn readers_return_their_defaults() {
    let d = Driven::new(
        r#"e8.defineVariable({ name: "answer", value: null });
        e8.defineCommand({ name: "ask-name", run: () => e8.setVariable("answer", e8.readString("Name: ", { default: "Ada" })) });
        e8.defineCommand({ name: "ask-file", run: () =>
          e8.setVariable("answer", e8.readFileName("File: ", { dir: "/tmp/", default: "/tmp/x.txt" })) });"#,
    );
    let answer = || d.variable("answer").map(|v| v.trim_matches('"').to_string());
    d.mx("ask-name");
    d.press("RET");
    assert_eq!(answer().as_deref(), Some("Ada"));
    d.mx("ask-name");
    d.type_text("Grace\n");
    assert_eq!(answer().as_deref(), Some("Grace"));
    d.mx("ask-file");
    assert_eq!(d.minibuffer_input(), "/tmp/");
    d.press("RET");
    assert_eq!(answer().as_deref(), Some("/tmp/x.txt"), "left as it started");
    assert_eq!(d.with(|ed| strings(ed, "minibuffer-history")), ["Grace", "Ada"]);
}

#[test]
fn fido_takes_the_first_completion_and_walks_directories() {
    let dir = tempfile::tempdir().unwrap();
    for f in ["alpha.txt", "notes.org", "notes.org~"] {
        std::fs::write(dir.path().join(f), "").unwrap();
    }
    std::fs::create_dir(dir.path().join("beta")).unwrap();
    std::fs::write(dir.path().join("beta/inner.txt"), "").unwrap();
    let root = format!("{}/", dir.path().display());
    let d = Driven::new(&format!(
        r#"e8.defineVariable({{ name: "answer", value: null }});
        e8.defineCommand({{ name: "ask-file", run: () =>
          e8.setVariable("answer", e8.readFileName("File: ", {{ dir: "{root}" }})) }});"#
    ));
    let answer = || d.variable("answer").map(|v| v.trim_matches('"').to_string());
    d.mx("fido-mode");
    d.mx("ask-file");
    // Matches show at once, ./ first, without backups or ../.
    assert_eq!(shown_by(&d), "{./ | beta/ | alpha.txt | notes.org}");
    d.type_text("bt");
    assert_eq!(shown_by(&d), "[…eta/] [Matched]", "as Emacs shows it");
    d.press("RET");
    assert_eq!(d.minibuffer_input(), format!("{root}beta/"), "RET on a directory goes into it");
    assert_eq!(shown_by(&d), "{./ | inner.txt}");
    d.press("DEL");
    assert_eq!(d.minibuffer_input(), root, "DEL after a slash goes up");
    d.type_text("NOT");
    assert_eq!(shown_by(&d), "[es.org] [Matched]", "flex, ignoring case");
    d.press("RET");
    assert_eq!(answer(), Some(format!("{root}notes.org")));

    // M-j takes the input as typed.
    d.mx("ask-file");
    d.type_text("note");
    d.press("M-j");
    assert_eq!(answer(), Some(format!("{root}note")));
}

#[test]
fn fido_vertical_scrolls_through_completions() {
    let d = driven_pick("{}");
    d.mx("fido-vertical-mode");
    d.with(|ed| ed.set_frame_size(80, 39));
    d.mx("pick");
    let before = || d.with(|ed| ed.minibuffer_strings().0);
    assert_eq!(before(), "1/4 ");
    assert_eq!(shown_by(&d), " \napple  \nbanana \napricot\navocado\n");
    d.press("C-n C-n");
    assert_eq!(before(), "3/4 ");
    d.press("M->");
    assert_eq!(before(), "4/4 ");
    d.press("M-< C-n RET");
    assert_eq!(picked(&d).as_deref(), Some("banana"));
}

#[test]
fn icomplete_can_be_turned_off() {
    let d = driven_pick("{}");
    d.eval(r#"e8.callWithPrefix(0, "icomplete-mode");"#);
    d.mx("pick");
    d.type_text("a");
    assert_eq!(d.with(|ed| ed.minibuffer_strings()), (String::new(), String::new()));
}

#[test]
fn the_minibuffer_is_a_buffer_like_any_other() {
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "test.ts",
        r#"
        globalThis.seen = [];
        e8.addHook("minibuffer-setup-hook", () => {
          const b = e8.currentBuffer();
          seen.push(b.name, e8.bufferLiveP(b));
          // Its own variables and text properties, as any buffer's.
          e8.makeLocalVariable("fill-column");
          e8.setVariable("fill-column", seen.length);
        });
        "#
        .to_string(),
    )
    .unwrap();
    ed.press("C-x b").unwrap();
    assert_eq!(s.eval_expression(&mut ed, "seen").unwrap(), r#"[" *Minibuf-1*",true]"#);
    assert!(ed.in_minibuffer());
    assert_eq!(ed.buffer().name, " *Minibuf-1*");
    assert_eq!(ed.window_buffer().name, "*scratch*");
    ed.type_text("abc");
    assert_eq!(s.eval_expression(&mut ed, r#"e8.withCurrentBuffer(" *Minibuf-1*", () => e8.minibufferContents())"#).unwrap(), r#""abc""#);
    // It is not offered as a buffer to switch to, nor killed.
    assert!(!ed.minibuffer_completions().iter().any(|n| n.starts_with(' ')));
    ed.press("C-g").unwrap();
    assert!(!ed.in_minibuffer());
    assert_eq!(ed.buffer().name, "*scratch*");
    assert!(ed.kill_buffer(" *Minibuf-1*").is_err());
    assert_ne!(ed.other_buffer(), Some(" *Minibuf-1*"));
    // Its own values went when the prompt closed and come anew with the next.
    assert_eq!(ed.variable("fill-column"), Some(Value::Number(70.0)));
    ed.press("C-x b").unwrap();
    assert_eq!(ed.variable("fill-column"), Some(Value::Number(4.0)));
    ed.press("C-g").unwrap();
}

#[test]
fn the_prompt_is_read_only_text_before_the_input() {
    let (mut ed, s) = setup();
    ed.press("M-x").unwrap();
    ed.type_text("forward word");
    let text = |ed: &mut Editor| s.eval_expression(ed, "e8.bufferText()").unwrap();
    assert_eq!(text(&mut ed), r#""M-x forward word""#);
    assert_eq!(s.eval_expression(&mut ed, "e8.minibufferPromptEnd()").unwrap(), "4");
    assert_eq!(s.eval_expression(&mut ed, r#"e8.getTextProperty(0, "face")"#).unwrap(), r#""minibuffer-prompt""#);
    // Point stays in the input: C-a and M-< go to its start, and words stop there.
    ed.press("C-a").unwrap();
    assert_eq!(ed.minibuffer().point(), 4);
    ed.press("C-e M-< ").unwrap();
    assert_eq!(ed.minibuffer().point(), 4);
    ed.press("C-e M-b M-b M-b M-b").unwrap();
    assert_eq!(ed.minibuffer().point(), 4);
    // The prompt cannot be deleted; the input can.
    ed.press("DEL").unwrap();
    assert_eq!(text(&mut ed), r#""M-x forward word""#);
    ed.press("C-e M-DEL M-DEL M-DEL").unwrap();
    assert_eq!(text(&mut ed), r#""M-x ""#);
    ed.type_text("end-of-buffer");
    assert_eq!(input(&ed), "end-of-buffer");
    ed.press("RET").unwrap();
    assert_eq!(ed.prompt(), None);
}

#[test]
fn c_x_o_leaves_the_minibuffer_and_comes_back() {
    let (mut ed, s) = setup();
    ed.press("M-x").unwrap();
    ed.type_text("end-of-b");
    assert_eq!(s.eval_expression(&mut ed, "JSON.stringify([e8.windowList().map((w) => w.id), e8.selectedWindow().id])").unwrap(), r#""[[1,0],0]""#);
    ed.press("C-x o").unwrap();
    // The prompt stays open while another window is selected; keys act there.
    assert_eq!(ed.prompt(), Some("M-x "));
    assert!(!ed.minibuffer_window_selected());
    ed.type_text("hello");
    assert_eq!(ed.window_buffer().slice(0..5), "hello");
    assert_eq!(input(&ed), "end-of-b");
    ed.press("C-a C-x o").unwrap();
    assert!(ed.minibuffer_window_selected());
    ed.press("TAB RET").unwrap();
    assert_eq!(ed.prompt(), None);
    assert_eq!(ed.window_buffer().point(), 5, "end-of-buffer ran in the window's buffer");
}

#[test]
fn a_recursive_minibuffer_opens_inside_the_open_one() {
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "test.ts",
        r#"
        e8.defineCommand({ name: "zz-insert", params: [{ name: "text", kind: "string", prompt: "Text: " }], run: (text: string) => e8.insert(text) });
        e8.bindKey("C-c i", "zz-insert");
        "#
        .to_string(),
    )
    .unwrap();
    ed.press("M-x").unwrap();
    ed.type_text("forw");
    // Not unless enable-recursive-minibuffers is on.
    ed.press("C-c i").unwrap();
    assert_eq!(ed.echo(), Some("Command attempted to use minibuffer while in minibuffer"));
    assert_eq!(ed.minibuffer_depth(), 1);
    ed.set_default("enable-recursive-minibuffers", Value::Bool(true));
    ed.press("C-c i").unwrap();
    assert_eq!(ed.prompt(), Some("Text: "));
    assert_eq!(ed.minibuffer_depth(), 2);
    assert_eq!(ed.buffer().name, " *Minibuf-2*");
    ed.type_text("ard-word");
    ed.press("RET").unwrap();
    // The answer went into the outer minibuffer, whose prompt is back.
    assert_eq!(ed.prompt(), Some("M-x "));
    assert_eq!(ed.minibuffer_depth(), 1);
    assert_eq!(input(&ed), "forward-word");
    // C-g in an inner one quits only it.
    ed.press("C-c i").unwrap();
    ed.press("C-g").unwrap();
    assert_eq!(ed.prompt(), Some("M-x "));
    assert_eq!(input(&ed), "forward-word");
    assert_eq!(s.eval_expression(&mut ed, "e8.minibufferDepth()").unwrap(), "1");
    ed.press("RET").unwrap();
    assert_eq!(ed.prompt(), None);
    assert_eq!(ed.minibuffer_depth(), 0);
}

#[test]
fn transposing_into_the_prompt_changes_nothing() {
    let (mut ed, s) = setup();
    ed.press("M-:").unwrap();
    ed.type_text("ab cd");
    ed.press("C-a C-t").unwrap();
    assert_eq!(input(&ed), "ab cd");
    assert!(s.eval_expression(&mut ed, "e8.bufferText()").unwrap().ends_with(r#": ab cd""#));
    ed.press("C-g").unwrap();
}

/// The minibuffer grows past a quarter of the frame for the lines an
/// overlay shows below the input, when the minibuffer's own
/// max-mini-window-height lets it, as vertico sets it to 1.0 for
/// vertico-count lines, and the window's own buffer keeps the quarter once
/// the prompt is gone.
#[test]
fn the_minibuffer_grows_for_lines_an_overlay_shows_when_its_height_lets_it() {
    let d = Driven::new("");
    d.with(|ed| ed.set_frame_size(80, 28));
    d.eval(
        r#"e8.addHook("minibuffer-setup-hook", () => {
          e8.makeLocalVariable("max-mini-window-height"); e8.setVariable("max-mini-window-height", 1.0);
          e8.makeLocalVariable("resize-mini-windows"); e8.setVariable("resize-mini-windows", "grow-only");
          const lines = Array.from({ length: 12 }, (_, i) => `c${i + 1}`).join("\n");
          e8.overlayPut(e8.makeOverlay(e8.pointMax(), e8.pointMax()), "after-string", "\n" + lines);
        });
        e8.defineCommand({ name: "cr-read", run: () => e8.readString("Pick: ") });
        e8.bindKey("<f5>", "cr-read");"#,
    );
    d.press("<f5>");
    // A quarter of the 30 lines would be 7: the prompt and twelve lines are 13.
    let (lines, after) = d.with(|ed| (ed.mini_window_height(30), ed.minibuffer_strings().1));
    assert_eq!(lines, 13, "{after:?}");
    assert!(after.contains("c12"), "{after:?}");
    d.press("C-g");
    assert_eq!(d.with(|ed| ed.max_mini_window_lines(30)), 7);
}

/// internal-complete-buffer answers as GNU Emacs 30.2's does for the same
/// buffers.
#[test]
fn buffer_names_complete_as_internal_complete_buffer_does() {
    let (mut ed, s) = setup();
    let got = s
        .eval_expression(
            &mut ed,
            r#"(() => {
              for (const n of ["foo", "foobar", " hidden", "Bar"]) e8.getBufferCreate(n);
              const c = (string, flag, pred = null) => e8.funcall("internal-complete-buffer", string, pred, flag);
              const seen = [];
              const fs = (b) => { seen.push(Array.isArray(b) && b[0] === e8.bufferName(b[1])); return b[0].startsWith("f"); };
              return JSON.stringify([
                c("fo", null), c("fo", true), c("foo", null), c("foobar", null), c("foo", "lambda"), c("fox", "lambda"),
                c("x", null), c("", true).includes(" hidden"), c("", true).includes("Bar"), c(" ", true).includes(" hidden"),
                c("", "metadata"), c("", "boundaries") ?? null, c("", true, fs), seen.every((ok) => ok),
              ]);
            })()"#,
        )
        .unwrap();
    let got: String = serde_json::from_str(&got).unwrap();
    assert_eq!(
        got,
        r#"["foo",["foo","foobar"],"foo",true,true,false,null,false,true,true,["metadata",["category","buffer"],["cycle-sort-function","identity"]],null,["foo","foobar"],true]"#
    );
}

#[test]
fn c_g_aborts_the_minibuffer_and_an_outer_one_asks_first() {
    let d = Driven::new(
        r#"
        e8.defineVariable({ name: "seen", value: null });
        e8.defineCommand({ name: "zz-insert", params: [{ name: "text", kind: "string", prompt: "Text: " }], run: (text: string) => e8.insert(text) });
        e8.bindKey("C-c i", "zz-insert");
        let outer = "";
        e8.defineCommand({ name: "zz-note-outer", run: () => { outer = e8.bufferName(); } });
        e8.defineCommand({ name: "zz-abort-outer", run: () => e8.withCurrentBuffer(outer, () => e8.call("abort-minibuffers")) });
        e8.defineCommand({ name: "zz-predicates", run: () => e8.setVariable("seen", JSON.stringify([
          e8.innermostMinibufferP(), e8.innermostMinibufferP(outer), e8.minibufferInnermostCommandLoopP(outer), e8.innermostMinibufferP("*scratch*"),
          e8.lookupKey("minibuffer-local-map", "C-g")])) });
        e8.bindKey("C-c o", "zz-note-outer");
        e8.bindKey("C-c a", "zz-abort-outer");
        e8.bindKey("C-c p", "zz-predicates");
        "#,
    );
    // Outside a minibuffer, as Emacs says.
    d.mx("abort-minibuffers");
    assert_eq!(d.message().as_deref(), Some("Not in a minibuffer"));
    // C-g in the minibuffer runs abort-minibuffers, as in Emacs 28 and later.
    d.press("M-x");
    d.press("C-g");
    assert_eq!(d.prompt(), None);
    assert_eq!(d.message().as_deref(), Some("Quit"));

    d.with(|ed| ed.set_default("enable-recursive-minibuffers", Value::Bool(true)));
    d.press("M-x");
    d.press("C-c o");
    d.press("C-c i");
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 2);
    d.press("C-c p");
    assert_eq!(d.variable("seen").as_deref(), Some(r#""[true,false,true,false,\"abort-minibuffers\"]""#));
    // From the outer minibuffer: asked, and no keeps both.
    d.press("C-c a");
    assert_eq!(d.prompt().as_deref(), Some("Abort 2 minibuffer levels? (yes or no) "));
    d.type_text("no\n");
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 2);
    // Yes quits both.
    d.press("C-c a");
    d.type_text("yes\n");
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 0);
    assert_eq!(d.prompt(), None);
}

#[test]
fn top_level_leaves_every_minibuffer() {
    let d = Driven::new(
        r#"
        e8.defineCommand({ name: "zz-insert", params: [{ name: "text", kind: "string", prompt: "Text: " }], run: (text: string) => e8.insert(text) });
        e8.bindKey("C-c i", "zz-insert");
        "#,
    );
    d.with(|ed| ed.set_default("enable-recursive-minibuffers", Value::Bool(true)));
    d.press("M-x");
    d.press("C-c i");
    d.press("C-c i");
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 3);
    d.mx("top-level");
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 0);
    assert_eq!(d.prompt(), None);
    assert_eq!(d.message().as_deref(), Some("Back to top level"));
}

#[test]
fn read_variable_completes_a_variables_name() {
    let d = Driven::new(
        r#"
        e8.defineCommand({ name: "zz-read", run: () => e8.insert(String(e8.funcall("read-variable", "Variable: ", "fill-column"))) });
        e8.bindKey("C-c v", "zz-read");
        "#,
    );
    d.press("C-c v");
    assert_eq!(d.prompt().as_deref(), Some("Variable: "));
    // Empty input is the default, given as a name.
    d.press("RET");
    d.press("C-c v");
    d.type_text("tab-wid");
    d.press("TAB RET");
    assert_eq!(d.text(), "fill-columntab-width");
    assert_eq!(d.with(|ed| strings(ed, "custom-variable-history")), ["tab-width", "fill-column"]);
}

/// Folding case, internal-complete-buffer takes the case Emacs 30.2's
/// try-completion takes, and never stops halfway through a character.
#[test]
fn buffer_names_complete_in_the_case_emacs_picks() {
    let (mut ed, s) = setup();
    let got = s
        .eval_expression(
            &mut ed,
            r#"(() => {
              const answers = (names, inputs, fold) => {
                const made = names.map((n) => (e8.getBufferCreate(n), n));
                e8.setVariable("completion-ignore-case", fold);
                const out = inputs.map((i) => e8.funcall("internal-complete-buffer", i, (b) => made.includes(b[0]), null));
                e8.setVariable("completion-ignore-case", false);
                return out;
              };
              return JSON.stringify([
                answers(["foo", "foobar", "FOO", "Foox"], ["FO"], true),
                answers(["Bar", "bar"], ["ba"], true),
                answers(["fab", "fxo"], ["F"], true),
                answers(["a😀x", "a😁y"], ["a"], false),
              ]);
            })()"#,
        )
        .unwrap();
    let got: String = serde_json::from_str(&got).unwrap();
    assert_eq!(got, r#"[["FOO"],["bar"],["F"],["a"]]"#);
}

/// C-g in the minibuffer signals minibuffer-quit, a kind of quit, which a
/// keyboard macro goes on past, as Emacs's does.
#[test]
fn quitting_the_minibuffer_signals_minibuffer_quit_and_a_macro_goes_on() {
    let (mut ed, _s) = setup();
    ed.execute_kbd_macro("x M-x C-g a b", 1).unwrap();
    assert_eq!(ed.buffer().slice(0..ed.buffer().len()), "xab");
    let d = Driven::new(
        r#"
        e8.defineVariable({ name: "caught", value: null });
        e8.defineCommand({ name: "zz-read", run: () => {
          e8.conditionCase(() => e8.readString("Text: "), { "minibuffer-quit": () => e8.setVariable("caught", "mq") });
        } });
        e8.bindKey("C-c r", "zz-read");
        "#,
    );
    d.press("C-c r");
    d.press("C-g");
    assert_eq!(d.variable("caught").as_deref(), Some(r#""mq""#));

}

/// M-x abort-minibuffers from inside a minibuffer quits it, the one M-x's
/// own minibuffer was opened inside.
#[test]
fn abort_minibuffers_from_m_x_quits_the_minibuffer_it_was_typed_in() {
    let d = Driven::new(
        r#"
        e8.defineVariable({ name: "answer", value: null });
        e8.defineCommand({ name: "zz-ask", run: () => e8.setVariable("answer", e8.readString("L1: ")) });
        "#,
    );
    d.with(|ed| ed.set_default("enable-recursive-minibuffers", Value::Bool(true)));
    d.mx("zz-ask");
    d.type_text("one");
    d.mx("abort-minibuffers");
    assert_eq!(d.prompt(), None);
    assert_eq!(d.with(|ed| ed.minibuffer_depth()), 0);
    assert_eq!(d.variable("answer").as_deref(), Some("null"));
}

#[test]
fn a_command_waiting_on_the_minibuffer_stays_the_last_command_when_code_answers_it() {
    // vertico's RET calls exit-minibuffer from a command of its own. The
    // command M-x ran is the last command afterwards, as in Emacs, where
    // exit-minibuffer throws out of the command that called it, so M-x
    // undo again goes on undoing rather than redoing.
    let (mut ed, s) = setup();
    s.eval_expression(
        &mut ed,
        r#"(e8.defineCommand({ name: "my-exit", run: () => e8.call("exit-minibuffer") }),
            e8.defineKeymap("my-map"), e8.defineKey("my-map", "RET", "my-exit"),
            e8.addHook("minibuffer-setup-hook", () => e8.composeLocalMap("my-map")), 1)"#,
    )
    .unwrap();
    ed.press("a C-a b C-a c C-a d C-a").unwrap();
    let text = |ed: &Editor| ed.window_buffer().slice(0..ed.window_buffer().len());
    for want in ["cba", "ba", "a"] {
        ed.press("M-x u n d o RET").unwrap();
        assert_eq!((text(&ed).as_str(), ed.echo(), ed.last_command()), (want, Some("Undo"), Some("undo")));
    }
}

#[test]
fn kill_buffer_and_switch_to_buffer_offer_their_defaults() {
    // As read-buffer's DEF: C-x k the current buffer and C-x b the other
    // one, which vertico lists first, so RET on the first candidate is
    // what the prompt says empty input does.
    let (mut ed, s) = setup();
    ed.press("C-x b o n e RET C-x b t w o RET").unwrap();
    let default = |ed: &mut Editor| s.eval_expression(ed, "String(e8.minibufferInfo()?.default)").unwrap();
    ed.press("C-x k").unwrap();
    assert_eq!(ed.prompt(), Some("Kill buffer (default two): "));
    assert_eq!(default(&mut ed), "\"two\"");
    ed.press("C-g C-x b").unwrap();
    assert_eq!(ed.prompt(), Some("Switch to buffer (default one): "));
    assert_eq!(default(&mut ed), "\"one\"");
    ed.press("RET").unwrap();
    assert_eq!(ed.window_buffer().name, "one");
}

/// RET on empty input answers with the default even where the answer must
/// match and the default is no completion, as Emacs's
/// completion--complete-and-exit exits at once on empty input.
#[test]
fn empty_input_takes_a_default_that_is_no_completion() {
    let (mut ed, s) = setup();
    let got = s
        .eval_expression(&mut ed, r#"(e8.unreadKeys(["RET"]), e8.completingRead("x: ", ["a", "b"], { requireMatch: true, default: "zzz" }))"#)
        .unwrap();
    assert_eq!(got, r#""zzz""#);
}

/// read-buffer puts its default in the prompt, as Emacs's does with
/// format-prompt, and offers no internal buffer, whose name starts with a
/// space, as internal-complete-buffer leaves those out.
#[test]
fn read_buffer_shows_its_default_and_hides_internal_buffers() {
    let d = Driven::new("");
    d.with(|ed| {
        ed.call("get-buffer-create", vec![e8_core::Arg::Str(" scratch-hidden".into())]).ok();
    });
    d.start_eval(r#"e8.setVariable("got", e8.funcall("read-buffer", "Buffer: ", "*scratch*"));"#);
    assert_eq!(d.prompt().as_deref(), Some("Buffer (default *scratch*): "));
    let names = d.with(|ed| ed.minibuffer_completions());
    assert!(names.iter().all(|n| !n.starts_with(' ')), "{names:?}");
    d.press("RET");
    assert_eq!(d.variable("got").as_deref(), Some("\"*scratch*\""));
}

/// Waits until a directory's modification and change times are more than
/// two seconds old.
fn settle(dir: &std::path::Path) {
    use std::os::unix::fs::MetadataExt;
    loop {
        let m = std::fs::metadata(dir).unwrap();
        let last = m.mtime().max(m.ctime()) as u64 + 1;
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
        if now >= last + 2 {
            return;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Typing a file name in a directory of 26,000 entries, with icomplete on
/// as it is by default: each key matches and sorts its names and shows
/// them, the listing kept while the directory is unchanged. Timed, so it
/// can fail when the machine is busy: rerun it alone, or with `CI` set.
#[test]
fn typing_a_file_name_in_a_large_directory_is_quick() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("many");
    std::fs::create_dir(&dir).unwrap();
    for i in 0..26_000 {
        std::fs::write(dir.join(format!("file{i:05}.txt")), "").unwrap();
    }
    // A directory listed within two seconds of a change is listed again at
    // each key, and its change time cannot be set back.
    settle(&dir);
    let (mut ed, _s) = setup();
    ed.make_local_variable("default-directory");
    ed.set_variable("default-directory", Value::Str(format!("{}/", dir.display())));
    ed.press("C-x C-f").unwrap();
    // E8_ROUNDS types the name and deletes it that many times first, to
    // profile with macOS's sample (docs/performance.md).
    let rounds: usize = std::env::var("E8_ROUNDS").ok().and_then(|r| r.parse().ok()).unwrap_or(0);
    for _ in 0..rounds {
        ed.type_text("file12345.txt");
        for _ in 0..13 {
            ed.press("DEL").unwrap();
        }
    }
    let mut times = Vec::new();
    for c in "file12345.txt".chars() {
        let started = std::time::Instant::now();
        ed.type_text(&c.to_string());
        times.push(started.elapsed());
    }
    assert_eq!(ed.minibuffer_strings().1, " [Matched]");
    // The middle key, once few names match: 14 ms in this build at a load
    // of 10, and 50 to 70 ms with the directory listed at each key. Time
    // cannot tell those apart on a busy machine, so whether the listing is
    // kept is tested without timing it, in e8-core; this guards only
    // against keys taking most of a second, with room for a load that
    // slows the machine tenfold.
    let mut sorted = times.clone();
    sorted.sort();
    let median = sorted[sorted.len() / 2];
    let limit = std::time::Duration::from_millis(if std::env::var_os("CI").is_some() { 1500 } else { 500 });
    assert!(median < limit, "{median:?} the middle key of {times:?}");
}
