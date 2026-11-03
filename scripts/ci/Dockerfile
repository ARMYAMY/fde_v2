FROM node:24-bookworm

# Preparation downloads only. No repository code or dependency lifecycle runs.
RUN npm install --global pnpm@9.15.9 --ignore-scripts
WORKDIR /dependencies
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts

# Runtime source is mounted read-only, not embedded with credentials or data.
WORKDIR /scratch
