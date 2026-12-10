FROM node:24-bookworm-slim

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV ONNXRUNTIME_NODE_INSTALL=skip
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/embeddings/package.json packages/embeddings/package.json
RUN npm ci

COPY tsconfig.node.json ./
COPY apps/ apps/
COPY packages/ packages/
COPY db/migrations/ db/migrations/
RUN API_ORIGIN=http://api:4000 npm run build && npm prune --omit=dev

ENV NODE_ENV=production
RUN mkdir -p /var/cache/virallens/embeddings \
    && chown -R node:node /app/apps/web/.next /var/cache/virallens/embeddings
USER node
