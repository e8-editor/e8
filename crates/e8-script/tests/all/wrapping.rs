//! Long lines: continued on the next screen line by default, cut off with
//! truncate-lines, and broken between words in visual-line-mode.

use e8_core::{Editor, Value};
use e8_script::Scripting;

fn setup(text: &str) -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    ed.window_buffer_mut().set_text(text);
    let window = ed.selected_window();
    ed.set_window_size(window, 20, 6);
    (ed, scripting)
}

/// The rows the window shows, as text.
fn rows(ed: &Editor) -> Vec<String> {
    ed.window_rows(20, true)
        .iter()
        .map(|r| r.segments.iter().map(|s| s.text.as_str()).collect())
        .collect()
}

fn point(ed: &Editor) -> usize {
    ed.window_buffer().point()
}

const LONG: &str = "0123456789abcdefghijklmnopqrstuvwxyz0123456789";

#[test]
fn long_lines_continue_one_column_short_of_the_edge() {
    let (ed, _scripting) = setup(&format!("{LONG}\nshort"));
    // 20 columns, one kept for the continuation mark.
    assert_eq!(rows(&ed), ["0123456789abcdefghi", "jklmnopqrstuvwxyz01", "23456789", "short"]);
    let continued: Vec<bool> = ed.window_rows(4, true).iter().map(|r| r.continued).collect();
    assert_eq!(continued, [true, true, false, false]);
}

#[test]
fn line_moves_go_by_screen_lines() {
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    ed.press("C-f C-f C-n").unwrap();
    assert_eq!(point(&ed), 21);
    ed.press("C-n").unwrap();
    assert_eq!(point(&ed), 40);
    ed.press("C-n").unwrap();
    assert_eq!(point(&ed), 49, "into the next line, keeping the column");
    ed.press("C-p C-p C-p").unwrap();
    assert_eq!(point(&ed), 2);
    // C-e goes to the end of the line of text, on its last screen line.
    ed.press("C-e C-p").unwrap();
    assert_eq!(point(&ed), 27);
}

#[test]
fn line_moves_stop_before_where_a_screen_line_breaks() {
    let (mut ed, _scripting) = setup(&format!("0123456789abcdefghi\n{LONG}"));
    // From column 19, past the end of the continued screen line below.
    ed.press("C-e C-n").unwrap();
    assert_eq!(point(&ed), 20 + 18, "on the screen line's last character");
}

#[test]
fn line_move_visual_off_moves_by_lines() {
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    ed.set_variable("line-move-visual", Value::Bool(false));
    ed.press("C-f C-f C-n").unwrap();
    assert_eq!(point(&ed), 49);
}

#[test]
fn truncate_lines_cuts_lines_off() {
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    ed.call("toggle-truncate-lines", vec![]).unwrap();
    assert_eq!(ed.echo(), Some("Truncate long lines enabled"));
    assert_eq!(rows(&ed), [LONG, "short"]);
    ed.press("C-n").unwrap();
    assert_eq!(point(&ed), 47);
    ed.call("toggle-truncate-lines", vec![]).unwrap();
    assert_eq!(ed.echo(), Some("Truncate long lines disabled"));
    assert_eq!(rows(&ed).len(), 4);
}

#[test]
fn narrow_side_by_side_windows_truncate() {
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    ed.press("C-x 3").unwrap();
    for window in ed.window_list() {
        ed.set_window_size(window, 30, 6);
    }
    assert_eq!(rows(&ed), [LONG, "short"], "narrower than truncate-partial-width-windows");
    ed.set_variable("truncate-partial-width-windows", Value::Number(0.0));
    assert_eq!(rows(&ed).len(), 3);
    // As Emacs reads it: nil leaves it to truncate-lines, and any other
    // non-nil value truncates every window that shares the frame's width.
    ed.set_variable("truncate-partial-width-windows", Value::Null);
    assert_eq!(rows(&ed).len(), 3, "nil wraps");
    ed.set_variable("truncate-partial-width-windows", Value::Bool(true));
    for window in ed.window_list() {
        ed.set_window_size(window, 60, 6);
    }
    assert_eq!(rows(&ed), [LONG, "short"], "t truncates however wide");
}

#[test]
fn visual_line_mode_wraps_narrow_side_by_side_windows() {
    // As Emacs 30.2's visual-line-mode: truncate-partial-width-windows
    // becomes nil in the buffer, so narrow windows wrap too.
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    ed.press("C-x 3").unwrap();
    for window in ed.window_list() {
        ed.set_window_size(window, 30, 6);
    }
    ed.call("visual-line-mode", vec![]).unwrap();
    assert_eq!(ed.variable("truncate-partial-width-windows"), Some(Value::Null));
    assert!(ed.is_local_variable("truncate-partial-width-windows"));
    assert_eq!(rows(&ed).len(), 3, "{:?}", rows(&ed));
    // Turned off, the buffer goes back to the default, and truncates again.
    ed.run_interactive("visual-line-mode");
    assert!(!ed.is_local_variable("truncate-partial-width-windows"));
    assert_eq!(ed.variable("truncate-partial-width-windows"), Some(Value::Number(50.0)));
    assert_eq!(rows(&ed), [LONG, "short"]);
}

#[test]
fn visual_line_mode_breaks_between_words() {
    let (mut ed, _scripting) = setup("the quick brown fox jumps over the lazy dog");
    ed.call("visual-line-mode", vec![]).unwrap();
    assert_eq!(ed.mode_lighters(), [" Wrap"]);
    assert_eq!(rows(&ed), ["the quick brown ", "fox jumps over the ", "lazy dog"]);
    // C-e and C-a work on screen lines.
    ed.press("C-e").unwrap();
    assert_eq!(point(&ed), 15);
    ed.press("C-n C-a").unwrap();
    assert_eq!(point(&ed), 16);
    // C-k kills to the end of the screen line.
    ed.press("C-k").unwrap();
    assert_eq!(ed.window_buffer().slice(0..ed.window_buffer().len()), "the quick brown lazy dog");
    // Run as a command, it turns the mode off again.
    ed.run_interactive("visual-line-mode");
    assert_eq!(ed.variable("word-wrap"), Some(Value::Bool(false)));
}

#[test]
fn screen_line_ends_take_a_count_and_select_with_shift() {
    // As Emacs's beginning-of-visual-line and end-of-visual-line, which are
    // ^p: N - 1 screen lines down first, and selecting with Shift.
    let (mut ed, _scripting) = setup("the quick brown fox jumps over the lazy dog");
    ed.call("visual-line-mode", vec![]).unwrap();
    assert_eq!(rows(&ed), ["the quick brown ", "fox jumps over the ", "lazy dog"]);
    ed.press("C-u 2 C-e").unwrap();
    assert_eq!(point(&ed), 34, "the end of the second screen line");
    ed.press("C-S-a").unwrap();
    assert_eq!(point(&ed), 16);
    let b = ed.window_buffer();
    assert!(b.is_mark_active() && b.mark() == Some(34), "Shift selects: {:?}", b.mark());
    ed.press("C-g M-< C-u 3 C-a").unwrap();
    assert_eq!(point(&ed), 35, "the start of the third screen line");
    ed.press("M-< C-S-e").unwrap();
    assert_eq!(point(&ed), 15);
    assert!(ed.window_buffer().is_mark_active());
}

#[test]
fn orgs_line_keys_count_screen_lines_in_visual_line_mode() {
    // As Org's (beginning-of-visual-line n): C-u 2 C-a and C-u 2 C-e on a
    // long heading go to its second screen line, as Emacs 30.2 does in a
    // window 20 wide, not to the next line of text.
    let (mut ed, _scripting) = setup("* the quick brown fox jumps over the lazy dog\nsecond line\n");
    ed.call("org-mode", vec![]).unwrap();
    ed.call("visual-line-mode", vec![]).unwrap();
    ed.press("M-< C-u 2 C-a").unwrap();
    assert_eq!(point(&ed), 18);
    ed.press("M-< C-u 2 C-e").unwrap();
    assert_eq!(point(&ed), 36);
}

#[test]
fn point_stays_visible_among_continued_lines() {
    let text: Vec<String> = (0..10).map(|n| format!("{n}{}", &LONG[1..])).collect();
    let (mut ed, _scripting) = setup(&text.join("\n"));
    // Each line takes three screen lines and the window shows six.
    ed.press("C-n C-n C-n").unwrap();
    ed.ensure_point_visible();
    assert_eq!(ed.window_buffer().line_of(point(&ed)), 1);
    let shown = ed.window_rows(6, true);
    assert!(shown.iter().any(|r| r.shows_point(point(&ed))), "{:?}", rows(&ed));
    ed.press("M->").unwrap();
    ed.ensure_point_visible();
    let shown = ed.window_rows(6, true);
    assert!(shown.iter().any(|r| r.shows_point(point(&ed))), "{:?}", rows(&ed));
}

#[test]
fn hidden_text_is_not_split_by_wrapping() {
    let (mut ed, scripting) = setup("* Heading that is fairly long\nbody\n* Next");
    ed.call("outline-mode", vec![]).unwrap();
    scripting
        .eval_typescript(&mut ed, "test.ts", r#"e8.gotoChar(0); e8.call("outline-hide-subtree");"#.into())
        .unwrap();
    let rows = rows(&ed);
    assert_eq!(rows[..2], ["* Heading that is f", "airly long..."]);
}

#[test]
fn scripts_see_screen_lines() {
    let (mut ed, scripting) = setup(LONG);
    scripting
        .eval_typescript(
            &mut ed,
            "test.ts",
            r#"const l = e8.screenLine(25); e8.message(`${l.start} ${l.end} ${l.continued}`);"#.into(),
        )
        .unwrap();
    assert_eq!(ed.echo(), Some("19 38 true"));
}

#[test]
fn global_visual_line_mode_wraps_every_buffer_and_new_ones() {
    let (mut ed, _scripting) = setup("x");
    ed.call("global-visual-line-mode", vec![]).unwrap();
    assert_eq!(ed.variable("visual-line-mode"), Some(Value::Bool(true)));
    ed.press("C-x b n e w RET").unwrap();
    ed.call("text-mode", vec![]).unwrap();
    assert_eq!(ed.variable("visual-line-mode"), Some(Value::Bool(true)));
    assert_eq!(ed.variable("word-wrap"), Some(Value::Bool(true)));
    ed.press("M-x g l o b a l - v i s u a l - l i n e - m o d e RET").unwrap();
    assert_eq!(ed.variable("visual-line-mode"), Some(Value::Bool(false)));
}

#[test]
fn visual_line_mode_shows_no_curly_arrows() {
    // As Emacs 30.2's visual-line-mode: visual-line-fringe-indicators,
    // (nil nil) by default, is the continuation indicator in the buffer.
    let (mut ed, _scripting) = setup(&format!("{LONG}\nshort"));
    let continued = |ed: &Editor| ed.logical_fringe_bitmap(ed.window_buffer(), "continuation", true, false);
    assert_eq!(continued(&ed).as_deref(), Some("right-curly-arrow"));
    ed.call("visual-line-mode", vec![]).unwrap();
    assert!(ed.is_local_variable("fringe-indicator-alist"));
    assert_eq!(continued(&ed), None);
    ed.redisplay();
    assert_eq!(ed.fringe_bitmaps_at_pos(ed.selected_window(), 0), Some([None, None]), "no arrow on a wrapped row");
    // Turned off, the buffer goes back to the default's arrows.
    ed.run_interactive("visual-line-mode");
    assert!(!ed.is_local_variable("fringe-indicator-alist"));
    assert_eq!(continued(&ed).as_deref(), Some("right-curly-arrow"));
    // Indicators of one's own show instead.
    ed.set_variable("visual-line-fringe-indicators", Value::List(vec![Value::Str("left-curly-arrow".into()), Value::Str("right-curly-arrow".into())]));
    ed.call("visual-line-mode", vec![]).unwrap();
    assert_eq!(continued(&ed).as_deref(), Some("right-curly-arrow"));
}

#[test]
fn a_word_too_long_for_its_row_starts_after_the_line_prefix() {
    // As Emacs 30.2 shows it with org-indent-mode and visual-line-mode: the
    // spaces of the line prefix are no place to break, so the link starts
    // on its line's first row, and C-n goes into it a row at a time.
    let url = "https://example.com/portal/69c0fa40b252f3c7bcf5caae/agent/6abbb02427c85dafb482ec0e";
    let text = format!("* Testing\n** Heading 1\n\n{url}\n\n** Heading 2\n");
    let (mut ed, _scripting) = setup(&text);
    let window = ed.selected_window();
    ed.set_window_size(window, 40, 12);
    ed.call("org-mode", vec![]).unwrap();
    ed.call("org-indent-mode", vec![]).unwrap();
    ed.call("visual-line-mode", vec![]).unwrap();
    ed.redisplay();
    let shown: Vec<String> =
        ed.window_rows(8, true).iter().map(|r| r.segments.iter().map(|s| s.text.as_str()).collect()).collect();
    assert_eq!(
        shown,
        [
            "* Testing",
            "*** Heading 1",
            "    ",
            "    https://example.com/portal/69c0fa40",
            "    b252f3c7bcf5caae/agent/6abbb02427c8",
            "    5dafb482ec0e",
            "    ",
            "*** Heading 2",
        ]
    );
    let blank = text.find("\n\n").unwrap() + 1;
    ed.window_buffer_mut().set_point(blank);
    let mut points = Vec::new();
    for _ in 0..4 {
        ed.press("C-n").unwrap();
        points.push(point(&ed));
    }
    assert_eq!(points, [24, 59, 94, 107]);
}
