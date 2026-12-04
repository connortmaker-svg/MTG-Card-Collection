# Stage 1: Build React + TypeScript frontend (skip Electron binary download)
FROM node:20-slim AS builder
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json tsconfig.app.json tsconfig.node.json vite.config.ts ./
COPY src ./src
RUN npm run build

# Stage 2: Minimal production runtime (Express API + built static frontend)
FROM node:20-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
ENV HOST=0.0.0.0
ENV PORT=3456

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server ./server
COPY --from=builder /app/dist ./dist

# Mount a persistent volume here on Render / Railway / Fly.io / Docker
ENV VAULT_DATA_DIR=/var/data
RUN mkdir -p /var/data

EXPOSE 3456
CMD ["node", "server/index.js", "--prod"]
