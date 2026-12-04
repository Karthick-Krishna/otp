FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY services/workers/package.json services/workers/tsconfig.json ./services/workers/

RUN npm ci --workspace=@otp-platform/shared --workspace=@otp-platform/workers --include-workspace-root

COPY packages/shared/src ./packages/shared/src
COPY services/workers/src ./services/workers/src

RUN npm --workspace=@otp-platform/shared run build && npm --workspace=@otp-platform/workers run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S app && adduser -S app -G app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/services/workers/package.json ./services/workers/
COPY --from=builder /app/services/workers/dist ./services/workers/dist

USER app
EXPOSE 4300
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4300/healthz || exit 1

CMD ["node", "services/workers/dist/index.js"]
