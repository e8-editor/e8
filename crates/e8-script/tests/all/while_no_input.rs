//! `input-pending-p` and `while-no-input`, as Emacs's: code running while
//! keys come sees them waiting, and a `while-no-input` ends when one comes,
//! at its next check, the key then running as a command.

use std::time::Duration;

use crate::driven::Driven;
use e8_core::Editor;
use e8_core::Key;
use e8_script::Scripting;

fn setup() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    (ed, s)
}

fn key(name: &str) -> Key {
    Key::parse(name).unwrap()
}

/// Says from another thread, a little later, that a key came, as a front
/// end does sending one: the editor without a driver never takes it.
fn key_soon(ed: &Editor) -> std::thread::JoinHandle<()> {
    let handle = ed.quit_handle();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        handle.state().key_sent(false);
    })
}

/// Types `<f5>`, running `command`, and `x` while it runs: whether the
/// command saw `x` come or not, `x` runs after it, inserting itself.
fn run_and_type_meanwhile(d: &Driven, command: &str) {
    d.eval(&format!(r#"e8.defineKey("global-map", "<f5>", "{command}");"#));
    let before = d.text();
    d.0.key(key("<f5>"));
    std::thread::sleep(Duration::from_millis(100));
    d.0.key(key("x"));
    d.0.settle();
    let after = d.text();
    assert_eq!(after.chars().count(), before.chars().count() + 1, "x ran as a command: {after:?}");
    assert!(after.contains('x'), "{after:?}");
}

#[test]
fn a_key_typed_while_code_runs_is_pending() {
    let d = Driven::new(
        r#"e8.defineCommand({ name: "await-input", run: () => {
          let n = 0;
          while (!e8.inputPendingP()) n++;
          e8.setDefault("saw-input", true);
        } });"#,
    );
    run_and_type_meanwhile(&d, "await-input");
    assert_eq!(d.variable("saw-input").as_deref(), Some("true"));
    assert_eq!(d.eval_expression("e8.inputPendingP() ?? false"), "false", "taken, it no longer waits");
}

#[test]
fn keys_typed_ahead_are_pending_but_a_macro_s_are_not() {
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "test.ts",
        r#"e8.defineCommand({ name: "probe", run: () => e8.setDefault("pending", e8.inputPendingP() ?? false) });
        e8.defineKey("global-map", "<f5>", "probe");"#
            .to_string(),
    )
    .unwrap();
    ed.press("<f5> a").unwrap();
    assert_eq!(ed.variable("pending"), Some(e8_core::Value::Bool(true)), "a was typed ahead");
    ed.press("<f5>").unwrap();
    assert_eq!(ed.variable("pending"), Some(e8_core::Value::Bool(false)));
    ed.press("C-x ( <f5> a C-x )").unwrap();
    ed.press("C-x e").unwrap();
    assert_eq!(ed.variable("pending"), Some(e8_core::Value::Bool(false)), "a keyboard macro's keys are not input");
}

#[test]
fn while_no_input_gives_its_value_or_true_at_once_when_input_waits() {
    let (mut ed, s) = setup();
    assert_eq!(s.eval_expression(&mut ed, "e8.whileNoInput(() => 42)").unwrap(), "42");
    let got = s
        .eval_expression(&mut ed, r#"(e8.unreadKeys("a"), e8.whileNoInput(() => { e8.setDefault("ran", true); return 1; }))"#)
        .unwrap();
    assert_eq!(got, "true");
    assert_eq!(ed.variable("ran"), None, "the body never ran");
}

#[test]
fn while_no_input_ends_when_a_key_comes_and_the_key_runs() {
    let d = Driven::new(
        r#"e8.defineCommand({ name: "busy", run: () => {
          e8.setDefault("busy-result", e8.whileNoInput(() => {
            try { while (true) {} } finally { e8.setDefault("cleaned", true); }
          }));
        } });"#,
    );
    run_and_type_meanwhile(&d, "busy");
    assert_eq!(d.variable("busy-result").as_deref(), Some("true"));
    assert_eq!(d.variable("cleaned").as_deref(), Some("true"), "its finally ran");
}

// As a terminal Emacs 30.2 does, tried live: sleep-for and
// accept-process-output read no keys, so a key typed during one inside
// while-no-input sets quit-flag but is seen only when the wait next wakes,
// for a timer or process output, which then ends it; with none, the wait
// runs to its end. Timers are many in a running editor, as Emacs's undo
// timer is, so a test with none to wake it would not be one. while-no-input
// gives t, and the key runs after. A key typed before the body begins ends
// it at once (above).

/// A command running `form` inside while-no-input on <f5>, its value in `result`.
fn waiting(form: &str) -> Driven {
    Driven::new(&format!(
        r#"e8.defineCommand({{ name: "waiting", run: () => {{
          e8.setDefault("result", e8.whileNoInput(() => {{ {form}; return 7; }}));
        }} }});
        e8.defineKey("global-map", "<f5>", "waiting");"#
    ))
}

#[test]
fn a_sleep_for_inside_ends_when_a_timer_runs_after_a_key() {
    let d = waiting("e8.sleepFor(60)");
    d.eval(r#"e8.runWithTimer(5, 5, () => {});"#);
    d.press("<f5>");
    // The clock moved on, as the tests of sleep-for do, so none waits on real time.
    d.0.run(|ed| ed.advance_clock(Duration::from_secs(5)));
    d.0.settle();
    assert_eq!(d.variable("result"), None, "a timer before the key does not end it");
    d.0.key(key("x"));
    d.0.settle();
    assert_eq!(d.variable("result"), None, "nor the key alone, which waits");
    assert_eq!(d.text(), "");
    d.0.run(|ed| ed.advance_clock(Duration::from_secs(5)));
    d.0.settle();
    assert_eq!(d.variable("result").as_deref(), Some("true"), "the timer after it does");
    assert_eq!(d.text(), "x", "and the key runs");
}

#[test]
fn a_timer_that_runs_while_a_key_waits_runs_to_its_end() {
    // As Emacs runs timers, with inhibit-quit bound: a timer that calls
    // into the editor while a key waits to end a while-no-input is not
    // stopped there, and the sleep it woke ends once it is done.
    let d = waiting("e8.sleepFor(60)");
    // Off, so its idle timer, which runs first, does not take the key
    // before the one tried here.
    d.eval(r#"e8.callWithPrefix(-1, "show-paren-mode");"#);
    d.eval(r#"e8.runWithTimer(5, 5, () => { e8.setDefault("inhibited", e8.variable("inhibit-quit") ?? false); for (let i = 0; i < 2000; i++) e8.setDefault("ticks", i); e8.setDefault("ticked", true); });"#);
    d.press("<f5>");
    d.0.key(key("x"));
    d.0.settle();
    assert_eq!(d.variable("result"), None);
    d.0.run(|ed| ed.advance_clock(Duration::from_secs(5)));
    d.0.settle();
    assert_eq!(d.variable("inhibited").as_deref(), Some("true"), "it ran with inhibit-quit bound");
    assert_eq!(d.variable("ticked").as_deref(), Some("true"), "the timer ran to its end");
    assert_eq!(d.variable("ticks").as_deref(), Some("1999"));
    assert_eq!(d.variable("result").as_deref(), Some("true"), "the timer woke the sleep");
    assert_eq!(d.text(), "x");
    assert!(!d.message().unwrap_or_default().contains("Error running timer"), "{:?}", d.message());
}

#[test]
fn a_sleep_for_inside_ends_at_a_timer_whose_own_code_sees_the_key_first() {
    // A timer that turns quitting on again, as with-local-quit does, is
    // stopped there by the key, which leaves the timer, as Emacs's
    // timer-event-handler catches only errors; the sleep it woke still
    // ends, and no error is shown for the timer.
    let d = waiting("e8.sleepFor(60)");
    d.eval(r#"e8.callWithPrefix(-1, "show-paren-mode");"#);
    d.eval(r#"e8.runWithTimer(5, 5, () => { e8.withLocalQuit(() => { for (let i = 0; i < 5000; i++) e8.setDefault("lq", i); }); e8.setDefault("after", true); });"#);
    d.press("<f5>");
    d.0.key(key("x"));
    d.0.settle();
    assert_eq!(d.variable("result"), None);
    d.0.run(|ed| ed.advance_clock(Duration::from_secs(5)));
    d.0.settle();
    assert_eq!(d.variable("after"), None, "the throw left the timer");
    assert_eq!(d.variable("result").as_deref(), Some("true"), "the timer woke the sleep");
    assert_eq!(d.text(), "x");
    assert!(!d.message().unwrap_or_default().contains("Error running timer"), "{:?}", d.message());
}

#[test]
fn accept_process_output_inside_ends_when_a_timer_runs_after_a_key() {
    let d = waiting("e8.acceptProcessOutput(undefined, 30)");
    d.eval(r#"e8.runWithTimer(0.05, 0.05, () => {});"#);
    let start = std::time::Instant::now();
    d.0.key(key("<f5>"));
    std::thread::sleep(Duration::from_millis(200));
    d.0.key(key("x"));
    d.until(|text| text == "x");
    assert_eq!(d.variable("result").as_deref(), Some("true"));
    assert!(start.elapsed() < Duration::from_secs(20), "ended at the timer after the key, not the timeout");
}

#[test]
fn a_filter_whose_own_code_sees_the_key_ends_the_while_no_input_around_its_wait() {
    // A filter that turns quitting on again, as with-local-quit does, is
    // left by the key, and the throw goes on through the wait to the
    // while-no-input, as batch Emacs 30.2 gives: nothing after the wait
    // runs, and no error is shown for the filter.
    let d = waiting(
        r#"globalThis.log = ["start"];
        const p = e8.makeProcess({ name: "late", command: ["sh", "-c", "sleep 0.4; echo hi"], connectionType: "pipe",
          filter: () => { e8.withLocalQuit(() => { for (let i = 0; i < 5000; i++) e8.setDefault("lq", i); }); log.push("filter end"); } });
        e8.acceptProcessOutput(p, 8);
        log.push("after the first wait");
        e8.acceptProcessOutput(undefined, 8);
        log.push("after the second wait")"#,
    );
    d.eval(r#"e8.callWithPrefix(-1, "show-paren-mode");"#);
    let start = std::time::Instant::now();
    d.0.key(key("<f5>"));
    std::thread::sleep(Duration::from_millis(100));
    d.0.key(key("x"));
    d.until(|text| text == "x");
    assert_eq!(d.variable("result").as_deref(), Some("true"));
    assert_eq!(d.eval_expression("JSON.stringify(log)"), r#""[\"start\"]""#);
    assert!(start.elapsed() < Duration::from_secs(6), "ended at the filter, not the waits' timeouts");
    assert!(!d.message().unwrap_or_default().contains("error in process filter"), "{:?}", d.message());
}

#[test]
fn a_body_that_never_checks_still_says_input_came() {
    // As Emacs's while-no-input finds quit-flag still throw-on-input's value.
    let (mut ed, s) = setup();
    // Without a command loop sit-for sleeps, reading no input, and the
    // body returns without calling into the editor again.
    let typist = key_soon(&ed);
    let got = s.eval_expression(&mut ed, r#"e8.whileNoInput(() => { e8.sitFor(0.5); return "done"; })"#).unwrap();
    typist.join().unwrap();
    assert_eq!(got, "true");
}

#[test]
fn error_handlers_inside_do_not_catch_the_end_of_while_no_input() {
    let (mut ed, s) = setup();
    let typist = key_soon(&ed);
    let got = s
        .eval_expression(&mut ed, r#"e8.whileNoInput(() => e8.conditionCase(() => { while (true) {} }, { error: () => "caught" }))"#)
        .unwrap();
    typist.join().unwrap();
    assert_eq!(got, "true");
}

#[test]
fn a_quit_inside_while_no_input_quits_or_is_kept_where_quitting_is_inhibited() {
    let (mut ed, s) = setup();
    let handle = ed.quit_handle();
    let quitter = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        handle.request();
    });
    let got = s
        .eval_expression(&mut ed, r#"e8.conditionCase(() => e8.whileNoInput(() => { while (true) {} }), { quit: () => "quit" })"#)
        .unwrap();
    quitter.join().unwrap();
    assert_eq!(got, "\"quit\"");

    // As with-local-quit: where quitting is inhibited, it gives undefined
    // and leaves quit-flag set for when quitting is allowed again.
    let handle = ed.quit_handle();
    let quitter = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(150));
        handle.request();
    });
    let got = s
        .eval_expression(
            &mut ed,
            r#"e8.letBind({ "inhibit-quit": true }, () => {
              const value = e8.whileNoInput(() => { while (true) {} });
              const flag = e8.quitFlag();
              e8.setQuitFlag(false);
              return [value === undefined, flag];
            })"#,
        )
        .unwrap();
    quitter.join().unwrap();
    assert_eq!(got, "[true,true]");
}

#[test]
fn icomplete_works_out_completions_only_once_no_key_waits() {
    // Typed ahead, as fast typing comes, each key but the last finds the
    // next waiting, so only the last works the completions out.
    // Whether icomplete showed completions after each key, as a global
    // post-command-hook sees once icomplete's local one has run.
    let d = Driven::new(
        r#"e8.setDefault("seen", []);
        e8.addHook("post-command-hook", () => {
          if (e8.minibufferDepth() === 0) return;
          const shown = e8.overlaysIn(e8.pointMin(), e8.pointMax() + 1).some((o) => {
            const s = e8.overlayGet(o, "after-string") as any;
            return s !== undefined && s !== null && String(s.text ?? s) !== "";
          });
          e8.setDefault("seen", [...(e8.variable("seen") as string[]), `${e8.minibufferContents()}:${shown ? "shown" : "none"}`]);
        });
        e8.defineCommand({ name: "pick-fn", run: () => e8.completingRead("Name: ", () => ["alpha-one", "alpha-two", "beta"]) });"#,
    );
    d.mx("pick-fn");
    assert_eq!(d.prompt().as_deref(), Some("Name: "));
    d.eval(r#"e8.setDefault("seen", []);"#);
    d.type_text("alpha");
    let seen = d.eval_expression(r#"e8.variable("seen")"#);
    for skipped in ["\"alp:none\"", "\"alph:none\""] {
        assert!(seen.contains(skipped), "a key was waiting, so nothing was worked out: {seen}");
    }
    assert!(seen.contains("\"alpha:shown\""), "{seen}");
    assert_eq!(d.with(|ed| ed.minibuffer_strings().1), "[-]{one | two}");
}

#[test]
fn a_script_stopped_inside_while_no_input_leaves_none_running() {
    // Stopped without unwinding, no finally ends its while-no-input: the
    // editor ends it, or every key after would end scripts' commands.
    let (mut ed, s) = setup();
    s.set_time_limit(Duration::from_millis(300));
    let err = s.eval_expression(&mut ed, "e8.whileNoInput(() => eval('while (true) {}'))").unwrap_err();
    assert!(err.to_string().contains("stopped"), "{err}");
    s.set_time_limit(Duration::from_secs(60));
    ed.quit_handle().state().key_sent(false);
    let after = s.eval_expression(&mut ed, "e8.point()");
    assert!(after.is_ok(), "a key outside while-no-input ends nothing: {after:?}");
}

#[test]
fn a_key_an_inner_while_no_input_sees_ends_the_outer_too() {
    // The key comes while the outer runs, before the inner begins: the
    // inner gives true at once, and the outer ends at its next check.
    let (mut ed, s) = setup();
    let typist = key_soon(&ed);
    let got = s
        .eval_expression(
            &mut ed,
            r#"e8.whileNoInput(() => {
              e8.sitFor(0.5);
              const inner = e8.whileNoInput(() => "inner ran");
              e8.setDefault("inner", inner);
              return "outer went on";
            })"#,
        )
        .unwrap();
    typist.join().unwrap();
    assert_eq!(got, "true");
    assert_eq!(ed.variable("inner"), None, "the outer ended at the call after the inner");
}

#[test]
fn a_body_that_catches_the_end_itself_still_says_input_came() {
    let (mut ed, s) = setup();
    let typist = key_soon(&ed);
    let got = s
        .eval_expression(&mut ed, r#"e8.whileNoInput(() => { try { while (true) {} } catch { } return "went on"; })"#)
        .unwrap();
    typist.join().unwrap();
    assert_eq!(got, "true");
}
