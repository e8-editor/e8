//! Windows as Emacs has them: each keeps where it starts and its point as
//! markers in the buffer it shows, so edits elsewhere move them along.

use e8_core::Editor;

fn lines(n: usize) -> String {
    (0..n).map(|i| format!("line {i}\n")).collect()
}

#[test]
fn another_window_s_start_moves_with_edits_above_it() {
    let mut ed = Editor::new();
    ed.set_frame_size(80, 24);
    ed.type_text(&lines(100));
    let top = ed.selected_window();
    let below = ed.split_window(None, false).unwrap();
    // The lower window shows line 50 on.
    ed.select_window(below).unwrap();
    ed.press("M-<").unwrap();
    for _ in 0..50 {
        ed.press("C-n").unwrap();
    }
    ed.call("recenter-top-bottom", vec![]).ok();
    ed.press("C-l C-l").unwrap();
    let first = |ed: &Editor| {
        let view = ed.windows().into_iter().find(|v| v.id == below).unwrap();
        view.buffer.slice(view.buffer.line_start(view.top_line)..view.buffer.line_end(view.top_line))
    };
    let shown = first(&ed);
    assert!(shown.starts_with("line "), "{shown}");
    // Three new lines at the top, typed in the upper window.
    ed.select_window(top).unwrap();
    ed.press("M-<").unwrap();
    ed.type_text("new\nnew\nnew\n");
    assert_eq!(first(&ed), shown, "the lower window still starts at the same text");
}

#[test]
fn cursor_type_nil_hides_the_cursor_in_the_buffers_windows() {
    let mut ed = Editor::new();
    ed.press("C-x 2").unwrap();
    ed.make_local_variable("cursor-type");
    ed.set_variable("cursor-type", e8_core::Value::Null);
    let frame = ed.selected_frame();
    let fd = ed.describe_frame(frame, 1.0);
    assert!(fd.windows.iter().all(|w| !w.cursor_shown), "both windows show the buffer, so neither has a cursor");
    ed.set_variable("cursor-type", e8_core::Value::Bool(true));
    let fd = ed.describe_frame(frame, 1.0);
    assert!(fd.windows.iter().all(|w| w.cursor_shown));
}

#[test]
fn frame_titles_follow_frame_title_format() {
    let mut ed = Editor::new();
    ed.set_frame_size(80, 24);
    ed.redisplay();
    let frame = ed.selected_frame();
    assert_eq!(ed.describe_frame(frame, 1.0).title, "*scratch* \u{2014} E8");
    ed.set_variable("frame-title-format", e8_core::Value::Str("%b".into()));
    ed.redisplay();
    assert_eq!(ed.describe_frame(frame, 1.0).title, "*scratch*");
}

/// The Mac's Option and Command keys in the frame description, as
/// ns-alternate-modifier and its kin say: Emacs's defaults, none and the
/// right keys following the left unless set.
#[test]
fn mac_modifiers_follow_the_ns_variables() {
    use e8_core::Value;
    use e8_core::frame_description::{MacModifier, MacModifiers};
    let mut ed = Editor::new();
    let frame = ed.selected_frame();
    assert_eq!(ed.describe_frame(frame, 1.0).mac_modifiers, MacModifiers::default());
    ed.set_variable("ns-alternate-modifier", Value::Symbol("none".into()));
    ed.set_variable("ns-command-modifier", Value::Symbol("meta".into()));
    ed.set_variable("ns-right-command-modifier", Value::Symbol("control".into()));
    let m = ed.describe_frame(frame, 1.0).mac_modifiers;
    assert_eq!((m.left_option, m.right_option), (MacModifier::System, MacModifier::System));
    assert_eq!((m.left_command, m.right_command), (MacModifier::Meta, MacModifier::Control));
    ed.set_variable("ns-alternate-modifier", Value::Null);
    ed.set_variable("ns-right-alternate-modifier", Value::Symbol("meta".into()));
    let m = ed.describe_frame(frame, 1.0).mac_modifiers;
    assert_eq!((m.left_option, m.right_option), (MacModifier::System, MacModifier::Meta));
}

/// The names ns-win.el gives the same variables, which configs ported from
/// Emacs set, as (setq mac-option-modifier nil mac-command-modifier 'meta)
/// leaves Option to type what the keyboard layout gives and makes Command Meta.
#[test]
fn mac_modifiers_follow_the_mac_and_option_aliases() {
    use e8_core::Value;
    use e8_core::frame_description::MacModifier;
    let mut ed = Editor::new();
    let frame = ed.selected_frame();
    ed.set_variable("mac-option-modifier", Value::Null);
    ed.set_variable("mac-command-modifier", Value::Symbol("meta".into()));
    let m = ed.describe_frame(frame, 1.0).mac_modifiers;
    assert_eq!((m.left_option, m.right_option), (MacModifier::System, MacModifier::System));
    assert_eq!((m.left_command, m.right_command), (MacModifier::Meta, MacModifier::Meta));
    assert_eq!(ed.variable("ns-alternate-modifier"), Some(Value::Null));
    assert_eq!(ed.variable("ns-option-modifier"), Some(Value::Null));
    ed.set_variable("ns-right-option-modifier", Value::Symbol("meta".into()));
    ed.set_variable("mac-right-command-modifier", Value::Symbol("control".into()));
    let m = ed.describe_frame(frame, 1.0).mac_modifiers;
    assert_eq!((m.left_option, m.right_option), (MacModifier::System, MacModifier::Meta));
    assert_eq!((m.left_command, m.right_command), (MacModifier::Meta, MacModifier::Control));
    assert_eq!(ed.variable("mac-right-option-modifier"), Some(Value::Symbol("meta".into())));
}
