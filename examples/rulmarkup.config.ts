import { join } from "node:path";
import type { CompileOptions } from "@rulmarkup/core";

/** Project config read by the CLI (phase 4) and the LSP (phase 7). */
const config: CompileOptions = {
  root: join(import.meta.dirname, "locales"),
  format: "preserve",
};

export default config;
