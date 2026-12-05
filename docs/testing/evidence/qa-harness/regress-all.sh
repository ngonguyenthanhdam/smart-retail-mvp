#!/bin/bash
~/qa/regress.sh
L=~/qa/logs/final; cd ~/qa/tests
# QA_PASSWORD and QA_ADMIN_PASSWORD must be exported by the caller (never stored here).
for pair in 09-wf07:09-wf07 10-cai-retest:10 11-extra:11 11b-lock:11b; do
  s=${pair%%:*}; n=${pair##*:}
  QA_OUT=$L/res-$n.json timeout 600 node $s.cjs > $L/$s.log 2>&1; echo "$s exit=$?"
done
echo REGRESS-DONE
