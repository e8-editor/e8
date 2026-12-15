# Performance

`crates/e8-script/tests/bench.rs` times large files as a user meets them:

```bash
cargo test --release -p e8-script --test bench -- --ignored --nocapture --test-threads 1
```

It opens a generated Org file of 50,000 lines (headings with states, tags, planning lines and property drawers, lists with checkboxes, tables, source blocks, links) and a 100 MB text file with `find-file`. Each key is timed with the redisplay and the rows a 120 × 50 window draws after it. `E8_BENCH_ORG_LINES` and `E8_BENCH_TEXT_MB` change the sizes.

## Results

On an Apple M1, release build, 2026-10-28. Times are per key.

| | Before | After |
| --- | ---: | ---: |
| **Org, 50,000 lines** | | |
| `find-file` and `org-mode` | | 95 ms |
| `C-v`, `C-n`, typing, `DEL`, `TAB` on a heading, `M-RET` | | 0.2–2.4 ms |
| RET in a paragraph | 1.8 s at 2,000 lines | 62 ms |
| `C-c C-t` on a heading | | 51 ms |
| `M-<down>` on a heading | 1.8 s at 2,000 lines | 27 ms |
| `S-TAB` (cycle the whole buffer) | | 102 ms |
| **Text, 100 MB, 1.2 million lines** | | |
| `find-file` | | 82 ms |
| `C-v`, `M->`, typing, RET, `C-k`, undo | | 0.1–0.2 ms |
| `C-s` for a word at the end | 7.1 s | 48 ms |

Each key is now followed by a pause of 0.2 s, as typing has, so idle timers such as Show Paren mode's run and count. On 2026-10-29, typing `(` then `)` with Electric Pair and Show Paren mode on:

| | Before | After |
| --- | ---: | ---: |
| Org, 50,000 lines | 2.8 s | 19 ms |
| Text, 10 MB | 19 s | 171 ms |
| `C-k` and undo next to a paren, 10 MB text | 1.3 s | 0.3 ms |

**syntax-ppss keeps parse states**, as Emacs's does, every 20,000 characters at the start of a line, dropping those after each change, where it parsed from the start of the buffer on each call. Scanners read the text in chunks and look ASCII up in an array instead of the rope and a hash map one character at a time. What is left in the 10 MB case is Electric Pair mode checking balance by scanning to the end of the buffer, as elec-pair.el does too.

On 2026-10-30, after the core began laying rows out with a front end's metrics ([ADR 0029](adr/0029-redisplay-beyond-rows.md)), the numbers above did not move (`C-v` 2.22 ms in the Org file, 0.12 ms in the text file, against 2.24 and 0.12 before). `gui_layout` in the bench times keys in the Org file as the GUI's core work is, with metrics like the GUI's fonts' and every glyph of the rows it draws measured:

| Org, 50,000 lines | `C-v` | `C-n` | typing | RET |
| --- | ---: | ---: | ---: | ---: |
| Cells, as the terminal | 2.33 ms | 0.42 ms | 2.10 ms | 61 ms |
| GUI metrics, fixed-pitch text | 2.94 ms | 0.79 ms | 2.59 ms | 62 ms |
| GUI metrics, `text-scale-adjust` twice | 2.23 ms | 0.79 ms | 2.54 ms | 63 ms |
| GUI metrics, `variable-pitch-mode` | 3.17 ms | 0.99 ms | 2.74 ms | 62 ms |

These are after ADR 0029's second step, where `C-v` measures the rows it scrolls past; after the first, `C-v` took 2.67, 2.71 and 2.92 ms.

On 2026-10-31, after faces gained Emacs's attributes and the GUI its fringes ([ADR 0044](adr/0044-faces-as-emacs-s.md), [ADR 0045](adr/0045-margins-fringes-and-redisplay-primitives.md)), a style resolved from a list of faces is kept until a face changes, as merging faces now copies twice as many fields. With it the numbers are where they were (Org: `C-v` 2.27 ms against 2.24, typing 1.98 against 1.94, RET 61.9 against 62.3; text: `C-v` 0.14 ms). Incremental search had slowed when isearch.ts began searching a string as a quoted regexp; searching it literally again, `C-s` for a word at the end of the 100 MB file takes 39 ms, where it took 984.

Later on 2026-10-31, after images, bidirectional text, the overlay arrow, the fringe indicators and fonts ([ADR 0046](adr/0046-images.md), [ADR 0047](adr/0047-bidirectional-text.md), [ADR 0048](adr/0048-overlay-arrows-fringe-indicators-and-fonts.md)), the Org and text numbers stayed within a few per cent (Org: `C-v` 2.32 ms, typing 2.06, RET 62.8, S-TAB 106, `C-s` 6.1; text: `C-v` 0.14 ms, `C-s` 43). Buffers without right-to-left text skip reordering and frames without images skip images. `gui_layout`'s rows off the grid cost 0.1 to 0.2 ms a key more than in the first table, a rise that measuring each commit placed before these features, at the faces work; [optimisation.md](optimisation.md) records it under moving through rows in the GUI:

| Org, 50,000 lines | `C-v` | `C-n` | typing | RET |
| --- | ---: | ---: | ---: | ---: |
| Cells, as the terminal | 2.48 ms | 0.46 ms | 2.40 ms | 63 ms |
| GUI metrics, fixed-pitch text | 2.96 ms | 0.82 ms | 2.64 ms | 63 ms |
| GUI metrics, `text-scale-adjust` twice | 2.44 ms | 0.93 ms | 2.52 ms | 64 ms |
| GUI metrics, `variable-pitch-mode` | 3.39 ms | 1.13 ms | 3.00 ms | 65 ms |

On 2026-11-01, after the work of [multithreading.md](multithreading.md)'s steps 0 to 3 and step 6 ([ADR 0049](adr/0049-quitting.md) to [ADR 0051](adr/0051-the-editor-thread.md)) and the changes below:

| | 2026-10-31 | 2026-11-01 |
| --- | ---: | ---: |
| **Org, 50,000 lines** | | |
| `find-file` and `org-mode` | 93 ms | 23 ms |
| `C-v`, typing, `DEL` | 2.3, 2.1, 2.0 ms | 2.3, 2.1, 2.0 ms |
| RET in a paragraph | 63 ms | 21 ms |
| `C-c C-t` on a heading | 54 ms | 8.7 ms |
| `M-<down>` on a heading | 53 ms | 7.1 ms |
| TAB on a heading | 19 ms | 10 ms |
| `S-TAB` | 110 ms | 24 ms |
| `(` and `)` with Electric Pair and Show Paren | 19 ms | 22 ms |
| **Text, 100 MB** | | |
| `find-file` | 138 ms | 65 ms |
| `(` and `)` with Electric Pair and Show Paren | 1,963 ms | 262 ms |
| `C-s` for a word at the end | 43 ms | 35 ms |
| **Startup**, loading the packages | 60 ms | 41 ms |

`key_to_frame` in the bench times a key and the drawing the window does after it, once through the calls front ends made to the editor while drawing and once through the frame description they draw from now ([ADR 0050](adr/0050-the-frame-description.md)); the two are within 0.1 ms of each other (Org, GUI metrics: `C-v` 3.13 against 3.15 ms, typing 2.49 against 2.59). Running the editor on a thread of its own ([ADR 0051](adr/0051-the-editor-thread.md)) does not make a key faster: the work is the same work, on another thread. What it changes is that the window goes on drawing, and `C-g` stops the command, while a long one runs.

### Where the slow keys' time goes

Step 0 of [multithreading.md](multithreading.md): the bench's `profile_key` repeats one key in the 50,000-line Org file, and macOS's `sample` took a thousand samples a second of it for 10 seconds. Each sample counts for the nearest of three on its stack: QuickJS (interpreting scripts, its regexps and its memory), `e8-script`'s host functions and conversions, or `e8-core`'s primitives.

| Key | Each | Interpreting | Host calls | Primitives | Where most of it is |
| --- | ---: | ---: | ---: | ---: | --- |
| `S-TAB`, folding the whole file | 110 ms | 21% | 8% | 70% | overlays: deleting (17%), setting properties (12%), finding those at a position (9%), each a pass over thousands of them |
| RET at a heading, then undo | 104 ms | 95% | 0% | 5% | QuickJS's regexp matcher (30%) and interpreter (18%), in Org's reading of every heading after the change |
| `C-c C-t` at a heading, then undo | 104 ms | 95% | 0% | 5% | the same |

So the rule in step 4 splits: `S-TAB` is primitives, and a faster engine would not move it; RET and `C-c C-t` are interpretation, and mostly the work [optimisation.md](optimisation.md) already names, Org reading every heading again after each change, which an index kept up to date from the change hooks removes whatever the engine. Overlays are now found by id with a binary search, deleting one marks it rather than moving the rest, and redisplay and `overlays-in` find them by position through an index of their edges and of which cover each stretch between them. The index is built when first asked after a change and takes overlays made since by a pass over them, so folding, which asks between making each, does not build it each time. `S-TAB` went from 110 ms to 76 with the first two and to 29 with the index; what is left of it is interpreting Org's folding, half of it QuickJS's regexp matcher.

Again on 2026-11-02, after the heading index and the overlay index, with the same Org file timed in GNU Emacs 30.2 (`emacs -nw -Q` in a 120 by 52 tmux, `execute-kbd-macro` and `(redisplay t)` after each key, the undo included as in `profile_key`):

| Key | E8 | Interpreting | Host calls | Primitives | Emacs 30.2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `S-TAB`, from the start, repeated | 27.7 ms | 57% | 0% | 42% | 124 ms |
| RET at a heading, then undo | 19.7 ms | 92% | 0% | 8% | 1.9 ms |
| `C-c C-t` at a heading, then undo | 21.6 ms | 93% | 0% | 7% | 5.5 ms |
| `find-file` of the file again | 23.0 ms | 36% | 0% | 64% | 89 ms |

TAB on a heading takes 2.1 ms in Emacs and 10 in E8. Of RET's and `C-c C-t`'s interpreting, a third is calls inside QuickJS and a fifth making objects and their properties (`JS_DefineProperty`, `add_shape_property`, `find_own_property`), most likely the new object Org's heading index makes for each heading after an edit, as [optimisation.md](optimisation.md) says. Host calls no longer show at all.

Later on 2026-11-02, after Org's heading index stopped moving every heading after each edit (below), the same keys:

| Key | E8 before | E8 after | Emacs 30.2 |
| --- | ---: | ---: | ---: |
| RET at a heading, then undo | 18.2 ms | 2.3 ms | 1.9 ms |
| `C-c C-t` at a heading, then undo | 20.7 ms | 3.1 ms | 5.5 ms |
| TAB on a heading, repeated | 3.2 ms | 0.9 ms | 2.1 ms |
| `S-TAB`, from the start, repeated | 26 ms | 25 ms | 124 ms |

And in the bench's Org table: RET in a paragraph from 22.0 to 11.4 ms, `C-c C-t` on a heading from 10.0 to 3.0, `M-<down>` on a heading (where it fails, as in Emacs, the heading being its parent's only child) from 8.1 to 2.0, TAB on a heading from 10.5 to 8.1, TAB in a table from 3.2 to 1.0, `C-v` from 2.6 to 1.8.

### QuickJS and V8

On 2026-11-03, with the V8 engine of [multithreading.md](multithreading.md)'s step 4, the same keys by `profile_key` (6 s each) and the bench's `startup`, QuickJS and then V8, one after the other in release builds of the same source. The machine was busy (load 21 to 34 for QuickJS, 14 to 21 for V8); QuickJS's numbers match the day before's.

| Key | QuickJS | V8 | Emacs 30.2 |
| --- | ---: | ---: | ---: |
| RET at a heading, then undo | 2.28 ms | 1.05 ms | 1.9 ms |
| `C-c C-t` at a heading, then undo | 3.03 ms | 1.13 ms | 5.5 ms |
| TAB on a heading, repeated | 0.90 ms | 0.63 ms | 2.1 ms |
| `S-TAB`, from the start, repeated | 24.5 ms | 13.9 ms | 124 ms |
| `find-file` of the file again | 21.1 ms | 15.2 ms | 89 ms |
| startup, loading the packages | 40.9 ms | 25.6 ms | |

In the bench's Org table, V8 against QuickJS: RET in a paragraph 4.97 against 11.92 ms, TAB on a heading 5.01 against 8.19, `C-c C-t` on a heading 2.07 against 3.10, `S-TAB` 14.0 against 22.6, `C-v` 1.46 against 1.73, typing 1.56 against 1.78; `(` and `)` with electric-pair (22.5 ms), `C-s` (6 ms) and `C-n` (0.5 ms) are the same on both, their time being in the editor's primitives. On V8 E8 is faster than Emacs 30.2 at every key measured against it, RET at a heading included.

### Org since November, measured again

On 2026-11-30, on V8 in release builds, the bench's Org table had slowed since 2026-11-03 as Org grew (one parser, inline tasks, Babel, export): `C-s` for a word near the end took 50 ms where it took 6, `find-file` 70 ms, `C-c C-t` on a heading 7.8 ms, startup 76 ms. Profiles with macOS's `sample` of `profile_key` and of `e8 --batch` scripts found three causes, each a pass that was repeated:

- **Each search worked out its syntax table's ASCII entries again**, through the table and its parents in a hash map a character, before matching: a `looking-at` or `string-match` on a short text was nearly all that. Each table now keeps them until any table changes ([optimisation.md](optimisation.md) had listed it).
- **Org read every `#+` line of the buffer seven times as the mode started**, once for each of the TODO keywords, startup options, tags, priorities and the rest; it now keeps them until the buffer's text changes. And it found `#+PROPERTY:` lines with a pass over the buffer at each look-up of an inherited property, which `C-c C-t` makes; it now reads them into `org-keyword-properties` when the mode starts and on `C-c C-c` on a keyword line, as Org does.
- **Markers were found by a pass over each buffer's markers**, and the agenda keeps two an entry; they are found by halving, as each buffer keeps them in order of id. The agenda also read each line of an entry with three calls into the editor; it reads the entry's text in one.

| Org, 50,000 lines | Before | After | Emacs 30.2 |
| --- | ---: | ---: | ---: |
| `find-file` and its first redisplay | 70 ms | 30 ms | |
| `C-c C-t` on a heading | 7.8 ms | 3.0 ms | |
| `C-s` for a word near the end | 50 ms | 17 ms | |
| `org-agenda-list`, the week, every project on its first day | 234 ms | 171 ms | 2,777 ms |
| the same over four copies of the file | 881 ms | 753 ms | 8,018 ms |
| `r` in that agenda | 815 ms | 653 ms | 5,672 ms |

Emacs was timed in `emacs -Q --batch` with `org-today` fixed, on the same files (2,786 and 11,120 agenda lines; E8's are the same, with one more at the end). The bench now times the agenda of its file. Startup, 76 to 81 ms, is the packages Org has gained since, not a pass repeated: a third of it is importing Org's own.

Later the same day, with RET and TAB as fast as Emacs's (RET and its undo 1.73 ms, TAB on a heading 0.90, by `profile_key` over thousands of keys), a quarter of each key was looking commands and variables up by name, in an ordered map whose search compares a dozen strings: the editor looks them up many times a key, for the command, its remaps, hooks and the variables they read. Symbols are now in a hash map, sorted only when something lists them (M-x's completion, `mapatoms`): RET and its undo 1.52 ms, TAB 0.78, `C-c C-t` and its undo 1.62, `S-TAB` 12.2.

What is left of the agenda is Org's code interpreted and many small calls into the editor, three of every eight samples reading lines through the rope. Neither is work a second thread can take while scripts run on one engine; the passes a thread could split, as `matchingLines` over the whole file, now take 6 to 8 ms of the agenda's 650 ([multithreading.md](multithreading.md), step 6).

Starting up, 78 to 85 ms, was timed per module: V8 compiling the packages took 47 of the 72 ms its engine and the packages took. V8 now keeps that code in the configuration directory's `code-cache` once the packages have run, and reads it at later starts ([ADR 0118](adr/0118-a-code-cache-for-the-shipped-packages.md)): the bench's `startup` 35 ms where it was 85, `e8 --batch` 60 ms where it was 100, and the oracle's tests, an editor a case, 147 s where they were 208. The first start after each build writes the code, about 40 ms more.

## What changed

- **Completing a file name in a large directory, 2026-12-01.** With icomplete on, as it is by default, each key typed after `C-x C-f` listed the directory twice, once for the sorted completions and once for what the input completes to; matched every name by taking it apart into characters, several times; copied the matches four times; and icomplete left out `completion-ignored-extensions` by checking each name against its 70 endings in JavaScript, which on QuickJS was three quarters of the key. `crates/e8-script/tests/all/minibuffer.rs` types `file12345.txt` into `C-x C-f` in a directory of 26,000 files; macOS's `sample` on it, with `E8_ROUNDS=15` typing and deleting the name first, showed where the time went. Now:
  - The listing is kept while the directory is the same file (its device and inode) with the same modification and change times, to the nanosecond, both over two seconds old when it was listed, the coarsest time a file system keeps, so no change can share a tick with the listing. The change time, which nothing can set back, catches a modification time restored by `touch -r` or `rsync -t`, and a listing that failed, of the directory or any entry, is never kept. Links are looked at again, as their targets can change without the directory doing so ([differences.md](differences.md)). Emacs lists the directory at every key.
  - Names are matched by prefix without being taken apart when the pattern is text alone, as the basic style's is with point at the end, and `try-completion`'s prefix is found in one pass keeping nothing of each name.
  - Duplicates go in the sort rather than a hash set, history positions are looked up in a map, and ignored endings are checked by their last byte first.
  - `e8.completionAllSortedCompletions({ withoutIgnored: true })` leaves out `../` and the ignored extensions in the editor, before sorting, as Emacs's icomplete binds `minibuffer-completion-predicate` to leave them out while matching; icomplete gives the list back only when it has moved the default to the front.

  Per key, release builds, the keys every name matches (`f`, `i`, `l`, `e`) and those only one matches (`.txt`). Emacs 30.2 (`emacs -Q -nw` with `icomplete-mode`, keys sent by tmux a second apart, `icomplete-exhibit` and the command timed by advice) and E8 on V8 before the change were timed at a load of 10; E8 after on V8 at a load of 90, and QuickJS before and after one after the other at a load of 52 to 56:

  | Per key | all match | one matches |
  | --- | ---: | ---: |
  | Emacs 30.2 | 870–890 ms | 40–41 ms |
  | V8, before | 70–87 ms | 37–47 ms |
  | V8, after | 8–10 ms | 0.9–1.0 ms |
  | QuickJS, before | 161–177 ms | 39–42 ms |
  | QuickJS, after | 10 ms | 0.85 ms |

  The first key after `C-x C-f` lists the directory, 8 to 10 ms more. What is left of a key that matches every name is sorting the 26,000, giving them to JavaScript and copying the list the prompt keeps, each a few milliseconds. In the test build, where `e8-core` is not optimised, the 13 keys took 2.1 s before and 0.7 s after at a load of 50, and 0.5 s at a load of 10, the middle key 14 ms, or 50 to 70 ms with the directory listed at each key. Time cannot tell those apart on a busy machine, so whether the listing is kept is tested in `e8-core` without timing it, and the timed test fails only when the middle key takes over 500 ms, or 1.5 s with `CI` set.

- **Literal searches keep their compiled patterns, 2026-11-15.** A literal search (`e8.search` without `regexp`, `search-forward`) compiled its pattern with the `regex` crate on every call, which was nearly all of a short search's time; patterns are now kept by pattern and folding, up to 512, as `Regexp::cached` keeps Emacs regexps. 5,000 searches in the 41 KB `docs/features.md`, release builds, V8, at a load of 34 to 51, per search:

  | Literal search | Before | After |
  | --- | ---: | ---: |
  | within 10 characters | 107–124 µs | 0.7–1.2 µs |
  | to the end | 116–140 µs | 4.7–7.7 µs |
  | backward over 2,000 characters | 91–140 µs | 1.9–2.8 µs |
  | within 10 characters, case folded | 118–160 µs | 0.5–1.1 µs |

- **Flyspell's own work over a region, 2026-11-15.** With every answer from Hunspell already known ([ADR 0108](adr/0108-spell-checking-off-the-editor-thread.md)), `flyspell-buffer` over the 41 KB `docs/features.md` still took 12 s, all in flyspell's per-word work. Three costs, each fixed without changing what is marked (all 390 marks the same, 151 of them misspellings seen elsewhere, in position and face):
  - Every Emacs-regexp search read 8,192 characters into its haystack before trying a match, 35 µs for a `looking-at` that looks at one character. The haystack now reads 64 first and doubles each read up to 8,192: `looking-at` takes 3.5 µs, and a long search reads whole windows as before. Every regexp a script runs pays this, not only flyspell's.
  - Finding a word looked the dictionary's entry up four times, each reading the dictionary lists from the editor; it looks it up once, and flyspell keeps it over a region or a command (`withWordChars` in ispell.ts).
  - A misspelling is looked for elsewhere up to `flyspell-duplicate-distance`, 400,000 characters by default, by a regexp searched backward over all of it, so the time grew as the file's length times its misspellings. The word is found first by a literal search and the regexp tried only around each place; a test compares the two on 1,800 random cases.

  Release builds, V8, Hunspell with `en_US,sv_SE`, one after the other at a load of 64 to 70 from other sessions, so the times vary by about two between runs:

  | `flyspell-buffer` | Before | After |
  | --- | ---: | ---: |
  | 12 KB, first | 3.5–3.6 s | 0.6–0.9 s |
  | 12 KB, answers known | 3.0–3.7 s | 0.25–0.44 s |
  | 41 KB, first | 13–18 s | 1.9–4.1 s |
  | 41 KB, answers known | 12.3–12.4 s | 0.7–1.8 s |

  Literal searches compiled their pattern on every call, which flyspell then paid once for each place a misspelling is found elsewhere; they keep their compiled patterns since (above).

- **Only what a window shows is fontified, and properties are saved for undo by halving, 2026-11-04.** After an edit, redisplay fontified a window's rows from their first position to their last, which in a folded Org file runs through every hidden subtree to the end of the buffer; it now fontifies each row from its start to the last text it shows, as Emacs's display fontifies only what it shows. In the user's 7,900-line archive.org, folded, redisplay after typing a character went from 400 to 3 ms in the test build. And saving a range's text properties for undo looked at every run in the buffer, so changing properties a line at a time was quadratic: `org-indent-mode` over 35,000 lines went from 10 s to 1.7 s, and it now indents 50 ms at a time by a timer, as Org's agent does in idle time.

- **The code review's large-buffer costs, 2026-11-03** ([review.md](review.md), group 3). Each has a test that times the case it names; on the same M1, in the test build, before and after:

  | | Before | After |
  | --- | ---: | ---: |
  | Undoing a kill of 100,000 property runs | over 180 s | 0.7 s |
  | 8,000 literal searches forward through 32 MB | 36 s | 0.3 s |
  | 300,000 insertions joining one undo entry | 16 s | 0.9 s |
  | 2,000 `C-n` with truncated lines and 50,000 overlays | over 180 s | 0.9 s |
  | 1,000 insertions and 20,000 searches back among 100,000 overlays | 73 s | 0.9 s |
  | The week's agenda of a 10,000-entry file | 4.9 s | 1.0 s |
  | `org-indent-region` over 2,000 paragraphs | over 60 s | 1.1 s |
  | 2,000 bindings of `buffer-undo-list` over 20,000 steps | 21 s | 0.1 s |

  Text properties are spliced where they change rather than rebuilt; a literal search copies a window at a time; a joined insertion's length is counted once; a truncated row looks only at its own overlays; edits look for overlay hooks only once one has been put, and backward overlay searches use the index; the agenda reads each file once for the week; `org-indent-region` keeps its parse through the indentation it changes, as Org's element cache does, except next to lists and footnotes; binding `buffer-undo-list` keeps the history aside. Smaller ones have no timing of their own: `subst-char-in-region` is one change for the hooks, remapped faces are cached by their remapping, redisplay fontifies a window a second time only if keeping point in view scrolled it, encoding finds a coding's table once a text and keeps one encoder, and reverting compares the texts without copying them.

- **Org's heading index moves headings only when they are read**, as Org's element cache shifts its elements lazily. An edit used to give every heading after it a new, frozen object; now it records a shift for the headings from an index on, and a heading is moved in place when it is read: the element parser reads the few around point through `headingsAsRead`, and `headings()` moves them all in one pass. Finding the heading a line is under, a heading's ancestors and the next heading at a level halve or stop early instead of passing over every heading, and copying the headings after one to search them (`all.slice(i + 1).find(...)`) became loops. `matchAll`, which compiles its regexp again on each call in QuickJS, became an `exec` loop in Org (`allMatches` in org-macs.ts). RET at a heading went from 18.2 to 2.3 ms, `C-c C-t` from 20.7 to 3.1, TAB on a heading from 3.2 to 0.9: Emacs 30.2 takes 1.9, 5.5 and 2.1.
- **Opening a file reads only what it needs.** `normal-mode` took the whole buffer into a script to read its first line for a `-*-` cookie, and checking for a final newline when saving took it all to read the last character; each now reads only those, as Emacs does. Line ends are found by counting every line's end only when the file has a carriage return, which memchr looks for first. `find-file` of the 100 MB text file went from 138 to 65 ms; the 82 ms of 2026-10-28 was already 135 ms by 2026-10-31, before the work of that night.
- **Balanced-expression scans pass plain text a run at a time.** A run of ASCII words, symbols, spaces and punctuation without syntax flags changes nothing in a list scan, nor anything but the count at the top of a sexp scan, which cannot run out when there are more expressions to pass than characters left, as electric-pair asks to check a balance to the buffer's end. `scan-lists` and `scan-sexps` read such runs from the rope's chunks a byte at a time; a test checks them against the character-at-a-time scan on 1,000 random texts. Typing `(` and `)` with electric-pair in the 100 MB file went from 1,963 to 270 ms.
- **Org reads only the lines it needs when a file opens.** `#+TODO:` and `#+STARTUP:` lines, drawers and outline's headings came from a loop over every line, a call per line; `e8.matchingLines` finds the lines that can match in one pass. `find-file` of the 50,000-line Org file went from 93 to 22 ms.
- **Org's heading index follows changes.** Its after-change hook records each edit; the next time Org asks for its headings, those after an edit move by the edit's length, their line numbers found with one lookup per stretch between edits, and only the lines the edits touched are looked at again, as Org's element cache follows changes. Past 16 edits, or when the sizes show an edit ran no hooks, it finds every heading again. `org--headings-verify` checks the index against finding every heading again, which a test does after each of 400 random edits. RET went from 36 to 20 ms, `C-c C-t` from 23 to 9, `M-<down>` from 24 to 8.
- **Org finds its headings in one pass in the editor and parses only new ones.** `e8.matchingLines` returns the lines an Emacs regexp matches at the start of, finding line starts a chunk of the text at a time and trying the regexp only where the first character can start it, and Org keeps each heading line's parse by its text, so after an edit only new or changed headings are parsed. In the 50,000-line Org file RET went from 63 to 36 ms, `C-c C-t` from 54 to 23, `M-<down>` from 53 to 24, and TAB on a heading from 19 to 10.
- **The shipped packages are stripped when E8 is built**, as Emacs byte-compiles its preloaded Lisp: a new editor loads its packages in 42 ms (`startup` in the bench), where stripping them as it started took 60 ms, and 75 with the loop checks of [ADR 0049](adr/0049-quitting.md).
- **Overlays are found by id and by position without a pass over them all** (above): `S-TAB` in the 50,000-line Org file from 110 to 29 ms.
- **Org's headings and element tree are kept between keys.** The element parser asked for the buffer's headings hundreds of times per key, and each time every line was read again. `headings()` and the parse are now kept until the text (the buffer's modified tick) or the TODO keywords change.
- **The element parser parses only the branch it is asked about.** `elementAt` needs only the heading whose entry holds the position, its ancestors and their sections, as Org's `org-element-at-point` does, so the rest of the buffer is left unparsed.
- **Headings are found in one pass over the text** instead of a native call per line, and each heading line is parsed from the text the scan already has.
- **A search copies only the text it can match in**, from the start of the line it begins on to its bound, instead of the whole buffer. Incremental search runs up to 200 searches per key for lazy highlighting, each of which copied all 100 MB.

### Variable aliases and watchers cost nothing measurable

[ADR 0101](adr/0101-variables-and-symbols-as-emacs-has-them.md) made every variable read and set follow `defvaralias` aliases and call watchers. Both are skipped while no alias or watcher exists. On 2026-11-15 the bench's 50,000-line Org file was timed on V8 in release builds, at 833e41a, before the change, and at 8bd6231, after it, one after the other at a load of 11 to 12. The keys are within noise of each other:

| key | before | after |
|---|---|---|
| typing | 1.15 ms | 1.19 ms |
| DEL | 1.08 ms | 1.09 ms |
| RET | 4.85 ms | 4.88 ms |
| `C-c C-t` | 2.00 ms | 2.02 ms |
| TAB on a heading | 4.98 ms | 5.08 ms |
| `C-v` | 1.88 ms | 1.88 ms |
| `S-TAB` | 14.13 ms | 14.36 ms |

The bench's `memory` test panicked on V8 at both commits, dropping its editors' isolates oldest first, which V8 refuses; that was the test's own, and it drops them newest first since pull request 172.

### eglot sending whole texts costs little

E8's eglot tells the server of edits with the buffer's whole text, where Emacs's sends what changed. Both send them once E8 has been idle half a second, or just before a request. On 2026-11-18 a test against gopls timed, on V8 in a debug build with dependencies optimised, serialising the text for a didChange and a completion request after `fmt.` with and without an edit just before it, the median of ten:

| Go file | serialising the text | completion | completion after an edit |
|---|---:|---:|---:|
| 1,003 lines, 15 KB | 0.05 ms | 3.1 ms | 8.9 ms |
| 30,007 lines, 467 KB | 0.7 ms | 264 ms | 417 ms |

The time an edit adds is gopls checking the file again, which it does for an incremental change too; sending the text is under a millisecond. Incremental changes would save a few milliseconds on a file of 30,000 lines and nothing noticeable on the files of a thousand lines or fewer that most Go code is in, so they are left undone.

### eglot no longer waits for pyright at each pause

In daily use E8 froze for seconds at a time in Python files, while pyright served them. Two things in eglot.ts made it. After half a second's pause eglot asked the server what point was on (`textDocument/hover`) and waited for the answer, up to `eglot-sync-request-timeout`, three seconds; and it never sent `workspace/didChangeConfiguration` once connected, as Emacs's eglot does, and pyright waits for that before it checks a file or answers anything. So every pause ended in a three-second wait for an answer that never came. Now the settings are sent, and the hover is asked for without waiting, as Emacs's eldoc asks, its answer shown when it comes if point has not moved.

`eglot::live_python_timings` in `crates/e8-script/tests/all/eglot.rs` (ignored; run as its comment says) opens a Python file with a user's configuration loaded, moves and types with pauses as a person does, and prints how long each key took and the longest the editor could not take a key in each pause. On 2026-12-15, with pyright 1.1.407, a configuration that turns on `eglot-ensure`, flyspell and hideshow for Python, a debug build with dependencies optimised on V8, at a load of about 8:

| 708-line file in a project with a virtualenv | Before | After |
| --- | ---: | ---: |
| Longest stall in a pause of 0.7 s or more | 3.0–3.6 s, each pause | 12 ms |
| Typing and `C-n` with pauses of 0.1–0.15 s | 1–9 ms a key | 1–8 ms a key |
| `find-file`, starting pyright and connecting | 0.5–1.5 s | 0.25–0.37 s |

The connection is not what changed: it takes longest the first time pyright starts after a while, 1.5 s, and 0.25–0.5 s after.

Emacs 30.2's eglot connected to the same pyright on the same file in 215–261 ms, also waiting for `initialize` as E8 does; pyright then took 0.9–1.1 s to answer its first hover, while it read the project, time E8 had spent waiting on the editor thread. On a generated file of 5,003 lines with 2,000 errors, the longest stall after the fix is 83 ms, when pyright's 629 KB of diagnostics arrive and every overlay is made again, and the 2,000 overlays slow typing from 2–5 ms a key to 3–30 ms; [optimisation.md](optimisation.md) has it under eglot's diagnostics.

## What is left

[optimisation.md](optimisation.md) lists where E8 is still slower than it could be: Electric Pair mode's balance check in a large buffer, the objects Org's heading index makes after each edit, building the rope when a large file opens, and rows off the grid in the GUI.

## Running the tests

Measured on 2026-11-02, on the same M1. Under `cargo test` the whole suite had run past 50 minutes without finishing, a binary at a time. With cargo-nextest, a hung test stopped after three minutes, dependencies optimised in debug builds, and e8-core's and e8-script's tests one binary each:

| | Time |
| --- | ---: |
| Building every test after a change to the test crates | 11½ min, nearly all compiling e8-core and e8-script |
| Listing and running the 642 tests (`cargo nextest run --workspace`) | 28 s |
| The GUI's snapshot tests (`cargo test -p e8-gui --test window --test images`) | 2½ min |

**macOS checks every new program before it first runs.** Before Developer Tools was turned on for the app running the commands (System Settings, Privacy & Security, Developer Tools), each newly linked test binary waited at `_dyld_start` for `syspolicyd`, and listing the tests after a change took 20 to 30 minutes. With it on, 28 seconds. On 2026-11-03 the session's builds waited 10 to 20 minutes again, with Developer Tools on for Claude.app and Terminal.app, and the cause was the folder: macOS's check of a new program looks through the folder it is in, and `target/debug/deps` held 1.1 million files, 137 GB, nearly all object files (`.o`) that cargo keeps beside each debug test program for its debug information and never deletes once a build has moved on (one build of the `all` test program leaves 512). A new two-line program took 45 s to start there, 0.3 s in an empty folder beside it, and so did a test program re-signed in another folder; release builds, with 4,000 files in their folder, started at once. Deleting the object files over a day old left 113,000 files, and a new program there starts in 0.7 s. `make tidy` does that, and `make check` runs it first. By 2026-11-06 the folder was also 227 GB: 1,752 test programs, 94 GB, since each change to a crate links them again under a new hash beside the old ones, 57 GB of incremental caches and 23 GB of libraries, nearly all from builds and branches long gone, and the two renames doubled it; four worktrees that built before the hook linked them to the shared target held 62 GB more. `make tidy` now deletes the test programs, the workspace's own libraries and the incremental caches not touched for two days too, never the dependencies, so the next build makes again only what it needs: the first sweep left 59 GB. Merging the test files into one binary a crate cut the new programs per change from about seventy to about fifteen, which matters less once the check is off.

**The snapshot tests stay with `cargo test`.** Each process spends about a minute getting the GPU's adapters from Metal (`wgpu`'s `enumerate_adapters`) before its first render, with Developer Tools on or off; one test alone takes 116 s. In one process the 33 snapshot tests share that minute, so nextest's default set leaves them out (`.config/nextest.toml`).

**Later QuickJS engines read the shipped packages' bytecode rather than compiling them.** The Emacs oracle starts a fresh editor and script engine for each of its 8,000 cases, and on QuickJS compiling every package took most of each engine's start: about 0.2 s of a case's 0.28 s. The QuickJS loader (`crates/e8-script/src/quickjs/mod.rs`) now writes a shipped package's bytecode the second time it compiles it in a process and gives it to every engine after. One of the oracle's eight shards went from 28.1 s to 15.7 s on QuickJS on a ten-core Mac (2026-11-25), engine starts from 210 s of thread time to 86 s, and `make check`'s QuickJS tests from about 250 s to 177 s; on CI's QuickJS runner the shards had reached 112 to 127 s of nextest's 180. A process with one engine, as the editor, compiles as before and keeps nothing; V8, whose shards take about half as long, is left as it is.
