# The shared copy of the skill and the entry for each tool.

ALL_PLACES=".claude/skills .codex/skills .pi/agent/skills .config/opencode/skills .gemini/config/skills"

t_all_targets_link_to_one_real_copy() {
  from_archive --all
  code 0; is_copy "$H/$SKILL"
  local place
  for place in $ALL_PLACES; do is_link_to "$H/$place/novalit" "$H/$SKILL"; done
}
t_each_target_alone() {
  local row
  for row in claude:.claude/skills codex:.codex/skills pi:.pi/agent/skills opencode:.config/opencode/skills antigravity:.gemini/config/skills; do
    rm -rf "$H"; mkdir "$H"
    from_archive --targets "${row%%:*}"
    code 0; is_copy "$H/$SKILL"; is_link_to "$H/${row#*:}/novalit" "$H/$SKILL"
    [[ "$(cd "$H" && find . -name novalit -path '*skills/novalit' | wc -l | tr -d ' ')" == 2 ]] || fail "more than one tool was changed"
  done
}
t_copy_makes_real_copies() {
  from_archive --all --copy
  code 0
  local place
  for place in .agents/skills $ALL_PLACES; do is_copy "$H/$place/novalit"; done
  has "twice"
}
t_copy_without_global_touches_only_that_tool() {
  from_archive --targets claude --copy
  code 0; is_copy "$H/.claude/skills/novalit"; missing "$H/.agents"
}
t_default_is_global_and_the_tools_that_exist() {
  mkdir -p "$H/.claude" "$H/.pi/agent" "$H/.gemini"
  from_archive
  code 0; is_copy "$H/$SKILL"
  is_link_to "$H/.claude/skills/novalit" "$H/$SKILL"; is_link_to "$H/.pi/agent/skills/novalit" "$H/$SKILL"
  # ~/.gemini alone also belongs to another tool.
  missing "$H/.codex"; missing "$H/.config/opencode"; missing "$H/.gemini/config"
  has "claude mcp add"; hasnt "[mcp_servers.novalit]"
}
t_repeat_run_changes_nothing() {
  from_archive --all --service; code 0
  snapshot "$H" >"$CASE/before"
  from_archive --all --service; code 0
  snapshot "$H" >"$CASE/after"
  diff "$CASE/before" "$CASE/after"
  hasnt "installed "; hasnt "linked "
  # The same with --force: what is right already gets no backup.
  from_archive --all --service --force; code 0
  snapshot "$H" | diff "$CASE/before" -
}
t_different_skill_is_kept_without_force() {
  mkdir -p "$H/.claude/skills/novalit"; echo mine >"$H/.claude/skills/novalit/SKILL.md"
  from_archive --targets global,claude,codex
  code 3; has "--force"; has "$H/.claude/skills/novalit"
  [[ "$(cat "$H/.claude/skills/novalit/SKILL.md")" == mine ]] || fail "it was changed"
  is_link_to "$H/.codex/skills/novalit" "$H/$SKILL"
  missing "$H/.novalit-backup"
}
t_different_skill_is_backed_up_with_force() {
  mkdir -p "$H/.claude/skills/novalit"; echo mine >"$H/.claude/skills/novalit/SKILL.md"
  from_archive --targets global,claude --force
  code 0; is_link_to "$H/.claude/skills/novalit" "$H/$SKILL"
  [[ "$(cat "$H"/.novalit-backup/*/claude/novalit/SKILL.md)" == mine ]] || fail "no backup"
  has ".novalit-backup/"
}
t_different_shared_skill_is_not_spread() {
  mkdir -p "$H/$SKILL"; echo mine >"$H/$SKILL/SKILL.md"
  from_archive --targets global,claude
  code 3; missing "$H/.claude/skills/novalit"
  [[ "$(cat "$H/$SKILL/SKILL.md")" == mine ]] || fail "it was changed"
  from_archive --targets global,claude --force
  code 0; is_copy "$H/$SKILL"; is_link_to "$H/.claude/skills/novalit" "$H/$SKILL"
  [[ "$(cat "$H"/.novalit-backup/*/global/novalit/SKILL.md)" == mine ]] || fail "no backup"
}
t_a_link_to_something_else_is_kept_without_force() {
  mkdir -p "$H/.claude/skills" "$H/mine"; echo mine >"$H/mine/SKILL.md"
  ln -s "$H/mine" "$H/.claude/skills/novalit"
  from_archive --targets claude; code 3; is_link_to "$H/.claude/skills/novalit" "$H/mine"
  from_archive --targets claude --force; code 0; is_link_to "$H/.claude/skills/novalit" "$H/$SKILL"
  [[ "$(cat "$H/mine/SKILL.md")" == mine ]] || fail "the target of the link was changed"
}
t_tool_folder_that_is_the_shared_folder() {
  # Some people link the whole folder. A link inside it would replace the real copy.
  mkdir -p "$H/.agents/skills" "$H/.claude"; ln -s "$H/.agents/skills" "$H/.claude/skills"
  from_archive --targets global,claude --dry-run; code 0; has "unchanged"
  from_archive --targets global,claude --force; code 0; is_copy "$H/$SKILL"
  from_archive --targets global,claude --force --copy; code 0; is_copy "$H/$SKILL"; missing "$H/.novalit-backup"
}
t_folder_that_leads_outside_the_home_is_skipped() {
  mkdir -p "$CASE/outside" "$H/.claude"; ln -s "$CASE/outside" "$H/.claude/skills"
  from_archive --targets global,claude
  code 3; has "outside"; [[ -z "$(ls -A "$CASE/outside")" ]] || fail "it wrote outside the home"
}
t_backup_folder_that_leads_outside_the_home_stops() {
  mkdir -p "$CASE/outside" "$H/.claude/skills/novalit"; echo mine >"$H/.claude/skills/novalit/SKILL.md"
  ln -s "$CASE/outside" "$H/.novalit-backup"
  from_archive --targets claude --force; code 1; has ".novalit-backup"
  from_archive --targets claude --force --dry-run; code 1; has ".novalit-backup"
  [[ -z "$(ls -A "$CASE/outside")" ]] || fail "the backup went outside the home"
  [[ "$(cat "$H/.claude/skills/novalit/SKILL.md")" == mine ]] || fail "it was changed"
  missing "$H/.local"
}
t_unknown_target_stops() {
  from_archive --targets global,cursor; code 1; has "cursor"
  from_archive --targets ""; code 1
  from_archive --targets global --all; code 1
  [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
t_skill_missing_next_to_the_script() {
  rm -rf "$ROOT/skills"; from_archive; code 1; has "skills/novalit"; [[ -z "$(ls -A "$H")" ]] || fail "something was written"
}
