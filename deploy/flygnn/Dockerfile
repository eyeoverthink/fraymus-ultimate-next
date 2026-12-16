# flygnn's tool interface as a container (step 10). Build it from a checkout of your private repo
# eyeoverthink/flygnn; nothing of flygnn is copied into this repo.
#
#   docker build -f deploy/flygnn/Dockerfile -t ghcr.io/eyeoverthink/flygnn:0.1.0 /path/to/flygnn
#
# flygnn has no dependencies. One writer per state file: the state lives in /data/state.json, and
# the server keeps the lock beside it. It listens on the app network only (no host port).
FROM node:22.18-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
# benchNetwork() reads the bench links when there is no state file yet
COPY bench/emoji-map.json ./bench/emoji-map.json
USER node
EXPOSE 4183
CMD ["node", "src/server.js", "--http", "4183", "--host", "0.0.0.0", "--state", "/data/state.json"]
