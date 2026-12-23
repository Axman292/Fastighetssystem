# Nattlig säkerhetskopia och återläsningsprov för driften på Render (se backup-jobb.sh).
# Samma huvudversion av PostgreSQL som databasen i render.yaml.
FROM postgres:17
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates gnupg rclone && rm -rf /var/lib/apt/lists/*
WORKDIR /jobb
COPY deploy/produktion/backup.sh deploy/produktion/aterstall-prov.sh produktion/
COPY deploy/render/backup-jobb.sh ./
ENTRYPOINT []
CMD ["bash", "/jobb/backup-jobb.sh"]
