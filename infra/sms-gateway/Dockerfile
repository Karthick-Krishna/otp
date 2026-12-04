FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY services/sms-gateway/package.json services/sms-gateway/tsconfig.json ./services/sms-gateway/

RUN npm ci --workspace=@otp-platform/shared --workspace=@otp-platform/sms-gateway --include-workspace-root

COPY packages/shared/src ./packages/shared/src
COPY services/sms-gateway/src ./services/sms-gateway/src

RUN npm --workspace=@otp-platform/shared run build && npm --workspace=@otp-platform/sms-gateway run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup -S app && adduser -S app -G app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared/package.json ./packages/shared/
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/services/sms-gateway/package.json ./services/sms-gateway/
COPY --from=builder /app/services/sms-gateway/dist ./services/sms-gateway/dist

USER app
EXPOSE 4200
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4200/healthz || exit 1

CMD ["node", "services/sms-gateway/dist/server.js"]
