# Two images from one file:
#   docker build --target core -t fraymus-next-core .
#   docker build --target installer -t fraymus-next-installer .
# Node 22.18+ runs the TypeScript directly. Only the web shell is built (step 11), in its own stage.
# Everything downloaded is pinned (step 14): the base image and the Docker CLI images by digest, and the
# npm packages by package-lock.json. To move to newer ones, change the digests here on purpose.
ARG NODE_IMAGE=node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ARG DOCKER_CLI_IMAGE=docker:28.5.2-cli@sha256:625d9431a9f54c5a2bc90f24f0e1c3d55b1349fd857dd85035f98c2c9acbdd4d
ARG COMPOSE_IMAGE=docker/compose-bin:v2.40.3@sha256:e39da8206cc48c6e2c99ce371935eef9d7eff7db600a993fd357de8b75621edf

FROM ${DOCKER_CLI_IMAGE} AS dockercli
FROM ${COMPOSE_IMAGE} AS compose

FROM ${NODE_IMAGE} AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY packages ./packages
COPY scripts ./scripts
RUN npm run build:web

FROM ${NODE_IMAGE} AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts || npm ci --ignore-scripts
COPY packages ./packages
COPY catalog ./catalog
COPY scripts ./scripts
COPY providers ./providers
ENV NODE_ENV=production

FROM base AS core
COPY --from=web /app/packages/web/dist ./packages/web/dist
RUN mkdir -p /data && chown node:node /data
USER node
ENV FRAYMUS_DATA_DIR=/data
EXPOSE 8380
CMD ["node", "--disable-warning=ExperimentalWarning", "packages/core/src/main.ts"]

FROM base AS installer
# The Docker CLI and the compose plugin only, from their pinned images; the daemon stays on the host.
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=compose /docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
CMD ["node", "--disable-warning=ExperimentalWarning", "packages/installer/src/main.ts"]
