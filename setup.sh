#!/bin/bash
# AI FDE 部署脚本 - 在服务器后台运行
cd /home/aihotel/fde-app
export PATH=/home/aihotel/node20/bin:$PATH
: "${APP_SECRET:?APP_SECRET must be set to a random value of at least 32 bytes}"

# 写入日志
exec > setup.log 2>&1

echo "=== 开始安装 $(date) ==="

# 1. 初始化 package.json
cat > package.json << 'JSONEOF'
{"name":"ai-fde-app","version":"1.0.0","main":"boot.js","type":"module"}
JSONEOF

# 2. 安装依赖（后台模式）
echo "[1/3] 安装依赖..."
npm install better-sqlite3 dotenv drizzle-orm hono superjson @hono/node-server @trpc/server zod jose --omit=dev

# 检查安装
if [ ! -d "node_modules/better-sqlite3" ]; then
    echo " better-sqlite3 安装失败，尝试从源码编译..."
    npm install better-sqlite3 --build-from-source
fi

# 3. 配置环境变量
echo "[2/3] 配置环境变量..."
cat > .env << EOF
DATABASE_PATH=/home/aihotel/fde-app/fde_training.db
APP_SECRET=$APP_SECRET
NODE_ENV=production
EOF

# 4. 启动服务
echo "[3/3] 启动服务..."
export DATABASE_PATH=/home/aihotel/fde-app/fde_training.db
export NODE_ENV=production

# 杀掉旧进程
pkill -f boot.js 2>/dev/null || true
sleep 1

nohup node boot.js > app.log 2>&1 &
sleep 3

# 检查是否启动
if pgrep -f boot.js > /dev/null; then
    echo "=== 服务启动成功！ ==="
    echo "访问地址: http://223.76.131.120:3000"
    echo "日志文件: /home/aihotel/fde-app/app.log"
    echo "进程ID: $(pgrep -f boot.js)"
else
    echo "=== 启动失败 ==="
    echo "查看日志: cat /home/aihotel/fde-app/app.log"
fi

echo "=== 完成 $(date) ==="
