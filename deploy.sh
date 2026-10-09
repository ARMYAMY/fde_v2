#!/bin/bash
set -e

echo "========================================"
echo "  AI FDE 客户培训作战台 - 部署脚本"
echo "========================================"

# 配置
APP_DIR="/home/aihotel/fde-app"
NODE_DIR="/home/aihotel/node20"
DB_PATH="$APP_DIR/fde_training.db"
PORT=3000
: "${APP_SECRET:?APP_SECRET must be set to a random value of at least 32 bytes}"
if [ "$(printf %s "$APP_SECRET" | wc -c)" -lt 32 ]; then
    echo "APP_SECRET must be at least 32 bytes" >&2
    exit 1
fi
case "$APP_SECRET" in
    fde-training-secret|fde-training-secret-*)
        echo "APP_SECRET uses a forbidden historical default" >&2
        exit 1
        ;;
esac

# 设置 PATH
export PATH="$NODE_DIR/bin:$PATH"

cd "$APP_DIR"

echo ""
echo "[1/6] 检查 Node.js..."
node --version
npm --version

echo ""
echo "[2/6] 安装依赖..."
npm install --omit=dev --no-save better-sqlite3 dotenv drizzle-orm hono superjson @hono/node-server @trpc/server zod jose 2>&1 | tail -5

echo ""
echo "[3/6] 检查 better-sqlite3..."
if [ -d "node_modules/better-sqlite3" ]; then
    echo "better-sqlite3 安装成功"
else
    echo "better-sqlite3 安装失败，尝试重新安装..."
    npm install better-sqlite3 --build-from-source 2>&1 | tail -5
fi

echo ""
echo "[4/6] 检查数据库..."
if [ ! -f "$DB_PATH" ]; then
    echo "数据库文件不存在，正在初始化..."
    export DATABASE_PATH="$DB_PATH"
    node -e "
const Database = require('better-sqlite3');
const db = new Database('$DB_PATH');
db.exec(\`
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, display_name TEXT, role TEXT NOT NULL DEFAULT 'user', created_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, industry TEXT, summary TEXT, data TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'upload', created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS poc_scenarios (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, name TEXT NOT NULL, goal TEXT, success_criteria TEXT NOT NULL DEFAULT '[]', steps TEXT NOT NULL DEFAULT '[]', key_points TEXT NOT NULL DEFAULT '[]', likely_questions TEXT NOT NULL DEFAULT '[]', created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS pain_points (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, pain TEXT NOT NULL, impact TEXT, urgency TEXT NOT NULL DEFAULT 'medium', evidence_quote TEXT, evidence_conclusion TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS ai_opportunities (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, scenario TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'explicit', priority TEXT NOT NULL DEFAULT 'P1', value TEXT, difficulty TEXT, risk TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS talk_tracks (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, scene TEXT, script TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'value_guidance', intent TEXT, risk TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS faq_items (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT NOT NULL, risk TEXT NOT NULL DEFAULT 'low', needs_internal_confirmation INTEGER NOT NULL DEFAULT 0, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS risk_items (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, risk TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'medium', category TEXT NOT NULL DEFAULT 'general', mitigation TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS stakeholders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, role TEXT NOT NULL, speaker TEXT, influence TEXT NOT NULL DEFAULT 'medium', attitude TEXT, concerns TEXT NOT NULL DEFAULT '[]', evidence_quote TEXT, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
CREATE TABLE IF NOT EXISTS open_questions (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, question TEXT NOT NULL, created_at INTEGER DEFAULT (unixepoch()), updated_at INTEGER DEFAULT (unixepoch()));
\`);
db.close();
console.log('Database initialized!');
"
else
    echo "数据库文件已存在"
fi

echo ""
echo "[5/6] 配置环境变量..."
cat > .env << EOF
DATABASE_PATH=$DB_PATH
APP_SECRET=$APP_SECRET
NODE_ENV=production
EOF
echo "环境变量已写入 .env"

echo ""
echo "[6/6] 启动服务..."
echo ""
echo "========================================"
echo "  部署完成！"
echo "========================================"
echo ""
echo "应用地址: http://223.76.131.120:3000"
echo "数据库:   $DB_PATH"
echo ""
echo "启动命令:"
echo "  cd $APP_DIR && export PATH=\"/home/aihotel/node20/bin:\$PATH\" && nohup node boot.js > app.log 2>&1 &"
echo ""
echo "查看日志:"
echo "  tail -f $APP_DIR/app.log"
echo ""
echo "停止服务:"
echo "  pkill -f boot.js"
echo ""

# 直接启动
export DATABASE_PATH="$DB_PATH"
export APP_SECRET="$APP_SECRET"
export NODE_ENV="production"
nohup node boot.js > app.log 2>&1 &
sleep 3
echo "服务已启动，PID: $!"
echo "日志: tail -f $APP_DIR/app.log"
