---
name: Work item
about: Something to fix or build, written so that a session can take it
title: ''
labels: ''
assignees: ''
---

## What differs

<!-- Or "What is wrong". What happens, with the keys or the code that show it, and what should happen: what Emacs does, or what was measured. If it comes from an entry in docs/differences.md, tests/emacs/known-gaps.txt or docs/optimisation.md, name the entry. -->

## Where

<!-- The files and functions the work starts from, checked against the repository as it is. -->

## Done when

- A test that fails before the change and passes after: an oracle case in `tests/emacs/cases/` where batch Emacs can show the behaviour, a headless test driven by keys otherwise.
- The entry it came from is removed, or narrowed to what is still different.
- The change has taken the steps in `docs/working.md`, "From a change to `main`", and its pull request says `Fixes #N`.

## Notes

<!-- What to ask Emacs first, what must not change, what is out of scope, and anything that needs deciding. -->

<!-- Labels: one kind (bug, compat, performance, port, maintenance), and agent-ready if a session can finish this without asking, or needs-decision if it waits for a choice. -->
