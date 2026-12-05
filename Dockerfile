FROM node:22-slim AS app
LABEL io.modelcontextprotocol.server.name="io.github.anvilnine/artifacts"
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 3000
VOLUME /data
CMD ["node", "server.js"]

FROM app AS android
RUN apt-get update \
    && apt-get install -y --no-install-recommends default-jre-headless \
    && rm -rf /var/lib/apt/lists/*

FROM app AS runtime
