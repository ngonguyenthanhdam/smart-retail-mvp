#!/bin/bash
# Restart the isolated QA stack after a container restart.
rm -f /tmp/pg/data/postmaster.pid
su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/pg/data -l /tmp/pg/log -o '-p 5432 -k /tmp' start" >/dev/null 2>&1
sleep 2
pgrep -f "uvicorn app:app" >/dev/null || (cd ~/qa/repo/ml-service && nohup .venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8000 > ~/qa/logs/svc-ml.log 2>&1 &)
pgrep -f "dist/src/main.js" >/dev/null || (cd ~/qa/repo/backend && nohup node --require /root/qa/tools/zalopay-mock.cjs dist/src/main.js > ~/qa/logs/svc-backend.log 2>&1 &)
pgrep -f "next start" >/dev/null || (cd ~/qa/repo/frontend && nohup npx next start --hostname 127.0.0.1 --port 3000 > ~/qa/logs/svc-frontend.log 2>&1 &)
pgrep -f "aiosmtpd" >/dev/null || (cd ~/qa/repo/ml-service && nohup .venv/bin/python -c "
import time
from aiosmtpd.controller import Controller
class H:
    async def handle_DATA(self, server, session, envelope):
        open('/root/qa/mail/%d.eml' % (time.time()*1000), 'wb').write(envelope.content); return '250 OK'
c = Controller(H(), hostname='127.0.0.1', port=1025); c.start()
while True: time.sleep(3600)
" > ~/qa/logs/smtp.log 2>&1 &)
for i in $(seq 1 30); do curl -sf localhost:3001/health >/dev/null && curl -sf localhost:8000/health >/dev/null && curl -sf -o /dev/null localhost:3000/login && echo "QA stack up" && exit 0; sleep 2; done
echo "QA stack NOT fully up"; exit 1
