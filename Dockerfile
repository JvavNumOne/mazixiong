FROM node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM dependencies AS web-build
COPY vite.config.mjs ./
COPY public ./public
RUN npm run build

FROM caddy:2-alpine AS web
COPY --from=web-build /app/dist /srv
COPY deploy/Caddyfile /etc/caddy/Caddyfile

FROM node:24-bookworm-slim AS api
ENV NODE_ENV=production API_HOST=0.0.0.0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY apps ./apps
COPY db ./db
COPY public ./public
COPY server.mjs codex.mjs demo.mjs writing-cycle.mjs companion-output.mjs ./
USER node
CMD ["node","apps/api.mjs"]
