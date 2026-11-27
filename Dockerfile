# ILC portal API. Built and run by Dokploy.
# On every start it brings the database tables up to date (prisma migrate deploy), then starts the server.
# All settings (database, keys, email ...) come from Dokploy's Environment tab, never from this file.
FROM node:24-bookworm-slim

# Prisma needs OpenSSL; certificates for HTTPS calls (email, AWS, WhatsApp, news).
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Libraries first (cached between builds). The Prisma tool is needed at start for the database update.
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --include=dev --no-audit --no-fund

COPY . .
RUN npx prisma generate

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Dokploy (and Docker) can check the server is up.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["sh", "-c", "npx prisma migrate deploy && node src/index.js"]
