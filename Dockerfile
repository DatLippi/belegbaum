FROM node:22-bookworm-slim

# PostgreSQL client 17 for backup/restore from the application. Bookworm only has 15,
# pg_dump has to match the major version of the database server – clients that are too old cannot dump, much newer ones
# break the restore → official PGDG repository. Client 17 can also back up PostgreSQL 16 (docker-compose.yml).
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
# npm ci: installs exactly the state of package-lock.json and aborts on deviations
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p /app/data && chown node:node /app/data && chmod +x scripts/docker-start.sh

# Build identifier (Git commit): `BELEGBAUM_BUILD=$(git rev-parse --short HEAD) docker compose build`; the update log records it
ARG BELEGBAUM_BUILD=
ENV BELEGBAUM_BUILD=$BELEGBAUM_BUILD
ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

# Attachments and backups are in /app/data – mount it as a volume (see docker-compose.yml)
VOLUME ["/app/data"]

# The application runs as the user "node", not as root: the start script hands
# /app/data (older volumes too) over to "node" and then switches the user.
ENTRYPOINT ["/app/scripts/docker-start.sh"]
# The schema is created automatically on start (CREATE TABLE IF NOT EXISTS).
CMD ["node", "src/server.js"]
