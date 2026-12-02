import { mergeConfig } from "vitest/config";

import baseConfig from "@workspace/vitest-config/base";

export default mergeConfig(baseConfig, {
  // a temporary directory per run, removed at its end (src/test/temp-dir.ts)
  test: { globalSetup: ["./src/test/temp-dir.ts"] },
});
