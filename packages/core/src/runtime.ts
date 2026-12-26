import { readFileSync } from "node:fs";
import { resolveSourceSync } from "./resolver";
import { generate, type GeneratedCode } from "./codegen";
import { formatHtml } from "./format";
import { RmuError, displayPath } from "./errors";
import type { CompileOptions } from "./options";

export type RenderFn = ((data?: object) => string) | ((data?: object) => Promise<string>);

function flattenClass(v: unknown): string {
  if (v === null || v === undefined || v === false) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return v.map(flattenClass).filter(Boolean).join(" ");
  if (typeof v === "object") return Object.keys(v).filter((key) => (v as Record<string, unknown>)[key]).join(" ");
  return String(v);
}

/**
 * Runtime helpers passed to every compiled template as `__rmu_rt`. Exported so
 * `--js` output can reference the same implementation instead of duplicating it.
 */
export const runtime = {
  escape: (v: unknown) => {
    if (v === null || v === undefined) return "";
    return String(v)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  },
  raw: (v: unknown) => (v === null || v === undefined ? "" : String(v)),
  attr: (name: string, value: unknown) => {
    if (name === "class") {
      const flat = flattenClass(value);
      if (!flat) return "";
      return ` class="${flat.replace(/"/g, "&quot;")}"`;
    }
    if (value === null || value === undefined || value === false) return "";
    if (value === true) return ` ${name}`;
    return ` ${name}="${String(value).replace(/"/g, "&quot;")}"`;
  },
  attrRaw: (name: string, value: unknown) => {
    if (value === null || value === undefined || value === false) return "";
    if (value === true) return ` ${name}`;
    return ` ${name}="${String(value)}"`;
  },
  attrs: (obj: unknown) => {
    if (obj === null || typeof obj !== "object") {
      throw new Error("Spread attribute must be an object");
    }
    let out = "";
    for (const [k, v] of Object.entries(obj)) {
      if (v === null || v === undefined || v === false) continue;
      if (v === true) out += ` ${k}`;
      else out += ` ${k}="${String(v).replace(/"/g, "&quot;")}"`;
    }
    return out;
  },
  indent: (html: string, out: string) => {
    const lastNewline = out.lastIndexOf("\n");
    const currentLine = lastNewline >= 0 ? out.slice(lastNewline + 1) : out;
    const match = currentLine.match(/^[ \t]*/);
    const indentStr = match ? match[0] : "";
    if (!indentStr) return html;
    const lines = html.split("\n");
    return lines.map((line, i) => (i === 0 ? line : indentStr + line)).join("\n");
  },
  rest: (args: unknown, taken: string[]) => {
    const out: Record<string, unknown> = {};
    if (args && typeof args === "object") {
      for (const [k, v] of Object.entries(args)) {
        if (!taken.includes(k)) out[k] = v;
      }
    }
    return out;
  },
};

type AsyncFnCtor = new (...args: string[]) => (...values: unknown[]) => unknown;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor as AsyncFnCtor;

/** Validates interpolations/attributes before the whole body is compiled. */
function validateChunks(generated: GeneratedCode): void {
  for (const chunk of generated.chunks) {
    if (chunk.kind !== "expr") continue;
    try {
      new AsyncFunction("return (" + chunk.code + ");");
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new RmuError({
        code: "invalid-expression",
        category: "runtime",
        message: `Invalid expression '${chunk.code.trim()}': ${detail}`,
        hint: "Expected a JavaScript expression",
        loc: chunk.loc,
        cause: err,
      });
    }
  }
}

function firstJsLoc(generated: GeneratedCode) {
  return generated.chunks.find((chunk) => chunk.kind === "js")?.loc ?? generated.loc;
}

function invalidTemplateJs(err: unknown, generated: GeneratedCode): RmuError {
  const detail = err instanceof Error ? err.message : String(err);
  return new RmuError({
    code: "invalid-expression",
    category: "runtime",
    message: `Failed to compile template: ${detail}`,
    loc: firstJsLoc(generated),
    cause: err,
  });
}

interface Prepared {
  renderFn: (data: object) => unknown;
  generated: GeneratedCode;
  isAsync: boolean;
}

/**
 * Compiles the template body. Await detection is delegated to the JS engine:
 * if the sync function fails to parse and the source mentions `await`, the
 * body is regenerated in async mode.
 */
function prepare(source: string, options: CompileOptions, requireSync: boolean): Prepared {
  const uri = options.filename || "<anonymous>";
  const resolved = resolveSourceSync(source, uri, options);
  const sync = generate(resolved, { async: false });
  validateChunks(sync);

  try {
    const factory = new Function(
      "__rmu_rt",
      `return function(__rmu_data) { ${sync.body} };`,
    ) as (rt: typeof runtime) => (data: object) => unknown;
    return { renderFn: factory(runtime), generated: sync, isAsync: false };
  } catch (err) {
    const mentionsAwait = sync.body.includes("await ") || source.includes("await ");
    if (!(err instanceof SyntaxError) || !mentionsAwait) {
      throw invalidTemplateJs(err, sync);
    }
    if (requireSync) {
      throw new RmuError({
        code: "async-template",
        category: "semantic",
        message: "Template contains 'await' and must be rendered asynchronously",
        hint: "Use render()/compile() instead of renderSync()/compileSync()",
        loc: firstJsLoc(sync),
      });
    }

    const asyncGenerated = generate(resolved, { async: true });
    validateChunks(asyncGenerated);
    try {
      const factory = new Function(
        "__rmu_rt",
        `return async function(__rmu_data) { ${asyncGenerated.body} };`,
      ) as (rt: typeof runtime) => (data: object) => Promise<unknown>;
      return { renderFn: factory(runtime), generated: asyncGenerated, isAsync: true };
    } catch (asyncErr) {
      throw invalidTemplateJs(asyncErr, asyncGenerated);
    }
  }
}

function runtimeError(err: unknown, generated: GeneratedCode): RmuError {
  if (err instanceof RmuError) return err;
  const detail = err instanceof Error ? err.message : String(err);
  return new RmuError({
    code: "runtime-error",
    category: "runtime",
    message: `Runtime error in ${displayPath(generated.loc.file)}: ${detail}`,
    loc: generated.loc,
    cause: err,
  });
}

function finish(html: string, options: CompileOptions): string {
  return options.format === "pretty" ? formatHtml(html, options) : html;
}

export function compile(source: string, options: CompileOptions = {}): RenderFn {
  const prepared = prepare(source, options, false);
  if (prepared.isAsync) {
    return async (data: object = {}) => {
      try {
        return finish((await prepared.renderFn(data)) as string, options);
      } catch (err) {
        throw runtimeError(err, prepared.generated);
      }
    };
  }
  return (data: object = {}) => {
    try {
      return finish(prepared.renderFn(data) as string, options);
    } catch (err) {
      throw runtimeError(err, prepared.generated);
    }
  };
}

export function compileSync(source: string, options: CompileOptions = {}): RenderFn {
  const prepared = prepare(source, options, true);
  return (data: object = {}) => {
    try {
      return finish(prepared.renderFn(data) as string, options);
    } catch (err) {
      throw runtimeError(err, prepared.generated);
    }
  };
}

export async function render(
  source: string,
  data: object = {},
  options: CompileOptions = {},
): Promise<string> {
  const fn = compile(source, options);
  return fn(data) as Promise<string>;
}

export function renderSync(
  source: string,
  data: object = {},
  options: CompileOptions = {},
): string {
  const fn = compileSync(source, options);
  return fn(data) as string;
}

export function compileFile(path: string, options: CompileOptions = {}): RenderFn {
  const source = readFileSync(path, "utf-8");
  return compile(source, { ...options, filename: path });
}

export function compileFileSync(path: string, options: CompileOptions = {}): RenderFn {
  const source = readFileSync(path, "utf-8");
  return compileSync(source, { ...options, filename: path });
}

/**
 * `rmu compile --js` output: an ES module whose default export is the render
 * function. Runtime helpers are imported from `@rulmarkup/core` (SPEC.md §8).
 */
export function generateModule(source: string, options: CompileOptions = {}): string {
  const uri = options.filename || "<anonymous>";
  const resolved = resolveSourceSync(source, uri, options);
  const sync = generate(resolved, { async: false });
  validateChunks(sync);

  let generated = sync;
  let isAsync = false;
  try {
    new Function(`return function(__rmu_data) { ${sync.body} };`);
  } catch (err) {
    const mentionsAwait = sync.body.includes("await ") || source.includes("await ");
    if (err instanceof SyntaxError && mentionsAwait) {
      isAsync = true;
      generated = generate(resolved, { async: true });
      validateChunks(generated);
      try {
        new Function(`return async function(__rmu_data) { ${generated.body} };`);
      } catch (asyncErr) {
        throw invalidTemplateJs(asyncErr, generated);
      }
    } else {
      throw invalidTemplateJs(err, sync);
    }
  }

  const printer = options.format === "pretty" ? "formatHtml" : null;
  const body = JSON.stringify(generated.body);
  const imports = printer === null
    ? `import { runtime as __rmu_rt } from "@rulmarkup/core";`
    : `import { formatHtml, runtime as __rmu_rt } from "@rulmarkup/core";`;
  const printerCall = printer === null
    ? "return html;"
    : `return formatHtml(html, ${JSON.stringify({ indent: options.indent })});`;
  const fnHead = isAsync ? "async function(__rmu_data)" : "function(__rmu_data)";
  return `// Generated by @rulmarkup/core
${imports}
const factory = new (Function)("__rmu_rt", "return " + ${JSON.stringify(`${fnHead} { `)} + ${body} + " };");
const render = factory(__rmu_rt);
export default ${isAsync ? "async " : ""}function renderTemplate(data = {}) {
  const html = ${isAsync ? "await " : ""}render(data);
  ${printerCall}
}
`;
}
