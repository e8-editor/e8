//! Quitting scripts, as `C-g` quits Lisp: a quit asked for from another
//! thread is signalled at the script's next call into the editor or loop
//! check, as a `quit` it can catch, with its `finally` blocks run and what
//! it bound restored. A script that never checks is stopped after three
//! requests, and the editor restores what it bound.

use std::time::Duration;

use e8_core::{Editor, Value};
use e8_script::Scripting;

fn setup() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    (ed, s)
}

/// Asks the editor to quit `times` times from another thread, a little apart.
fn quit_soon(ed: &Editor, times: usize) -> std::thread::JoinHandle<()> {
    let handle = ed.quit_handle();
    std::thread::spawn(move || {
        for _ in 0..times {
            std::thread::sleep(Duration::from_millis(150));
            handle.request();
        }
    })
}

fn quit_message(ed: &mut Editor, s: &Scripting, code: &str, times: usize) -> String {
    let asker = quit_soon(ed, times);
    let result = s.eval_expression(ed, code);
    asker.join().unwrap();
    result.expect_err("quit").to_string()
}

#[test]
fn a_loop_without_calls_is_quit_and_its_finally_runs() {
    let (mut ed, s) = setup();
    let err = quit_message(&mut ed, &s, "(() => { let n = 0; try { while (true) { n++; } } finally { e8.setDefault('cleaned', true) } })()", 1);
    assert!(err.contains("Quit"), "{err}");
    assert_eq!(ed.variable("cleaned"), Some(Value::Bool(true)));
}

#[test]
fn a_loop_of_calls_is_quit_and_let_bindings_are_restored() {
    let (mut ed, s) = setup();
    let err = quit_message(&mut ed, &s, "e8.letBind({ 'fill-column': 5 }, () => { for (;;) e8.point(); })", 1);
    assert!(err.contains("Quit"), "{err}");
    assert_eq!(ed.variable("fill-column"), Some(Value::Number(70.0)));
}

#[test]
fn condition_case_catches_quit() {
    let (mut ed, s) = setup();
    let asker = quit_soon(&ed, 1);
    let got = s.eval_expression(&mut ed, "e8.conditionCase(() => { while (true) {} }, { quit: () => 'caught' })").unwrap();
    asker.join().unwrap();
    assert_eq!(got, "\"caught\"");
}

#[test]
fn inhibit_quit_defers_it_to_the_first_call_after() {
    let (mut ed, s) = setup();
    let err = s
        .eval_expression(
            &mut ed,
            "(() => { e8.letBind({ 'inhibit-quit': true }, () => { e8.setQuitFlag(true); for (let i = 0; i < 5000; i++) e8.point(); e8.setDefault('done', true); }); e8.point(); return 'after'; })()",
        )
        .expect_err("quit after");
    assert!(err.to_string().contains("Quit"), "{err}");
    assert_eq!(ed.variable("done"), Some(Value::Bool(true)), "the inhibited part ran to its end");
    // with-local-quit quits inside where it is inhibited outside, and the
    // quit ends only its body: the code around it goes on, given nil, with
    // quit-flag set again, as Emacs's macro catches quit and sets it.
    let got = s
        .eval_expression(
            &mut ed,
            "e8.letBind({ 'inhibit-quit': true }, () => { const got = e8.conditionCase(() => e8.withLocalQuit(() => { e8.setQuitFlag(true); e8.point(); return 'no'; }), { quit: () => 'quit around' }); const flag = e8.quitFlag(); e8.setQuitFlag(false); return JSON.stringify([got ?? null, flag]); })",
        )
        .unwrap();
    assert_eq!(got, r#""[null,true]""#);
    // Where quitting is not inhibited around it, the quit goes on out.
    let got = s
        .eval_expression(&mut ed, "e8.conditionCase(() => e8.withLocalQuit(() => { e8.setQuitFlag(true); e8.point(); return 'no'; }), { quit: () => 'quit around' })")
        .unwrap();
    assert_eq!(got, "\"quit around\"");
}

#[test]
fn a_script_that_never_checks_is_stopped_and_its_bindings_restored() {
    let (mut ed, s) = setup();
    ed.switch_to_buffer("elsewhere");
    ed.switch_to_buffer("*scratch*");
    // eval'd code gets no loop checks, so only the emergency exit stops it.
    let err = quit_message(
        &mut ed,
        &s,
        "e8.withCurrentBuffer('elsewhere', () => e8.letBind({ 'fill-column': 5 }, () => { try { eval('while (true) {}'); } finally { e8.setDefault('cleaned', true); } }))",
        4,
    );
    assert!(err.contains("Quit: the command was stopped"), "{err}");
    assert_eq!(ed.variable("cleaned"), None, "no finally runs in an emergency");
    assert_eq!(ed.variable("fill-column"), Some(Value::Number(70.0)), "the binding stack is unwound");
    assert_eq!(ed.buffer().name, "*scratch*", "and the current buffer put back");
    // The editor carries on.
    assert_eq!(s.eval_expression(&mut ed, "1 + 1").unwrap(), "2");
}

#[test]
fn a_quit_with_local_quit_caught_in_an_idle_timer_is_then_read_as_c_g() {
    // A timer run while no command runs, quit inside its with-local-quit:
    // the timer runs on, and the flag it leaves set is read as the C-g, so
    // keyboard-quit says Quit and clears it, as Emacs 30.2 does, rather
    // than quitting whatever comes next.
    let d = crate::driven::Driven::new("");
    d.eval(r#"e8.callWithPrefix(-1, "show-paren-mode");"#);
    d.eval(r#"e8.runWithTimer(5, undefined, () => { e8.withLocalQuit(() => { for (;;) e8.point(); }); e8.setDefault("after", true); });"#);
    d.0.run(|ed| ed.advance_clock(Duration::from_secs(5)));
    // The timer loops on the editor's thread meanwhile.
    std::thread::sleep(Duration::from_millis(300));
    d.0.key(e8_core::Key::parse("C-g").unwrap());
    d.0.settle();
    assert_eq!(d.variable("after").as_deref(), Some("true"), "the timer ran on");
    assert_eq!(d.message().as_deref(), Some("Quit"));
    assert_eq!(d.eval_expression("e8.quitFlag()"), "false");
    assert_eq!(d.eval_expression("e8.point()"), "0", "nothing after is quit");
}
