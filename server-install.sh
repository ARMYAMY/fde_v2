#!/bin/bash
cd /home/aihotel/fde-app
export PATH=/home/aihotel/node20/bin:$PATH

echo "=== Step 1: Install build tools ==="
echo "aihotel2026!" | sudo -S apt-get update -qq 2>/dev/null
if [ $? -ne 0 ]; then
    echo "sudo failed, trying without sudo..."
fi

sudo -S apt-get install -y -qq build-essential python3 2>/dev/null << 'PWEOF'
aihotel2026!
aihotel2026!
PWEOF

echo "=== Step 2: Install npm deps ==="
# Remove type:module to avoid issues
npm pkg delete type
npm install better-sqlite3 dotenv drizzle-orm hono superjson @hono/node-server @trpc/server zod jose 2>&1 | tail -10

echo "=== Step 3: Verify ==="
node -e "const db = require('better-sqlite3')('./fde_training.db'); const c = db.prepare('SELECT COUNT(*) as c FROM customers').get(); console.log('Customers: ' + c.c); db.close();" 2>&1

echo "=== Done ==="
