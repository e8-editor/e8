# 0118. A code cache for the shipped packages, in the configuration directory

Status: accepted · 2026-11-30

## Context

On V8, starting E8 took 78 to 85 ms on 2026-11-30, up from 26 ms on 2026-11-03 as Org gained its parser, Babel and the rest. Timing the compilation of each module showed that V8 compiling the shipped packages' JavaScript took 47 of the 72 ms spent starting the engine and loading the packages. Running their top-level code took the rest. The packages are stripped of their types when E8 is built ([ADR 0003](0003-typescript-on-quickjs.md)), but V8 still parses each at every start. QuickJS already keeps the bytecode it compiled within a process, for the engines the oracle's tests start, but not across processes.

V8 can save the code it compiled for a script and use it later in place of compiling, if its own version and flags match. It checks the code against only the source's length, not its content.

## Options considered

1. **Make the cache when E8 is built**, in its build script. Every start would be fast, the first included. But the build script would need V8 itself, a second link of its 90 MB library, and the code would have to come from the same V8 with the same flags.
2. **Keep the code on disk once it has been made**, as Emacs keeps natively compiled Lisp in `eln-cache` under `user-emacs-directory`. The first start after each build compiles and writes the code; every later start reads it.
3. **Load fewer packages at startup**, as Emacs autoloads. Org's export already loads this way ([ADR 0117](0117-org-export.md)). Doing more of it would change when packages run, which configurations and ports may rely on. The two can be combined later.

## Decision

Option 2. Once the packages loaded at startup have run, V8's engine keeps the code it compiled for each, so what running them compiled is kept too. It keeps the code in `code-cache/` in the configuration directory (`~/.config/e8/code-cache`), in a subdirectory named for V8's version and a hash of the packages' JavaScript made when E8 was built.

Each file is written whole or not at all, through a temporary file renamed into place, with a checksum after the code. V8 checks a cache's header and length, but its contents only in debug builds. A file whose checksum is wrong, or whose code V8 refuses, is compiled from source and written again.

Several builds can share one configuration directory, as the app, a checkout's build and Homebrew's. Each start that uses its build's directory marks it used, and another build's directory is removed only once it has gone unused for a fortnight.

Nothing is written where there is no configuration directory (E8 does not make one) or where it cannot be written; in a process that starts several engines, those after the second use the code it kept, without the disk, as QuickJS's later engines use its bytecode. On QuickJS nothing is written. A library package required later, as `org-tempo` or `ert`, is compiled from its source each time.

## Consequences

- Starting the engine and loading the packages takes about 30 ms on V8 rather than 72 (`startup` in the bench, 35 ms against 85). `e8 --batch` runs in 60 ms against 100. The first start after each build pays about 40 ms more, to make and write the code, and the cache takes about 2.3 MB.
- The oracle's tests, which start an editor per case, take 147 s rather than 208, as later engines use the code the second kept.
- The configuration directory holds one more generated thing, beside `e8.d.ts` and `repos/`. A user who keeps it in git ignores `code-cache/`, as Emacs users ignore `eln-cache/`.
- V8 trusts code whose header and length match. The hash in the directory's name is what stops one build's code being used by another build with packages of the same lengths, so the hash must cover everything that goes into each module's source. It covers the stripped packages, made when E8 is built, and the wrapper `module_js` puts around each, hashed at start. The checksum covers damage inside a file, and checking it for every package takes a fraction of a millisecond.
- The prelude, 105 KB, and a user's own packages are still compiled at each start.

## Dependencies introduced

None.
