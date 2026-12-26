old_install() {
  old="$H/.local/share/deliver/deliver.db"
  mkdir -p "$(dirname "$old")" "$H/.config/deliver"
  echo old >"$old"
  echo DELIVER_TOKEN=canary >"$H/.config/deliver/env"
}

t_move_running_service() {
  old_install
  printf '#!/bin/sh\nexit 0\n' >"$FAKES/systemctl"
  install_sh --archive "$DIST/$NAME"
  code 1
  has "stop deliver.service"
  missing "$H/.local/share/novalit/novalit.db"
  missing "$H/.config/novalit/env"
}

t_move_dry_run() {
  old_install
  local before
  before=$(snapshot "$H")
  install_sh --archive "$DIST/$NAME" --dry-run
  code 0
  has "init --from"
  has "$old"
  has "$H/.config/deliver/env"
  has "$H/.config/novalit/env"
  hasnt canary
  [[ "$(snapshot "$H")" == "$before" ]]
}
