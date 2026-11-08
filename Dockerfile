# syntax=docker/dockerfile:1
#
# NOT YET BUILT. This file was written on a computer whose disk was too full to run Docker, so it has
# never been executed. Expect to fix small things the first time.
#
# One file, four targets: api, worker, web (docker-compose.yml picks them with `target:`).
# The Node apps are bundled with esbuild into a single file each, so the runtime images contain only
# production dependencies and no TypeScript.

FROM node:20-alpine AS base
WORKDIR /app
# Only the manifests first, so `npm ci` stays cached until a dependency changes.
COPY package.json package-lock.json .npmrc ./
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/

# ---- build: install everything and build api, worker and web
FROM base AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY scripts scripts
COPY packages packages
COPY apps apps
RUN npm run build

# ---- deps: production dependencies only (the bundles inline our own packages)
FROM base AS deps
RUN npm ci --omit=dev --ignore-scripts --workspace=@faro/api --workspace=@faro/worker

# ---- api
FROM node:20-alpine AS api
ENV NODE_ENV=production \
    PORT=8787 \
    FARO_MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps/api/dist ./dist
COPY packages/db/migrations ./migrations
USER node
EXPOSE 8787
CMD ["node", "dist/main.js"]

# ---- worker
FROM node:20-alpine AS worker
ENV NODE_ENV=production \
    WORKER_METRICS_PORT=9100 \
    FARO_MIGRATIONS_DIR=/app/migrations
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/apps/worker/dist ./dist
COPY packages/db/migrations ./migrations
USER node
EXPOSE 9100
CMD ["node", "dist/main.js"]

# ---- web: static files behind nginx, which also proxies /api, /docs to the api container
FROM nginx:1.27-alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
