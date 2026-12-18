FROM postgres:18-bookworm
RUN apt-get update \
 && apt-get install -y --no-install-recommends awscli ca-certificates gzip \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /backup
COPY backup.sh /backup/backup.sh
RUN chmod 0755 /backup/backup.sh
USER postgres
ENTRYPOINT ["/backup/backup.sh"]
