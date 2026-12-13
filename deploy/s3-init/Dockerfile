# Imagen mínima para los contenedores de inicialización S3 (crear bucket y
# espejar fotos). Solo depende del SDK de AWS ya usado por el backend.
# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY mirror.mjs ./
CMD ["node", "mirror.mjs"]
