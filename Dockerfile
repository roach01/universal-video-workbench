FROM node:22.18.0-bookworm-slim AS node-base

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates openssl ffmpeg \
  && rm -rf /var/lib/apt/lists/*

FROM node-base AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.5.2 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/contracts/package.json packages/contracts/package.json
RUN pnpm install --frozen-lockfile

COPY . .
ENV VITE_API_BASE_URL=/api/v1
RUN pnpm build

FROM node-base AS runtime

ENV NODE_ENV=production
ENV SERVER_RUNTIME=docker
ENV SERVER_DATA_DIR=/app/data
ENV API_HOST=0.0.0.0
ENV API_PORT=55001
WORKDIR /app

COPY --from=build /app /app
EXPOSE 55001

CMD ["sh", "-c", "node apps/api/dist/bootstrap-runtime.js && node apps/api/dist/main.js"]

FROM caddy:2.10.2-alpine AS web

COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
EXPOSE 55000
