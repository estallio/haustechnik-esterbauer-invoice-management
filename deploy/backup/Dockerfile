# syntax=docker/dockerfile:1
# Build context: repository root (see docker-compose.yml).
# The client version must be at least the server's major version (`db` in docker-compose.yml): bump both together.
FROM debian:trixie-slim

# openssh-client: for copying backups to another server in hooks/after-backup.sh.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 rsync openssh-client ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY --chmod=755 deploy/backup/backup.sh /usr/local/bin/backup

ENTRYPOINT ["backup"]
CMD ["schedule"]
