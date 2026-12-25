# The printed MCP settings: right format, right binary, and nothing written.

ARGS='"--project","<slug>","mcp","stdio"'
check_json() { # <header> <expression that must be true, with "c" as the object>
  command -v node >/dev/null || skip "node is not installed"
  json_after "$1" | BIN="$H/.local/bin/deliver" node -e '
    const c = JSON.parse(require("node:fs").readFileSync(0, "utf8")), bin = process.env.BIN;
    require("node:assert").deepStrictEqual(c, eval("(" + process.argv[1] + ")"));' "$2" || fail "wrong JSON after: $1"
}

t_mcp_claude() {
  from_archive --targets claude; code 0
  has "claude mcp add --scope user deliver -- $H/.local/bin/deliver --project '<slug>' mcp stdio"
  # The line must reach the tool as one command with these arguments.
  local line; line=$(printf '%s\n' "$OUT" | grep '^claude mcp add')
  claude() { printf '%s\n' "$@"; }
  [[ "$(. /dev/stdin <<<"$line" | tail -n 5 | tr '\n' '|')" == "$H/.local/bin/deliver|--project|<slug>|mcp|stdio|" ]] || fail "wrong arguments"
}
t_mcp_claude_path_with_a_space() {
  ALLOWED="./a b"; from_archive --targets claude --prefix "$CASE/a b"; code 0
  local line; line=$(printf '%s\n' "$OUT" | grep '^claude mcp add')
  claude() { printf '%s\n' "$@"; }
  [[ "$(. /dev/stdin <<<"$line")" == *"$CASE/a b/bin/deliver"* ]] || fail "the path was split"
}
t_mcp_codex() {
  from_archive --targets codex; code 0
  has "$H/.codex/config.toml"
  has "[mcp_servers.deliver]
command = \"$H/.local/bin/deliver\"
args = [\"--project\", \"<slug>\", \"mcp\", \"stdio\"]"
  python3 -c 'import tomllib' 2>/dev/null || return 0
  printf '%s\n' "$OUT" | awk '/^\[mcp_servers/{on=1} on && /^$/{exit} on' | python3 -I -c '
import sys, tomllib
c = tomllib.loads(sys.stdin.read())["mcp_servers"]["deliver"]
assert c == {"command": sys.argv[1], "args": ["--project", "<slug>", "mcp", "stdio"]}, c' "$H/.local/bin/deliver"
}
t_mcp_pi() {
  from_archive --targets pi; code 0
  check_json "$H/.pi/agent/mcp.json" "{mcpServers: {deliver: {command: bin, args: [$ARGS]}}}"
}
t_mcp_opencode() {
  from_archive --targets opencode; code 0
  check_json "$H/.config/opencode/opencode.jsonc" "{mcp: {servers: {deliver: {type: 'local', command: [bin, $ARGS]}}}}"
}
t_mcp_antigravity() {
  from_archive --targets antigravity; code 0
  check_json "$H/.gemini/config/mcp_config.json" "{mcpServers: {deliver: {command: bin, args: [$ARGS]}}}"
}
t_mcp_settings_are_never_written() {
  mkdir -p "$H/.codex" "$H/.pi/agent" "$H/.config/opencode" "$H/.gemini/config"
  local file files=".claude.json .codex/config.toml .pi/agent/mcp.json .config/opencode/opencode.jsonc .gemini/config/mcp_config.json"
  for file in $files; do echo "mine secret-value" >"$H/$file"; done
  from_archive --all --force; code 0
  for file in $files; do [[ "$(cat "$H/$file")" == "mine secret-value" ]] || fail "$file was changed"; done
  hasnt "secret-value"
  if grep -E '^(claude|codex|pi|opencode|agy|sudo|systemctl|tailscale) ' "$CALLS"; then fail "a tool was called"; fi
}
t_a_target_named_twice_counts_once() {
  from_archive --targets global,global; code 0; hasnt "MCP settings"
  [[ "$(steps | grep -c '(shared)')" == 1 ]] || fail "global is there twice"
  from_archive --targets codex,claude,codex; code 0
  [[ "$(steps | grep -c codex)" == 1 && "$(printf '%s\n' "$OUT" | grep -c 'mcp_servers.deliver')" == 1 ]] || fail "codex is there twice"
}
t_next_steps_name_the_skill() {
  from_archive --all; code 0
  has "deliver doctor"; has '$deliver'; has "/skill:deliver"; has "/deliver"; has "/skills reload"
}
