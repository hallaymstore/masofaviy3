#!/usr/bin/env bash
set -euo pipefail

# Runs a bounded, non-deploying RTP test against isolated loopback media objects.
# It never retries without the CPU/memory caps and never reads production records.
cd /home/hallaym/masofaviy3
test "$(systemctl show masofaviy3.service -p WorkingDirectory --value)" = "$PWD"
systemctl is-active --quiet masofaviy3.service
sentinel="$(curl -fsS --max-time 4 http://127.0.0.1:3200/ready)"
get_idle() {
  node -e 'const x=JSON.parse(process.argv[1]); if(x.ok!==true || !x.sfu || !["transports","producers","consumers"].every(k=>x.sfu[k]===0))process.exit(1)' "$1"
}
get_idle "$sentinel" || { echo 'STOP: V3 tayyor emas yoki faol dars bor.'; exit 2; }
[[ "$(nproc)" -ge 3 ]] || { echo 'STOP: kamida 3 mantiqiy CPU kerak.';exit 2; }
awk '$1 < 1.4 {exit 0} {exit 1}' /proc/loadavg || { echo 'STOP: serverda boshqa yuklama yuqori.';exit 2; }
awk '/MemAvailable/ {if($2<2400000) exit 1; found=1} END {if(!found) exit 1}' /proc/meminfo || { echo 'STOP: bo‘sh RAM sinov uchun yetarli emas.';exit 2; }
test -d node_modules/mediasoup
commit="${1:?test commit required}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
work="$(mktemp -d "${TMPDIR:-/tmp}/v3-1500.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
ln -s "$PWD/node_modules" "$work/node_modules"
git show "$commit:scripts/sfu-1500-loopback.mjs" > "$work/sfu-1500-loopback.mjs"
node --check "$work/sfu-1500-loopback.mjs"

# Confirms resource limits are applied to the launcher and every media subprocess.
cat > "$work/staged.sh" <<'INNER'
#!/usr/bin/env bash
set -euo pipefail
d=$1
ready=http://127.0.0.1:3200/ready
pid=
cleanup() { if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; fi; }
trap cleanup EXIT
baseline=$(curl -fsS --max-time 4 -o /dev/null -w '%{time_total}' "$ready")
for room in 10 25 50; do
  printf '\n=== %s kishilik ajratilgan sinov ===\n' "$((room*30))"
  nice -n 10 node "$d/sfu-1500-loopback.mjs" 12 2 stage "$room" > "$d/result.json" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    sleep 2
    metrics=$(curl -fsS --max-time 3 -w '\n%{time_total}' "$ready") || { echo 'STOP: V3 readiness javob bermadi.'; exit 3; }
    node -e '
      const lines=process.argv[1].split("\n");const t=Number(lines.pop());const j=JSON.parse(lines.join("\n"));const baseline=Number(process.argv[2]);
      if(j.ok!==true||!j.sfu||!["transports","producers","consumers"].every(k=>j.sfu[k]===0)||t>Math.max(0.55,baseline+0.35))process.exit(1)
    ' "$metrics" "$baseline" || { echo 'STOP: dars boshlandi yoki V3 sekinlashdi.'; exit 3; }
  done
  wait "$pid"; pid=
  cat "$d/result.json"
  node -e '
    const x=require(process.argv[1]); if(x.receivePct<98.5||!Number.isFinite(x.receivePct)||x.workers.some(w=>w.cpuPct>93))process.exit(1)
  ' "$d/result.json" || { echo 'STOP: bu bosqich qabul chegarasidan o‘tmadi.'; exit 4; }
done
echo 'YAKUN: faqat serverdagi qisqa loopback RTP sinovi. 80 daqiqalik WebRTC/TURN hali alohida tekshiriladi.'
INNER
bash -n "$work/staged.sh"
echo 'Server:' "$(hostname)" 'CPU:' "$(nproc)" 'Commit:' "$(git rev-parse --short HEAD)"
if ! systemd-run --user --quiet --scope -p CPUQuota=185% -p MemoryMax=1700M -p TasksMax=96 timeout --signal=TERM --kill-after=8s 150s bash "$work/staged.sh" "$work"; then
  echo 'Sinov tugamadi yoki xavfsizlik chegarasida to‘xtadi. Limitsiz sinov bajarilmadi.'
  exit 5
fi
