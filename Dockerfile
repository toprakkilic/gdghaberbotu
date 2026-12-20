FROM node:24-bookworm-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/storage && chown node:node /app/storage

USER node

ENV NODE_ENV=production

CMD ["node", "src/index.js"]
