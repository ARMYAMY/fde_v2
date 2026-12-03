FROM node:24-bookworm@sha256:e7add2a490bb17d97b485b8641bd88455fff7839ade0f5eba493c3508124d413

# Networked preparation downloads only; lifecycle compilation below is offline.
RUN npm install --global pnpm@9.15.9 --ignore-scripts
# Caddy for the offline Linux gateway rehearsal. Verify the upstream release archive.
RUN curl -fsSL --retry 3 https://github.com/caddyserver/caddy/releases/download/v2.10.2/caddy_2.10.2_linux_amd64.tar.gz -o /tmp/caddy.tgz \
 && echo '747df7ee74de188485157a383633a1a963fd9233b71fbb4a69ddcbcc589ce4e2cc82dacf5dbbe136cb51d17e14c59daeb5d9bc92487610b0f3b93680b2646546  /tmp/caddy.tgz' | sha512sum -c - \
 && tar -xOf /tmp/caddy.tgz caddy > /usr/local/bin/caddy && chmod 755 /usr/local/bin/caddy
WORKDIR /dependencies
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --ignore-scripts
ENV PLAYWRIGHT_BROWSERS_PATH=/browsers
RUN pnpm exec playwright install --with-deps chromium
RUN apt-get update && apt-get install -y --no-install-recommends iproute2

# Cache only a fixed dependency build, never application source or test results.
# BuildKit disables networking for compilation; no runner secrets are mounted.
COPY scripts/ci/native-cache.mjs /ci/native-cache.mjs
RUN --network=none timeout --kill-after=10s 240s env -i PATH=/usr/local/bin:/usr/bin:/bin \
    HOME=/tmp TMPDIR=/tmp npm_config_cache=/tmp/npm-cache \
    npm_config_build_from_source=true npm_config_nodedir=/usr/local \
    npm rebuild better-sqlite3 --offline \
 && node /ci/native-cache.mjs write /dependencies/native-build.json

# Runtime source is mounted read-only, not embedded with credentials or data.
WORKDIR /scratch
