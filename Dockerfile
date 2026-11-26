# syntax=docker/dockerfile:1
#   --target api   Node API / worker (same image; the command picks the role)
#   --target web   Caddy serving the built React app and proxying /api

ARG NODE_IMAGE=node:26-slim

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @sitedoctor/api --omit=dev --no-audit --no-fund

# Node 26 runs the TypeScript sources directly: no build step.
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
WORKDIR /app
COPY --from=api-deps /app/node_modules ./node_modules
COPY apps/api/package.json apps/api/
COPY apps/api/src apps/api/src
COPY apps/api/migrations apps/api/migrations
USER node
WORKDIR /app/apps/api
EXPOSE 4001
HEALTHCHECK --interval=15s --timeout=3s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://localhost:4001/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "src/all-in-one.ts", "--api-only"]

FROM ${NODE_IMAGE} AS web-build
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace @sitedoctor/web --no-audit --no-fund
COPY apps/web apps/web
RUN npm run build --workspace @sitedoctor/web

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/web/dist /srv

# ---------- Single container for free hosting (Render) ----------
# Caddy + the all-in-one Node process (API + worker) in one image: one URL, same origin.
# docker build --target render .   (used by render.yaml; see docs/DEPLOY-FREE.md)
FROM ${NODE_IMAGE} AS render
ENV NODE_ENV=production
COPY --from=caddy:2-alpine /usr/bin/caddy /usr/bin/caddy
WORKDIR /app
COPY --from=api-deps /app/node_modules ./node_modules
COPY apps/api/package.json apps/api/
COPY apps/api/src apps/api/src
COPY apps/api/migrations apps/api/migrations
COPY --from=web-build /app/apps/web/dist /srv
COPY deploy/Caddyfile.render /etc/caddy/Caddyfile
COPY --chmod=755 deploy/render-start.sh /usr/local/bin/render-start
USER node
EXPOSE 10000
CMD ["render-start"]
