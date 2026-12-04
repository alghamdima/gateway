import {
  MAX_CATALOG_MODEL_DESCRIPTION_LENGTH,
  MAX_CATALOG_MODEL_NAME_LENGTH,
} from "@workspace/db/schema";

/**
 * A model's name and description as its provider gives them
 * (docs/platform/plans/automatic-catalog.md, step 2): what the catalog shows
 * until staff write their own.
 */

/** Written in capitals wherever they appear in a model's id. */
const ACRONYMS = new Set(["gpt", "tts", "ai", "hd"]);

/** Two texts that differ only in case, spaces, hyphens or a closing full stop say the same. */
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[-_\s]/g, "")
    .replace(/\.$/, "");

/** `gpt-6.2-sol` to "GPT-6.2 Sol": a word per part, a date kept whole, a version joined to the acronym before it. */
const nameFromId = (id: string) =>
  (id.match(/\d{4}-\d{2}-\d{2}|[^-]+/g) ?? [id]).reduce(
    (name, part, index, parts) => {
      const word = ACRONYMS.has(part.toLowerCase())
        ? part.toUpperCase()
        : part.charAt(0).toUpperCase() + part.slice(1);
      if (index === 0) return word;
      const isVersionOfAcronym =
        /^\d/.test(part) &&
        ACRONYMS.has((parts[index - 1] ?? "").toLowerCase());
      return `${name}${isVersionOfAcronym ? "-" : " "}${word}`;
    },
    "",
  );

/**
 * "<Provider>: <display name>". A provider that sent no display name (OpenAI),
 * or one that only repeats the id (the engine's "Gpt 4 Turbo" for a model the
 * provider did not list), gets a name made from the id.
 */
export const catalogModelName = ({
  providerName,
  id,
  displayName,
}: {
  providerName: string;
  /** The model as the provider names it, without the provider. */
  id: string;
  displayName?: string;
}) => {
  const said = displayName?.trim();
  const name = said && plain(said) !== plain(id) ? said : nameFromId(id);
  return `${providerName}: ${name}`.slice(0, MAX_CATALOG_MODEL_NAME_LENGTH);
};

/** The provider's description, or none when it says no more than the name (Google often sends the name). */
export const catalogModelDescription = ({
  id,
  displayName,
  description,
}: {
  id: string;
  displayName?: string;
  description?: string;
}) => {
  const said = (description ?? "").trim();
  const repeats = [id, displayName ?? ""].map(plain).includes(plain(said));
  return repeats ? "" : said.slice(0, MAX_CATALOG_MODEL_DESCRIPTION_LENGTH);
};
