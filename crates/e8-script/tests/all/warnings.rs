//! display-warning, warn and lwarn, as warnings.el logs and shows warnings.

use e8_core::Editor;
use e8_script::Scripting;

fn editor() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    (ed, s)
}

fn warnings(ed: &Editor) -> String {
    ed.buffers().iter().find(|b| b.name == "*Warnings*").map(|b| b.slice(0..b.len())).unwrap_or_default()
}

/// A warning is logged with its level and type, and *Warnings* is shown.
#[test]
fn a_warning_is_logged_and_shown() {
    let (mut ed, s) = editor();
    s.eval_typescript(&mut ed, "t.ts", r#"e8.funcall("warn", "Look at `%s'", "this"); e8.funcall("lwarn", [e8.intern("org"), e8.intern("id")], e8.intern(":error"), "Broken %d", 3);"#.to_string())
        .unwrap();
    assert_eq!(warnings(&ed), "\u{26d4} Warning (emacs): Look at \u{2018}this\u{2019}\n\u{26d4} Error (org): Broken 3\n");
    assert!(ed.windows().iter().any(|w| w.buffer.name == "*Warnings*"));
}

/// Levels below warning-minimum-log-level are not logged, below
/// warning-minimum-level not shown; suppressed types likewise.
#[test]
fn levels_and_types_suppress() {
    let (mut ed, s) = editor();
    s.eval_typescript(
        &mut ed,
        "t.ts",
        r#"e8.funcall("display-warning", e8.intern("a"), "debug", e8.intern(":debug"));
        e8.setVariable("warning-suppress-log-types", [[e8.intern("b")]]);
        e8.funcall("display-warning", e8.intern("b"), "suppressed");
        e8.funcall("display-warning", [e8.intern("b"), e8.intern("sub")], "subtype suppressed");
        e8.setVariable("warning-suppress-types", [[e8.intern("c")]]);
        e8.funcall("display-warning", e8.intern("c"), "logged only");"#
            .to_string(),
    )
    .unwrap();
    assert_eq!(warnings(&ed), "\u{26d4} Warning (c): logged only\n");
    assert!(!ed.windows().iter().any(|w| w.buffer.name == "*Warnings*"));
    let (mut ed, s) = editor();
    s.eval_typescript(&mut ed, "t.ts", r#"e8.message(String(e8.funcall("warning-numeric-level", e8.intern(":error"))));"#.to_string()).unwrap();
    assert_eq!(ed.echo(), Some("3"));
}

/// An emergency rings the bell; a fill prefix fills the warning.
#[test]
fn emergencies_and_filling() {
    let (mut ed, s) = editor();
    s.eval_typescript(
        &mut ed,
        "t.ts",
        r#"e8.funcall("display-warning", e8.intern("e"), "emerg", e8.intern(":emergency"));
        e8.setVariable("warning-fill-prefix", "    ");
        e8.setVariable("warning-fill-column", 30);
        e8.funcall("display-warning", e8.intern("z"), "a long message that goes on and on past the column");"#
            .to_string(),
    )
    .unwrap();
    let w = warnings(&ed);
    assert!(w.starts_with("\u{26d4} Emergency (e): emerg\n\u{26d4} Warning (z): a"), "{w}");
    // Filled: continued on lines of its own, after the prefix.
    assert!(w.lines().count() > 3 && w.lines().skip(2).all(|l| l.starts_with("    ")), "{w}");
}

/// An obsolete level name is warned of and taken as its new one.
#[test]
fn obsolete_levels() {
    let (mut ed, s) = editor();
    s.eval_typescript(&mut ed, "t.ts", r#"e8.funcall("display-warning", e8.intern("x"), "old", e8.intern("critical"));"#.to_string()).unwrap();
    assert_eq!(
        warnings(&ed),
        "\u{26d4} Warning (emacs): Warning level \u{2018}critical\u{2019} is obsolete; use \u{2018}:emergency\u{2019} instead\n\u{26d4} Emergency (x): old\n"
    );
}

/// Warnings made while E8 starts, as init.ts makes them, wait until it has
/// started, a run of the same one shown once with how many times, as
/// Emacs's display-warning delays them and collapse-delayed-warnings
/// joins them; warnings after startup show at once.
#[test]
fn warnings_while_starting_wait_until_startup_has_ended() {
    let config = tempfile::tempdir().unwrap();
    std::fs::write(
        config.path().join("init.ts"),
        r#"e8.funcall("warn", "early %d", 1);
e8.funcall("warn", "early %d", 1);
e8.funcall("display-warning", e8.intern("x"), "second", e8.intern(":error"));
e8.setDefault("warnings-while-starting", e8.getBuffer("*Warnings*") !== undefined);
e8.addHook("after-init-hook", () => e8.funcall("warn", "in after-init-hook"));
e8.addHook("emacs-startup-hook", () => e8.funcall("warn", "in emacs-startup-hook"));
"#,
    )
    .unwrap();
    let mut ed = Editor::new();
    let s = e8_script::config::setup_in(&mut ed, config.path(), true, |_, _| Ok(())).unwrap();
    assert_eq!(ed.variable("warnings-while-starting"), Some(e8_core::Value::Bool(false)), "none shown while starting");
    // In the order Emacs 30.2 gave: after-init-hook's at once, then those kept, then emacs-startup-hook's.
    assert_eq!(
        warnings(&ed),
        "\u{26d4} Warning (emacs): in after-init-hook\n\u{26d4} Warning (emacs): early 1 [2 times]\n\u{26d4} Error (x): second\n\u{26d4} Warning (emacs): in emacs-startup-hook\n"
    );
    assert!(ed.windows().iter().any(|w| w.buffer.name == "*Warnings*"));
    assert_eq!(s.eval_expression(&mut ed, "e8.variable(\"delayed-warnings-list\") ?? null").unwrap(), "null");
    s.eval_typescript(&mut ed, "t.ts", r#"e8.funcall("warn", "later");"#.to_string()).unwrap();
    assert!(warnings(&ed).ends_with("\u{26d4} Warning (emacs): later\n"), "shown at once: {}", warnings(&ed));
}

/// A warning kept with delay-warning is shown after the next command, as
/// Emacs's command loop runs delayed-warnings-hook.
#[test]
fn a_delayed_warning_shows_after_the_next_command() {
    let (mut ed, s) = editor();
    s.eval_typescript(&mut ed, "t.ts", r#"e8.funcall("delay-warning", e8.intern("x"), "kept");"#.to_string()).unwrap();
    assert_eq!(warnings(&ed), "");
    ed.press("C-f").unwrap();
    assert_eq!(warnings(&ed), "\u{26d4} Warning (x): kept\n");
}

/// With warning-series t, the warnings that follow are a series: *Warnings*
/// keeps point, and shows, where the series began, as warnings.el does; a
/// function there is called before the first.
#[test]
fn warning_series_keeps_point_at_its_start() {
    let (mut ed, s) = editor();
    let got = s
        .eval_expression(
            &mut ed,
            r#"(() => {
  e8.funcall("warn", "before");
  e8.defun("start-series", () => e8.setDefault("series-started", true));
  return e8.letBind({ "warning-series": "start-series" }, () => {
    e8.funcall("warn", "one");
    e8.funcall("warn", "two");
    return JSON.stringify([e8.withCurrentBuffer("*Warnings*", () => e8.point()), e8.markerPosition(e8.variable("warning-series") as e8.Marker), e8.variable("series-started")]);
  });
})()"#,
        )
        .unwrap();
    let start = "\u{26d4} Warning (emacs): before\n".chars().count();
    assert_eq!(got, format!("\"[{start},{start},true]\""));
}

/// A warning-series that is no symbol, as 5, is no series and no function,
/// as warnings.el's symbolp has it: the warning is logged as any other.
#[test]
fn a_warning_series_that_is_no_symbol_is_ignored() {
    let (mut ed, s) = editor();
    s.eval_typescript(&mut ed, "t.ts", r#"e8.letBind({ "warning-series": 5 }, () => e8.funcall("warn", "plain"));"#.to_string()).unwrap();
    assert_eq!(warnings(&ed), "\u{26d4} Warning (emacs): plain\n");
}
