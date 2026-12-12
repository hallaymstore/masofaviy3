#!/usr/bin/env bash
set -euo pipefail
svc=masofaviy3.service
cd "$HOME/masofaviy3"
[[ "$(systemctl show "$svc" -p WorkingDirectory --value)" = "$PWD" ]]
systemctl is-active "$svc"
printf 'Git: '; git rev-parse --short HEAD
printf 'Logical CPU: '; nproc
printf 'Load: '; cat /proc/loadavg
free -h
curl -fsS --max-time 5 http://127.0.0.1:3200/ready | node -e '
let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{let j=JSON.parse(s);console.log(JSON.stringify({ok:j.ok,sfu:j.sfu,db:j.db??null})); if(!j.ok||!j.sfu||!["transports","producers","consumers"].every(k=>j.sfu[k]===0))process.exit(1)});
'
