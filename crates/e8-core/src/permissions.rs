//! Permission for effects outside buffers, as the brief's safety rules
//! have it: while an agent acts, writing files, discarding unsaved work,
//! quitting and running code wait for the user's approval.
//!
//! The primitive that would have the effect asks
//! [`Editor::check_permission`], which refuses while an agent acts unless
//! the user allowed that effect, and records the request. Whoever runs
//! the agent asks the user, and on yes allows the effect and runs the
//! agent's action again. Nothing the agent does can allow an effect.
//!
//! An agent's action runs between [`Editor::begin_agent_action`] and
//! [`Editor::end_agent_action`], which put back what was there before,
//! as another agent's action may be running around it, waiting, and
//! throw away the keys the action left for someone to read, which would
//! otherwise run later as the user's.

use std::collections::VecDeque;

use crate::editor::Editor;
use crate::error::{Error, Result};
use crate::key::{Key, format_keys};
use crate::keymap::KeymapId;
use crate::prefix::PrefixArg;

#[derive(Default)]
pub(crate) struct Permissions {
    /// Whether an agent is acting, rather than the user.
    agent_acting: bool,
    /// Effects the user allowed for the agent's current action.
    allowed: Vec<String>,
    /// The effect last refused, for asking the user about.
    requested: Option<String>,
}

/// What [`Editor::begin_agent_action`] set aside, for
/// [`Editor::end_agent_action`] to put back: the permissions of whoever
/// acted before, and the keys waiting to be read then, as a prefix typed.
#[must_use = "an agent's action is ended with end_agent_action"]
pub struct AgentAction {
    acting: bool,
    allowed: Vec<String>,
    requested: Option<String>,
    typeahead: VecDeque<Key>,
    unread: VecDeque<Key>,
    prefix: Vec<Key>,
    esc_prefix: bool,
    prefix_arg: Option<PrefixArg>,
    transient_map: Option<KeymapId>,
    /// What the echo area said, given back with a prefix of the user's.
    echo: Option<String>,
    /// The command `C-x z` repeats.
    repeatable: Option<crate::editor::Repeatable>,
}

/// How an agent's action ended, from [`Editor::end_agent_action`].
pub struct AgentActionEnd {
    /// How many keys it left that nothing read, now thrown away.
    pub unused: usize,
    /// The effect it was refused, for asking the user about.
    pub requested: Option<String>,
}

impl Editor {
    /// Starts an agent's action, allowed `allowed`: until
    /// [`Editor::end_agent_action`], effects outside buffers need the
    /// user's approval, and the keys it types start a key sequence of
    /// their own. What was there before, as another agent's action that
    /// waits around this one, or a prefix the user had typed, is set aside.
    pub fn begin_agent_action(&mut self, allowed: &[String]) -> AgentAction {
        let permissions = std::mem::take(&mut self.permissions);
        self.permissions.agent_acting = true;
        self.permissions.allowed = allowed.to_vec();
        AgentAction {
            acting: permissions.agent_acting,
            allowed: permissions.allowed,
            requested: permissions.requested,
            typeahead: std::mem::take(&mut self.keyboard.typeahead),
            unread: std::mem::take(&mut self.keyboard.unread_keys),
            prefix: std::mem::take(&mut self.keyboard.pending_keys),
            esc_prefix: std::mem::take(&mut self.keyboard.esc_prefix),
            prefix_arg: self.prefix_arg.take(),
            transient_map: self.transient_map.take(),
            echo: self.message.clone(),
            repeatable: self.last_repeatable.clone(),
        }
    }

    /// Ends an agent's action, putting back what
    /// [`Editor::begin_agent_action`] set aside. The keys it left for
    /// someone to read, typed ahead, given back as `unread-command-events`
    /// or a prefix still open, are thrown away and counted, as is a prefix
    /// argument it left for the next command, with the keymap that would
    /// have read its next key: read later, they would run as the user's,
    /// past the permission check, as `C-u C-x s` saves without asking. The
    /// command `C-x z` repeats is the user's again.
    pub fn end_agent_action(&mut self, before: AgentAction) -> AgentActionEnd {
        let requested = self.permissions.requested.take();
        let left = std::mem::take(&mut self.keyboard.pending_keys);
        let esc = std::mem::take(&mut self.keyboard.esc_prefix);
        let argument = self.prefix_arg.take().is_some();
        let map = self.transient_map.take().is_some();
        let unused = self.keyboard.typeahead.len() + self.keyboard.unread_keys.len() + left.len() + esc as usize + argument as usize;
        // The prefix's echo goes with it, as `C-x-` or `C-u-`.
        if (!left.is_empty() && self.message.as_deref() == Some(format!("{}-", format_keys(&left)).as_str()))
            || (esc && self.message.as_deref() == Some("ESC-"))
            || ((argument || map) && self.message.as_deref().is_some_and(|m| m.ends_with('-')))
        {
            self.message = None;
        }
        // And the user's comes back, as `C-u C-x-` said.
        if !before.prefix.is_empty() || before.prefix_arg.is_some() || before.esc_prefix {
            self.message = before.echo;
        }
        // The agent's commands are not the user's to repeat with C-x z,
        // which would run one the user declined, with its arguments, as theirs.
        self.last_repeatable = before.repeatable;
        self.keyboard.typeahead = before.typeahead;
        self.keyboard.unread_keys = before.unread;
        self.keyboard.pending_keys = before.prefix;
        self.keyboard.esc_prefix = before.esc_prefix;
        self.prefix_arg = before.prefix_arg;
        self.transient_map = before.transient_map;
        self.permissions = Permissions { agent_acting: before.acting, allowed: before.allowed, requested: before.requested };
        AgentActionEnd { unused, requested }
    }

    /// Marks the agent as acting, or the user again.
    pub fn set_agent_acting(&mut self, acting: bool) {
        self.permissions.agent_acting = acting;
    }

    pub fn agent_acting(&self) -> bool {
        self.permissions.agent_acting
    }

    /// Allows an effect, described as [`Editor::check_permission`] got it,
    /// until [`Editor::clear_permissions`].
    pub fn allow_effect(&mut self, effect: &str) {
        self.permissions.allowed.push(effect.to_string());
    }

    /// Forgets the effects allowed and the one requested.
    pub fn clear_permissions(&mut self) {
        self.permissions.allowed.clear();
        self.permissions.requested = None;
    }

    /// Says whether an effect outside buffers, such as "write ~/notes.org",
    /// may happen: always for the user, and for an agent only once the
    /// user allowed it. Otherwise it fails and records the request.
    pub fn check_permission(&mut self, effect: &str) -> Result<()> {
        if !self.permissions.agent_acting || self.permissions.allowed.iter().any(|e| e == effect) {
            return Ok(());
        }
        self.permissions.requested = Some(effect.to_string());
        Err(Error::new(format!("Needs the user's approval: {effect}")))
    }

    /// The effect an agent's action was refused, if any, taken.
    pub fn take_permission_request(&mut self) -> Option<String> {
        self.permissions.requested.take()
    }

    /// Whether an agent's action is waiting for the user's approval.
    pub fn permission_requested(&self) -> bool {
        self.permissions.requested.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_agent_needs_approval_and_only_until_cleared() {
        let mut ed = Editor::new();
        assert!(ed.check_permission("write a.txt").is_ok(), "the user needs none");
        ed.set_agent_acting(true);
        let refused = ed.check_permission("write a.txt").unwrap_err();
        assert_eq!(refused.to_string(), "Needs the user's approval: write a.txt");
        assert_eq!(ed.take_permission_request().as_deref(), Some("write a.txt"));
        ed.allow_effect("write a.txt");
        assert!(ed.check_permission("write a.txt").is_ok());
        assert!(ed.check_permission("quit E8").is_err(), "allowing one effect allows no other");
        ed.clear_permissions();
        assert!(ed.check_permission("write a.txt").is_err());
    }

    #[test]
    fn an_action_inside_another_puts_back_what_the_outer_had() {
        let mut ed = Editor::new();
        let outer = ed.begin_agent_action(&["write a.txt".to_string()]);
        assert!(ed.check_permission("write a.txt").is_ok());
        assert!(ed.check_permission("quit E8").is_err());
        let inner = ed.begin_agent_action(&["write b.txt".to_string()]);
        assert!(ed.check_permission("write a.txt").is_err(), "the outer's allowance is not the inner's");
        assert!(ed.check_permission("write b.txt").is_ok());
        let end = ed.end_agent_action(inner);
        assert_eq!(end.requested.as_deref(), Some("write a.txt"), "the inner's request is its own");
        assert!(ed.agent_acting(), "the outer still acts");
        assert!(ed.permission_requested(), "the outer's request is kept through the inner");
        assert!(ed.check_permission("write b.txt").is_err(), "the inner's allowance went with it");
        assert!(ed.check_permission("write a.txt").is_ok());
        let end = ed.end_agent_action(outer);
        assert_eq!(end.requested.as_deref(), Some("write b.txt"));
        assert!(!ed.agent_acting());
    }

    #[test]
    fn keys_an_action_leaves_go_and_the_users_stay() {
        let mut ed = Editor::new();
        ed.press("C-x").unwrap();
        let action = ed.begin_agent_action(&[]);
        ed.press("C-x").unwrap();
        ed.unread_keys(&[Key::new(crate::key::KeyCode::Char('w'))]);
        let end = ed.end_agent_action(action);
        assert_eq!(end.unused, 2, "the prefix it typed and the key it gave back");
        assert_eq!(ed.keyboard.pending_keys, [Key::parse("C-x").unwrap()], "the user's prefix is back");
        assert!(ed.keyboard.unread_keys.is_empty());
    }
}
