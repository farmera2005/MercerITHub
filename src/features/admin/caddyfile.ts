/**
 * Caddy's configuration, written by the app from the Address and HTTPS settings (decision 25).
 * Pure, so it's unit tested and checked with `caddy adapt`; site-setup.ts writes it where Caddy
 * watches (caddy run --watch reloads it within a second).
 */

/** Where Caddy sees the config folder (compose.yaml mounts it read-only there). */
export const CADDY_LIVE_DIR = "/etc/caddy/live";
/** Caddy's own CA root, served so PCs can install it (internal certificates only). */
export const ROOT_CA_PATH = "/ithub-root-ca.crt";
/**
 * The Cloudflare Tunnel's way in (decision 44): what the public hostname's service is in the
 * Cloudflare dashboard. Only the connector container can reach it; it isn't published.
 */
export const TUNNEL_PORT = 8080;
export const TUNNEL_SERVICE_URL = `http://caddy:${TUNNEL_PORT}`;

export type TlsMode = "none" | "custom" | "internal";

export interface CaddyInput {
  host: string;
  tls: TlsMode;
  /**
   * Plain HTTP to other names or IP addresses redirects to https://host. Off until setup is
   * finished, so nobody is locked out while DNS or the certificate isn't there yet.
   */
  redirectHttp: boolean;
  /** The Cloudflare Tunnel is on, for this internet address: add its listener (Admin → Remote access). */
  tunnelHost?: string;
}

const APP = `(app) {
	encode zstd gzip
	request_body {
		max_size 60MB
	}

	# Requests from Cloudflare belong on the tunnel's listener, which serves only the internet
	# address and passes on the visitor's own address and https.
	@cloudflare expression {header.Cf-Ray} != "" || {header.Cf-Connecting-Ip} != ""
	respond @cloudflare "Cloudflare Tunnel: point the public hostname at ${TUNNEL_SERVICE_URL} (IT Hub, Admin, Remote access)." 421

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

/**
 * The Cloudflare Tunnel's listener (Admin → Remote access, decision 44): the connector sends the
 * internet address's requests here. Cloudflare Access, set up in the Cloudflare dashboard, signs
 * people in before they reach it.
 */
function tunnelBlock(host: string): string {
  return `
# Cloudflare Tunnel (Admin → Remote access): the connector sends ${host}'s requests here.
http://:${TUNNEL_PORT} {
	encode zstd gzip
	request_body {
		max_size 60MB
	}

	# Only the internet address set in IT Hub; another hostname routed to this tunnel is refused.
	@otherHost not host ${host}
	respond @otherHost "This hostname isn't IT Hub's internet address (${host}). Make them the same in IT Hub (Admin, Remote access) or in the tunnel's route in Cloudflare." 421

	@plainHttp header X-Forwarded-Proto http
	redir @plainHttp https://{host}{uri} permanent

	reverse_proxy web:3000 {
		header_up X-Request-Id {http.request.uuid}
		# The visitor's own address as Cloudflare saw it (break-glass and the audit log use it).
		header_up X-Forwarded-For {http.request.header.Cf-Connecting-Ip}
		header_up X-Forwarded-Proto https
	}

	log {
		output stdout
		format json
	}
}
`;
}

function tlsDirective(i: CaddyInput): string {
  switch (i.tls) {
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
  const tunnel = i.tunnelHost ? tunnelBlock(i.tunnelHost) : "";
  if (!https) {
    return `${head}
# No HTTPS yet: plain HTTP, any name or IP address.
:80 {
	import app
}
${tunnel}`;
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
${tunnel}`;
}
