#!/bin/zsh
set -eu

project_root=${0:A:h:h}
settings_file="$project_root/.lr-film-private.env"

# Any failed step pops up a macOS notification (the job runs unattended at
# 03:15, so a silent failure would only show in LR film's status centre).
notify_failure() {
  /usr/bin/osascript -e 'display notification "請確認 NAS 已掛載，或查看 .lr-film-data/logs/appdata-backup.error.log" with title "LR film 每日備份失敗" sound name "Basso"' >/dev/null 2>&1 || true
}
trap 'notify_failure' ZERR

if [[ ! -r "$settings_file" ]]; then
  print -u2 "Missing $settings_file"
  exit 78
fi

set -a
source "$settings_file"
set +a

: "${LR_FILM_DATA_ROOT:?LR_FILM_DATA_ROOT is required}"
: "${LR_FILM_BACKUP_ROOT:?LR_FILM_BACKUP_ROOT must point to an independent backup volume}"

# --catch-up (hourly + at login, see deploy/com.lr-film.appdata-backup-catchup.plist.example):
# only run when the nightly 03:15 run was missed, i.e. the last success is 26 h
# old. While the NAS is not mounted yet it waits quietly for the next hour.
if [[ "${1:-}" == "--catch-up" ]]; then
  if ! /opt/homebrew/bin/node "$project_root/scripts/appdata-backup.js" due "$LR_FILM_DATA_ROOT" 26; then
    exit 0
  fi
  if [[ ! -d "$LR_FILM_BACKUP_ROOT" ]]; then
    print "Catch-up: backup root not reachable yet, will retry"
    exit 0
  fi
  print "Catch-up: last success is over 26 h old, running the missed backup"
fi

# One run at a time (nightly and catch-up share this script). A lock left by a
# crash is taken over after 2 hours.
lock_dir="$LR_FILM_DATA_ROOT/.appdata-backup.lock"
if ! mkdir "$lock_dir" 2>/dev/null; then
  if [[ -n $(find "$lock_dir" -maxdepth 0 -mmin +120 2>/dev/null) ]]; then
    rm -rf "$lock_dir"
    mkdir "$lock_dir"
  else
    print "Another backup is running; skipped"
    exit 0
  fi
fi
trap 'rm -rf "$lock_dir"' EXIT

mkdir -p "$LR_FILM_BACKUP_ROOT"
/opt/homebrew/bin/node "$project_root/scripts/appdata-backup.js" scheduled "$LR_FILM_DATA_ROOT" "$LR_FILM_BACKUP_ROOT"

# Claude Code stores this project's session history under a folder named after the project path.
claude_history="$HOME/.claude/projects/${project_root//[^A-Za-z0-9]/-}"
/opt/homebrew/bin/node "$project_root/scripts/appdata-backup.js" files "$LR_FILM_BACKUP_ROOT" \
  "$settings_file" "$claude_history"
