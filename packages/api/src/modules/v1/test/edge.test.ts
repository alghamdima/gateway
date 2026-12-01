import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The edge in front of the product (deploy/caddy/Caddyfile, SPEC API-01 and API-09): which paths reach the
// gateway from outside, and what a caller may not send it. Read as a file, so it needs neither Caddy nor a
// database. A request type opened to customers changes INFERENCE_PATHS here and the Caddyfile together
// (docs/platform/plans/remaining-impact.md, M9).
vi.mock("@workspace/auth/server", () => ({ auth: { api: {} } }));

/**
 * The inference routes customers call: the request types the credits plugin charges today (chat, text
 * completions, responses, embeddings, image generation, speech, transcription; `classify` in apps/gateway/plugins/credits/plugin.go).
 */
const INFERENCE_PATHS = [
  "/api/v1/chat/completions",
  "/api/v1/completions",
  "/api/v1/responses",
  "/api/v1/embeddings",
  "/api/v1/images/generations",
  "/api/v1/images/edits",
  "/api/v1/audio/speech",
  "/api/v1/audio/transcriptions",
  "/api/v1/rerank",
  // reached through /api/v1/messages, OpenRouter's Anthropic Messages path
  "/api/anthropic/v1/messages",
];

const caddyfile = readFileSync(
  resolve(__dirname, "../../../../../../deploy/caddy/Caddyfile"),
  "utf8",
)
  // comments say nothing Caddy reads
  .replace(/#.*$/gm, "");

/** The block of a Caddyfile directive, from its opening brace to the brace that closes it. */
const blockAfter = (marker: string) => {
  const start = caddyfile.indexOf(marker);
  if (start < 0) {
    throw new Error(`no ${marker} in the Caddyfile`);
  }
  const open = caddyfile.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < caddyfile.length; i++) {
    if (caddyfile[i] === "{") depth++;
    if (caddyfile[i] === "}" && --depth === 0) {
      return caddyfile.slice(open + 1, i);
    }
  }
  throw new Error(`no end to the block after ${marker}`);
};

describe("the edge", () => {
  it("sends exactly the inference routes to the gateway", () => {
    const matchers = [...caddyfile.matchAll(/^\s*@inference\s+path\s+(.+)$/gm)];
    expect(matchers).toHaveLength(1);
    const paths = matchers[0]?.[1]?.trim().split(/\s+/) ?? [];
    expect([...paths].sort()).toEqual([...INFERENCE_PATHS].sort());
  });

  it("takes OpenRouter's image path to the gateway's image route, and nothing else is rewritten", () => {
    const rewrites = [
      ...caddyfile.matchAll(/^\s*rewrite\s+(\S+)\s+(\S+)\s*$/gm),
    ];
    expect(rewrites.map((match) => [match[1], match[2]])).toEqual([
      ["@images", "/api/v1/images/generations"],
      ["@messages", "/api/anthropic/v1/messages"],
    ]);
    expect(caddyfile).toMatch(
      /^\s*@messages\s+path\s+\/api\/v1\/messages\s*$/m,
    );
    expect(caddyfile).toMatch(/^\s*@images\s+path\s+\/api\/v1\/images\s*$/m);
  });

  it("reaches the gateway from nowhere else, and everything else goes to the web app", () => {
    const gateway = /reverse_proxy\s+\{\$LEMRU_GATEWAY_UPSTREAM[^}]*\}/g;
    expect(caddyfile.match(gateway)).toHaveLength(1);
    const inference = blockAfter("handle @inference");
    expect(inference).toMatch(gateway);
    expect(inference).toMatch(/uri strip_prefix \/api\b/);
    // the one other handler is the web app's, with no matcher: everything not matched above
    expect(caddyfile.match(/^\s*handle\b/gm)).toHaveLength(2);
    expect(blockAfter("\n\thandle {")).toMatch(
      /reverse_proxy\s+\{\$LEMRU_WEB_UPSTREAM/,
    );
  });

  it("strips the gateway's own wire headers from what a caller sends (API-09)", () => {
    const inference = blockAfter("handle @inference");
    expect(inference).toMatch(/request_header\s+-X-Request-Id\b/);
    expect(inference).toMatch(/request_header\s+-X-Bf-\*/);
  });

  it("serves no inference path from the web app's own /api/v1 routes", async () => {
    const { v1Router } = await import("../router");
    const webPaths = v1Router.routes.map((route) => `/api/v1${route.path}`);
    for (const path of INFERENCE_PATHS) {
      expect(webPaths).not.toContain(path);
    }
  });

  it("takes its host from the environment, so staging and production share the file", () => {
    expect(caddyfile).toMatch(/^\{\$LEMRU_SITE_ADDRESS\}\s*\{/m);
    expect(caddyfile).not.toMatch(/lemru\.tech/);
  });
});
