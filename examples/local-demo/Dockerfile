# The app and the sample files, without anything else that lies in this folder. The list is in
# Dockerfile.dockerignore.
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
CMD ["node", "server.js"]
