//! The code V8 compiled for the packages E8 ships, kept in the
//! configuration directory's code-cache, as Emacs keeps native-compiled
//! Lisp in eln-cache: written by the first start, read by those after, and
//! a damaged file compiled from source again rather than trusted.

use std::path::{Path, PathBuf};
use std::process::Command;

/// What `e8 --batch` prints for an expression that uses Org, with the
/// configuration in `dir`.
fn run(dir: &Path) -> String {
    let out = Command::new(env!("CARGO_BIN_EXE_e8"))
        .args([
            "--batch",
            "--eval",
            r#"e8.message(JSON.stringify(e8.withCurrentBuffer(e8.getBufferCreate("t.org"), () => {
                e8.insert("* TODO A\n");
                e8.call("org-mode");
                e8.gotoChar(0);
                e8.call("org-todo");
                return e8.bufferSubstringNoProperties(0, e8.pointMax());
            })))"#,
        ])
        .env("E8_CONFIG_DIR", dir)
        .output()
        .expect("e8 runs");
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stderr).trim().to_string()
}

/// The files of the code cache, the directory of this build's first.
fn cache_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir.join("code-cache")) else { return Vec::new() };
    let mut files: Vec<PathBuf> = entries.flatten().flat_map(|d| std::fs::read_dir(d.path()).into_iter().flatten().flatten().map(|f| f.path())).collect();
    files.sort();
    files
}

/// When each file was last written.
fn written(files: &[PathBuf]) -> Vec<std::time::SystemTime> {
    files.iter().map(|f| std::fs::metadata(f).unwrap().modified().unwrap()).collect()
}

#[test]
fn the_first_start_keeps_the_code_and_the_next_use_it() {
    let dir = tempfile::tempdir().unwrap();
    let first = run(dir.path());
    let files = cache_files(dir.path());
    if cfg!(feature = "v8") {
        assert!(files.iter().any(|f| f.ends_with("packages-org.ts.bin")), "{files:?}");
        assert!(files.iter().all(|f| f.extension().is_some_and(|e| e == "bin")), "{files:?}");
    } else {
        // QuickJS keeps its bytecode only while the process runs.
        assert!(files.is_empty(), "{files:?}");
    }
    let before = written(&files);
    assert_eq!(run(dir.path()), first);
    // V8 took the code, so none was written again.
    assert_eq!(written(&files), before);
}

#[test]
fn damaged_code_is_compiled_again() {
    if !cfg!(feature = "v8") {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let expected = run(dir.path());
    let files = cache_files(dir.path());
    assert!(!files.is_empty());
    // A third cut short, a third not code at all, and a third changed inside,
    // their headers whole, which V8 does not see in a release build.
    let mut damaged = Vec::new();
    for (i, file) in files.iter().enumerate() {
        let mut bytes = std::fs::read(file).unwrap();
        let bad = match i % 3 {
            0 => bytes[..bytes.len() / 2].to_vec(),
            1 => vec![7; bytes.len()],
            _ => {
                let middle = bytes.len() / 2;
                for b in &mut bytes[middle..middle + 16] {
                    *b ^= 0x5a;
                }
                bytes
            }
        };
        std::fs::write(file, &bad).unwrap();
        damaged.push(bad);
    }
    assert_eq!(run(dir.path()), expected);
    // Each written again, whole.
    for (file, bad) in files.iter().zip(&damaged) {
        assert_ne!(&std::fs::read(file).unwrap(), bad, "{}", file.display());
    }
    assert_eq!(run(dir.path()), expected);
}

#[test]
fn other_builds_code_is_removed_once_unused() {
    if !cfg!(feature = "v8") {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let cache = dir.path().join("code-cache");
    let old = cache.join("v8-0.0-0000000000000000");
    let recent = cache.join("v8-0.0-0000000000000001");
    for d in [&old, &recent] {
        std::fs::create_dir_all(d).unwrap();
        std::fs::write(d.join("packages-org.ts.bin"), b"other").unwrap();
    }
    let month_ago = std::time::SystemTime::now() - std::time::Duration::from_secs(30 * 24 * 3600);
    std::fs::File::open(&old).unwrap().set_modified(month_ago).unwrap();
    run(dir.path());
    assert!(!old.exists());
    // Another build run lately, as an app beside a checkout's, keeps its own.
    assert!(recent.exists());
}

#[test]
fn no_configuration_directory_is_made() {
    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("missing");
    run(&missing);
    assert!(!missing.exists());
}
