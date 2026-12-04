import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * One temporary directory for a whole test run, removed when the run ends. The end-to-end tests
 * each make a directory for their gateway (`mkdtempSync(join(tmpdir(), ...))`) and never removed
 * it: on a machine whose /tmp is kept in memory, 814 of them (37 MB each) took half the memory and
 * the out-of-memory killer took down the lint and another session (2026-12-02). Every test's
 * `tmpdir()` now falls inside this run's directory, so none is left behind, whatever a test forgets.
 */
export default function setup() {
  const dir = mkdtempSync(join(tmpdir(), "api-tests-"));
  process.env.TMPDIR = dir;
  return () => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
