# Caddy with the Cloudflare DNS plugin (Let's Encrypt DNS-01 for an internal-only hostname).
ARG DOCKERHUB_PREFIX=docker.io/
FROM ${DOCKERHUB_PREFIX}library/caddy:2-builder AS builder
RUN xcaddy build --with github.com/caddy-dns/cloudflare

FROM ${DOCKERHUB_PREFIX}library/caddy:2
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
