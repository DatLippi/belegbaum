FROM node:22-bookworm-slim

# PostgreSQL-Client 17 für Backup/Restore aus der Anwendung. Bookworm liefert nur 15,
# pg_dump muss zur Hauptversion des DB-Servers passen – zu alte Clients können nicht dumpen, deutlich neuere
# brechen den Restore → offizielles PGDG-Repo. Der Client 17 kann auch PostgreSQL 16 (docker-compose.yml) sichern.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" \
      > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 postgresql-client-17 \
 && apt-get purge -y curl && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
# npm ci: installiert exakt den Stand aus package-lock.json und bricht bei Abweichungen ab
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p /app/data && chown node:node /app/data && chmod +x scripts/docker-start.sh

# Build-Kennung (Git-Commit): `BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose build`; das Update-Protokoll hält sie fest
ARG BELEGBAUM_BUILD=
ENV BELEGBAUM_BUILD=$BELEGBAUM_BUILD
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# Anhänge und Backups liegen unter /app/data – als Volume einbinden (siehe docker-compose.yml)
VOLUME ["/app/data"]

# Die Anwendung läuft als Benutzer „node“, nicht als root: Das Start-Skript übergibt
# /app/data (auch ältere Volumes) an „node“ und wechselt dann den Benutzer.
ENTRYPOINT ["/app/scripts/docker-start.sh"]
# Beim Start wird das Schema automatisch angelegt (CREATE TABLE IF NOT EXISTS).
CMD ["node", "src/server.js"]
