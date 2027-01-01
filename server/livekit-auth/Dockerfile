# Keep package managers and the compiler out of every runtime layer.
FROM docker.io/node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS toolchain
WORKDIR /app
COPY package.json package-lock.json ./

FROM toolchain AS build
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json .
COPY src ./src
RUN npm run build

FROM toolchain AS production-deps
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Match the Node binary's musl ABI and the existing secrets volume UID/GID.
FROM docker.io/alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache --upgrade libstdc++ libatomic ca-certificates-bundle \
      'busybox>=1.38.0-r12' 'busybox-binsh>=1.38.0-r12' 'ssl_client>=1.38.0-r12' \
    && addgroup -S -g 1000 node \
    && adduser -S -D -u 1000 -G node node
COPY --from=toolchain /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production
COPY --chmod=0644 package.json ./
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
EXPOSE 8088
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8088/health || exit 1
CMD ["node", "dist/index.js"]
