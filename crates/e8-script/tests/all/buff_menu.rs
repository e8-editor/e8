//! The buffer list, C-x C-b: its lines as buff-menu.el lays them out in an
//! 80-column window, and marking buffers to visit, save and kill.

use crate::driven::Driven;
use e8_core::{Arg, Editor};
use e8_script::Scripting;

fn setup() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let s = Scripting::new(&mut ed).unwrap();
    (ed, s)
}

fn text_of(ed: &mut Editor, s: &Scripting, buffer: &str) -> String {
    let got = s.eval_expression(ed, &format!("e8.withCurrentBuffer({buffer:?}, () => e8.bufferText(0, e8.bufferSize()))")).unwrap();
    serde_json::from_str(&got).unwrap()
}

#[test]
fn c_x_c_b_lists_the_buffers_with_their_marks_size_and_mode() {
    let (mut ed, s) = setup();
    ed.call("switch-to-buffer", vec![Arg::Str("notes".into())]).unwrap();
    ed.type_text("hello");
    ed.press("C-x C-b").unwrap();
    let list = text_of(&mut ed, &s, "*Buffer List*");
    let lines: Vec<&str> = list.lines().collect();
    // The titles are in the header line, lined up with the columns, as Emacs's.
    let header = s
        .eval_expression(&mut ed, "e8.withCurrentBuffer('*Buffer List*', () => String(e8.formatModeLine(e8.variable('header-line-format'))))")
        .unwrap();
    let header: String = serde_json::from_str(&header).unwrap();
    assert_eq!(header, "CRM Buffer                 Size Mode             File");
    // Each column is padded to its width, the size right-aligned, as Emacs's text is.
    let notes = lines.iter().find(|l| l.contains("notes")).unwrap();
    assert_eq!(*notes, ". * notes                     5 Fundamental      ");
    assert!(lines.iter().any(|l| l.contains("*scratch*")), "{list}");
    assert!(!lines.iter().any(|l| l.contains("*Buffer List*")), "{list}");
    // The list shows in another window; this one keeps its buffer.
    assert_eq!(ed.window_buffer().name, "notes");
}

#[test]
fn marked_buffers_are_killed_and_ret_visits_one() {
    let (mut ed, s) = setup();
    for name in ["one", "two"] {
        ed.call("switch-to-buffer", vec![Arg::Str(name.into())]).unwrap();
    }
    ed.call("buffer-menu", vec![]).unwrap();
    assert_eq!(ed.window_buffer().name, "*Buffer List*");
    // To the line for "one", mark it to be killed, and do it.
    let at = s
        .eval_expression(&mut ed, "(() => { for (let l = 0; l < e8.lineCount(); l++) if (e8.lineText(l).includes(' one ')) return l; })()")
        .unwrap();
    let line: usize = at.parse().unwrap();
    ed.press("M-<").unwrap();
    for _ in 0..line {
        ed.press("n").unwrap();
    }
    ed.press("d").unwrap();
    let list = text_of(&mut ed, &s, "*Buffer List*");
    assert!(list.lines().any(|l| l.starts_with("D") && l.contains(" one ")), "{list}");
    ed.press("x").unwrap();
    assert_eq!(s.eval_expression(&mut ed, "e8.getBuffer('one') === undefined").unwrap(), "true");
    let list = text_of(&mut ed, &s, "*Buffer List*");
    assert!(!list.contains(" one "), "{list}");
    // RET on "two" shows it here.
    let at = s
        .eval_expression(&mut ed, "(() => { for (let l = 0; l < e8.lineCount(); l++) if (e8.lineText(l).includes(' two ')) return l; })()")
        .unwrap();
    let line: usize = at.parse().unwrap();
    ed.press("M-<").unwrap();
    for _ in 0..line {
        ed.press("n").unwrap();
    }
    ed.press("RET").unwrap();
    assert_eq!(ed.window_buffer().name, "two");
}

#[test]
fn kill_matching_buffers_asks_about_each_buffer_that_matches() {
    // Each question waits in the command loop, so on the editor's own thread.
    let d = Driven::new("");
    for name in ["foo1", "foo2", "bar"] {
        d.with(move |ed| ed.call("switch-to-buffer", vec![Arg::Str(name.into())]).unwrap());
        d.type_text("x");
    }
    d.start(|ed| ed.call("kill-matching-buffers", vec![Arg::Str("^foo".into()), Arg::Prefix(None)]).unwrap());
    // Each in the order of the buffer list, the most recent first: foo2, then foo1.
    assert_eq!(d.prompt().as_deref(), Some("Buffer foo2 HAS BEEN EDITED.  Kill? (yes or no) "));
    d.type_text("yes");
    d.press("RET");
    assert_eq!(d.prompt().as_deref(), Some("Buffer foo1 HAS BEEN EDITED.  Kill? (yes or no) "));
    d.type_text("no");
    d.press("RET");
    let live = d.eval_expression("JSON.stringify(['foo1', 'foo2', 'bar'].map((b) => e8.getBuffer(b) !== undefined))");
    assert_eq!(live, r#""[true,false,true]""#);
}

#[test]
fn clicking_a_column_title_on_the_header_line_sorts_by_it() {
    // As Emacs's tabulated-list-col-sort, bound under <header-line> <mouse-1>
    // on each title: a click sorts by the column, again reverses it, and a
    // click between titles only selects the window.
    let (mut ed, s) = setup();
    ed.call("switch-to-buffer", vec![Arg::Str("notes".into())]).unwrap();
    ed.type_text("hello");
    ed.press("C-x C-b").unwrap();
    let list = ed.windows().into_iter().find(|w| w.buffer.name == "*Buffer List*").map(|w| w.id).unwrap();
    let rect = ed.window_pixel_rect(list).unwrap();
    let header: String =
        serde_json::from_str(&s.eval_expression(&mut ed, "e8.withCurrentBuffer('*Buffer List*', () => String(e8.formatModeLine(e8.variable('header-line-format'))))").unwrap()).unwrap();
    let click = |ed: &mut Editor, column: usize| {
        let frame = ed.selected_frame();
        ed.set_pointer(Some(e8_core::mouse::Pointer { frame, x: rect.x + column as f32 + 0.5, y: rect.y + 0.5, screen: None }));
        ed.mouse(e8_core::Key::parse("<mouse-1>").unwrap(), e8_core::MouseEvent { window: list, position: None, start: None });
    };
    let sort_key = |ed: &mut Editor| s.eval_expression(ed, "e8.withCurrentBuffer('*Buffer List*', () => JSON.stringify(e8.variable('tabulated-list-sort-key')))").unwrap();
    let size = header.find("Size").unwrap();
    click(&mut ed, size + 1);
    assert_eq!(sort_key(&mut ed), r#""[\"Size\",false]""#);
    assert_eq!(s.eval_expression(&mut ed, "String(e8.lastMouseEvent()?.headerLine)").unwrap(), format!("\"{}\"", size + 1));
    // Marked as sorted, the right-aligned title has moved: clicked where it is now.
    let header: String =
        serde_json::from_str(&s.eval_expression(&mut ed, "e8.withCurrentBuffer('*Buffer List*', () => String(e8.formatModeLine(e8.variable('header-line-format'))))").unwrap()).unwrap();
    let size = header.find("Size").unwrap();
    click(&mut ed, size + 1);
    assert_eq!(sort_key(&mut ed), r#""[\"Size\",true]""#, "again reverses it");
    // Between the titles: no sort.
    click(&mut ed, size - 2);
    assert_eq!(sort_key(&mut ed), r#""[\"Size\",true]""#);
    // The keys were the header line's, as Emacs gives them.
    let keys = s.eval_expression(&mut ed, "JSON.stringify(e8.thisCommandKeysVector())").unwrap();
    assert_eq!(keys, r#""[\"<header-line>\",\"<mouse-1>\"]""#);
}

/// A graphical front end's chrome: cells of 1, but fringes of 4, as the
/// GUI's, whose header line's text starts half of them in.
struct WithFringes;

impl e8_core::layout::TextMetrics for WithFringes {
    fn advance(&self, _font: &e8_core::layout::FontSpec, _c: char) -> f32 {
        1.0
    }
    fn line_height(&self, _font: &e8_core::layout::FontSpec) -> f32 {
        1.0
    }
    fn char_width(&self) -> f32 {
        1.0
    }
    fn char_height(&self) -> f32 {
        1.0
    }
    fn uniform(&self) -> bool {
        true
    }
    fn fringes(&self) -> bool {
        true
    }
    fn window_chrome(&self) -> e8_core::layout::WindowChrome {
        e8_core::layout::WindowChrome { mode_line: 1.0, header_line: 1.0, text_top: 0.0, fringes: 4.0, divider: 0.0 }
    }
}

/// The header line a buffer shows, as text.
fn header_of(ed: &mut Editor, s: &Scripting, buffer: &str) -> String {
    let got = s.eval_expression(ed, &format!("e8.withCurrentBuffer({buffer:?}, () => String(e8.formatModeLine(e8.variable('header-line-format'))))")).unwrap();
    serde_json::from_str(&got).unwrap()
}

/// The sort key of a list buffer, as JSON.
fn sort_key_of(ed: &mut Editor, s: &Scripting, buffer: &str) -> String {
    let got = s.eval_expression(ed, &format!("e8.withCurrentBuffer({buffer:?}, () => JSON.stringify(e8.variable('tabulated-list-sort-key')))")).unwrap();
    serde_json::from_str(&got).unwrap()
}

/// Sends `key` as a front end does with the pointer `x` units into the
/// window showing `buffer`, on its header line.
fn header_click(ed: &mut Editor, buffer: &str, x: f32, key: &str, start: Option<(e8_core::WindowId, Option<usize>)>) {
    let window = ed.windows().into_iter().find(|w| w.buffer.name == buffer).map(|w| w.id).unwrap();
    let rect = ed.window_pixel_rect(window).unwrap();
    let frame = ed.selected_frame();
    ed.set_pointer(Some(e8_core::mouse::Pointer { frame, x: rect.x + x, y: rect.y + 0.5, screen: None }));
    ed.mouse(e8_core::Key::parse(key).unwrap(), e8_core::MouseEvent { window, position: None, start });
}

#[test]
fn a_header_line_click_counts_from_where_its_text_starts() {
    // In a window with fringes, as the GUI's, the header line's text starts
    // a fringe in: a click on a title's last character is on the title.
    let (mut ed, s) = setup();
    ed.set_text_metrics(std::sync::Arc::new(WithFringes));
    ed.press("C-x C-b").unwrap();
    let header = header_of(&mut ed, &s, "*Buffer List*");
    let size = header.find("Size").unwrap();
    header_click(&mut ed, "*Buffer List*", 2.0 + (size + 3) as f32 + 0.5, "<mouse-1>", None);
    assert_eq!(sort_key_of(&mut ed, &s, "*Buffer List*"), r#"["Size",false]"#);
}

#[test]
fn a_drag_onto_the_header_line_is_no_click_on_it() {
    // A drag goes on from where it started, as one up from the text past
    // the header line: no <header-line> before it, and nothing sorted.
    let (mut ed, s) = setup();
    ed.press("C-x C-b").unwrap();
    let header = header_of(&mut ed, &s, "*Buffer List*");
    let size = header.find("Size").unwrap();
    let list = ed.windows().into_iter().find(|w| w.buffer.name == "*Buffer List*").map(|w| w.id).unwrap();
    header_click(&mut ed, "*Buffer List*", size as f32 + 1.5, "<drag-mouse-1>", Some((list, Some(0))));
    assert_eq!(sort_key_of(&mut ed, &s, "*Buffer List*"), "null");
}

#[test]
fn a_title_after_one_that_overflows_its_column_is_found_where_it_is_drawn() {
    // As org-lint's list: Trust, 5 wide, sorted, overflows with its mark,
    // and pushes Warning right; a click on Warning's last letter sorts by it.
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "t.ts",
        r#"import("tabulated-list").then((t: any) => {
          e8.withCurrentBuffer(e8.getBufferCreate("wide"), () => {
            e8.call("tabulated-list-mode");
            e8.setVariable("tabulated-list-format", [["Trust", 5, true], ["Warning", 0, true]] as any);
            e8.setVariable("tabulated-list-entries", [[Symbol.for("a") as any, ["high", "one"]], [Symbol.for("b") as any, ["low", "two"]]] as any);
            e8.setVariable("tabulated-list-sort-key", ["Trust", false] as any);
            t.tabulatedListInitHeader();
            t.tabulatedListPrint();
          });
          e8.call("switch-to-buffer", "wide");
        });"#
            .into(),
    )
    .unwrap();
    let header = header_of(&mut ed, &s, "wide");
    let last = header[..header.find("Warning").unwrap()].chars().count() + "Warning".len() - 1;
    header_click(&mut ed, "wide", last as f32 + 0.5, "<mouse-1>", None);
    assert_eq!(sort_key_of(&mut ed, &s, "wide"), r#"["Warning",false]"#, "{header}");
}

#[test]
fn read_key_gets_a_header_line_click_alone() {
    // As Emacs's read-key takes the part of the window off the click.
    let d = Driven::new(r#"e8.setVariable("header-line-format", "Header"); e8.bindKey("<f5>", e8.defineCommand({ name: "probe-read-key", run: () => { e8.insert(`[${e8.readKey()}]`); } }));"#);
    d.press("<f5>");
    d.with(|ed| {
        let window = ed.selected_window();
        let rect = ed.window_pixel_rect(window).unwrap();
        let frame = ed.selected_frame();
        ed.set_pointer(Some(e8_core::mouse::Pointer { frame, x: rect.x + 1.5, y: rect.y + 0.5, screen: None }));
        ed.mouse(e8_core::Key::parse("<mouse-1>").unwrap(), e8_core::MouseEvent { window, position: None, start: None });
    });
    d.0.settle();
    assert_eq!(d.text(), "[<mouse-1>]");
}

#[test]
fn a_click_before_the_header_lines_text_is_on_no_title_and_a_wheel_forgets_it() {
    // In the space a graphical front end leaves before the header line's
    // text, a click is on the header line but on no column of its text:
    // nothing is sorted. A wheel event after a click on a title leaves no
    // column of it behind.
    let (mut ed, s) = setup();
    ed.set_text_metrics(std::sync::Arc::new(WithFringes));
    ed.press("C-x C-b").unwrap();
    header_click(&mut ed, "*Buffer List*", 1.0, "<mouse-1>", None);
    assert_eq!(sort_key_of(&mut ed, &s, "*Buffer List*"), "null");
    assert_eq!(s.eval_expression(&mut ed, "JSON.stringify([e8.lastMouseEvent()?.headerLine ?? null, e8.thisCommandKeysVector()])").unwrap(), r#""[null,[\"<header-line>\",\"<mouse-1>\"]]""#);
    let header = header_of(&mut ed, &s, "*Buffer List*");
    let size = header.find("Size").unwrap();
    header_click(&mut ed, "*Buffer List*", 2.0 + size as f32 + 0.5, "<mouse-1>", None);
    assert_eq!(sort_key_of(&mut ed, &s, "*Buffer List*"), r#"["Size",false]"#);
    let list = ed.windows().into_iter().find(|w| w.buffer.name == "*Buffer List*").map(|w| w.id).unwrap();
    ed.wheel_in(Some(list), 1);
    assert_eq!(s.eval_expression(&mut ed, "String(e8.lastMouseEvent()?.headerLine)").unwrap(), r#""undefined""#);
}
