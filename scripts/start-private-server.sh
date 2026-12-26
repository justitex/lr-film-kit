#!/bin/zsh
set -eu

project_root=${0:A:h:h}
settings_file="${LR_FILM_ENV_FILE:-$project_root/.lr-film-private.env}"

if [[ ! -r "$settings_file" ]]; then
  print -u2 "Missing $settings_file; copy .lr-film-private.env.example and configure it first."
  exit 78
fi

set -a
source "$settings_file"
set +a


# Tailscale Serve is the only remote listener. Never expose the Node service on LAN/WAN.
# One stuck disk call holds a libuv worker thread until it returns; with the
# default 4 threads a single hung volume stalled every file operation.
export UV_THREADPOOL_SIZE="${UV_THREADPOOL_SIZE:-16}"
export LR_FILM_HOST='127.0.0.1'
export LR_FILM_PORT="${LR_FILM_PORT:-4173}"

exec /opt/homebrew/bin/node "$project_root/src/server.js"
