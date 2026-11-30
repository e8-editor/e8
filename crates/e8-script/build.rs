//! Strips the packages that ship with E8 when it is built, as Emacs
//! byte-compiles its preloaded Lisp, so starting the editor loads
//! JavaScript ready to run. A package that cannot be stripped is left to
//! the editor, which reports it when loading, as it does any script.

use std::fmt::Write;
use std::path::Path;

#[path = "src/strip_js.rs"]
mod strip_js;

fn main() {
    // The checkout being built, read when the script runs: env! would fix
    // it when the script is compiled, and checkouts sharing a target
    // directory share the compiled script, which then stripped whichever
    // checkout's packages compiled it first.
    let manifest = std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets CARGO_MANIFEST_DIR");
    let packages = Path::new(&manifest).join("../../packages");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").expect("cargo sets OUT_DIR"));
    std::fs::create_dir_all(out.join("packages")).expect("OUT_DIR is writable");
    println!("cargo:rerun-if-changed=src/strip_js.rs");
    println!("cargo:rerun-if-changed={}", packages.display());
    let mut names: Vec<String> = std::fs::read_dir(&packages)
        .expect("packages/ is there")
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.ends_with(".ts") && !n.ends_with(".d.ts"))
        .collect();
    names.sort();
    let mut table = String::from("/// Each shipped package's JavaScript, stripped when E8 was built.\nfn stripped(file: &str) -> Option<&'static str> {\n    match file {\n");
    // FNV-1a over each package's name and JavaScript, for a code cache to
    // tell these packages from another build's: V8 checks a cache against
    // only its source's length.
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    let mut add = |bytes: &[u8]| {
        for &b in bytes.iter().chain(&[0]) {
            hash = (hash ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
        }
    };
    for name in names {
        let path = packages.join(&name);
        println!("cargo:rerun-if-changed={}", path.display());
        let source = std::fs::read_to_string(&path).expect("a package is UTF-8");
        let file = format!("packages/{name}");
        let Ok(js) = strip_js::strip_js(&file, source, true) else { continue };
        add(file.as_bytes());
        add(js.as_bytes());
        let target = out.join("packages").join(name.replace(".ts", ".js"));
        std::fs::write(&target, js).expect("OUT_DIR is writable");
        writeln!(table, "        {file:?} => Some(include_str!({:?})),", target.display().to_string()).unwrap();
    }
    table.push_str("        _ => None,\n    }\n}\n");
    writeln!(table, "\n/// A hash of every package [`stripped`] gives, made when E8 was built.\n#[allow(dead_code)]\nconst STRIPPED_HASH: u64 = {hash:#018x};").unwrap();
    std::fs::write(out.join("stripped.rs"), table).expect("OUT_DIR is writable");
}
