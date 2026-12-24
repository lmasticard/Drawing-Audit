# Multi-stage production Dockerfile for self-hosting Drawing Audit
# Build stage: installs dependencies and compiles the Vite frontend bundle
FROM node:22-alpine AS builder

WORKDIR /app

# Optional build-time public client flags (never pass private secrets as build args)
ARG VITE_ENABLE_GOOGLE_DRIVE=false
ARG VITE_DEFAULT_DRIVE_FOLDER_ID=""
ARG VITE_DEFAULT_DRIVE_FOLDER_NAME=""
ENV VITE_ENABLE_GOOGLE_DRIVE=$VITE_ENABLE_GOOGLE_DRIVE
ENV VITE_DEFAULT_DRIVE_FOLDER_ID=$VITE_DEFAULT_DRIVE_FOLDER_ID
ENV VITE_DEFAULT_DRIVE_FOLDER_NAME=$VITE_DEFAULT_DRIVE_FOLDER_NAME

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

# Runtime stage: minimal Node 22 image running as non-root user
FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

# Copy server runtime, compiled frontend bundle, runtime TypeScript modules, and JSON rulebooks
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/src/data ./src/data
COPY --from=builder /app/src/constants ./src/constants
COPY --from=builder /app/src/utils ./src/utils
COPY --from=builder /app/src/types ./src/types
COPY --from=builder /app/src/lib ./src/lib

RUN chown -R node:node /app
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
