# TerraMetry i en container: API (NestJS) och webb (Next.js) i samma tjänst, som på Render.
# Bygg:  docker build -t terrametry .
# Kör med --init (compose: init: true) så att API och webb stängs snyggt vid omstart.
# Se deploy/produktion/docker-compose.yml och deploy/produktion/PRODUKTION.md

FROM node:22-bookworm-slim AS bygg
WORKDIR /app
RUN npm install -g pnpm@10.28.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    TZ=Europe/Stockholm \
    PORT=3000 \
    OUTBOX_DIR=/data/outbox
WORKDIR /app
COPY --from=bygg --chown=node:node /app /app
RUN mkdir -p /data/outbox && chown -R node:node /data
USER node
EXPOSE 3000
# Hälsokontrollen går genom webben till API:et och databasen (/api/health svarar {"ok":true})
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bash", "deploy/start.sh"]
