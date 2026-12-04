import type { CatalogProviderLogoType } from "@workspace/db/schema";

/**
 * What a logo's bytes are: PNG, WebP or SVG, read from the bytes themselves,
 * never from what the uploader said. An SVG with script or event handlers is
 * refused; the logo route also serves it sandboxed.
 */
export const logoTypeOf = (bytes: Buffer): CatalogProviderLogoType | null => {
  const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (PNG.every((byte, i) => bytes[i] === byte)) return "image/png";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  const text = bytes.toString("utf8").replace(/^﻿/, "").trimStart();
  const isSvg =
    (text.startsWith("<svg") || text.startsWith("<?xml")) &&
    /<svg[\s>]/i.test(text);
  if (
    isSvg &&
    !/<script|<foreignObject|\son[a-z]+\s*=|javascript:/i.test(text)
  ) {
    return "image/svg+xml";
  }
  return null;
};
