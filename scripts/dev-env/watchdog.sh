# shellcheck shell=bash
# Sourced by idaria-dev (uses its log/warn/die/load_config/DEV_HOME/SCRIPT_DIR).
# Keeps the dev tunnel alive: a per-user launchd job runs `idaria-dev watchdog run`
# every minute; that probes the public URL and restarts a dead or hung tunnel.
# Runbook: docs/local-dev.md ("Tunnel am Leben halten").
#
#   idaria-dev watchdog install [--write-only]   write the LaunchAgent and load it
#   idaria-dev watchdog uninstall                unload and remove it (a running tunnel stays)
#   idaria-dev watchdog status                   job state, tracked tunnel, live probe, log tail
#   idaria-dev watchdog plist                    print the LaunchAgent plist (no side effects)
#   idaria-dev watchdog run                      one check (what launchd runs)

WATCHDOG_LABEL="net.byte5.idaria-dev-tunnel-watchdog"
WATCHDOG_FAIL_THRESHOLD=2          # consecutive failed probes before a restart (~2 min)
WATCHDOG_PROBE_TIMEOUT=10          # seconds per curl
WATCHDOG_STOP_GRACE=10             # seconds between TERM and KILL of our own tunnel
WATCHDOG_LOG_MAX_BYTES=1048576
WATCHDOG_FAIL_WINDOW=180           # failures older than this do not count as "in a row" (sleep/wake)
WATCHDOG_LOCK_STALE=300            # a lock older than this is stale even if its pid was reused
WATCHDOG_BACKOFF_FREE_STARTS=3     # starts without a healthy probe before backing off
WATCHDOG_BACKOFF_MAX=1800

watchdog_dir()      { printf '%s' "${IDARIA_DEV_LAUNCHAGENTS_DIR:-${HOME}/Library/LaunchAgents}"; }
watchdog_plist_path() { printf '%s/%s.plist' "$(watchdog_dir)" "${WATCHDOG_LABEL}"; }
watchdog_log_file() { printf '%s/watchdog.log' "${DEV_HOME}"; }
watchdog_pid_file() { printf '%s/tunnel.pid' "${DEV_HOME}"; }
watchdog_fail_file() { printf '%s/watchdog.fails' "${DEV_HOME}"; }
watchdog_starts_file() { printf '%s/watchdog.starts' "${DEV_HOME}"; }
watchdog_lock_dir() { printf '%s/watchdog.lock' "${DEV_HOME}"; }

watchdog_require_macos() {
  [[ "$(uname -s)" == "Darwin" ]] || die "watchdog is macOS-only (launchd); on this system keep \`idaria-dev tunnel\` running yourself or use a systemd user unit"
}

# Timestamped line to watchdog.log. Never receives secrets: callers pass only
# states, pids and URLs.
wlog() {
  printf '%s %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*" >> "$(watchdog_log_file)"
}

watchdog_rotate() {
  local file="$1" size
  [[ -f "${file}" ]] || return 0
  size="$(wc -c < "${file}" | tr -d ' ')"
  if (( size > WATCHDOG_LOG_MAX_BYTES )); then mv -f "${file}" "${file}.1"; fi
}

xml_escape() {
  local s="$1"
  s="${s//&/&amp;}"; s="${s//</&lt;}"; s="${s//>/&gt;}"
  printf '%s' "${s}"
}

watchdog_plist() {
  local self home_dir
  self="$(xml_escape "${SCRIPT_DIR}/idaria-dev")"
  home_dir="$(xml_escape "${DEV_HOME}")"
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${WATCHDOG_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${self}</string>
    <string>watchdog</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>IDARIA_DEV_HOME</key>
    <string>${home_dir}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StartInterval</key>
  <integer>60</integer>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  <string>${home_dir}/watchdog.launchd.log</string>
  <key>StandardErrorPath</key>
  <string>${home_dir}/watchdog.launchd.log</string>
</dict>
</plist>
PLIST
}

watchdog_install() {
  local write_only=0 plist
  [[ "${1:-}" == "--write-only" ]] && write_only=1
  watchdog_require_macos
  ensure_home
  [[ -f "${SCRIPT_DIR}/../../.git" ]] && warn "this checkout is a linked worktree; the job points at ${SCRIPT_DIR}/idaria-dev and breaks when the worktree is deleted. Install from the main checkout instead."
  plist="$(watchdog_plist_path)"
  mkdir -p "$(watchdog_dir)"
  watchdog_plist > "${plist}"
  chmod 0644 "${plist}"
  log "wrote ${plist}"
  if (( write_only )); then return 0; fi
  launchctl bootout "gui/$(id -u)/${WATCHDOG_LABEL}" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "${plist}" || die "launchctl bootstrap failed (see: launchctl print gui/$(id -u)/${WATCHDOG_LABEL})"
  log "watchdog loaded: checks every 60 s, log ${DEV_HOME}/watchdog.log"
}

watchdog_uninstall() {
  local plist
  watchdog_require_macos
  plist="$(watchdog_plist_path)"
  launchctl bootout "gui/$(id -u)/${WATCHDOG_LABEL}" >/dev/null 2>&1 || true
  rm -f "${plist}"
  log "watchdog removed; a tunnel it started keeps running (pid in $(watchdog_pid_file)), stop it with: kill -TERM -- -\$(cat $(watchdog_pid_file))"
}

# 0 = tunnel path healthy. Kernel problems that still came through the tunnel
# are not tunnel problems, so restarting would not help: the gate answers 502
# "kernel unreachable" while the kernel is down, the kernel itself 503 with
# {"status":"error",…} while its database is down.
watchdog_probe() {
  local url="${IDARIA_DEV_PUBLIC_URL%/}/health" body_file code body
  body_file="$(mktemp)"
  code="$(curl -sS -m "${WATCHDOG_PROBE_TIMEOUT}" -o "${body_file}" -w '%{http_code}' "${url}" 2>/dev/null || true)"
  body="$(head -c 200 "${body_file}")"
  rm -f "${body_file}"
  WATCHDOG_PROBE_CODE="${code:-000}"
  [[ "${code}" =~ ^2[0-9][0-9]$ ]] && return 0
  [[ "${code}" == "502" && "${body}" == "kernel unreachable" ]] && return 0
  [[ "${code}" == "503" && "${body}" == '{"status":"error"'* ]] && return 0
  return 1
}

watchdog_pid_alive() { [[ -n "${1:-}" ]] && kill -0 "$1" 2>/dev/null; }

# Our own tunnel: the pid file names a live process whose command line is
# idaria-dev (guards against pid reuse after a reboot).
# tunnel.pid holds "<pid> <lstart>"; both must still match, the process must be
# a tunnel command and the leader of its own group (what `set -m` made it).
watchdog_proc_start() { ps -o lstart= -p "$1" 2>/dev/null | sed 's/^ *//;s/ *$//'; }

watchdog_own_pid() {
  local pid recorded cmdline pgid
  [[ -f "$(watchdog_pid_file)" ]] || return 1
  read -r pid recorded < "$(watchdog_pid_file)" || return 1
  watchdog_pid_alive "${pid}" || return 1
  [[ -n "${recorded}" && "$(watchdog_proc_start "${pid}")" == "${recorded}" ]] || return 1
  cmdline="$(ps -o command= -p "${pid}" 2>/dev/null || true)"
  [[ "${cmdline}" == *"idaria-dev tunnel"* || "${cmdline}" == *"${IDARIA_DEV_WATCHDOG_TUNNEL_CMD:-@@none@@}"* ]] || return 1
  pgid="$(ps -o pgid= -p "${pid}" 2>/dev/null | tr -d ' ' || true)"
  [[ "${pgid}" == "${pid}" ]] || return 1
  printf '%s' "${pid}"
}

# Stops only the process group we started (its leader pid is in tunnel.pid).
watchdog_stop_own() {
  local pid="$1" waited=0
  # watchdog_own_pid has verified pid is its own group leader.
  kill -TERM -- "-${pid}" 2>/dev/null || true
  while kill -0 -- "-${pid}" 2>/dev/null && (( waited < WATCHDOG_STOP_GRACE )); do sleep 1; waited=$((waited + 1)); done
  if kill -0 -- "-${pid}" 2>/dev/null; then kill -KILL -- "-${pid}" 2>/dev/null || true; fi
  # The new gate must find its port free.
  waited=0
  while [[ -n "$(lsof -nP -iTCP:"${IDARIA_DEV_GATE_PORT:-8181}" -sTCP:LISTEN -t 2>/dev/null || true)" ]] && (( waited < 5 )); do sleep 1; waited=$((waited + 1)); done
}

# Something we did not start already runs a tunnel (manual `idaria-dev tunnel`
# in a terminal): report it, never touch it. Read-only checks.
watchdog_foreign_tunnel() {
  local gate="${IDARIA_DEV_GATE_PORT:-8181}" holder
  holder="$(lsof -nP -iTCP:"${gate}" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)"
  if [[ -n "${holder}" ]]; then printf 'gate port %s held by pid %s' "${gate}" "${holder}"; return 0; fi
  if [[ -n "${IDARIA_DEV_DEVTUNNEL_ID:-}" ]] && pgrep -f "devtunnel host ${IDARIA_DEV_DEVTUNNEL_ID}" >/dev/null 2>&1; then
    printf 'devtunnel host %s already running' "${IDARIA_DEV_DEVTUNNEL_ID}"; return 0
  fi
  return 1
}

watchdog_start_tunnel() {
  local tunnel_log="${DEV_HOME}/tunnel.log" pid
  watchdog_rotate "${tunnel_log}"
  # `set -m` in a subshell gives the job its own process group (pgid = pid), so
  # a later stop reaches the gate and devtunnel it spawned and nothing else.
  # AbandonProcessGroup in the plist keeps launchd from killing it with the job.
  pid="$(
    set -m
    if [[ -n "${IDARIA_DEV_WATCHDOG_TUNNEL_CMD:-}" ]]; then
      nohup bash -c "${IDARIA_DEV_WATCHDOG_TUNNEL_CMD}" >> "${tunnel_log}" 2>&1 < /dev/null &
    else
      nohup /bin/bash "${SCRIPT_DIR}/idaria-dev" tunnel >> "${tunnel_log}" 2>&1 < /dev/null &
    fi
    echo $!
  )"
  printf '%s %s\n' "${pid}" "$(watchdog_proc_start "${pid}")" > "$(watchdog_pid_file)"
  wlog "started tunnel pid ${pid} (output: ${tunnel_log})"
}

# 0 if the file's mtime is more than $2 seconds ago (or the file is missing).
watchdog_older_than() {
  local mtime
  mtime="$(stat -f %m "$1" 2>/dev/null || echo 0)"
  (( $(date +%s) - mtime > $2 ))
}

watchdog_lock() {
  local dir holder
  dir="$(watchdog_lock_dir)"
  if mkdir "${dir}" 2>/dev/null; then echo $$ > "${dir}/pid"; return 0; fi
  holder="$(cat "${dir}/pid" 2>/dev/null || true)"
  if watchdog_pid_alive "${holder}" && ! watchdog_older_than "${dir}" "${WATCHDOG_LOCK_STALE}"; then return 1; fi
  rm -rf "${dir}"
  if mkdir "${dir}" 2>/dev/null; then echo $$ > "${dir}/pid"; return 0; fi
  return 1
}

# Starts that never led to a healthy probe (login expired, node missing) back
# off exponentially after a few tries instead of retrying every 2 minutes.
watchdog_backoff_ok() {
  local file count last wait
  file="$(watchdog_starts_file)"
  count=0; last=0
  if [[ -f "${file}" ]]; then read -r count last < "${file}" || true; fi
  if (( count >= WATCHDOG_BACKOFF_FREE_STARTS )); then
    wait=$(( 120 << (count - WATCHDOG_BACKOFF_FREE_STARTS + 1) ))
    (( wait > WATCHDOG_BACKOFF_MAX )) && wait="${WATCHDOG_BACKOFF_MAX}"
    if (( $(date +%s) - last < wait )); then
      wlog "backing off: ${count} starts without a healthy probe, next try in at most ${wait}s (see tunnel.log)"
      return 1
    fi
  fi
  printf '%s %s\n' "$(( count + 1 ))" "$(date +%s)" > "${file}"
}

watchdog_run() {
  umask 077
  load_config
  watchdog_rotate "$(watchdog_log_file)"
  if ! watchdog_lock; then wlog "another check is running, skipping"; return 0; fi
  trap 'rm -rf "$(watchdog_lock_dir)"' EXIT
  if [[ -z "${IDARIA_DEV_PUBLIC_URL:-}" ]]; then wlog "no IDARIA_DEV_PUBLIC_URL in dev.env, nothing to watch"; return 0; fi

  local fails own foreign
  if watchdog_probe; then
    rm -f "$(watchdog_fail_file)" "$(watchdog_starts_file)"
    return 0
  fi
  if watchdog_older_than "$(watchdog_fail_file)" "${WATCHDOG_FAIL_WINDOW}"; then rm -f "$(watchdog_fail_file)"; fi
  fails="$(( $(cat "$(watchdog_fail_file)" 2>/dev/null || echo 0) + 1 ))"
  printf '%s\n' "${fails}" > "$(watchdog_fail_file)"
  if (( fails < WATCHDOG_FAIL_THRESHOLD )); then
    wlog "probe failed (http ${WATCHDOG_PROBE_CODE}), ${fails}/${WATCHDOG_FAIL_THRESHOLD}, waiting"
    return 0
  fi
  wlog "probe failed (http ${WATCHDOG_PROBE_CODE}) ${fails} times in a row"

  if own="$(watchdog_own_pid)"; then
    wlog "stopping our hung tunnel pid ${own}"
    watchdog_stop_own "${own}"
  elif foreign="$(watchdog_foreign_tunnel)"; then
    wlog "not touching a tunnel we did not start (${foreign})"
    return 0
  fi
  watchdog_backoff_ok || return 0
  watchdog_start_tunnel
  rm -f "$(watchdog_fail_file)"
}

watchdog_status() {
  local plist own state
  watchdog_require_macos
  load_config
  plist="$(watchdog_plist_path)"
  if [[ -f "${plist}" ]]; then echo "plist:   ${plist}"; else echo "plist:   not installed"; fi
  if state="$(launchctl print "gui/$(id -u)/${WATCHDOG_LABEL}" 2>/dev/null)"; then
    echo "launchd: loaded ($(printf '%s\n' "${state}" | sed -nE 's/^[[:space:]]*state = (.*)$/\1/p' | head -1))"
  else
    echo "launchd: not loaded"
  fi
  if own="$(watchdog_own_pid)"; then echo "tunnel:  started by the watchdog, pid ${own}"; else echo "tunnel:  none started by the watchdog"; fi
  if [[ -z "${IDARIA_DEV_PUBLIC_URL:-}" ]]; then echo "probe:   no IDARIA_DEV_PUBLIC_URL configured"
  elif watchdog_probe; then echo "probe:   healthy (http ${WATCHDOG_PROBE_CODE})"
  else echo "probe:   FAILING (http ${WATCHDOG_PROBE_CODE})"; fi
  echo "log:     $(watchdog_log_file)"
  [[ -f "$(watchdog_log_file)" ]] && tail -n 5 "$(watchdog_log_file)" || true
}

cmd_watchdog() {
  local sub="${1:-}"
  shift || true
  case "${sub}" in
    install) watchdog_install "$@" ;;
    uninstall) watchdog_uninstall ;;
    status) watchdog_status ;;
    plist) watchdog_plist ;;
    run) watchdog_require_macos; watchdog_run ;;
    *) die "usage: idaria-dev watchdog install [--write-only] | uninstall | status | plist | run" ;;
  esac
}
