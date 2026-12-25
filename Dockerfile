FROM node:22-slim AS app
LABEL io.modelcontextprotocol.server.name="io.github.anvilnine/artifacts"
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
# Node's compiled code, made once here so no start has to make it. Nothing needs to write to it.
ENV NODE_COMPILE_CACHE=/app/.compile-cache
# Node writes these files for their owner only, so let other users read them.
RUN node scripts/warm-compile-cache.mjs && chmod -R a+rX,a-w /app/.compile-cache
EXPOSE 3000
VOLUME /data
CMD ["node", "server.js"]

FROM app AS android
RUN apt-get update \
    && apt-get install -y --no-install-recommends default-jre-headless \
    && rm -rf /var/lib/apt/lists/*

# Automatic preview images: Chromium screenshots each html, jsx, tsx, md, bpmn or zip publish.
# The fonts package gives pages that name no web font something other than empty boxes.
FROM app AS previews
RUN apt-get update \
    && apt-get install -y --no-install-recommends chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/*
ENV PREVIEW_CHROMIUM=/usr/bin/chromium

FROM app AS runtime
