import { join } from "node:path";
import { expect } from "bun:test";
import { RmuError } from "../src/errors";

/** Asserts that `fn` throws an RmuError with the given code and a location. */
export function expectRmuError(fn: () => unknown, code: string): RmuError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RmuError);
  const err = caught as RmuError;
  expect(err.code).toBe(code);
  expect(err.loc).toBeDefined();
  return err;
}

/** Removes all *Loc fields so AST snapshots stay readable and stable. */
export function stripLocs(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripLocs);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      if (key === "loc" || key.endsWith("Loc")) continue;
      out[key] = stripLocs(inner);
    }
    return out;
  }
  return value;
}

export function fixturePath(name: string): string {
  return join(import.meta.dir, "fixtures", name);
}

export function repoPath(...parts: string[]): string {
  return join(import.meta.dir, "..", "..", "..", ...parts);
}
