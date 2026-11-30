//! Translates egui input events into editor keys.
//!
//! - Plain characters arrive as text events, so keyboard layouts and dead keys work.
//! - Keys with Ctrl or Meta arrive as key events. Alt is Meta, as in Emacs; on
//!   macOS that is Option, and the character Option would have typed (Option-x
//!   types ≈) is dropped.
//! - On macOS, Option and Command, each side, are what `ns-alternate-modifier`,
//!   `ns-right-alternate-modifier`, `ns-command-modifier` and
//!   `ns-right-command-modifier` say: Option is Meta and Command the system's
//!   (Cmd-V pastes, Cmd-Q quits) unless they say otherwise. An Option left to
//!   the system types what the keyboard layout gives, as Option-8 types [ on a
//!   Swedish keyboard.
//! - Elsewhere egui turns Ctrl-X, Ctrl-C and Ctrl-V into cut, copy and paste
//!   events. Those are C-x, C-c and C-v in Emacs, so they are turned back.

use e8_core::frame_description::{MacModifier, MacModifiers};
use e8_core::{Key, KeyCode};
use egui::{Event, Key as EguiKey, Modifiers};

/// Whether it is the right Option or Command key that is held, not the
/// left: egui's modifiers do not tell them apart, so the system is asked.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Sides {
    pub right_option: bool,
    pub right_command: bool,
}

impl Sides {
    /// Which sides are held now, as macOS's device-dependent modifier
    /// flags say: the right key alone counts as right. Left elsewhere.
    pub fn held() -> Sides {
        #[cfg(target_os = "macos")]
        {
            // NX_DEVICELALTKEYMASK and its kin, in IOKit's IOLLEvent.h.
            const LEFT_OPTION: usize = 0x20;
            const RIGHT_OPTION: usize = 0x40;
            const LEFT_COMMAND: usize = 0x08;
            const RIGHT_COMMAND: usize = 0x10;
            let flags = objc2_app_kit::NSEvent::modifierFlags_class().0;
            Sides {
                right_option: flags & RIGHT_OPTION != 0 && flags & LEFT_OPTION == 0,
                right_command: flags & RIGHT_COMMAND != 0 && flags & LEFT_COMMAND == 0,
            }
        }
        #[cfg(not(target_os = "macos"))]
        Sides::default()
    }
}

/// What the Option and Command keys held for an event are, on a Mac: none
/// for a key not held. Elsewhere Alt is Meta and Command is not there.
fn held_modifiers(modifiers: Modifiers, mac: bool, mods: MacModifiers, sides: Sides) -> (Option<MacModifier>, Option<MacModifier>) {
    if !mac {
        return (modifiers.alt.then_some(MacModifier::Meta), None);
    }
    let option = modifiers.alt.then_some(if sides.right_option { mods.right_option } else { mods.left_option });
    let command = modifiers.mac_cmd.then_some(if sides.right_command { mods.right_command } else { mods.left_command });
    (option, command)
}

/// Whether a modifier key makes a modifier of E8's keys, rather than being
/// left to the system.
fn used(m: Option<MacModifier>) -> bool {
    matches!(m, Some(MacModifier::Meta | MacModifier::Control))
}

/// Something the editor should handle.
#[derive(Clone, Debug, PartialEq)]
pub enum Input {
    Key(Key),
    /// A command the system's own keys stand for, as the Mac's ⌘C, ⌘X and
    /// ⌘V copy, cut and paste through the kill ring in Emacs.
    Command(&'static str),
}

/// Translates one frame's events. `mac` selects the macOS conventions above,
/// with `mods` saying what Option and Command are.
pub fn translate(events: &[Event], mac: bool, mods: MacModifiers) -> Vec<Input> {
    translate_held(events, mac, mods, if mac { Sides::held() } else { Sides::default() })
}

/// As [`translate`], with the sides of Option and Command held given.
pub fn translate_held(events: &[Event], mac: bool, mods: MacModifiers, sides: Sides) -> Vec<Input> {
    let mut out = Vec::new();
    // The text event that follows an Option or Alt chord on macOS.
    let mut skip_text = false;
    // In a browser the text comes before the chord's key event instead:
    // where the text just before began, to take it back.
    let mut text_from: Option<usize> = None;
    for event in events {
        match event {
            Event::Key { key, pressed: true, modifiers, .. } => {
                let (option, command) = held_modifiers(*modifiers, mac, mods, sides);
                // Cmd-C, Cmd-X and Cmd-V with Command the system's, as
                // Emacs's ns-win.el binds s-c, s-x and s-v: the kill ring
                // and the system clipboard are one, so yanking pastes what
                // another program copied. They come as keys, as the window
                // takes the clipboard shortcuts from egui.
                let alone = !modifiers.ctrl && !modifiers.alt && !modifiers.shift;
                if mac && modifiers.mac_cmd && !used(command) && alone {
                    match key {
                        EguiKey::C => out.push(Input::Command("kill-ring-save")),
                        EguiKey::X => out.push(Input::Command("kill-region")),
                        EguiKey::V => out.push(Input::Command("yank")),
                        _ => {}
                    }
                }
                let k = key_event(*key, *modifiers, option, command);
                if let Some(k) = k {
                    // The character an Option used as a modifier typed is
                    // not typed too; one left to the system types it.
                    if cfg!(target_arch = "wasm32") && used(option)
                        && let Some(from) = text_from
                    {
                        out.truncate(from);
                    }
                    out.push(Input::Key(k));
                }
                // Only the text this key typed, if any: a chord on a key
                // that types none, as M-<up>, leaves the next key's alone.
                skip_text = k.is_some() && used(option) && !cfg!(target_arch = "wasm32");
                text_from = None;
            }
            Event::Text(text) => {
                if std::mem::take(&mut skip_text) {
                    continue;
                }
                text_from = Some(out.len());
                out.extend(text.chars().map(|c| Input::Key(Key::char(c))));
            }
            // A browser's clipboard events, for Ctrl-X, Ctrl-C and Ctrl-V,
            // which are C-x, C-c and C-v in Emacs; a window takes the
            // clipboard shortcuts as keys instead.
            Event::Cut if !mac => out.push(Input::Key(Key::char('x').ctrl())),
            Event::Copy if !mac => out.push(Input::Key(Key::char('c').ctrl())),
            Event::Paste(_) if !mac => out.push(Input::Key(Key::char('v').ctrl())),
            _ => {}
        }
    }
    out
}

fn key_event(key: EguiKey, modifiers: Modifiers, option: Option<MacModifier>, command: Option<MacModifier>) -> Option<Key> {
    // Command left to the system, for its shortcuts.
    if modifiers.mac_cmd && !used(command) {
        return None;
    }
    let ctrl = modifiers.ctrl || option == Some(MacModifier::Control) || command == Some(MacModifier::Control);
    let meta = option == Some(MacModifier::Meta) || command == Some(MacModifier::Meta);
    let (code, shift) = match special(key) {
        Some(code) => (code, modifiers.shift),
        // Plain characters come as text events instead.
        None if !ctrl && !meta => return None,
        None => {
            let c = character(key, modifiers.shift)?;
            // A letter in a chord keeps Shift as a modifier, as Emacs writes
            // C-S-f; Shift on punctuation is part of the character, as in M-<.
            if c.is_ascii_alphabetic() {
                (KeyCode::Char(c.to_ascii_lowercase()), modifiers.shift)
            } else {
                (KeyCode::Char(c), false)
            }
        }
    };
    // ctrl+m, ctrl+i and ctrl+[ are RET, TAB and ESC, as Emacs's GUI
    // makes Control on a letter the ASCII control character.
    Some(Key { code, ctrl, meta, shift }.canonical())
}

fn special(key: EguiKey) -> Option<KeyCode> {
    Some(match key {
        EguiKey::Enter => KeyCode::Enter,
        EguiKey::Tab => KeyCode::Tab,
        EguiKey::Backspace => KeyCode::Backspace,
        EguiKey::Delete => KeyCode::Delete,
        EguiKey::Insert => KeyCode::Insert,
        EguiKey::Escape => KeyCode::Esc,
        EguiKey::ArrowLeft => KeyCode::Left,
        EguiKey::ArrowRight => KeyCode::Right,
        EguiKey::ArrowUp => KeyCode::Up,
        EguiKey::ArrowDown => KeyCode::Down,
        EguiKey::Home => KeyCode::Home,
        EguiKey::End => KeyCode::End,
        EguiKey::PageUp => KeyCode::PageUp,
        EguiKey::PageDown => KeyCode::PageDown,
        key => return function_key(key).map(KeyCode::F),
    })
}

/// The number of a function key, from F1 to F35.
fn function_key(key: EguiKey) -> Option<u8> {
    let n: u8 = key.name().strip_prefix('F')?.parse().ok()?;
    (1..=35).contains(&n).then_some(n)
}

/// The character a key types, with Shift applied for a US layout. egui
/// reports Shift-comma as comma, so M-< has to be worked out here.
fn character(key: EguiKey, shift: bool) -> Option<char> {
    let name = key.name();
    let mut chars = name.chars();
    if let (Some(c), None) = (chars.next(), chars.next())
        && c.is_ascii_alphabetic()
    {
        return Some(if shift { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() });
    }
    let (plain, shifted) = match key {
        EguiKey::Space => (' ', ' '),
        EguiKey::Num0 => ('0', ')'),
        EguiKey::Num1 => ('1', '!'),
        EguiKey::Num2 => ('2', '@'),
        EguiKey::Num3 => ('3', '#'),
        EguiKey::Num4 => ('4', '$'),
        EguiKey::Num5 => ('5', '%'),
        EguiKey::Num6 => ('6', '^'),
        EguiKey::Num7 => ('7', '&'),
        EguiKey::Num8 => ('8', '*'),
        EguiKey::Num9 => ('9', '('),
        EguiKey::Comma => (',', '<'),
        EguiKey::Period => ('.', '>'),
        EguiKey::Slash => ('/', '?'),
        EguiKey::Semicolon => (';', ':'),
        EguiKey::Quote => ('\'', '"'),
        EguiKey::OpenBracket => ('[', '{'),
        EguiKey::CloseBracket => (']', '}'),
        EguiKey::Backslash => ('\\', '|'),
        EguiKey::Backtick => ('`', '~'),
        EguiKey::Minus => ('-', '_'),
        EguiKey::Equals => ('=', '+'),
        EguiKey::Plus => ('+', '+'),
        EguiKey::Colon => (':', ':'),
        EguiKey::Pipe => ('|', '|'),
        EguiKey::Questionmark => ('?', '?'),
        EguiKey::Exclamationmark => ('!', '!'),
        EguiKey::OpenCurlyBracket => ('{', '{'),
        EguiKey::CloseCurlyBracket => ('}', '}'),
        _ => return None,
    };
    Some(if shift { shifted } else { plain })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(key: EguiKey, modifiers: Modifiers) -> Event {
        Event::Key { key, physical_key: None, pressed: true, repeat: false, modifiers }
    }

    fn keys(events: &[Event], mac: bool) -> String {
        held(events, mac, MacModifiers::default(), Sides::default())
    }

    /// As keys, with what Option and Command are and the side held.
    fn held(events: &[Event], mac: bool, mods: MacModifiers, sides: Sides) -> String {
        translate_held(events, mac, mods, sides)
            .iter()
            .map(|i| match i {
                Input::Key(k) => k.to_string(),
                Input::Command(name) => format!("command:{name}"),
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    const CTRL: Modifiers = Modifiers::CTRL;
    const ALT: Modifiers = Modifiers::ALT;

    #[test]
    fn plain_text_comes_from_text_events() {
        let events = [press(EguiKey::A, Modifiers::NONE), Event::Text("a".into())];
        assert_eq!(keys(&events, true), "a");
        assert_eq!(keys(&[Event::Text("é ".into())], false), "é SPC");
    }

    #[test]
    fn control_and_meta_chords() {
        assert_eq!(keys(&[press(EguiKey::X, CTRL), press(EguiKey::F, CTRL)], true), "C-x C-f");
        assert_eq!(keys(&[press(EguiKey::Space, CTRL)], true), "C-SPC");
        assert_eq!(keys(&[press(EguiKey::Slash, CTRL)], true), "C-/");
        let shift_alt = Modifiers { alt: true, shift: true, ..Default::default() };
        assert_eq!(keys(&[press(EguiKey::Comma, shift_alt)], true), "M-<");
        assert_eq!(keys(&[press(EguiKey::Enter, Modifiers::NONE)], true), "RET");
        assert_eq!(keys(&[press(EguiKey::Backspace, ALT)], true), "M-DEL");
        assert_eq!(keys(&[press(EguiKey::F3, Modifiers::NONE)], true), "<f3>");
    }

    #[test]
    fn control_on_m_i_and_bracket_is_ret_tab_and_esc() {
        // As in Emacs's GUI, Control on a letter is its ASCII control
        // character: ctrl+m is RET and ctrl+i is TAB, as the keys are.
        assert_eq!(keys(&[press(EguiKey::M, CTRL)], true), "RET");
        assert_eq!(keys(&[press(EguiKey::I, CTRL)], true), "TAB");
        assert_eq!(keys(&[press(EguiKey::OpenBracket, CTRL)], true), "ESC");
        let ctrl_alt = Modifiers { ctrl: true, alt: true, ..Default::default() };
        assert_eq!(keys(&[press(EguiKey::M, ctrl_alt)], true), "M-RET");
        assert_eq!(keys(&[press(EguiKey::I, ctrl_alt)], true), "C-M-i");
        let ctrl_shift = Modifiers { ctrl: true, shift: true, ..Default::default() };
        assert_eq!(keys(&[press(EguiKey::M, ctrl_shift)], true), "S-RET");
        assert_eq!(keys(&[press(EguiKey::Tab, Modifiers::NONE)], true), "TAB");
    }

    #[test]
    fn shift_is_kept_for_selection() {
        assert_eq!(keys(&[press(EguiKey::ArrowRight, Modifiers::SHIFT)], true), "S-<right>");
        let ctrl_shift = Modifiers { ctrl: true, shift: true, ..Default::default() };
        assert_eq!(keys(&[press(EguiKey::F, ctrl_shift)], true), "C-S-f");
        assert_eq!(keys(&[press(EguiKey::End, ctrl_shift)], true), "C-S-<end>");
    }

    #[test]
    fn option_drops_the_character_it_would_type() {
        let events = [press(EguiKey::X, ALT), Event::Text("≈".into()), Event::Text("y".into())];
        assert_eq!(keys(&events, true), "M-x y");
    }

    #[test]
    fn cut_copy_paste_are_emacs_keys_off_macos_and_commands_on_it() {
        // A browser's clipboard events.
        let events = [Event::Cut, Event::Copy, Event::Paste("clip".into())];
        assert_eq!(keys(&events, false), "C-x C-c C-v");
        // Cmd-X, Cmd-C and Cmd-V, as keys, as a window takes them.
        let cmd = Modifiers { mac_cmd: true, command: true, ..Default::default() };
        let events = [press(EguiKey::X, cmd), press(EguiKey::C, cmd), press(EguiKey::V, cmd)];
        assert_eq!(keys(&events, true), "command:kill-region command:kill-ring-save command:yank");
    }

    #[test]
    fn cmd_is_left_to_the_system() {
        let cmd = Modifiers { mac_cmd: true, command: true, ..Default::default() };
        assert_eq!(keys(&[press(EguiKey::Q, cmd)], true), "");
    }

    use e8_core::frame_description::MacModifier::{Control, Meta, System};

    /// Option-8 on a Swedish keyboard: the key the layout gives with Option,
    /// then the character.
    fn swedish_option_8() -> Vec<Event> {
        vec![press(EguiKey::OpenBracket, ALT), Event::Text("[".into())]
    }

    fn mods(left_option: MacModifier, right_option: MacModifier, left_command: MacModifier, right_command: MacModifier) -> MacModifiers {
        MacModifiers { left_option, right_option, left_command, right_command }
    }

    const LEFT: Sides = Sides { right_option: false, right_command: false };
    const RIGHT: Sides = Sides { right_option: true, right_command: true };

    #[test]
    fn option_left_to_the_system_types_what_the_layout_gives() {
        // As Emacs's default, Option is Meta and its character is dropped.
        assert_eq!(keys(&swedish_option_8(), true), "M-[");
        let none = mods(System, System, System, System);
        assert_eq!(held(&swedish_option_8(), true, none, LEFT), "[");
        // Option-Up is <up> then, and M-<up> by default, as Org moves a subtree with.
        assert_eq!(held(&[press(EguiKey::ArrowUp, ALT)], true, none, LEFT), "<up>");
        assert_eq!(keys(&[press(EguiKey::ArrowUp, ALT)], true), "M-<up>");
        // Control with it is still a chord, Option adding nothing.
        let ctrl_alt = Modifiers { ctrl: true, alt: true, ..Default::default() };
        assert_eq!(held(&[press(EguiKey::F, ctrl_alt)], true, none, LEFT), "C-f");
        // Shift-Option-8 on a Swedish keyboard.
        let shift_alt = Modifiers { alt: true, shift: true, ..Default::default() };
        assert_eq!(held(&[press(EguiKey::OpenCurlyBracket, shift_alt), Event::Text("{".into())], true, none, LEFT), "{");
    }

    #[test]
    fn a_chord_on_a_key_that_types_nothing_leaves_the_next_keys_text() {
        let events = [press(EguiKey::ArrowUp, ALT), press(EguiKey::A, Modifiers::NONE), Event::Text("a".into())];
        assert_eq!(keys(&events, true), "M-<up> a");
    }

    #[test]
    fn the_right_option_can_differ_from_the_left() {
        let right_types = mods(Meta, System, System, System);
        assert_eq!(held(&swedish_option_8(), true, right_types, LEFT), "M-[");
        assert_eq!(held(&swedish_option_8(), true, right_types, RIGHT), "[");
        let right_control = mods(Meta, Control, System, System);
        assert_eq!(held(&[press(EguiKey::F, ALT)], true, right_control, RIGHT), "C-f");
    }

    #[test]
    fn command_can_be_meta_or_control() {
        let cmd = Modifiers { mac_cmd: true, command: true, ..Default::default() };
        let meta = mods(Meta, Meta, Meta, Meta);
        let events = [press(EguiKey::X, cmd), press(EguiKey::C, cmd), press(EguiKey::V, cmd)];
        assert_eq!(held(&events, true, meta, LEFT), "M-x M-c M-v");
        // With Control too, as C-M-v scrolls the other window.
        let ctrl_cmd = Modifiers { ctrl: true, ..cmd };
        assert_eq!(held(&[press(EguiKey::V, ctrl_cmd)], true, meta, LEFT), "C-M-v");
        let right_control = mods(Meta, Meta, System, Control);
        assert_eq!(held(&[press(EguiKey::C, cmd)], true, right_control, RIGHT), "C-c");
        assert_eq!(held(&[press(EguiKey::C, cmd)], true, right_control, LEFT), "command:kill-ring-save");
        assert_eq!(held(&[press(EguiKey::Q, cmd)], true, right_control, LEFT), "");
    }

    #[test]
    fn the_settings_are_only_the_macs() {
        // Alt is Meta elsewhere, whatever they say.
        let none = mods(System, System, System, System);
        assert_eq!(held(&[press(EguiKey::F, ALT)], false, none, LEFT), "M-f");
    }
}
