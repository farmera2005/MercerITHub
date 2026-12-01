# Caddy with the Cloudflare DNS plugin (Let's Encrypt DNS-01 for an internal-only hostname).
# Like the app build, it honours an HTTPS proxy and an extra CA (build secret "extra_ca", for a
# firewall that inspects TLS); neither ends up in the image.
ARG DOCKERHUB_PREFIX=docker.io/
FROM ${DOCKERHUB_PREFIX}library/caddy:2-builder AS builder
ARG HTTPS_PROXY=
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -s /run/secrets/extra_ca ]; then \
      cat /etc/ssl/certs/ca-certificates.crt /run/secrets/extra_ca > /tmp/ca-bundle.pem; \
      export SSL_CERT_FILE=/tmp/ca-bundle.pem; \
    fi; \
    xcaddy build --with github.com/caddy-dns/cloudflare

FROM ${DOCKERHUB_PREFIX}library/caddy:2
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
COPY Caddyfile /etc/caddy/Caddyfile
