//! Help (ADR 0064): describing keys, commands, variables, modes and
//! symbols, listing the keys, apropos, help on help, and the *Help*
//! buffer's links and history.

use e8_core::Editor;
use e8_script::Scripting;

fn setup() -> (Editor, Scripting) {
    let mut ed = Editor::new();
    let scripting = Scripting::new(&mut ed).unwrap();
    ed.set_frame_size(100, 40);
    (ed, scripting)
}

fn buffer_text(ed: &Editor, name: &str) -> String {
    let i = ed.find_buffer(name).unwrap_or_else(|| panic!("no buffer {name}"));
    let b = &ed.buffers()[i];
    b.slice(0..b.len())
}

fn help(ed: &Editor) -> String {
    buffer_text(ed, "*Help*")
}

#[test]
fn describe_key_and_command() {
    let (mut ed, _s) = setup();
    ed.press("C-h k C-x C-f").unwrap();
    let shown = ed.windows().into_iter().any(|w| w.buffer.name == "*Help*");
    assert!(shown, "*Help* is shown in a window");
    assert!(help(&ed).starts_with("C-x C-f runs the command find-file (found in global-map).\n\nfind-file is a command"), "{}", help(&ed));
    assert!(help(&ed).contains("It is bound to C-x C-f"), "{}", help(&ed));
    assert!(help(&ed).contains("file (file name)"), "{}", help(&ed));
    // Help is read-only.
    ed.press("C-x o").unwrap();
    ed.type_text("x");
    assert_eq!(ed.echo(), Some("Buffer is read-only: #<buffer *Help*>"));

    ed.press("C-h f").unwrap();
    ed.type_text("kill-line");
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("kill-line is a command.\n\nIt is bound to C-k."), "{}", help(&ed));
    assert!(help(&ed).contains("It is bound to C-k."), "{}", help(&ed));

    ed.press("C-h x").unwrap();
    ed.type_text("forward-char");
    ed.press("RET").unwrap();
    assert!(help(&ed).contains("With Shift held, it selects text"), "{}", help(&ed));

    ed.press("C-h k a").unwrap();
    assert!(help(&ed).starts_with("a runs the command self-insert-command (found in global-map)."), "{}", help(&ed));
}

#[test]
fn describe_key_says_which_keymap_binds_the_key() {
    // As Emacs's help--binding-locus: a major mode's map, a minor mode's,
    // and for a key whose command is remapped, the map that remaps it.
    let (mut ed, s) = setup();
    s.eval_typescript(
        &mut ed,
        "test.ts",
        r#"e8.defineCommand({ name: "probe-mine", run: () => {} });
        e8.defineCommand({ name: "probe-other", run: () => {} });
        e8.defineMajorMode({ name: "probe-major-mode", modeName: "Probe" });
        e8.defineKey("probe-major-mode-map", "C-c m", "probe-mine");
        e8.defineMinorMode({ name: "probe-minor-mode", doc: "A probe." });
        e8.defineKey("probe-minor-mode-map", "C-c p", "probe-mine");
        e8.defineKey("global-map", "C-c o", "probe-other");
        e8.remapCommand("probe-minor-mode-map", "probe-other", "probe-mine");
        e8.call("probe-major-mode");
        e8.call("probe-minor-mode");"#
            .to_string(),
    )
    .unwrap();
    for (keys, want) in [
        ("C-c m", "C-c m runs the command probe-mine (found in probe-major-mode-map)."),
        ("C-c p", "C-c p runs the command probe-mine (found in probe-minor-mode-map)."),
        ("C-c o", "C-c o runs the command probe-mine (found in probe-minor-mode-map)."),
        ("C-n", "C-n runs the command next-line (found in global-map)."),
    ] {
        ed.press(&format!("C-h k {keys}")).unwrap();
        assert!(help(&ed).starts_with(want), "{keys}: {}", help(&ed));
    }
    // command-remapping's KEYMAPS: one keymap, a list, or an empty list for the active maps, as Emacs's.
    let got = s
        .eval_expression(
            &mut ed,
            r#"JSON.stringify([e8.commandRemapping("probe-other", null, "probe-minor-mode-map"), e8.commandRemapping("probe-other", null, ["global-map"]) ?? null, e8.commandRemapping("probe-other", null, [])])"#,
        )
        .unwrap();
    assert_eq!(got, r#""[\"probe-mine\",null,\"probe-mine\"]""#);
    // A key bound in a keymap no variable holds names none, as Emacs's.
    s.eval_typescript(&mut ed, "t.ts", r#"const m = e8.makeSparseKeymap(); e8.defineKey(m, "C-c s", "self-insert-command"); e8.useLocalMap(m);"#.to_string()).unwrap();
    ed.press("C-h k C-c s").unwrap();
    assert!(help(&ed).starts_with("C-c s runs the command self-insert-command.\n"), "{}", help(&ed));
}

#[test]
fn describe_key_on_a_character_in_org_names_the_keymap_that_remaps_it() {
    // As Emacs 30.2: "a runs the command org-self-insert-command (found in org-mode-map)".
    let (mut ed, _s) = setup();
    ed.press("M-x o r g - m o d e RET").unwrap();
    ed.press("C-h k a").unwrap();
    assert!(help(&ed).starts_with("a runs the command org-self-insert-command (found in org-mode-map)."), "{}", help(&ed));
}

#[test]
fn a_function_that_is_not_a_command_and_an_undefined_key() {
    let (mut ed, s) = setup();
    s.eval_typescript(&mut ed, "test.ts", r#"e8.defun("my-helper", () => 1);"#.to_string()).unwrap();
    ed.press("C-h f").unwrap();
    ed.type_text("my-helper");
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("my-helper is a function defined with e8.defun"), "{}", help(&ed));
    ed.press("C-h k C-x C-y").unwrap();
    assert_eq!(ed.echo(), Some("C-x C-y is undefined"));
}

#[test]
fn c_m_and_c_i_are_described_as_ret_and_tab() {
    // As Emacs: C-m is RET and C-M-i is ESC TAB, which it writes C-M-i.
    let (mut ed, _s) = setup();
    ed.press("C-h c C-m").unwrap();
    assert_eq!(ed.echo(), Some("RET runs the command newline"));
    ed.press("C-h c C-i").unwrap();
    assert_eq!(ed.echo(), Some("TAB runs the command indent-for-tab-command"));
    ed.press("C-h k M-TAB").unwrap();
    assert!(help(&ed).starts_with("C-M-i runs the command completion-at-point (found in global-map)."), "{}", help(&ed));
}

#[test]
fn describe_key_briefly_and_where_is() {
    let (mut ed, _s) = setup();
    ed.press("C-h c C-x C-f").unwrap();
    assert_eq!(ed.echo(), Some("C-x C-f runs the command find-file"));
    ed.press("C-h c C-x C-y").unwrap();
    assert_eq!(ed.echo(), Some("C-x C-y is undefined"));
    ed.press("C-h w").unwrap();
    ed.type_text("find-file");
    ed.press("RET").unwrap();
    assert_eq!(ed.echo(), Some("find-file is on C-x C-f"));
    ed.press("C-h w").unwrap();
    ed.type_text("describe-symbol");
    ed.press("RET").unwrap();
    assert_eq!(ed.echo(), Some("describe-symbol is on C-h o, <f1> o"));
    ed.press("C-h w").unwrap();
    ed.type_text("apropos");
    ed.press("RET").unwrap();
    assert_eq!(ed.echo(), Some("apropos is not on any key"));
}

#[test]
fn describe_bindings_lists_the_modes_and_global_keys() {
    let (mut ed, _s) = setup();
    ed.call("org-mode", vec![]).unwrap();
    ed.press("C-h b").unwrap();
    let text = help(&ed);
    // As Emacs's describe-buffer-bindings lays it out: each section after
    // a page break, the key column padded with tabs.
    let major = text.find("\x0C\n`org-mode' Major Mode Bindings:\n").expect("the major mode's section");
    let global = text.find("\x0C\nGlobal Bindings:\n").expect("the global section");
    assert!(major < global, "{text}");
    assert!(text[major..global].contains("\nC-c C-c\t"), "{text}");
    assert!(text[major..global].contains("\torg-ctrl-c-ctrl-c\n"), "{text}");
    assert!(text[global..].contains("\nC-x C-f\t"), "{text}");
    // A line of dashes the window's width less one, as make-separator-line draws it.
    let rule = text.split("Key             Binding\n").nth(1).and_then(|rest| rest.lines().next()).unwrap_or_default();
    assert!(rule.len() > 20 && rule.chars().all(|c| c == '-'), "{text}");
}

#[test]
fn c_h_after_a_prefix_lists_the_keys_under_it() {
    let (mut ed, _s) = setup();
    ed.press("C-x C-h").unwrap();
    let text = help(&ed);
    // As Emacs's describe-prefix-bindings, the buffer's bindings under the prefix.
    assert!(text.contains("Global Bindings Starting With C-x:\n\nKey             Binding\n"), "{text}");
    assert!(text.contains("\nC-x C-f\t"), "{text}");
    assert!(text.contains("\nC-x 4 f\t"), "{text}");
    assert!(!text.contains("C-h k"), "only the keys under the prefix: {text}");
    // <f1> is help too, and a prefix that binds C-h itself keeps its binding.
    ed.press("C-x 4 <f1>").unwrap();
    assert!(help(&ed).contains("Global Bindings Starting With C-x 4:\n"), "{}", help(&ed));
    ed.press("C-c @ C-h").unwrap();
    assert_ne!(ed.echo(), Some("C-c @ C-h is undefined"));
}

#[test]
fn apropos_finds_commands_variables_and_faces() {
    let (mut ed, _s) = setup();
    ed.press("C-h a").unwrap();
    ed.type_text("kill-line");
    ed.press("RET").unwrap();
    let text = buffer_text(&ed, "*Apropos*");
    assert!(text.contains("\nkill-line                     C-k\n  Command: Kill the rest of the line"), "{text}");
    assert!(text.starts_with("dired-do-kill-lines           M-x dired-do-kill-lines\n  Command: "), "a regexp, matching anywhere: {text}");
    // Words separated by spaces: a name containing any of them.
    ed.press("M-x").unwrap();
    ed.type_text("apropos-variable\n");
    ed.type_text("fill-column tab-width");
    ed.press("RET").unwrap();
    let text = buffer_text(&ed, "*Apropos*");
    assert!(text.starts_with("fill-column\n  Variable: "), "{text}");
    assert!(text.contains("\ntab-width\n  Variable: "), "{text}");
    ed.press("M-x").unwrap();
    ed.type_text("apropos\n");
    ed.type_text("^link$");
    ed.press("RET").unwrap();
    let text = buffer_text(&ed, "*Apropos*");
    assert!(text.starts_with("link\n  Face: Links."), "{text}");
    ed.press("C-h a").unwrap();
    ed.type_text("no-such-command-anywhere");
    ed.press("RET").unwrap();
    assert_eq!(ed.echo(), Some("No matches for \"no-such-command-anywhere\""));
}

#[test]
fn help_for_help_lists_the_help_keys() {
    let (mut ed, _s) = setup();
    ed.press("C-h ?").unwrap();
    let text = help(&ed);
    assert!(text.contains("C-h k     describe-key: Show which command a key sequence runs"), "{text}");
    assert!(text.contains("C-h a     apropos-command: "), "{text}");
    ed.press("C-h C-h").unwrap();
    assert_eq!(help(&ed), text);
}

#[test]
fn links_tab_moves_between_and_ret_follows_and_l_goes_back() {
    let (mut ed, _s) = setup();
    ed.press("C-h k C-x C-f").unwrap();
    ed.press("C-x o").unwrap();
    assert_eq!(ed.window_buffer().name, "*Help*");
    // TAB goes to the first name, the command the key runs.
    ed.press("TAB").unwrap();
    assert_eq!(ed.window_buffer().point(), "C-x C-f runs the command ".len());
    ed.press("TAB").unwrap();
    assert_eq!(ed.window_buffer().point(), "C-x C-f runs the command find-file (found in global-map).\n\n".len());
    ed.press("<backtab>").unwrap();
    assert_eq!(ed.window_buffer().point(), "C-x C-f runs the command ".len());
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("find-file is a command"), "{}", help(&ed));
    assert_eq!(ed.window_buffer().point(), 0);
    ed.press("l").unwrap();
    assert!(help(&ed).starts_with("C-x C-f runs the command find-file (found in global-map)."), "{}", help(&ed));
    ed.press("l").unwrap();
    assert_eq!(ed.echo(), Some("No previous help buffer"));
    ed.press("r").unwrap();
    assert!(help(&ed).starts_with("find-file is a command"), "{}", help(&ed));
    ed.press("r").unwrap();
    assert_eq!(ed.echo(), Some("No next help buffer"));
    // RET on a name that is not a button describes it too, as help-follow-symbol.
    ed.press("C-h v").unwrap();
    ed.type_text("fill-column");
    ed.press("RET").unwrap();
    ed.press("M->").unwrap();
    ed.press("C-s").unwrap();
    ed.type_text("fill-column");
    ed.press("RET").unwrap();
    assert!(ed.window_buffer().point() > 0, "found a later mention");
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("fill-column is a variable"), "{}", help(&ed));
    ed.press("q").unwrap();
    assert_ne!(ed.window_buffer().name, "*Help*");
}

#[test]
fn describe_symbol_takes_the_name_at_point() {
    let (mut ed, _s) = setup();
    ed.type_text("see kill-line here");
    ed.press("M-b M-b").unwrap();
    ed.press("C-h o RET").unwrap();
    assert!(help(&ed).starts_with("kill-line is a command"), "{}", help(&ed));
    // A name that is a command and a variable shows both.
    ed.press("C-h o").unwrap();
    ed.type_text("fill-column");
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("fill-column is a variable"), "{}", help(&ed));
    ed.press("C-h o").unwrap();
    ed.type_text("no-such-thing");
    ed.press("RET").unwrap();
    assert_eq!(ed.echo(), Some("no-such-thing is not a command, a variable or a face"));
}

#[test]
fn describe_mode_shows_the_doc_and_the_keys() {
    let (mut ed, _s) = setup();
    ed.call("org-mode", vec![]).unwrap();
    ed.press("C-h m").unwrap();
    let text = help(&ed);
    assert!(text.starts_with("The major mode is Org mode (org-mode), defined in packages/org.ts:\n\n"), "{text}");
    assert!(text.contains("\nKey bindings:\nKey             Binding\n"), "{text}");
    assert!(text.contains("C-c C-c         org-ctrl-c-ctrl-c\n"), "{text}");
}

#[test]
fn describe_key_follows_shift_translation_and_names_the_wheel() {
    let (mut ed, _s) = setup();
    ed.type_text("abc");
    ed.press("C-h k S-<right>").unwrap();
    assert!(help(&ed).starts_with("S-<right> runs the command right-char (found in global-map)."), "{}", help(&ed));
    assert!(help(&ed).contains("shift selection"), "{}", help(&ed));
    ed.press("C-h k <wheel-down>").unwrap();
    assert!(help(&ed).starts_with("<wheel-down> runs the command mwheel-scroll (found in global-map)."), "{}", help(&ed));
}

#[test]
fn c_h_n_shows_the_news_of_each_release() {
    let (mut ed, s) = setup();
    ed.press("C-h n").unwrap();
    assert_eq!(ed.buffer().name, "NEWS");
    assert_eq!(ed.variable("major-mode"), Some(e8_core::Value::Str("e8-news-view-mode".into())));
    let news = buffer_text(&ed, "NEWS");
    assert!(news.starts_with("E8 NEWS -- history of user-visible changes."), "{news}");
    assert!(news.contains("\n* Changes in E8 0.5.15\n"), "{news}");
    assert_eq!(ed.buffer().point(), 0);
    // It is read-only, and quoted names of commands are buttons to their help.
    ed.type_text("x");
    assert_eq!(ed.echo(), Some("Buffer is read-only: #<buffer NEWS>"));
    let at = news.find("'yank-from-kill-ring'").unwrap() + 1;
    s.eval_expression(&mut ed, &format!("e8.gotoChar({})", news[..at].chars().count())).unwrap();
    ed.press("RET").unwrap();
    assert!(help(&ed).starts_with("yank-from-kill-ring is a command"), "{}", help(&ed));
    // A name in parentheses after a key in quotes is a button too.
    let at = news.find("'view-e8-news'").unwrap() + 1;
    s.eval_expression(&mut ed, &format!("e8.gotoChar({})", news[..at].chars().count())).unwrap();
    let button = s.eval_expression(&mut ed, &format!("e8.withCurrentBuffer(\"NEWS\", () => e8.getTextProperty({}, \"help-xref\"))", news[..at].chars().count())).unwrap();
    assert_eq!(button, r#"["symbol","view-e8-news"]"#);

    // view-emacs-news, as an Emacs configuration calls it, is the same command.
    ed.call("switch-to-buffer", vec![e8_core::Arg::Str("*scratch*".into())]).unwrap();
    ed.call("view-emacs-news", vec![]).unwrap();
    assert_eq!(ed.buffer().name, "NEWS");
}

#[test]
fn c_u_c_h_n_shows_only_one_release() {
    let (mut ed, _s) = setup();
    // The prompt opens inside the command, so the same keys answer it.
    ed.press("C-u C-h n 0 . 5 . 1 5 RET").unwrap();
    assert_eq!(ed.buffer().name, "NEWS");
    let b = ed.buffer();
    let shown = b.slice(b.point_min()..b.point_max());
    assert!(shown.starts_with("* Changes in E8 0.5.15\n"), "{shown}");
    assert!(!shown.contains("\n* Changes in E8"), "only 0.5.15: {shown}");
    // C-h n again shows all of it.
    ed.press("C-h n").unwrap();
    assert_eq!(ed.buffer().point_min(), 0);
    assert_eq!(ed.buffer().point_max(), ed.buffer().len());

    ed.press("C-u C-h n 9 . 9 . 9 RET").unwrap();
    assert_eq!(ed.echo(), Some("No news about version 9.9.9"));
    // An empty answer is the newest release.
    ed.press("C-u C-h n RET").unwrap();
    let newest = buffer_text(&ed, "NEWS").lines().find(|l| l.starts_with("* Changes in E8 ")).unwrap().to_string();
    let b = ed.buffer();
    assert!(b.slice(b.point_min()..b.point_max()).starts_with(&format!("{newest}\n")), "{newest}");
}

#[test]
fn tab_folds_a_release_in_the_news() {
    let (mut ed, s) = setup();
    ed.press("C-h n").unwrap();
    ed.press("C-c C-n").unwrap();
    let line = s.eval_expression(&mut ed, "e8.bufferText(e8.lineBeginningPosition(), e8.lineEndPosition())").unwrap();
    assert!(line.starts_with("\"* Changes in E8 "), "{line}");
    ed.press("TAB").unwrap();
    assert_eq!(ed.echo(), Some("FOLDED"));
    ed.press("TAB").unwrap();
    assert_eq!(ed.echo(), Some("CHILDREN"));
}

#[test]
fn only_stars_and_form_feeds_start_outline_headings() {
    // outline-regexp's default is "[*^L]+": a line starting with f, or F
    // when case folds, is text, not a heading, and a form feed is one.
    let (mut ed, s) = setup();
    let fold = r#"
      e8.call("switch-to-buffer", "o");
      e8.insert("* One\nfirst line\nFor a second\n** Two\nfile\n\f\nbody\n");
      e8.call("outline-mode");
      e8.gotoChar(0);
      e8.call("outline-cycle-buffer");
    "#;
    s.eval_typescript(&mut ed, "test.ts", fold.to_string()).unwrap();
    let folded = r#"[0, 1, 2, 3, 4, 5, 6].filter((l) => !e8.invisibleAt(e8.lineStart(l))).join(" ")"#;
    assert_eq!(s.eval_expression(&mut ed, folded).unwrap(), "\"0 5\"");
}

#[test]
fn c_h_n_leaves_a_file_called_news_alone() {
    let (mut ed, s) = setup();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("NEWS");
    std::fs::write(&file, "My own news\n").unwrap();
    s.eval_typescript(&mut ed, "test.ts", format!("e8.call(\"find-file\", {:?}); e8.insert(\"unsaved \");", file.display().to_string())).unwrap();
    ed.press("C-h n").unwrap();
    assert_eq!(ed.buffer().name, "NEWS<2>");
    assert!(buffer_text(&ed, "NEWS<2>").starts_with("E8 NEWS"));
    assert_eq!(buffer_text(&ed, "NEWS"), "unsaved My own news\n");
    let modified = s.eval_expression(&mut ed, "e8.withCurrentBuffer(\"NEWS\", () => e8.bufferModifiedP())").unwrap();
    assert_eq!(modified, "true");
    // C-h n again reuses the news buffer.
    ed.press("C-h n").unwrap();
    assert_eq!(ed.buffer().name, "NEWS<2>");
    assert!(ed.find_buffer("NEWS<3>").is_none());
}
