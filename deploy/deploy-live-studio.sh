#!/usr/bin/env bash
set -Eeuo pipefail
patch=79723afeaf6c423c8a9d636c62ee4a01413bbfd3
service=masofaviy3.service
ready=http://127.0.0.1:3200/ready
asset=http://127.0.0.1:3200/public/css/live-room.css?v=studio2
bundle=public/js/webrtc-room.bundle.js
die() { echo "STOP: $*" >&2; exit 1; }
cd "$HOME/masofaviy3"
root=$(pwd -P)
exec 9>"$HOME/.masofaviy3-release.lock"
flock -n 9 || die 'Boshqa nashr jarayoni ishlayapti.'
git diff-index --quiet HEAD -- || die 'Serverda saqlanmagan Git o‘zgarishlari bor.'
old=$(git rev-parse HEAD)
[[ -z $(git ls-files -u) ]] || die 'Git nizosi bor.'
for mark in CHERRY_PICK_HEAD MERGE_HEAD REVERT_HEAD rebase-apply rebase-merge sequencer; do
  [[ ! -e $(git rev-parse --git-path "$mark") ]] || die "Git jarayoni tugallanmagan: $mark"
done
git cat-file -e "$patch^{commit}" || die 'Nashr commit’i topilmadi.'
[[ $(systemctl show "$service" -p WorkingDirectory --value) == "$root" ]] || die 'V3 servis yo‘li mos emas.'
[[ -d dist && ! -L dist && -f dist/server.js && -f "$bundle" && ! -L "$bundle" ]] || die 'Joriy V3 build yoki bundle topilmadi.'
[[ -x node_modules/.bin/tsc && -x node_modules/.bin/esbuild ]] || die 'Serverda build vositalari topilmadi.'
health() {
  curl -fsS --max-time 4 "$ready" | node -e '
    let body=""; process.stdin.on("data",c=>body+=c);
    process.stdin.on("end",()=>{try{
      const j=JSON.parse(body); const s=j.sfu;
      if(j.ok!==true || j.db?.ok!==true || !(s?.workers>0)) throw 0;
      if(process.argv[1]==="idle" && !["routers","transports","producers","consumers"].every(k=>s[k]===0)) throw 0;
    }catch{process.exitCode=1}})' "$1"
}
if grep -Fq '.studio-slash-off' public/css/live-room.css 2>/dev/null; then
  health normal && curl -fsS --max-time 4 "$asset" | cmp -s - public/css/live-room.css || die 'SVG kodi bor, lekin servis tekshiruvi o‘tmadi.'
  echo "ALREADY LIVE $(git rev-parse --short HEAD)"
  exit
fi
health idle || die 'Jonli xona faol yoki readiness javobi yaroqsiz. Hech narsa almashtirilmadi.'
release=$(mktemp -d "$HOME/.masofaviy3-release.XXXXXX")
work="$release/work"
installed=0
complete=0
cleanup() {
  rc=$?
  trap - EXIT INT TERM
  set +e
  test "$complete" = 1 || test "$rc" != 0 || rc=1
  if [ "$complete" != 1 ] && [ "$installed" = 1 ]; then
    rollback_ok=1
    git reset --keep "$old" || rollback_ok=0
    if [ -d "$release/old-dist" ]; then
      [[ ! -e dist ]] || mv dist "$release/failed-dist" || rollback_ok=0
      mv "$release/old-dist" dist || rollback_ok=0
    fi
    cp -p "$release/old-bundle" "$bundle" || rollback_ok=0
    sudo -n systemctl restart "$service" || rollback_ok=0
    if [ "$rollback_ok" = 1 ]; then
      echo "ROLLBACK: ${old:0:12}"
    else
      echo "ROLLBACK FAILED: zaxira $release" >&2
    fi
  fi
  git worktree remove --force "$work" >/dev/null 2>&1 || true
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
git worktree add --detach "$work" "$old"
if ! git -C "$work" -c user.name='Hallaym Deploy' -c user.email='deploy@hallaym.invalid' cherry-pick -x "$patch"; then
  die 'Joriy kod bilan nizo bor. Serverdagi versiya o‘zgarmadi.'
fi
new=$(git -C "$work" rev-parse HEAD)
ln -s "$root/node_modules" "$work/node_modules"
(cd "$work" && npm run build && npm test)
test -f "$work/dist/server.js" && test -s "$work/$bundle" || die 'Sinov build’i to‘liq emas.'
cp -p "$bundle" "$release/old-bundle"
sudo -v
health idle || die 'Jonli xona faol bo‘ldi. Nashr qilinmadi.'
[[ $(git rev-parse HEAD) == "$old" ]] && git diff-index --quiet HEAD -- || die 'Tekshiruv vaqtida joriy kod o‘zgardi.'
installed=1
git merge --ff-only "$new"
mv dist "$release/old-dist"
mv "$work/dist" dist
cp -p "$work/$bundle" "$bundle"
sudo -n systemctl restart "$service"
for ((a=0; a<15; a++)); do
  if systemctl is-active --quiet "$service" && health normal &&
     curl -fsS --max-time 4 "$asset" | cmp -s - public/css/live-room.css; then
    complete=1
    echo "DEPLOYED $(git rev-parse --short HEAD): service, DB, SFU, SVG CSS OK"
    exit
  fi
  sleep 2
done
die 'Yangi versiya readiness yoki SVG tekshiruvidan o‘tmadi.'
