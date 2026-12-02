#!/bin/sh
# The temporary directory of a test run: nextest runs this before the
# tests (.config/nextest.toml), and every test gets TMPDIR set to a folder
# of the run's own, $TMPDIR/e8-tests-UID/PID, PID being nextest's, UID
# the user's, as /tmp may be shared by several users. Tests that
# make temporary directories then never see what other runs, other
# programs or killed tests left in the machine's $TMPDIR: a diff test that
# completes file names there slowed from 1 s to 46 s once 19,700
# directories had piled up in it. Folders of runs whose nextest has ended,
# killed or not, are deleted first, so what a killed test leaves stays
# until the next run; a folder whose nextest is still running, in this
# worktree or another, is left alone. A run has ended when no process of
# that number is cargo-nextest, so a number used again by another program
# does not keep its folder. A leftover that cannot be deleted is only
# reported: one that could stop every later run's tests would be worse.
#
# `sh .config/tmpdir.sh tidy`, as make tidy runs it, only deletes those.
#
# Not a folder under target/: there the tests' files would be under $HOME
# and inside E8's own git repository, where file names are shown as ~/...
# and every directory is in a project, as a temporary directory's are not.
# Nor its physical path (/private/var/... on macOS), to keep it short:
# macOS allows a unix socket's path 104 bytes, and tests put sockets three
# levels below it.
set -eu

root=${TMPDIR:-/tmp}
root=${root%/}/e8-tests-$(id -u)
mkdir -p "$root"
run=$PPID

running() {
    case $(ps -o comm= -p "$1" 2>/dev/null || true) in
        *cargo-nextest*) return 0 ;;
        *) return 1 ;;
    esac
}

for dir in "$root"/*; do
    [ -d "$dir" ] || continue
    pid=${dir##*/}
    case $pid in *[!0-9]*) continue ;; esac
    # A folder named for this run's nextest is an older run's, the
    # number having been used again.
    if [ "${1:-}" != tidy ] && [ "$pid" = "$run" ] || ! running "$pid"; then
        chmod -R u+w "$dir" 2>/dev/null || true
        rm -rf "$dir" || echo "tmpdir.sh: could not delete $dir" >&2
    fi
done

[ "${1:-}" = tidy ] && exit 0

mkdir "$root/$run"
echo "TMPDIR=$root/$run" >> "$NEXTEST_ENV"
