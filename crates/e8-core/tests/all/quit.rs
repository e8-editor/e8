//! Quitting, as Emacs's `quit-flag`: asked for from another thread, as a
//! front end's input thread will, and signalled as `quit` at the next safe
//! point, with the buffer as it was before the step that was stopped.

use std::time::{Duration, Instant};

use e8_core::{Editor, Value};

/// Asks the editor to quit from another thread after a pause.
fn quit_after(ed: &Editor, wait: Duration) -> std::thread::JoinHandle<()> {
    let handle = ed.quit_handle();
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        handle.request();
    })
}

#[test]
fn a_slow_regexp_search_is_quit_from_another_thread() {
    let mut ed = Editor::new();
    ed.type_text(&"a".repeat(30_000));
    ed.press("M-<").unwrap();
    let text = ed.buffer().slice(0..ed.buffer().len());
    let asker = quit_after(&ed, Duration::from_millis(100));
    let start = Instant::now();
    // Backtracks without end: each start position tries every split of the a's.
    let found = ed.search("\\(a*\\)*b", 0, &e8_core::SearchOptions { regexp: true, ..Default::default() });
    asker.join().unwrap();
    let err = found.expect_err("quit");
    assert!(err.is("quit"), "{err}");
    assert!(start.elapsed() < Duration::from_secs(5), "quit promptly: {:?}", start.elapsed());
    assert_eq!(ed.buffer().slice(0..ed.buffer().len()), text, "the buffer as it was");
    assert!(!ed.quit_state().requested(), "the flag is answered");
}

#[test]
fn call_process_is_quit_and_its_program_killed() {
    let mut ed = Editor::new();
    let asker = quit_after(&ed, Duration::from_millis(200));
    let start = Instant::now();
    // A program that would run for half a minute, as one waiting for input that never comes.
    let result = ed.call_process(&["sleep".to_string(), "30".to_string()], None, None);
    asker.join().unwrap();
    let err = result.expect_err("quit");
    assert!(err.is("quit"), "{err}");
    assert!(start.elapsed() < Duration::from_secs(5), "quit promptly: {:?}", start.elapsed());
    // And a program that finishes gives its output and code, as before.
    let (code, out) = ed.call_process(&["sh".to_string(), "-c".to_string(), "echo hi; exit 3".to_string()], None, None).unwrap();
    assert_eq!((code, out.as_str()), (3, "hi\n"));
}

#[test]
fn scanning_balanced_expressions_stops_at_a_quit() {
    let mut ed = Editor::new();
    ed.type_text(&format!("({}", "x ".repeat(50_000)));
    ed.request_quit();
    let err = ed.scanner().scan_lists(0, 1, 0, false).expect_err("quit");
    assert!(err.is("quit"));
    // Answered, the next scan goes to the end and finds no close.
    assert!(!ed.scanner().scan_lists(0, 1, 0, false).is_err_and(|e| e.is("quit")));
}

#[test]
fn inhibit_quit_defers_it_until_it_is_nil() {
    let mut ed = Editor::new();
    ed.set_variable("inhibit-quit", Value::Bool(true));
    ed.request_quit();
    assert!(ed.maybe_quit().is_ok(), "inhibited");
    assert!(ed.quit_state().requested(), "and still asked for");
    ed.set_variable("inhibit-quit", Value::Bool(false));
    assert!(ed.maybe_quit().unwrap_err().is("quit"));
    assert!(ed.maybe_quit().is_ok(), "once");
}

#[test]
fn a_command_starts_with_no_quit_pending() {
    let mut ed = Editor::new();
    ed.type_text("abc");
    ed.request_quit();
    // As Emacs's command loop clears quit-flag before each command.
    ed.press("C-b").unwrap();
    assert_eq!(ed.buffer().point(), 2);
    assert!(!ed.quit_state().requested());
}

/// accept-process-output inside while-no-input, as a terminal Emacs 30.2
/// does: a key that comes sets the flag, but the wait ends only once it
/// wakes for a timer or process output, and with none runs to its timeout.
#[test]
fn accept_process_output_sees_a_key_inside_while_no_input_only_once_it_wakes() {
    let mut ed = Editor::new();
    let state = ed.quit_state().clone();
    state.throw_on_input_begin();
    state.key_sent(false);
    let start = Instant::now();
    let waited = ed.wait_for_process_output_id(None, Some(0.3));
    assert!(matches!(waited, Ok(false)), "nothing woke it: {waited:?}");
    assert!(start.elapsed() >= Duration::from_millis(250), "it ran to its timeout");
    ed.run_with_timer(0.05, Some(0.05), std::rc::Rc::new(|_: &mut Editor, _: &[Value]| Ok(())));
    let start = Instant::now();
    let woken = ed.wait_for_process_output_id(None, Some(30.0));
    assert!(woken.as_ref().is_err_and(|e| e.is("throw-on-input")), "the timer woke it: {woken:?}");
    assert!(start.elapsed() < Duration::from_secs(10));
    assert!(state.throw_on_input_end(), "while-no-input says input came");
}

/// A timer runs with inhibit-quit bound, as Emacs's timer_check_2 runs it:
/// a C-g that comes while it runs does not stop it, and quits the code it
/// interrupted once it is done.
#[test]
fn a_quit_while_a_timer_runs_waits_for_the_timer_to_end() {
    let mut ed = Editor::new();
    let quit_inside = std::rc::Rc::new(std::cell::Cell::new(None));
    let seen = quit_inside.clone();
    ed.run_with_timer(
        0.0,
        None,
        std::rc::Rc::new(move |ed: &mut Editor, _: &[Value]| {
            ed.request_quit();
            seen.set(Some(ed.maybe_quit().is_ok()));
            Ok(())
        }),
    );
    ed.run_timers();
    assert_eq!(quit_inside.get(), Some(true), "the timer was not stopped");
    assert!(ed.maybe_quit().is_err_and(|e| e.is("quit")), "the code it interrupted quits");
}
