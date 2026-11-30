import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Every internal job has exactly one timer in the repository (deploy/systemd), and every timer starts a
// job that exists: a job added without a schedule would never run on a new server. Read as files; needs
// neither systemd nor a database.
const systemd = resolve(__dirname, "../../../../../../deploy/systemd");
const routerSource = readFileSync(resolve(__dirname, "../router.ts"), "utf8");

/** The jobs internalRouter answers, from its POST routes (the timers POST). */
const jobs = [...routerSource.matchAll(/^\s*\.post\("\/([a-z-]+)"/gm)].map(
  (match) => match[1],
);

const timers = readdirSync(systemd)
  .filter((file) => /^lemru-job-.+\.timer$/.test(file))
  .map((file) => ({
    file,
    name: file.replace(/^lemru-job-/, "").replace(/\.timer$/, ""),
    text: readFileSync(resolve(systemd, file), "utf8"),
  }));

describe("the internal jobs' schedule", () => {
  it("has a timer for every job and a job for every timer", () => {
    expect(jobs.length).toBeGreaterThan(0);
    expect(new Set(timers.map((timer) => timer.name))).toEqual(new Set(jobs));
    expect(timers).toHaveLength(jobs.length);
  });

  it("starts each job through the service template, with a schedule", () => {
    for (const timer of timers) {
      // the file is named in a failure
      expect({ file: timer.file, text: timer.text }).toMatchObject({
        text: expect.stringContaining(`Unit=lemru-job@${timer.name}.service`),
      });
      expect({ file: timer.file, text: timer.text }).toMatchObject({
        text: expect.stringMatching(/^OnCalendar=\S/m),
      });
      expect({ file: timer.file, text: timer.text }).toMatchObject({
        text: expect.stringMatching(/^WantedBy=timers\.target$/m),
      });
    }
  });
});
