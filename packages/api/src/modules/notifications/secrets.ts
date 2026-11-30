import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";

/**
 * Encrypts what a notification destination must keep but never show: a Slack
 * channel's webhook URL, a webhook's signing secret. AES-256-GCM with a key
 * derived (HKDF-SHA256) from the app's own secret under a label of its own,
 * so it is not the key anything else uses and needs no further setting.
 * The stored form is "v1.<iv>.<tag>.<ciphertext>", each part base64url.
 */

const LABEL = "lemru:notification-destination:v1";

const key = () => {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) {
    // fail closed: a destination is never stored unencrypted
    throw new Error(
      "BETTER_AUTH_SECRET is not set: destinations cannot be stored",
    );
  }
  return Buffer.from(hkdfSync("sha256", secret, "", LABEL, 32));
};

export const encryptSecret = (plain: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), body]
    .map((part) =>
      typeof part === "string" ? part : part.toString("base64url"),
    )
    .join(".");
};

export const decryptSecret = (stored: string) => {
  const [version, iv, tag, body] = stored.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined) {
    throw new Error("unreadable stored secret");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key(),
    Buffer.from(iv, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
};
