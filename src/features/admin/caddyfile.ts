/**
 * Caddy's configuration, written by the app from the Address and HTTPS settings (decision 25).
 * Pure, so it's unit tested and checked with `caddy adapt`; site-setup.ts writes it where Caddy
 * watches (caddy run --watch reloads it within a second).
 */

/** Where Caddy sees the config folder (compose.yaml mounts it read-only there). */
export const CADDY_LIVE_DIR = "/etc/caddy/live";
/** Caddy's own CA root, served so PCs can install it (internal certificates only). */
export const ROOT_CA_PATH = "/ithub-root-ca.crt";

export type TlsMode = "none" | "cloudflare" | "custom" | "internal";

export interface CaddyInput {
  host: string;
  tls: TlsMode;
  acmeEmail?: string;
  /**
   * Plain HTTP to other names or IP addresses redirects to https://host. Off until setup is
   * finished, so nobody is locked out while DNS or the certificate isn't there yet.
   */
  redirectHttp: boolean;
}

const APP = `(app) {
	encode zstd gzip
	request_body {
		max_size 60MB
	}

	# Phase 4 adds the public Teams bot path (/api/teams/messages) here.

	reverse_proxy web:3000 {
		header_up X-Request-Id {http.request.uuid}
	}

	log {
		output stdout
		format json
	}
}`;

const ROOT_CA = `	handle ${ROOT_CA_PATH} {
		root * /data/caddy/pki/authorities/local
		rewrite * /root.crt
		header Content-Type application/x-x509-ca-cert
		file_server
	}`;

function tlsDirective(i: CaddyInput): string {
  switch (i.tls) {
    case "cloudflare":
      // DNS challenge: the name resolves only internally, so Let's Encrypt can't reach it over HTTP.
      return `	tls ${i.acmeEmail ? `${i.acmeEmail} ` : ""}{
		dns cloudflare {file.${CADDY_LIVE_DIR}/cloudflare_api_token}
		resolvers 1.1.1.1 1.0.0.1
	}`;
    case "custom":
      return `	tls ${CADDY_LIVE_DIR}/cert.pem ${CADDY_LIVE_DIR}/key.pem`;
    case "internal":
      return "\ttls internal";
    default:
      return "";
  }
}

export function renderCaddyfile(i: CaddyInput): string {
  const head = `# Written by IT Hub from Admin → Address and HTTPS. Don't edit: every save replaces it.
{
	servers {
		# Only Caddy's own view of the client counts; client-sent X-Forwarded-For is replaced.
		client_ip_headers X-Forwarded-For
	}
}

${APP}
`;
  const https = i.tls !== "none" && i.host !== "";
  if (!https) {
    return `${head}
# No HTTPS yet: plain HTTP, any name or IP address.
:80 {
	import app
}
`;
  }
  const rootCa = i.tls === "internal" ? `${ROOT_CA}\n` : "";
  return `${head}
${i.host} {
${tlsDirective(i)}
${rootCa}	import app
}

# Plain HTTP to ${i.host} redirects to HTTPS automatically. Other names and IP addresses:
:80 {
${rootCa}${i.redirectHttp ? `	redir https://${i.host}{uri} permanent` : "\timport app"}
}
`;
}
