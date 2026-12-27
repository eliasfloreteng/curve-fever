# Build from the repository root: the server runs the browser's own engine.
FROM oven/bun:1.3-alpine
WORKDIR /app
COPY package.json ./
COPY js/config.js js/engine.js js/netcode.js js/
COPY server/*.js server/
USER bun
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --start-interval=1s CMD wget -qO- http://127.0.0.1:8787/health || exit 1
CMD ["bun", "server/index.js"]
