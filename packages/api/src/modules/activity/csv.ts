/**
 * The plain pieces of a CSV export (ACT-10), apart from any database so they
 * can be read and tested on their own.
 */

/**
 * One CSV cell: quoted when it holds a comma, a quote or a line break, and a
 * text that a spreadsheet would run as a formula (a key's name such as
 * "=HYPERLINK(...)") is kept as text with a leading apostrophe.
 */
export const csvCell = (value: string | number) => {
  let text = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/**
 * SAR as a plain number a spreadsheet can sum, exact to the micro-SAR the
 * ledger keeps: "12.5", "0.000233", no currency sign, no grouping.
 */
export const plainSar = (microSar: number) => {
  const sign = microSar < 0 ? "-" : "";
  const absolute = Math.abs(Math.trunc(microSar));
  const whole = Math.floor(absolute / 1_000_000);
  const fraction = String(absolute % 1_000_000)
    .padStart(6, "0")
    .replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
};

export const csvLine = (cells: (string | number)[]) =>
  cells.map(csvCell).join(",");
