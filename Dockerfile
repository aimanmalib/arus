# Arus: one image, two processes (deploy/compose.yaml): the page + sequencer, and the watchtower. Built by
# deploy/deploy.sh from a clean `git archive` of HEAD, so untracked files (state/, keys) never reach the image.
FROM node:22-alpine
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 CI=true
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile && pnpm store prune
COPY src ./src
COPY scripts/lib-accounts.ts scripts/lib-chain.ts scripts/lib-evm.ts ./scripts/
COPY web ./web
COPY config ./config
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "--import", "tsx", "src/node/server.ts"]
