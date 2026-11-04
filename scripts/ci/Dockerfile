FROM node:24-bookworm@sha256:e7add2a490bb17d97b485b8641bd88455fff7839ade0f5eba493c3508124d413

# Preparation downloads only. No repository code or dependency lifecycle runs.
RUN npm install --global pnpm@9.15.9 --ignore-scripts
WORKDIR /dependencies
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers
RUN pnpm exec playwright install --with-deps chromium

# Runtime source is mounted read-only, not embedded with credentials or data.
WORKDIR /scratch
