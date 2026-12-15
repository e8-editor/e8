//! eglot: a language server, here a small fake one, hears of a buffer's
//! text and answers M-., M-?, C-M-i, renames and formatting; its
//! diagnostics show as underlined overlays.

use std::fs;
use std::time::Duration;

use e8_core::{Arg, Editor, Value};
use e8_script::Scripting;

/// An editor visiting `text` in a file of its own, with eglot set to start
/// the fake server for text-mode buffers.
fn setup(text: &str) -> Option<(Editor, Scripting, tempfile::TempDir)> {
    let python = ["python3", "/usr/bin/python3"].into_iter().find(|p| std::process::Command::new(p).arg("-V").output().is_ok())?;
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    let file = dir.path().join("notes.txt");
    fs::write(&file, text).unwrap();
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    let server = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/data/fake_lsp.py");
    ed.set_variable(
        "eglot-server-programs",
        Value::List(vec![Value::List(vec![
            Value::List(vec![Value::Str("text-mode".into())]),
            Value::List(vec![Value::Str(python.into()), Value::Str(server.into())]),
        ])]),
    );
    ed.call("find-file", vec![Arg::Str(file.display().to_string())]).unwrap();
    ed.call("eglot", vec![]).unwrap();
    Some((ed, s, dir))
}

/// Lets the server's notifications in, as the command loop does while idle.
fn settle(ed: &mut Editor) {
    let _ = ed.wait_for_process_output(None, Some(0.3));
    ed.advance_clock(Duration::from_millis(600));
    let _ = ed.wait_for_process_output(None, Some(0.3));
}

fn text(ed: &Editor) -> String {
    let b = ed.window_buffer();
    b.slice(0..b.len())
}

#[test]
fn a_server_answers_definitions_references_and_completion() {
    let Some((mut ed, s, _dir)) = setup("alpha beta\ngamma alpha\nalp") else { return };
    assert_eq!(ed.variable("eglot--managed-mode"), Some(Value::Bool(true)));
    assert!(ed.echo().is_some_and(|m| m.starts_with("[eglot] Connected!")), "{:?}", ed.echo());
    // M-. on the second alpha goes to the first.
    ed.press("M-< C-n C-e M-b M-.").unwrap();
    assert_eq!(ed.window_buffer().point(), 0);
    // M-, comes back.
    ed.press("M-,").unwrap();
    assert_eq!(ed.window_buffer().point(), 17);
    // M-? lists both in *xref*.
    ed.press("M-?").unwrap();
    assert_eq!(ed.window_buffer().name, "*xref*");
    assert!(text(&ed).contains("1:alpha beta") && text(&ed).contains("2:gamma alpha"), "{}", text(&ed));
    ed.press("q").unwrap();
    // C-M-i completes "alp" to the one word it starts.
    ed.press("M->").unwrap();
    ed.press("C-M-i").unwrap();
    assert_eq!(text(&ed), "alpha beta\ngamma alpha\nalpha");
    let _ = s;
}

#[test]
fn diagnostics_show_and_follow_edits() {
    let Some((mut ed, _s, _dir)) = setup("good bad\nfine\n") else { return };
    settle(&mut ed);
    let overlays = |ed: &Editor| ed.window_buffer().overlays().filter(|o| o.props.get("face") == Some(&Value::Str("flymake-warning".into()))).map(|o| (o.start, o.end)).collect::<Vec<_>>();
    assert_eq!(overlays(&ed), [(5, 8)]);
    // An edit reaches the server once E8 is idle, and its diagnostics come back.
    ed.press("M-> C-p").unwrap();
    ed.type_text("bad ");
    settle(&mut ed);
    assert_eq!(overlays(&ed), [(5, 8), (9, 12)]);
    // M-x flymake-goto-next-error goes to one and says what it is.
    ed.press("M-<").unwrap();
    ed.call("flymake-goto-next-error", vec![]).unwrap();
    assert_eq!(ed.window_buffer().point(), 5);
    assert_eq!(ed.echo(), Some("fake: bad word"));
}

#[test]
fn rename_and_format_edit_the_buffer() {
    let Some((mut ed, _s, _dir)) = setup("one two  \none   \n") else { return };
    ed.press("M-<").unwrap();
    ed.call("eglot-rename", vec![Arg::Str("uno".into())]).unwrap();
    assert_eq!(text(&ed), "uno two  \nuno   \n");
    ed.call("eglot-format-buffer", vec![]).unwrap();
    assert_eq!(text(&ed), "uno two\nuno\n");
    ed.call("eglot-shutdown", vec![]).unwrap();
    assert_eq!(ed.variable("eglot--managed-mode"), Some(Value::Bool(false)));
}

/// Pauses as the user does, `ms` of idle time, and lets the server's
/// answers in for up to `secs` seconds or until the echo area shows `want`.
fn pause_for(ed: &mut Editor, ms: u64, secs: f64, want: &str) {
    ed.advance_clock(Duration::from_millis(ms));
    let until = std::time::Instant::now() + Duration::from_secs_f64(secs);
    while std::time::Instant::now() < until && ed.echo() != Some(want) {
        let _ = ed.wait_for_process_output(None, Some(0.05));
    }
}

/// What point is on is asked of the server without waiting for it, as
/// Emacs's eglot asks through eldoc: a server slow to answer, as pyright is
/// while it reads a project, held E8 still until it answered or three
/// seconds passed, at each pause.
#[test]
fn a_slow_answer_to_a_hover_does_not_hold_up_the_keys() {
    let Some((mut ed, _s, _dir)) = setup("quick\nslow word\n\n") else { return };
    settle(&mut ed);
    // The pause after which the hover is asked for returns at once.
    ed.press("C-n").unwrap();
    let t = std::time::Instant::now();
    ed.advance_clock(Duration::from_millis(600));
    assert!(t.elapsed() < Duration::from_secs(1), "the pause took {:?}", t.elapsed());
    // The answer shows once it comes, point being where it was.
    pause_for(&mut ed, 0, 5.0, "the word slow");
    assert_eq!(ed.echo(), Some("the word slow"));
    ed.press("C-e").unwrap();
    pause_for(&mut ed, 600, 5.0, "the word word");
    assert_eq!(ed.echo(), Some("the word word"));
    // Asked for, then moved on before the answer, to where there is
    // nothing to say: the answer is not shown.
    ed.press("C-a").unwrap();
    let t = std::time::Instant::now();
    ed.advance_clock(Duration::from_millis(600));
    assert!(t.elapsed() < Duration::from_secs(1), "the pause took {:?}", t.elapsed());
    ed.press("C-n").unwrap();
    pause_for(&mut ed, 600, 3.0, "the word slow");
    assert_ne!(ed.echo(), Some("the word slow"));
    // Asked for, then a command that says something without moving point:
    // the late answer does not cover what it said, as eldoc's does not.
    ed.press("C-p").unwrap();
    pause_for(&mut ed, 600, 0.0, "");
    ed.press("C-x =").unwrap();
    let said = ed.echo().map(str::to_string);
    assert!(said.as_deref().is_some_and(|m| m.starts_with("Char: s")), "{said:?}");
    pause_for(&mut ed, 0, 3.0, "the word slow");
    assert_eq!(ed.echo().map(str::to_string), said);
}

/// Once connected the server hears its settings, as
/// eglot-signal-didChangeConfiguration sends them: pyright neither checks a
/// file nor answers anything until it has, so every pause waited three
/// seconds for a hover that never came.
#[test]
fn the_server_is_sent_its_settings_once_connected() {
    let Some((mut ed, s, _dir)) = setup("settings\n") else { return };
    ed.press("M-<").unwrap();
    pause_for(&mut ed, 600, 5.0, "settings {}");
    assert_eq!(ed.echo(), Some("settings {}"));
    // Settings of its own, once started again.
    s.eval_expression(&mut ed, r#"e8.setVariable("eglot-workspace-configuration", { fake: { level: 3 } })"#).unwrap();
    ed.call("eglot-reconnect", vec![]).unwrap();
    ed.press("C-e").unwrap();
    pause_for(&mut ed, 600, 5.0, r#"settings {"fake": {"level": 3}}"#);
    assert_eq!(ed.echo(), Some(r#"settings {"fake": {"level": 3}}"#));
}



/// Against gopls, where it is installed: completing a package not yet
/// imported puts in the name and, as gopls's additionalTextEdits say, the
/// import, as Emacs's eglot does.
#[test]
fn gopls_completion_adds_the_import_a_package_needs() {
    if std::process::Command::new("gopls").arg("version").output().is_err() {
        return;
    }
    let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
    fs::write(dir.path().join("go.mod"), "module m\n\ngo 1.21\n").unwrap();
    let file = dir.path().join("main.go");
    fs::write(&file, "package main\n\nfunc main() {\n\t_ = strings.ToUpp\n}\n").unwrap();
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    ed.set_frame_size(80, 24);
    ed.call("find-file", vec![Arg::Str(file.display().to_string())]).unwrap();
    ed.call("eglot", vec![]).unwrap();
    for _ in 0..20 {
        settle(&mut ed);
    }
    // After "strings.ToUpp", where only ToUpper is left.
    let at = text(&ed).find("ToUpp").unwrap() + "ToUpp".len();
    ed.window_buffer_mut().set_point(at);
    ed.press("C-M-i").unwrap();
    let mut done = false;
    for _ in 0..20 {
        if text(&ed).contains("strings.ToUpper") {
            done = true;
            break;
        }
        settle(&mut ed);
    }
    assert!(done, "{}", text(&ed));
    assert!(text(&ed).contains("import \"strings\""), "{}", text(&ed));
    // The list shows each with its detail, as gopls gives it.
    ed.press("C-a C-k").unwrap();
    ed.type_text("\t_ = strings.Split");
    ed.call("completion-help-at-point", vec![]).unwrap();
    let list = s.eval_expression(&mut ed, r#"e8.getBuffer("*Completions*") ? e8.withCurrentBuffer("*Completions*", () => e8.bufferText(e8.pointMin(), e8.pointMax())) : """#).unwrap();
    assert!(list.contains("Split func(s string, sep string) []string"), "{list}");
}

/// Times moving and typing in a file under whatever server a configuration
/// starts for it, as a user meets it (docs/performance.md, "eglot no longer
/// waits for pyright at each pause"): E8_EGLOT_LIVE_CONFIG names a copy of
/// the configuration directory, and E8_EGLOT_LIVE_FILE a copy of a file in a
/// copy of its project, as the file is saved at the end. Prints how long
/// each key took and the longest the editor could not take a key in the
/// pause after it.
///
/// ```text
/// E8_EGLOT_LIVE_CONFIG=... E8_EGLOT_LIVE_FILE=... cargo nextest run -p e8-script --test all --run-ignored ignored-only --no-capture eglot::live_python_timings
/// ```
#[test]
#[ignore]
fn live_python_timings() {
    use std::time::Instant;
    let (Ok(config), Ok(file)) = (std::env::var("E8_EGLOT_LIVE_CONFIG"), std::env::var("E8_EGLOT_LIVE_FILE")) else { return };
    let mut ed = Editor::new();
    ed.set_frame_size(120, 50);
    let t = Instant::now();
    let _s = e8_script::config::setup_in(&mut ed, std::path::Path::new(&config), true, |_, _| Ok(())).unwrap();
    eprintln!("config: {:?}", t.elapsed());
    // With E8_EGLOT_LIVE_OFF, the same without a server, to compare.
    if std::env::var_os("E8_EGLOT_LIVE_OFF").is_some() {
        ed.set_variable("eglot-server-programs", Value::List(vec![]));
    }
    let t = Instant::now();
    ed.call("find-file", vec![Arg::Str(file)]).unwrap();
    eprintln!("find-file: {:?} echo {:?} mode {:?}", t.elapsed(), ed.echo(), ed.variable("major-mode"));
    // Idle for `secs`, as the command loop is between keys: the longest
    // single pass, less what it was asked to wait, is how long E8 could not
    // take a key.
    let idle = |ed: &mut Editor, secs: f64| -> f64 {
        let until = Instant::now() + Duration::from_secs_f64(secs);
        let mut worst = 0.0f64;
        while Instant::now() < until {
            let t = Instant::now();
            let _ = ed.wait_for_process_output(None, Some(0.02));
            worst = worst.max(t.elapsed().as_secs_f64() - 0.02);
        }
        worst * 1000.0
    };
    let report = |what: &str, ed: &mut Editor, keys: &str, pause: f64| {
        let t = Instant::now();
        ed.press(keys).unwrap();
        let _ = ed.redisplay();
        let key = t.elapsed().as_secs_f64() * 1000.0;
        let stall = idle(ed, pause);
        eprintln!("{what:>10} {keys:>8}: key {key:8.1} ms, idle stall {stall:8.1} ms");
    };
    report("start", &mut ed, "C-l", 0.1);
    for _ in 0..8 {
        report("move", &mut ed, "C-n", 0.7);
    }
    for _ in 0..8 {
        report("move-fast", &mut ed, "C-n", 0.1);
    }
    ed.press("C-e RET").unwrap();
    for c in "value = compute(1, 2)".chars() {
        let k = if c == ' ' { "SPC".to_string() } else { c.to_string() };
        report("type", &mut ed, &k, 0.15);
    }
    report("pause", &mut ed, "C-a", 1.5);
    for c in "x".chars() {
        report("type", &mut ed, &c.to_string(), 0.7);
    }
    report("save", &mut ed, "C-x C-s", 1.0);
    eprintln!("echo {:?}", ed.echo());
}
