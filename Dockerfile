# Two images from one file:
#   docker build --target core -t fraymus-next-core .
#   docker build --target installer -t fraymus-next-installer .
# Node 22.18+ runs the TypeScript directly; there is no build step.

FROM node:22-alpine AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts || npm ci --ignore-scripts
COPY packages ./packages
COPY catalog ./catalog
COPY scripts ./scripts
COPY providers ./providers
ENV NODE_ENV=production

FROM base AS core
RUN mkdir -p /data && chown node:node /data
USER node
ENV FRAYMUS_DATA_DIR=/data
EXPOSE 8380
CMD ["node", "--disable-warning=ExperimentalWarning", "packages/core/src/main.ts"]

FROM base AS installer
# The Docker CLI and the compose plugin only; the daemon stays on the host.
RUN apk add --no-cache docker-cli docker-cli-compose
CMD ["node", "--disable-warning=ExperimentalWarning", "packages/installer/src/main.ts"]
