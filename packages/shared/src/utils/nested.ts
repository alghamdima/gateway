/**
 * Values inside nested plain objects, by a path of field names. For forms
 * drawn from a schema, where the fields are not known when the code is
 * written (the provider key form, ADR 0021).
 */

export type NestedRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is NestedRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The value at the path, or undefined when any step of it is missing. */
export const getNested = (
  source: unknown,
  path: readonly string[],
): unknown => {
  let current = source;
  for (const name of path) {
    if (!isRecord(current)) {
      return undefined;
    }
    current = current[name];
  }
  return current;
};

/** A copy of the source with the value at the path; the source is not changed. */
export const setNested = (
  source: NestedRecord,
  path: readonly string[],
  value: unknown,
): NestedRecord => {
  const [name, ...rest] = path;
  if (name === undefined) {
    return source;
  }
  if (rest.length === 0) {
    return { ...source, [name]: value };
  }
  const child = source[name];
  return {
    ...source,
    [name]: setNested(isRecord(child) ? child : {}, rest, value),
  };
};

const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isRecord(value) && Object.keys(value).length === 0);

/**
 * A copy without what was left blank: empty text, empty lists, and any group
 * that holds nothing after that. `false` and `0` are answers, and stay.
 */
export const withoutBlanks = (source: NestedRecord): NestedRecord => {
  const kept: NestedRecord = {};
  for (const [name, value] of Object.entries(source)) {
    const cleaned = isRecord(value) ? withoutBlanks(value) : value;
    if (!isEmpty(cleaned)) {
      kept[name] = cleaned;
    }
  }
  return kept;
};
