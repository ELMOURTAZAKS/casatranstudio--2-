# ── Stage 1: install all deps (tsx needs devDependencies to run TS) ───────────
FROM node:22-alpine AS deps

WORKDIR /app

COPY package.json package-lock.json* ./
# Full install including devDependencies (tsx is a devDependency)
RUN npm ci --no-audit --no-fund

# ── Stage 2: runtime ──────────────────────────────────────────────────────────
# We keep all node_modules from stage 1 because tsx (the TS runner) is needed
# at runtime. The win here is a clean, reproducible image without build leftovers.
FROM node:22-alpine

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY tsconfig.json ./
COPY src/shared ./src/shared
COPY src/server ./src/server
COPY ml_service/artifacts ./ml_service/artifacts

ENV NODE_ENV=production
ENV SIMULATOR_PORT=3001
ENV DISABLE_AUTO_FASTAPI=1

EXPOSE 3001

CMD ["./node_modules/.bin/tsx", "src/server/simulatorWorker.ts"]
