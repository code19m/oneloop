#!/bin/sh
# Print the project's own oneloop rules for a role.
#
#   project.sh captain|mate|report   the rules, for the skill's "!" line
#   project.sh --path captain|mate   only the file's path (used by restore.sh)
#
# The file is .claude/oneloop/<role>.md in the first folder that has one,
# walking up from the current folder, so mates in worktrees find it too.
# The home folder is skipped: ~/.claude holds the user's settings, not a
# project. How the rules combine is applied by the agent while reading,
# with no merge code: a section with the same "##" heading as the plugin's
# replaces it, a new heading adds one, and the project wins any other
# conflict.

path_only=""
if [ "${1:-}" = "--path" ]; then
  path_only=1
  shift
fi

role=${1:-}
case "$role" in
  captain|mate|report) ;;
  *)
    echo "oneloop: unknown role '$role'. Use: project.sh [--path] captain|mate|report" >&2
    exit 1
    ;;
esac

find_file() {
  dir=$(pwd) || return 1
  case $dir in /*) ;; *) return 1 ;; esac
  home=${HOME:-}
  [ "$home" = / ] || home=${home%/}
  while :; do
    if [ "$dir" != "$home" ] && [ -f "$dir/.claude/oneloop/$role.md" ]; then
      printf '%s\n' "$dir/.claude/oneloop/$role.md"
      return 0
    fi
    [ "$dir" = "/" ] && return 1
    dir=$(dirname -- "$dir")
  done
}

file=$(find_file) || file=""

if [ -n "$path_only" ]; then
  [ -n "$file" ] && printf '%s\n' "$file"
  exit 0
fi

if [ -z "$file" ]; then
  printf 'None: no `.claude/oneloop/%s.md` in this folder or above it.\n' "$role"
  exit 0
fi

printf 'From `%s`. A section here with the same `##` heading as one above replaces it; a new heading adds one.\n\n' "$file"
cat "$file"
