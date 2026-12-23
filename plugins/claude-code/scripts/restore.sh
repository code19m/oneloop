#!/bin/sh
# SessionStart hook. Source "compact": bring back the session's oneloop role
# after compaction. Source "resume": the session's process ended, and with it
# the Captain's watch (a /loop lives only in the process) and Sight's server,
# so tell a Captain to start them again. A resumed session keeps its context,
# so mates get nothing on resume.
#
# Claude Code sends the hook a JSON object on stdin with "transcript_path"
# (the session's full chat log, kept whole after compaction) and "cwd".
# This script finds the last /oneloop:captain or /oneloop:mate used in that
# log and prints a short pointer: the role, and the files to read again
# (the skill's SKILL.md, then the project's rules, found by project.sh). Claude Code adds what it
# prints to the agent's context. A pointer, not the full rules: hook output
# over 10,000 characters is cut, and the Captain's rules are longer, so a
# pointer (well under 2,000 characters) gives the same result every time.
# With no role found it prints nothing, so sessions without a oneloop role
# are untouched.
#
# How a role shows up in the log (one JSON object per line):
#   typed plugin command:  "content":"<command-message>oneloop:mate</command-message>\n<command-name>/oneloop:mate</command-name>\n<command-args>KEY plan ...</command-args>"
#   (built-in commands put <command-name> first; both forms are matched)
#   Skill tool:            "name":"Skill","input":{"skill":"oneloop:mate","args":"KEY plan ..."}
#   (an agent can also write "args" first; the script puts "skill" first)
# Lines with "tool_use_id" are tool results (file reads, command output),
# and "api-request-blob" lines replay old messages after a resume. Neither
# is a new use of a command, so they never count.

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
input=$(cat)

# The first string value of a top-level JSON key. Good enough for the
# hook's flat object; paths with a double quote are not supported.
field() {
  printf '%s\n' "$input" | sed -n "s/.*\"$1\":[[:space:]]*\"\([^\"]*\)\".*/\1/p" | head -n 1
}

transcript=$(field transcript_path)
cwd=$(field cwd)
source=$(field source)
[ -n "$transcript" ] && [ -f "$transcript" ] || exit 0

# A cheap first filter keeps this fast on transcripts of hundreds of MB.
line=$(grep -F 'oneloop:' "$transcript" \
  | sed -E 's/("name":"Skill","input":[{])("args":"([^"\\]|\\.)*"),("skill":"[^"]*")[}]/\1\4,\2}/' \
  | grep -F \
    -e '"content":"<command-message>oneloop:captain</command-message>\n<command-name>/oneloop:captain</command-name>' \
    -e '"content":"<command-message>oneloop:mate</command-message>\n<command-name>/oneloop:mate</command-name>' \
    -e '"content":"<command-name>/oneloop:captain</command-name>' \
    -e '"content":"<command-name>/oneloop:mate</command-name>' \
    -e '"name":"Skill","input":{"skill":"oneloop:captain"' \
    -e '"name":"Skill","input":{"skill":"oneloop:mate"' \
  | grep -v -F -e '"tool_use_id"' -e '{"type":"api-request-blob"' \
  | tail -n 1)
[ -n "$line" ] || exit 0

# The command's arguments, as one line of words.
case "$line" in
  *'"name":"Skill","input":{"skill":"oneloop:'*)
    args=$(printf '%s\n' "$line" \
      | sed -n -E 's/.*"name":"Skill","input":[{]"skill":"oneloop:[a-z]+","args":"(([^"\\]|\\.)*)".*/\1/p')
    ;;
  *)
    args=$(printf '%s\n' "$line" \
      | sed -n 's/.*<command-args>//; s/<\/command-args>.*//p')
    ;;
esac
# JSON escapes for line breaks and tabs become spaces, so words split well.
args=$(printf '%s\n' "$args" | sed 's/\\[nt]/ /g' | head -n 1)

# The role comes from the matched marker only, never from other text in
# the line (a mate's brief may well mention the Captain).
case "$line" in
  *'"content":"<command-message>oneloop:captain<'* \
  | *'"content":"<command-name>/oneloop:captain<'* \
  | *'"name":"Skill","input":{"skill":"oneloop:captain"'*)
    role=captain; mode="" ;;
  *)
    role=mate
    # Split the arguments into words on purpose, without file-name expansion.
    set -f
    # shellcheck disable=SC2086
    set -- $args
    set +f
    key=${1:-}
    mode=${2:-}
    ;;
esac

if [ "$source" = "resume" ]; then
  [ "$role" = "captain" ] || exit 0
  printf 'oneloop: this Captain session was resumed. Its watch (the /loop) and Sight ended with the old session. If CronList shows no watch, start it again now (see Watch in your rules). Then open Sight again (Skill tool, oneloop:sight).\n'
  exit 0
fi

[ -n "$cwd" ] && [ -d "$cwd" ] && cd "$cwd"

skill_dir=$(CDPATH='' cd -- "$here/../skills/$role" && pwd)
project=$(sh "$here/project.sh" --path "$role")
if [ "$role" = "captain" ]; then
  title=captain
else
  case "$mode" in plan|execute) ;; *) mode=plan ;; esac
  title="mate, $mode mode"
fi

printf 'Your oneloop role: %s. Claude Code usually brings your rules back after compaction, in the text that starts with "# oneloop role: %s". If that text is in your context in full, you are set: do not read the files again. If not, read these now, fully, before anything else:\n\n' "$title" "$title"
printf -- '- %s/SKILL.md\n' "$skill_dir"
if [ "$role" = "mate" ]; then
  # shellcheck disable=SC2016 # the $ names are meant literally
  printf '  In it, $0 is %s, $1 is %s, ${CLAUDE_SKILL_DIR} is %s, and ${CLAUDE_PLUGIN_ROOT} is %s.\n' "$key" "$mode" "$skill_dir" "${skill_dir%/skills/*}"
fi
if [ -n "$project" ]; then
  printf -- '- %s: the project'"'"'s rules (the SKILL.md `!` line prints them). They win over the plugin'"'"'s: a same `##` heading replaces that section, a new heading adds one.\n' "$project"
fi
