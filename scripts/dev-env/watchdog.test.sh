#!/usr/bin/env bash
# Dry test of `idaria-dev watchdog` without side effects: temp IDARIA_DEV_HOME,
# a fake curl and a fake tunnel command, no launchctl, no real tunnel, nothing
# under ~/.idaria-dev. Usage: scripts/dev-env/watchdog.test.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
T="$(mktemp -d)"
cleanup() {
  [[ -f "${T}/home/tunnel.pid" ]] && kill -TERM -- "-$(cut -d" " -f1 "${T}/home/tunnel.pid")" 2>/dev/null || true
  rm -rf "${T}"
}
trap cleanup EXIT
mkdir -p "${T}/bin" "${T}/agents"
cat > "${T}/bin/curl" <<'CURL'
#!/usr/bin/env bash
# Fake curl: answers from ${FAKE_CODE}/${FAKE_BODY}, honours -o and -w '%{http_code}'.
out=""; while (($#)); do case "$1" in -o) out="$2"; shift 2;; *) shift;; esac; done
[[ -n "${out}" ]] && printf '%s' "${FAKE_BODY:-}" > "${out}"
printf '%s' "${FAKE_CODE:-000}"
CURL
chmod +x "${T}/bin/curl"
printf 'sleep 3137\n' > "${T}/fake-tunnel.sh"

export PATH="${T}/bin:${PATH}"
export IDARIA_DEV_HOME="${T}/home"
export IDARIA_DEV_LAUNCHAGENTS_DIR="${T}/agents"
export IDARIA_DEV_PUBLIC_URL="https://example.invalid"
# A non-default home must name its own project (load_config guard); no compose runs here.
export IDARIA_DEV_PROJECT=idaria-watchdog-test IDARIA_DEV_KERNEL_PORT=18980 IDARIA_DEV_PG_PORT=18942 IDARIA_DEV_UI_PORT=18910
export IDARIA_DEV_GATE_PORT=18999          # never the real gate port
export IDARIA_DEV_WATCHDOG_TUNNEL_CMD="bash ${T}/fake-tunnel.sh"
unset IDARIA_DEV_DEVTUNNEL_ID
DEV="${HERE}/idaria-dev"
fail() { echo "FAIL: $*"; exit 1; }
count_starts() { [[ -f "${T}/home/watchdog.log" ]] || { echo 0; return; }; grep -c 'started tunnel' "${T}/home/watchdog.log" || true; }

# 1. plist is valid, escapes paths, has the intended keys
bash "${DEV}" watchdog install --write-only >/dev/null
PLIST="${T}/agents/net.byte5.idaria-dev-tunnel-watchdog.plist"
plutil -lint "${PLIST}" >/dev/null || fail "plist lint"
grep -q '<integer>60</integer>' "${PLIST}" || fail "StartInterval"
grep -q 'AbandonProcessGroup' "${PLIST}" || fail "AbandonProcessGroup"
if grep -qiE 'secret|password|token' "${PLIST}"; then fail "plist mentions a secret"; fi

# 2. healthy tunnel: no start, no log noise
FAKE_CODE=200 bash "${DEV}" watchdog run
[[ "$(count_starts)" == "0" ]] || fail "started a healthy tunnel"

# 3. kernel down behind a healthy tunnel (gate 502): no restart
FAKE_CODE=502 FAKE_BODY="kernel unreachable" bash "${DEV}" watchdog run
FAKE_CODE=502 FAKE_BODY="kernel unreachable" bash "${DEV}" watchdog run
[[ "$(count_starts)" == "0" ]] || fail "restarted for a kernel outage"

# 4. dead tunnel: first failure waits, second starts exactly one
FAKE_CODE=000 bash "${DEV}" watchdog run
[[ "$(count_starts)" == "0" ]] || fail "restarted on the first failed probe"
FAKE_CODE=000 bash "${DEV}" watchdog run
[[ "$(count_starts)" == "1" ]] || fail "expected one start, got $(count_starts)"
PID1="$(cut -d" " -f1 "${T}/home/tunnel.pid")"
kill -0 "${PID1}" || fail "fake tunnel not running"

# 5. still failing with our own tunnel hung: it is replaced, never doubled
FAKE_CODE=000 bash "${DEV}" watchdog run
FAKE_CODE=000 bash "${DEV}" watchdog run
[[ "$(count_starts)" == "2" ]] || fail "expected a restart"
PID2="$(cut -d" " -f1 "${T}/home/tunnel.pid")"
[[ "${PID1}" != "${PID2}" ]] || fail "same pid after restart"
kill -0 "${PID1}" 2>/dev/null && fail "old tunnel still alive"
kill -0 "${PID2}" || fail "new tunnel not running"

# 6. recovery resets the failure counter
FAKE_CODE=200 bash "${DEV}" watchdog run
[[ ! -f "${T}/home/watchdog.fails" ]] || fail "fail counter not reset"

# 7. lock: a live holder makes the run skip
mkdir "${T}/home/watchdog.lock"; echo "$$" > "${T}/home/watchdog.lock/pid"
FAKE_CODE=000 bash "${DEV}" watchdog run
grep -q 'another check is running' "${T}/home/watchdog.log" || fail "lock not honoured"
rm -rf "${T}/home/watchdog.lock"

# 8. a foreign listener on the gate port is never touched
python3 -c 'import socket,time;s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(("127.0.0.1",18999));s.listen(1);time.sleep(30)' &
FOREIGN=$!
sleep 1
kill -TERM -- "-${PID2}" 2>/dev/null || true; rm -f "${T}/home/tunnel.pid"
FAKE_CODE=000 bash "${DEV}" watchdog run; FAKE_CODE=000 bash "${DEV}" watchdog run
kill "${FOREIGN}" 2>/dev/null || true
grep -q 'not touching a tunnel we did not start' "${T}/home/watchdog.log" || fail "foreign tunnel not detected"
[[ ! -f "${T}/home/tunnel.pid" ]] || fail "started next to a foreign tunnel"

# 8b. a stale pid file pointing at an unrelated live process is not ours
sleep 3138 & OTHER=$!
printf '%s %s\n' "${OTHER}" "wrong start" > "${T}/home/tunnel.pid"
FAKE_CODE=000 bash "${DEV}" watchdog run; FAKE_CODE=000 bash "${DEV}" watchdog run
kill -0 "${OTHER}" 2>/dev/null || fail "killed an unrelated process"
kill "${OTHER}" 2>/dev/null || true
NEW="$(cut -d" " -f1 "${T}/home/tunnel.pid")"
[[ "${NEW}" != "${OTHER}" ]] || fail "pid file not replaced"

# 9. non-macOS guard
uname() { echo Linux; }; export -f uname
if bash "${DEV}" watchdog install >/dev/null 2>&1; then fail "install should fail off macOS"; fi
echo "watchdog tests passed"
