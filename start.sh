#!/bin/bash
cd /home/aihotel/fde-app
export PATH=/home/aihotel/node20/bin:$PATH
export DATABASE_PATH=/home/aihotel/fde-app/fde_training.db
: "${APP_SECRET:?APP_SECRET must be set to a random value of at least 32 bytes}"
export APP_ID=fde-app-id
export NODE_ENV=production
pkill -f boot.js 2>/dev/null
sleep 1
node boot.js > app.log 2>&1 &
echo $! > app.pid
sleep 2
curl -s http://localhost:3000/api/trpc/ping 2>/dev/null || echo "API not ready"
