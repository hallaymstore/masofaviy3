#!/usr/bin/env bash
set -Eeuo pipefail
cd "$HOME/masofaviy3"
commit=${1:?Pinned HEMIS patch commit required}
expected=${2:-0bb9e16}
[[ "$commit" =~ ^[0-9a-f]{40}$ ]]
[[ "$(git log -1 --format=%B)" == *"(cherry picked from commit $commit)"* ]] && {
  sudo -n systemctl is-active masofaviy3.service
  curl -fsS --max-time 5 http://127.0.0.1:3200/ready
  echo; git log -1 --oneline; exit 0
}
test "$(systemctl show masofaviy3.service -p WorkingDirectory --value)" = "$PWD"
test "$(git rev-parse --short=7 HEAD)" = "$expected" || { echo 'V3 revision changed; nothing modified.'; exit 1; }
git diff-index --quiet HEAD --
test -d node_modules && test -f dist/server.js
git cat-file -e "$commit^{commit}"
test "$(git rev-parse "$commit^")" = 7732ada6a5ad66e9bd9812725cb77a956acf63ab
old=$(git rev-parse HEAD)
work=$(mktemp -d "$HOME/v3-hemis-test.XXXXXX")
git worktree add --detach "$work" "$old"
ln -s "$PWD/node_modules" "$work/node_modules"
(cd "$work"; git cherry-pick -x "$commit"; npm run build; npm test)
target=$(git -C "$work" rev-parse HEAD)
release=$(mktemp -d "$PWD/.v3-release.XXXXXX")
cp -a "$work/dist" "$release/new-dist"
sudo -v
ready=http://127.0.0.1:3200/ready
curl -fsS --max-time 6 "$ready" | node -e '
let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{
try{const j=JSON.parse(s);if(!j.ok||!["transports","producers","consumers"].every(k=>j.sfu?.[k]===0))throw Error();}
catch{console.error("Active live connections or readiness unavailable. Release stopped.");process.exit(1)}});
'
rollback() {
 rc=$?
 trap - EXIT
 if [ "$rc" -ne 0 ]; then
   set +e
   if [ -d "$release/old-dist" ]; then
     [ ! -e dist ] || mv dist "$release/failed-dist"
     mv "$release/old-dist" dist
     git reset --keep "$old"
     sudo -n systemctl restart masofaviy3.service
   else
     git reset --keep "$old"
   fi
   systemctl is-active masofaviy3.service
 fi
 exit "$rc"
}
trap rollback EXIT
git merge --ff-only "$target"
mv dist "$release/old-dist"
mv "$release/new-dist" dist
sudo -n systemctl restart masofaviy3.service
curl -fsS --retry 8 --retry-connrefused --retry-delay 2 --max-time 6 "$ready"
echo
systemctl is-active masofaviy3.service
git log -1 --oneline
trap - EXIT
