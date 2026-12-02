use std::path::{Path, PathBuf};

fn home_dir() -> Option<PathBuf> {
    crate::vfs::home_dir()
}

/// A file name made absolute as Emacs's `expand-file-name` makes it, with
/// relative names in the working directory: a leading `~` is the home
/// directory, and slashes run together are one.
pub fn expand_file_name(input: &str) -> PathBuf {
    expand_file_name_in(input, &crate::vfs::current_dir().unwrap_or_default())
}

/// As [`expand_file_name`], with relative names in `dir`, as Emacs's
/// `expand-file-name` takes them in `default-directory`. `.` and `..` are
/// worked out as Emacs does, without looking at the disk. A `~` is the home
/// directory only where the name starts, and `/a//b` is `/a/b`: starting
/// over after `//` or at `/~` is for names as typed, which
/// [`start_over`] and `substitute-in-file-name` do. Two slashes at the very
/// start are kept, as Emacs keeps what POSIX leaves to the system.
pub fn expand_file_name_in(input: &str, dir: &Path) -> PathBuf {
    let home = || home_dir().unwrap_or_default().display().to_string();
    // Joined as text: `Path::join` would start over at a part with a
    // leading slash, as the `/b` of `~//b`.
    let name = if input == "~" {
        home()
    } else if let Some(rest) = input.strip_prefix("~/") {
        format!("{}/{rest}", home())
    } else if crate::vfs::is_absolute(Path::new(input)) {
        input.to_string()
    } else {
        // The directory is expanded too, as Emacs expands default-directory,
        // a relative one in the working directory.
        let dir = dir.display().to_string();
        let dir = if dir.starts_with('~') || !crate::vfs::is_absolute(Path::new(&dir)) {
            let working = crate::vfs::current_dir().ok().filter(|d| crate::vfs::is_absolute(d)).unwrap_or_else(|| PathBuf::from("/"));
            expand_file_name_in(&dir, &working).display().to_string()
        } else {
            dir
        };
        // One slash between them: two would read as the two at the start
        // of a name, below, when the directory is the root.
        format!("{}/{input}", dir.strip_suffix('/').unwrap_or(&dir))
    };
    // Exactly two slashes at the start are a part of their own, an empty
    // one, which `..` takes away as it does any other: `//a/../b` is `//b`
    // and `//a/..` is `/`, as in Emacs.
    let mut parts: Vec<&str> = Vec::new();
    if name.starts_with("//") && !name.starts_with("///") {
        parts.push("");
    }
    for part in name.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    // With nothing left after them, the two slashes stay two where the
    // name ended in a slash, as `//` and `//a/../` do, and are one where
    // it did not, as `//a/..`.
    if parts == [""] {
        return PathBuf::from(if name.ends_with('/') { "//" } else { "/" });
    }
    PathBuf::from(format!("/{}", parts.join("/")))
}

/// Where a file name as typed starts over, as Emacs's
/// `substitute-in-file-name` has it: after the last `//`, taken as the root,
/// or at the last `~` after a slash that is the home directory, so
/// `~/proj//tmp/x` is `/tmp/x` and `/a/b/~/notes` is `~/notes`. The
/// minibuffer starts with the default directory, and this is what lets a
/// name be typed after it without deleting it. Emacs starts over at
/// `~USER` too, for a user the system knows; here that never does, as
/// [`expand_file_name_in`] could not then find the user's home.
pub fn start_over(name: &str) -> &str {
    let bytes = name.as_bytes();
    for i in (1..bytes.len()).rev() {
        if bytes[i - 1] != b'/' {
            continue;
        }
        if bytes[i] == b'/' || (bytes[i] == b'~' && matches!(bytes.get(i + 1), None | Some(b'/'))) {
            return &name[i..];
        }
    }
    name
}

/// Whether `~USER` names a home directory: whether one is where this
/// system keeps them.
pub(crate) fn user_known(user: &str) -> bool {
    !matches!(user, "." | "..") && (crate::vfs::path_is_dir(Path::new("/Users").join(user)) || crate::vfs::path_is_dir(Path::new("/home").join(user)))
}

/// A file name prompt's answer, as the command asking is given it:
/// started over as [`start_over`] says, as Emacs's `read-file-name` gives
/// what `substitute-in-file-name` makes of its answer. An answer that is a
/// URL, lower-case letters and `://` as ffap.ts takes one, is left whole,
/// for `find-file-at-point`, whose Emacs prompt binds a file name handler
/// that does the same; elsewhere Emacs would make `https://host/x` into
/// `/host/x`, which no command wants.
pub fn typed_file_name(input: &str) -> &str {
    let scheme = input.bytes().take_while(u8::is_ascii_lowercase).count();
    if scheme > 0 && input[scheme..].starts_with("://") {
        return input;
    }
    start_over(input)
}

/// A file name as typed in the minibuffer, made absolute: it starts over
/// as [`start_over`] says, and is then expanded.
pub fn expand_typed_file_name(input: &str) -> PathBuf {
    expand_file_name(start_over(input))
}

/// A file name made absolute as Lisp's `expand-file-name` gives it: as
/// [`expand_file_name_in`], keeping a trailing slash when the name ends in
/// one, as a directory name does, `"foo/"` giving `"/tmp/foo/"`.
pub fn expand_file_name_string(input: &str, dir: &Path) -> String {
    let out = expand_file_name_in(input, dir).display().to_string();
    if input.ends_with('/') && !out.ends_with('/') { out + "/" } else { out }
}

/// Writes a path with the home directory as `~`.
pub fn abbreviate_path(path: &Path) -> String {
    match home_dir() {
        Some(home) if path.starts_with(&home) => {
            let rest = path.strip_prefix(&home).unwrap_or(path);
            if rest.as_os_str().is_empty() {
                "~".to_string()
            } else {
                format!("~/{}", rest.display())
            }
        }
        _ => path.display().to_string(),
    }
}

/// Gives a buffer visiting PATH the file's directory as its own
/// `default-directory`, as Emacs's find-file and set-visited-file-name do.
pub(crate) fn set_file_default_directory(buffer: &mut crate::buffer::Buffer, path: &Path) {
    if let Some(dir) = path.parent() {
        buffer.locals.insert("default-directory".to_string(), crate::variables::Value::Str(abbreviate_dir(dir)));
    }
}

/// Writes a directory the way the minibuffer shows it: home as `~`, with a trailing slash.
pub fn abbreviate_dir(dir: &Path) -> String {
    let s = abbreviate_path(dir);
    if s.ends_with('/') { s } else { s + "/" }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typed_name_starts_over_after_two_slashes_and_at_a_tilde() {
        assert_eq!(expand_typed_file_name("~/proj//tmp/x"), PathBuf::from("/tmp/x"));
        let home = home_dir().unwrap();
        assert_eq!(expand_typed_file_name("/a/b/~/notes.org"), home.join("notes.org"));
        assert_eq!(expand_typed_file_name("~"), home);
        // What Emacs 30's substitute-in-file-name gives for each, before
        // it looks for environment variables.
        for (name, starts) in [
            ("/a//b", "/b"),
            ("/a/~/b", "~/b"),
            ("~/a//b", "/b"),
            ("~//b", "/b"),
            ("/a/~no-such-user/b", "/a/~no-such-user/b"),
            ("/a//", "/"),
            ("//a/b", "/a/b"),
            ("///a", "/a"),
            ("/a///b", "/b"),
            ("a//b", "/b"),
            ("b", "b"),
            ("~/x", "~/x"),
            ("/a/b/~", "~"),
            ("/~", "~"),
            ("/~/x", "~/x"),
            ("a/~/b", "~/b"),
            ("~x/y", "~x/y"),
            ("/a/./b//c/../d", "/c/../d"),
            ("//", "/"),
            ("/", "/"),
            ("/a//~/b", "~/b"),
            ("/a/b//~/c//d", "/d"),
            ("", ""),
        ] {
            assert_eq!(start_over(name), starts, "{name:?}");
        }
        // Emacs starts over at a user it knows; E8 knows none, so a name
        // typed after a directory never lands in the default directory.
        assert_eq!(start_over("/tmp/~Shared/x"), "/tmp/~Shared/x");
        assert_eq!(start_over("/a/~../b"), "/a/~../b");
    }

    #[test]
    fn a_url_answered_to_a_file_prompt_is_left_whole() {
        assert_eq!(typed_file_name("https://example.com/a//b"), "https://example.com/a//b");
        // Not what ffap.ts takes for a URL: the name starts over as any other.
        assert_eq!(typed_file_name("svn+ssh://host/p"), "/host/p");
        assert_eq!(typed_file_name("HTTP://host/p"), "/host/p");
        assert_eq!(typed_file_name("://x"), "/x");
        // Typed after the directory the prompt starts with, it is not at
        // the start, and is still lost: differences.md, "A file name
        // prompt's answer".
        assert_eq!(typed_file_name("~/d/https://example.com/x"), "/example.com/x");
        assert_eq!(typed_file_name("~/proj//tmp/x"), "/tmp/x");
    }

    #[test]
    fn slashes_run_together_are_one_and_a_tilde_inside_a_name_is_itself() {
        // What Emacs 30's expand-file-name gives for each, with HOME for
        // the home directory.
        let home = home_dir().unwrap().display().to_string();
        for (name, dir, expanded) in [
            ("/a//b", "/", "/a/b".to_string()),
            ("/a/~/b", "/", "/a/~/b".to_string()),
            ("~/a//b", "/", format!("{home}/a/b")),
            ("~//b", "/", format!("{home}/b")),
            ("/a/~no-such-user/b", "/", "/a/~no-such-user/b".to_string()),
            ("/a//", "/", "/a/".to_string()),
            ("//a/b", "/", "//a/b".to_string()),
            ("///a", "/", "/a".to_string()),
            ("/a///b", "/", "/a/b".to_string()),
            ("a//b", "/d/", "/d/a/b".to_string()),
            ("b", "/d//e/", "/d/e/b".to_string()),
            ("~/x", "/d/", format!("{home}/x")),
            ("/a/b/~", "/", "/a/b/~".to_string()),
            ("/a/~", "/", "/a/~".to_string()),
            ("/~", "/", "/~".to_string()),
            ("/~/x", "/", "/~/x".to_string()),
            ("a/~/b", "/d/", "/d/a/~/b".to_string()),
            ("~no-such-user/y", "/d/", "/d/~no-such-user/y".to_string()),
            ("/a/./b//c/../d", "/", "/a/b/d".to_string()),
            ("//", "/", "//".to_string()),
            ("/", "/", "/".to_string()),
            ("a//", "/d/", "/d/a/".to_string()),
            ("/a//~/b", "/", "/a/~/b".to_string()),
            ("/a/b//~/c//d", "/", "/a/b/~/c/d".to_string()),
            ("x", "~/p//q", format!("{home}/p/q/x")),
            ("x", "/p/~/q", "/p/~/q/x".to_string()),
            ("/a//b/..", "/", "/a".to_string()),
            ("//a//b", "/", "//a/b".to_string()),
            ("x", "/", "/x".to_string()),
            // The two slashes are a part `..` takes away like any other.
            ("//a/../b", "/", "//b".to_string()),
            ("//a/..", "/", "/".to_string()),
            ("//..", "/", "/".to_string()),
            ("//.", "/", "/".to_string()),
            ("//../a", "/", "/a".to_string()),
            ("..", "//d/", "/".to_string()),
            // Ending in a slash, what is left of them stays two.
            ("//./", "/", "//".to_string()),
            ("//a/../", "/", "//".to_string()),
            ("../", "//d/", "//".to_string()),
            ("./", "//", "//".to_string()),
        ] {
            assert_eq!(expand_file_name_string(name, Path::new(dir)), expanded, "{name:?} in {dir:?}");
        }
    }

    #[test]
    fn a_directory_name_keeps_its_slash_as_in_emacs() {
        // What Emacs 30's expand-file-name gives for each.
        let tmp = Path::new("/tmp/");
        let home = home_dir().unwrap().display().to_string();
        for (name, dir, expanded) in [
            ("/tmp/", tmp, "/tmp/".to_string()),
            ("foo/", tmp, "/tmp/foo/".to_string()),
            ("foo/", Path::new("/tmp"), "/tmp/foo/".to_string()),
            ("foo", Path::new("/tmp"), "/tmp/foo".to_string()),
            ("~/", tmp, format!("{home}/")),
            ("~", tmp, home.clone()),
            ("~/a/", Path::new("/x/"), format!("{home}/a/")),
            ("", tmp, "/tmp".to_string()),
            (".", tmp, "/tmp".to_string()),
            ("./", tmp, "/tmp/".to_string()),
            ("foo/.", tmp, "/tmp/foo".to_string()),
            ("foo/./", tmp, "/tmp/foo/".to_string()),
            ("foo/..", tmp, "/tmp".to_string()),
            ("foo/../", tmp, "/tmp/".to_string()),
            ("..", Path::new("/tmp/a/"), "/tmp".to_string()),
            ("../", Path::new("/tmp/a/"), "/tmp/".to_string()),
            ("/", tmp, "/".to_string()),
        ] {
            assert_eq!(expand_file_name_string(name, dir), expanded, "{name:?} in {dir:?}");
        }
    }

    #[test]
    fn abbreviates_home() {
        let home = home_dir().unwrap();
        assert_eq!(abbreviate_dir(&home.join("proj")), "~/proj/");
        assert_eq!(abbreviate_dir(&home), "~/");
        assert_eq!(abbreviate_dir(Path::new("/tmp")), "/tmp/");
    }
}
