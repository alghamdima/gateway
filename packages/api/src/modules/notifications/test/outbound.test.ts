import { describe, expect, it } from "vitest";

import {
  checkDestinationUrl,
  isPublicAddress,
  sendOutbound,
} from "../outbound";
import { decryptSecret, encryptSecret } from "../secrets";

import type { Transport } from "../outbound";

// The fence around a request to an address a customer typed, and the encryption of what a destination
// keeps. No network: the transport is replaced.

/** A transport that resolves every name to `addresses` and answers `status`, recording what it was asked. */
const transportTo = (addresses: string[], status = 200) => {
  const posts: {
    address: string;
    host: string;
    headers: Record<string, string>;
  }[] = [];
  const transport: Transport = {
    resolve: async () =>
      addresses.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      })),
    post: async ({ url, address, headers }) => {
      posts.push({ address, host: url.hostname, headers });
      return status;
    },
  };
  return { transport, posts };
};

/** A transport whose connection fails with `message`. */
const failing = (message: string): Transport => ({
  resolve: async () => [{ address: "8.8.8.8", family: 4 }],
  post: async () => {
    throw new Error(message);
  },
});

describe("isPublicAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.9",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1",
    "0.0.0.0",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "not-an-address",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"])(
    "accepts %s",
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});

describe("checkDestinationUrl", () => {
  it.each([
    ["http://example.com/hook", "not_https"],
    ["ftp://example.com/hook", "not_https"],
    ["https://user:pass@example.com/hook", "has_credentials"],
    ["https://127.0.0.1/hook", "not_public"],
    ["https://[::1]/hook", "not_public"],
    ["https://169.254.169.254/latest/meta-data", "not_public"],
    ["not a url", "unresolvable"],
  ])("refuses %s as %s", (url, refusal) => {
    expect(checkDestinationUrl(url)).toEqual({ refusal });
  });

  it("accepts an https address by name", () => {
    expect(
      checkDestinationUrl("https://hooks.example.com/a/b?c=d"),
    ).toHaveProperty("url");
  });
});

describe("sendOutbound", () => {
  it("posts to the address it checked, and only a 2xx is delivered", async () => {
    const ok = transportTo(["8.8.8.8"]);
    expect(
      await sendOutbound(
        "https://hooks.example.com/x",
        "{}",
        { "x-test": "1" },
        ok.transport,
      ),
    ).toEqual({ isDelivered: true, status: 200 });
    expect(ok.posts).toEqual([
      {
        address: "8.8.8.8",
        host: "hooks.example.com",
        headers: { "content-type": "application/json", "x-test": "1" },
      },
    ]);
    // a redirect is an answer, never followed
    for (const status of [301, 302, 404, 500]) {
      const failing = transportTo(["8.8.8.8"], status);
      expect(
        await sendOutbound(
          "https://hooks.example.com/x",
          "{}",
          {},
          failing.transport,
        ),
      ).toEqual({
        isDelivered: false,
        reason: "status",
        status,
      });
      expect(failing.posts).toHaveLength(1);
    }
  });

  it("never connects when a name resolves to a private address, even among public ones", async () => {
    for (const addresses of [
      ["10.0.0.5"],
      ["8.8.8.8", "127.0.0.1"],
      ["169.254.169.254"],
      ["::1"],
    ]) {
      const { transport, posts } = transportTo(addresses);
      expect(
        await sendOutbound("https://rebind.example.com/x", "{}", {}, transport),
      ).toEqual({
        isDelivered: false,
        reason: "not_public",
      });
      expect(posts).toEqual([]);
    }
  });

  it("reports a name that does not resolve, a refused connection and a timeout, without throwing", async () => {
    const none = transportTo([]);
    expect(
      await sendOutbound(
        "https://nowhere.example.com/x",
        "{}",
        {},
        none.transport,
      ),
    ).toEqual({
      isDelivered: false,
      reason: "unresolvable",
    });
    expect(
      await sendOutbound(
        "https://a.example.com/x",
        "{}",
        {},
        failing("ECONNREFUSED"),
      ),
    ).toEqual({
      isDelivered: false,
      reason: "refused",
    });
    expect(
      await sendOutbound(
        "https://a.example.com/x",
        "{}",
        {},
        failing("timeout"),
      ),
    ).toEqual({
      isDelivered: false,
      reason: "timeout",
    });
  });
});

describe("destination secrets", () => {
  it("round-trips, never stores the plain value, and refuses a tampered one", () => {
    process.env.BETTER_AUTH_SECRET ??= "x".repeat(40);
    const plain = "https://hooks.slack.com/services/T000/B000/SECRETPART";
    const stored = encryptSecret(plain);
    expect(stored).not.toContain("SECRETPART");
    expect(stored).not.toContain("hooks.slack.com");
    expect(decryptSecret(stored)).toBe(plain);
    // each encryption has its own nonce
    expect(encryptSecret(plain)).not.toBe(stored);
    const parts = stored.split(".");
    parts[3] = `${parts[3]?.slice(0, -2)}AA`;
    expect(() => decryptSecret(parts.join("."))).toThrow(
      /auth|decrypt|unable/i,
    );
  });
});
