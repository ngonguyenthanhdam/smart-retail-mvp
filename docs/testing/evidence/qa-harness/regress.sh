#!/bin/bash
# Final regression on a FRESH isolated QA environment (new DBs, snapshot restore, fixed build).
set -u
L=~/qa/logs/final; mkdir -p $L
pkill -f 'dist/src/main.js'; fuser -k 3000/tcp 2>/dev/null; sleep 1
for db in retailsense_qa retailsense_qa_test; do psql -h localhost -U postgres -qc "drop database if exists $db" -c "create database $db"; ~/qa/apply-migrations.sh $db > $L/migrate-$db.log 2>&1; done
rm -f ~/qa/repo/.local/demo-accounts-*.json ~/qa/zp-amounts.json ~/qa/zp-calls.log; echo '{}' > ~/qa/zp-state.json
cd ~/qa/repo/backend && node ../scripts/qa-restore-demo.cjs restore > $L/restore.log 2>&1
python3 -c "import json,glob;d=json.load(open(glob.glob('/root/qa/repo/.local/demo-accounts-*.json')[0]));json.dump({a['username']:a['password'] for a in d['accounts']},open('/root/qa/demo-pw.json','w'))"
(nohup node --require /root/qa/tools/zalopay-mock.cjs dist/src/main.js > ~/qa/logs/svc-backend.log 2>&1 &)
cd ~/qa/repo/frontend && (nohup npx next start --hostname 127.0.0.1 --port 3000 > ~/qa/logs/svc-frontend.log 2>&1 &)
sleep 9
cd ~/qa/tests
node 00-setup.cjs > $L/00.log 2>&1
for s in 01-auth-rbac 02-workflows 03-orders-more 04-admin-misc 05-misc 06-perf 07-recovery 08-reconcile 09-wf07; do
  QA_OUT=$L/res-$s.json timeout 600 node $s.cjs > $L/$s.log 2>&1; echo "$s exit=$?"
done
