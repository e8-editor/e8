//! Quitting, as Emacs's `quit-flag` and `maybe_quit`: `C-g` sets a flag
//! that running code checks at safe points, signalling `quit` there unless
//! `inhibit-quit` is set, in which case the flag waits until it is not.
//!
//! The flag belongs to an editor but is set from anywhere: a front end's
//! input thread, a test, the agent, through a [`QuitHandle`]. Code checks it
//! with [`Editor::maybe_quit`], or with [`QuitState::check`] where it has no
//! editor, as the regexp matcher and the syntax scanners do: between whole
//! steps, never inside one change, so a quit leaves the buffer consistent.
//! The command loop clears the flag before each command, and a key read
//! while it is set reads as `C-g`, so `keyboard-quit` runs as bound.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use crate::editor::Editor;
use crate::error::{Error, Result};

/// The flag and what decides whether it fires.
#[derive(Debug, Default)]
pub struct QuitState {
    flag: AtomicBool,
    /// How many times quitting was asked for since the flag was last
    /// answered, for the emergency exit after three.
    presses: AtomicU32,
    /// `inhibit-quit`'s value, kept here as the variable changes so checks
    /// need no lookup.
    inhibit: AtomicBool,
    /// How many quits have stopped code, so a `C-g` waiting its turn as a
    /// key can tell whether it already stopped a command.
    taken: AtomicU32,
    /// How many keys a front end has sent that the editor has not yet
    /// taken, so code can tell input is waiting while it runs, as Emacs's
    /// `input-pending-p` looks at the keyboard buffer.
    keys_waiting: AtomicU32,
    /// How many `while-no-input`s are running, as Emacs binds
    /// `throw-on-input`: while one is, a key that comes ends it.
    throw_on_input: AtomicU32,
    /// Whether a key came while a `while-no-input` ran, as Emacs sets
    /// `quit-flag` to `throw-on-input`'s value: the next check throws.
    input_came: AtomicBool,
    /// Whether a check threw `throw-on-input`, so the `while-no-input`
    /// says input came even if its body caught the throw, as a JavaScript
    /// `catch` can where Emacs's `condition-case` cannot catch a throw.
    thrown: AtomicBool,
}

impl QuitState {
    /// Whether quitting has been asked for and not yet answered.
    pub fn requested(&self) -> bool {
        self.flag.load(Ordering::Relaxed)
    }

    /// Signals `quit` if the flag is set and `inhibit-quit` is not,
    /// clearing the flag, as Emacs's `maybe_quit`. Inside a
    /// `while-no-input` that a key has come during, it signals
    /// `throw-on-input` instead, which only `while-no-input` catches, as
    /// Emacs's `process_quit_flag` throws to `throw-on-input`'s tag.
    pub fn check(&self) -> Result<()> {
        self.check_quit()?;
        if self.inhibit.load(Ordering::Relaxed) {
            return Ok(());
        }
        if self.input_came.load(Ordering::SeqCst) && self.throw_on_input.load(Ordering::SeqCst) > 0 {
            // Cleared as Emacs clears quit-flag before it throws, so the
            // body's cleanup can call into the editor.
            self.input_came.store(false, Ordering::SeqCst);
            self.thrown.store(true, Ordering::SeqCst);
            return Err(throw_on_input_error());
        }
        Ok(())
    }

    /// Signals `quit` as [`QuitState::check`] does, but leaves a key that
    /// came inside a `while-no-input` for a later check: for a wait that
    /// reads no keys, which, as Emacs's `wait_reading_process_output`, sees
    /// one only once it wakes for a timer or process output.
    pub fn check_quit(&self) -> Result<()> {
        if self.inhibit.load(Ordering::Relaxed) {
            return Ok(());
        }
        if self.flag.load(Ordering::Relaxed) {
            self.clear();
            self.taken.fetch_add(1, Ordering::Relaxed);
            return Err(quit_error());
        }
        Ok(())
    }

    /// Signals `throw-on-input` for a wait that reads no keys and has woken
    /// for a timer or process output, if a key came inside a
    /// `while-no-input`: also when what it woke for saw the key first and
    /// threw, as a timer that turns quitting on again can, with
    /// `with-local-quit` or a `while-no-input` of its own.
    pub fn check_input_after_wake(&self) -> Result<()> {
        if !self.inhibit.load(Ordering::Relaxed)
            && (self.input_came.load(Ordering::SeqCst) || self.thrown.load(Ordering::SeqCst))
            && self.throw_on_input.load(Ordering::SeqCst) > 0
        {
            return Err(throw_on_input_error());
        }
        Ok(())
    }

    /// Signals `throw-on-input` again if a check already threw it inside
    /// the `while-no-input` running: for a wait whose filter, sentinel or
    /// timer, turning quitting on again, was ended by the throw, which in
    /// Emacs goes on through the wait to the `while-no-input`.
    pub fn check_thrown(&self) -> Result<()> {
        if !self.inhibit.load(Ordering::Relaxed) && self.thrown.load(Ordering::SeqCst) && self.throw_on_input.load(Ordering::SeqCst) > 0 {
            return Err(throw_on_input_error());
        }
        Ok(())
    }

    /// Signals `throw-on-input` if a key came inside a `while-no-input`,
    /// leaving the flag for the next [`QuitState::check`] in case a caller
    /// drops the error, and leaving a quit for the next check too: for work
    /// done in steps, as completion is, where a quit could be lost.
    pub fn check_input(&self) -> Result<()> {
        if !self.inhibit.load(Ordering::Relaxed)
            && self.input_came.load(Ordering::Relaxed)
            && self.throw_on_input.load(Ordering::Relaxed) > 0
        {
            return Err(throw_on_input_error());
        }
        Ok(())
    }

    /// A front end sent a key: input is waiting, and a `while-no-input`
    /// running ends at its next check. `C-g` is counted as waiting but
    /// quits rather than throws, as Emacs's quit character sets `quit-flag`
    /// to t, whatever `throw-on-input` is.
    pub fn key_sent(&self, quit: bool) {
        self.keys_waiting.fetch_add(1, Ordering::SeqCst);
        if !quit && self.throw_on_input.load(Ordering::SeqCst) > 0 {
            self.input_came.store(true, Ordering::SeqCst);
        }
    }

    /// The editor took a key a front end sent.
    pub fn key_taken(&self) {
        let _ = self.keys_waiting.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1));
    }

    /// Whether a front end has sent keys the editor has not taken yet.
    pub fn keys_waiting(&self) -> bool {
        self.keys_sent_not_taken() > 0
    }

    /// How many keys a front end has sent that the editor has not taken yet.
    pub fn keys_sent_not_taken(&self) -> u32 {
        self.keys_waiting.load(Ordering::SeqCst)
    }

    /// A `while-no-input` starts, as Emacs binds `throw-on-input`. The
    /// outermost forgets a key that came as the last one ended. It is
    /// begun before looking for input waiting, as Emacs binds
    /// `throw-on-input` before it calls `input-pending-p`: a key sent
    /// meanwhile is then either counted as waiting or ends the body.
    pub fn throw_on_input_begin(&self) {
        if self.throw_on_input.fetch_add(1, Ordering::SeqCst) == 0 {
            self.input_came.store(false, Ordering::SeqCst);
            self.thrown.store(false, Ordering::SeqCst);
        }
    }

    /// A `while-no-input` ends: whether a key came, whether its body
    /// stopped for it, caught the throw, or never checked and ran to the
    /// end anyway, as Emacs's `while-no-input` finds `quit-flag` still
    /// `throw-on-input`'s value. Inside another, a key that came ends that
    /// one too, at its next check: one flag serves them all, and the key
    /// may have come before the inner one began, as Emacs's outer
    /// `while-no-input` then ends once the inner has returned.
    pub fn throw_on_input_end(&self) -> bool {
        let depth = self.throw_on_input.try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1)).unwrap_or(0);
        let thrown = self.thrown.swap(false, Ordering::SeqCst);
        let came = self.input_came.swap(false, Ordering::SeqCst) || thrown;
        if came && depth > 1 {
            self.input_came.store(true, Ordering::SeqCst);
        }
        came
    }

    /// Ends every `while-no-input`, as when the script running them was
    /// stopped without unwinding, so none of them ended themselves.
    pub fn throw_on_input_reset(&self) {
        self.throw_on_input.store(0, Ordering::SeqCst);
        self.input_came.store(false, Ordering::SeqCst);
        self.thrown.store(false, Ordering::SeqCst);
    }

    /// Answers the flag without quitting, as code setting `quit-flag` to
    /// nil does: the `C-g` that set it is not then run as a key too.
    pub fn discard(&self) {
        if self.flag.load(Ordering::Relaxed) {
            self.taken.fetch_add(1, Ordering::Relaxed);
        }
        self.clear();
    }

    /// Answers the flag without quitting.
    pub fn clear(&self) {
        self.flag.store(false, Ordering::Relaxed);
        self.presses.store(0, Ordering::Relaxed);
    }

    /// How many quits have stopped code so far.
    pub fn taken(&self) -> u32 {
        self.taken.load(Ordering::Relaxed)
    }

    /// How many times quitting was asked for while the flag went unanswered.
    pub fn presses(&self) -> u32 {
        self.presses.load(Ordering::Relaxed)
    }

    pub(crate) fn set_inhibit(&self, inhibit: bool) {
        self.inhibit.store(inhibit, Ordering::Relaxed);
    }

    pub fn inhibited(&self) -> bool {
        self.inhibit.load(Ordering::Relaxed)
    }
}

/// What another thread holds to make an editor quit.
#[derive(Clone, Debug)]
pub struct QuitHandle(Arc<QuitState>);

impl QuitHandle {
    pub(crate) fn new(state: Arc<QuitState>) -> QuitHandle {
        QuitHandle(state)
    }

    /// Asks the editor to quit, as `C-g` sets `quit-flag`, and gives how
    /// many quits had stopped code when it was asked.
    pub fn request(&self) -> u32 {
        let taken = self.0.taken.load(Ordering::Relaxed);
        self.0.flag.store(true, Ordering::Relaxed);
        self.0.presses.fetch_add(1, Ordering::Relaxed);
        taken
    }

    pub fn state(&self) -> &QuitState {
        &self.0
    }
}

/// Emacs's `quit` signal.
pub fn quit_error() -> Error {
    Error::signal("quit", "Quit", Vec::new())
}

/// What ends a `while-no-input` when a key comes, as Emacs's
/// `process_quit_flag` throws to `throw-on-input`'s tag: a condition no
/// handler for `error` or `quit` catches.
pub fn throw_on_input_error() -> Error {
    Error::signal("throw-on-input", "Input came", Vec::new())
}

impl Editor {
    /// A handle another thread can use to make this editor quit.
    pub fn quit_handle(&self) -> QuitHandle {
        QuitHandle(self.quitting.clone())
    }

    /// The flag, for code that checks it without the editor.
    pub fn quit_state(&self) -> &Arc<QuitState> {
        &self.quitting
    }

    /// Asks this editor to quit, as `C-g` does.
    pub fn request_quit(&self) {
        self.quit_handle().request();
    }

    /// Signals `quit` if quitting was asked for and `inhibit-quit` is not
    /// set, as Emacs's `maybe_quit`. In batch mode, once kill-emacs has
    /// run, as from a sentinel or timer while code waits, it unwinds what
    /// is running instead, as Emacs would have exited there.
    pub fn maybe_quit(&self) -> Result<()> {
        if self.quit && self.noninteractive() {
            return Err(crate::fileio::exiting());
        }
        self.quitting.check()
    }

    /// As [`Editor::maybe_quit`], for a wait that reads no keys: a key that
    /// came inside a `while-no-input` ends it only once it has woken for a
    /// timer or process output since `wakes` (from [`Editor::wakes`]), as
    /// Emacs's `wait_reading_process_output` finds `quit-flag` then.
    pub fn maybe_quit_waiting(&self, wakes: u64) -> Result<()> {
        if self.quit && self.noninteractive() {
            return Err(crate::fileio::exiting());
        }
        self.quitting.check_quit()?;
        if self.wakes() != wakes {
            self.quitting.check_input_after_wake()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_ends_a_while_no_input_at_the_next_check_and_only_inside_one() {
        let state = QuitState::default();
        state.key_sent(false);
        assert!(state.keys_waiting());
        assert!(state.check().is_ok(), "no while-no-input runs");
        state.key_taken();
        assert!(!state.keys_waiting());

        state.throw_on_input_begin();
        state.key_sent(false);
        assert!(state.check_input().unwrap_err().is("throw-on-input"));
        assert!(state.check_input().is_err(), "check_input leaves the flag for the next check");
        assert!(state.check().unwrap_err().is("throw-on-input"));
        assert!(state.check().is_ok(), "thrown once");
        assert!(state.throw_on_input_end(), "input came, though the body caught the throw");

        // Nested, a key the inner one saw ends the outer at its next check.
        state.throw_on_input_begin();
        state.throw_on_input_begin();
        state.key_sent(false);
        assert!(state.throw_on_input_end(), "the inner saw it");
        assert!(state.check().unwrap_err().is("throw-on-input"), "and the outer ends too");
        assert!(state.throw_on_input_end());

        // A key as the last ended is forgotten as the next begins.
        state.key_sent(false);
        state.throw_on_input_begin();
        assert!(state.check().is_ok());
        assert!(!state.throw_on_input_end());

        // A key the body never checked for still counts.
        state.throw_on_input_begin();
        state.key_sent(false);
        assert!(state.throw_on_input_end());
        assert!(state.check().is_ok());
    }

    #[test]
    fn c_g_quits_rather_than_throws_and_inhibit_quit_holds_both() {
        let state = QuitState::default();
        state.throw_on_input_begin();
        state.key_sent(true);
        assert!(state.check().is_ok(), "C-g alone sets no throw");
        state.set_inhibit(true);
        state.key_sent(false);
        assert!(state.check().is_ok(), "inhibit-quit holds it");
        state.set_inhibit(false);
        assert!(state.check().unwrap_err().is("throw-on-input"));
        let handle = QuitHandle::new(std::sync::Arc::new(QuitState::default()));
        handle.state().throw_on_input_begin();
        handle.state().key_sent(false);
        handle.request();
        assert!(handle.state().check().unwrap_err().is("quit"), "a quit comes first");
    }
}
