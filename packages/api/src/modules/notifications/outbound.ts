import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

/**
 * Sends an alert to an address a customer typed (a Slack or webhook
 * destination). That is a request we make on someone else's word, so it is
 * fenced: HTTPS only, no credentials in the URL, the name resolved once and
 * every address it resolves to must be public, the connection pinned to the
 * address that was checked (a second lookup cannot answer differently), no
 * redirect followed, a short timeout, and the answer's body discarded past a
 * small cap. Nothing of the URL is logged: its path is a secret.
 */

/** The most one send may take, from connecting to the last byte of the answer. */
const TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 16 * 1024;

/** Addresses that are never a customer's server on the internet. */
const forbidden = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, broadcast
] as const) {
  forbidden.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["64:ff9b::", 96], // NAT64: an IPv4 address in disguise
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
] as const) {
  forbidden.addSubnet(network, prefix, "ipv6");
}

/** Whether an address is one a destination may be: public, v4 or v6 (an IPv4-mapped v6 is judged as its v4). */
export const isPublicAddress = (address: string) => {
  const family = isIP(address);
  if (family === 4) return !forbidden.check(address, "ipv4");
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    return mapped?.[1]
      ? !forbidden.check(mapped[1], "ipv4")
      : !forbidden.check(address, "ipv6");
  }
  return false;
};

export type OutboundRefusal =
  | "not_https"
  | "has_credentials"
  | "not_public"
  | "unresolvable";

/** The URL as a destination may have it, or why not. Checks the shape only: the address is checked at each send. */
export const checkDestinationUrl = (
  value: string,
): { url: URL } | { refusal: OutboundRefusal } => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { refusal: "unresolvable" };
  }
  if (url.protocol !== "https:") return { refusal: "not_https" };
  if (url.username || url.password) return { refusal: "has_credentials" };
  // a literal address must be public; a name is resolved when sending
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicAddress(host)) return { refusal: "not_public" };
  return { url };
};

export type SendResult =
  | { isDelivered: true; status: number }
  | {
      isDelivered: false;
      reason: OutboundRefusal | "timeout" | "refused" | "status";
      status?: number;
    };

/** How a name is resolved and a request made: replaced in tests, which have no public server. */
export interface Transport {
  resolve: (hostname: string) => Promise<{ address: string; family: number }[]>;
  post: (input: {
    url: URL;
    address: string;
    family: number;
    body: string;
    headers: Record<string, string>;
  }) => Promise<number>;
}

const post: Transport["post"] = ({ url, address, family, body, headers }) =>
  new Promise((resolve, reject) => {
    const req = request(
      {
        protocol: "https:",
        hostname: url.hostname,
        port: url.port || 443,
        path: `${url.pathname}${url.search}`,
        method: "POST",
        headers: { ...headers, "content-length": Buffer.byteLength(body) },
        // the address that was checked, whatever a second lookup would say
        lookup: (_hostname, _options, callback) =>
          callback(null, [{ address, family }]),
        timeout: TIMEOUT_MS,
        // one connection per send: nothing of one customer's reuse reaches another
        agent: false,
      },
      (res) => {
        let received = 0;
        res.on("data", (chunk: Buffer) => {
          received += chunk.length;
          if (received > MAX_RESPONSE_BYTES) res.destroy();
        });
        res.on("close", () => resolve(res.statusCode ?? 0));
        // a reply cut short by the deadline is a timeout, not the status it began with
        res.on("error", (cause) => reject(cause));
      },
    );
    // the whole request, connection to last byte: a server that answers a byte at a time is cut too
    const deadline = setTimeout(
      () => req.destroy(new Error("timeout")),
      TIMEOUT_MS,
    );
    req.on("close", () => clearTimeout(deadline));
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end(body);
  });

export const defaultTransport: Transport = {
  resolve: (hostname) => lookup(hostname, { all: true }),
  post,
};

/** POSTs a JSON body to a destination, fenced as above. A redirect is an answer, not followed: only 2xx is delivered. */
export const sendOutbound = async (
  destination: string,
  body: string,
  headers: Record<string, string> = {},
  transport: Transport = defaultTransport,
): Promise<SendResult> => {
  const checked = checkDestinationUrl(destination);
  if ("refusal" in checked) {
    return { isDelivered: false, reason: checked.refusal };
  }
  const host = checked.url.hostname.replace(/^\[|\]$/g, "");
  let addresses: { address: string; family: number }[];
  try {
    addresses = isIP(host)
      ? [{ address: host, family: isIP(host) }]
      : await transport.resolve(host);
  } catch {
    return { isDelivered: false, reason: "unresolvable" };
  }
  const [first] = addresses;
  // every address the name has must be public: one private answer among them is a way in
  if (!first || !addresses.every((item) => isPublicAddress(item.address))) {
    return {
      isDelivered: false,
      reason: first ? "not_public" : "unresolvable",
    };
  }
  try {
    const status = await transport.post({
      url: checked.url,
      address: first.address,
      family: first.family,
      body,
      headers: { "content-type": "application/json", ...headers },
    });
    return status >= 200 && status < 300
      ? { isDelivered: true, status }
      : { isDelivered: false, reason: "status", status };
  } catch (error) {
    return {
      isDelivered: false,
      reason:
        error instanceof Error && error.message === "timeout"
          ? "timeout"
          : "refused",
    };
  }
};
