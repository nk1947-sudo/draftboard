# Runs Draftboard as a long-lived Node process (the alternative to the Vercel deployment).
FROM node:25-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:25-alpine
ENV NODE_ENV=production PORT=3000 DATABASE_FILE=/data/draftboard.db
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js ./
COPY src ./src
COPY web ./web
# The SQLite file lives on a volume so it survives container replacement.
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/ready || exit 1
CMD ["node", "server.js"]
