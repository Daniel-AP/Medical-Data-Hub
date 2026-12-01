FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json ./apps/api/package.json
RUN npm ci --omit=dev && install -d -m 1777 /raw

COPY infra/analytics/extraction ./infra/analytics/extraction

USER node
CMD ["node", "infra/analytics/extraction/extract-source-batch.ts"]
