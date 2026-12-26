import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parse } from "./parser";
import { type MixinDefNode, type MixinCallNode, type Node, type ProgramNode, walk } from "./ast";
import { collectDeclarations } from "./analyzer";
import { RmuError } from "./errors";
import { type CompileOptions, type ResolvedOptions, resolveOptions } from "./options";

export interface ResolvedModule {
  id: string;
  uri: string;
  program: ProgramNode;
  scope: Map<string, SymbolBinding>;
  exports: Map<string, SymbolBinding>;
  imports: ImportInfo[];
  mixins: Map<string, MixinDefNode>;
  source: string;
  moduleVar: string;
}

export interface ImportInfo {
  target: ResolvedModule;
  bindings: SymbolBinding[];
}

export interface SymbolBinding {
  name: string;
  kind: "mixin" | "value" | "namespace";
  loc: { file: string; line: number; col: number };
  key: string;
  exportName: string;
  target?: ResolvedModule;
  mixinDef?: MixinDefNode;
  moduleVar?: string;
}

export interface ResolvedProgram {
  entry: ResolvedModule;
  dependencies: ResolvedModule[];
  options: ResolvedOptions;
  calls: Map<MixinCallNode, { def: MixinDefNode; callee: string }>;
}

export interface ResolveWithErrors {
  program: ResolvedProgram;
  errors: RmuError[];
}

let moduleCounter = 0;

export function resolveSourceSync(
  source: string,
  uri: string,
  compileOptions: CompileOptions = {}
): ResolvedProgram {
  return resolveInternal(source, uri, compileOptions, false).program;
}

/**
 * Lenient resolution for the LSP: import/parse errors remain fatal, while
 * validation errors (missing/unknown arguments, unknown mixin, duplicate block,
 * duplicate/unknown imported symbol) are collected and resolution continues so
 * IntelliSense keeps working while the document has one of those errors.
 */
export function resolveSourceSyncWithErrors(
  source: string,
  uri: string,
  compileOptions: CompileOptions = {}
): ResolveWithErrors {
  return resolveInternal(source, uri, compileOptions, true);
}

function resolveInternal(
  source: string,
  uri: string,
  compileOptions: CompileOptions,
  tolerant: boolean,
): ResolveWithErrors {
  const options = resolveOptions(compileOptions);
  const modules = new Map<string, ResolvedModule>();
  const stack: string[] = [];
  const errors: RmuError[] = [];
  const report = (error: RmuError): void => {
    if (!tolerant) throw error;
    errors.push(error);
  };
  const calls = new Map<MixinCallNode, { def: MixinDefNode; callee: string }>();

  const normalizeUri = (u: string) => {
    if (u.startsWith("file://")) return u;
    if (u.startsWith("/")) return `file://${u}`;
    return `file://${resolve(u)}`;
  };

  const normalizedEntryUri = normalizeUri(uri);

  const resolveModule = (fileUri: string, isEntry: boolean = false): ResolvedModule => {
    const normalized = normalizeUri(fileUri);
    if (modules.has(normalized)) return modules.get(normalized)!;
    if (stack.includes(normalized)) {
      throw new RmuError({
        code: "import-cycle",
        category: "semantic",
        message: `Circular import: ${[...stack, normalized].join(" → ")}`,
        loc: { file: normalized, line: 1, col: 1 },
      });
    }
    stack.push(normalized);

    let src: string;
    if (isEntry) {
      src = source;
    } else {
      try {
        const pathname = new URL(normalized).pathname;
        src = readFileSync(pathname, "utf-8");
      } catch (error) {
        stack.pop();
        throw new RmuError({
          code: "import-not-found",
          category: "semantic",
          message: `Cannot read import: ${normalized}`,
          loc: { file: stack[stack.length - 1] || normalized, line: 1, col: 1 },
        });
      }
    }

    const program = parse(src, { filename: normalized });
    const scope = new Map<string, SymbolBinding>();
    const exports = new Map<string, SymbolBinding>();
    const imports: ImportInfo[] = [];
    const mixins = new Map<string, MixinDefNode>();
    const moduleVar = `__rmu_m${moduleCounter++}`;

    const module: ResolvedModule = {
      id: normalized,
      uri: normalized,
      program,
      scope,
      exports,
      imports,
      mixins,
      source: src,
      moduleVar,
    };

    walk(program, (node) => {
      if (node.kind === "import" && !program.children.includes(node)) {
        report(new RmuError({
          code: "nested-import",
          category: "semantic",
          message: "<import> must be at the top level",
          loc: node.loc,
        }));
      }
    });

    for (const node of program.children) {
      if (node.kind === "mixinDef") {
        const binding: SymbolBinding = {
          name: node.name,
          kind: "mixin",
          loc: { file: normalized, line: node.loc.line, col: node.loc.col },
          key: `${normalized}#${node.name}`,
          exportName: node.name,
          mixinDef: node,
          moduleVar,
        };
        scope.set(node.name, binding);
        exports.set(node.name, binding);
        mixins.set(node.name, node);
      }
    }

    for (const decl of collectDeclarations(src, { uri: normalized })) {
      const binding: SymbolBinding = {
        name: decl.name,
        kind: "value",
        loc: { file: decl.loc.uri, line: decl.loc.line, col: decl.loc.col },
        key: `${normalized}#${decl.name}`,
        exportName: decl.name,
        moduleVar,
      };
      scope.set(decl.name, binding);
      exports.set(decl.name, binding);
    }

    for (const node of program.children) {
      if (node.kind === "import") {
        try {
          const resolvedPath = resolveImportPath(node.path, normalized, options);
          const target = resolveModule(resolvedPath, false);
          const importBindings: SymbolBinding[] = [];

          if (node.names === null && node.as === null) {
            for (const [name, binding] of target.exports) {
              if (scope.has(name) && scope.get(name)!.key !== binding.key) {
                report(new RmuError({
                  code: "duplicate-symbol",
                  category: "semantic",
                  message: `Duplicate symbol '${name}' imported from different files`,
                  loc: node.loc,
                }));
                continue;
              }
              const localBinding: SymbolBinding = { ...binding };
              scope.set(name, localBinding);
              if (node.reexport) exports.set(name, localBinding);
              importBindings.push(localBinding);
            }
          } else if (node.names !== null) {
            for (const name of node.names) {
              const binding = target.exports.get(name);
              if (!binding) {
                report(new RmuError({
                  code: "unknown-export",
                  category: "semantic",
                  message: `Module '${target.uri}' does not export '${name}'`,
                  loc: node.loc,
                }));
                continue;
              }
              if (scope.has(name) && scope.get(name)!.key !== binding.key) {
                report(new RmuError({
                  code: "duplicate-symbol",
                  category: "semantic",
                  message: `Duplicate symbol '${name}' imported from different files`,
                  loc: node.loc,
                }));
                continue;
              }
              const localBinding: SymbolBinding = { ...binding };
              scope.set(name, localBinding);
              if (node.reexport) exports.set(name, localBinding);
              importBindings.push(localBinding);
            }
          }

          if (node.as) {
            const nsBinding: SymbolBinding = {
              name: node.as,
              kind: "namespace",
              loc: { file: normalized, line: node.loc.line, col: node.loc.col },
              key: `${normalized}#${node.as}`,
              exportName: node.as,
              target,
              moduleVar: target.moduleVar,
            };
            scope.set(node.as, nsBinding);
            if (node.reexport) exports.set(node.as, nsBinding);
            importBindings.push(nsBinding);
          }

          imports.push({ target, bindings: importBindings });
        } catch (err) {
          stack.pop();
          throw err;
        }
      }
    }

    modules.set(normalized, module);
    stack.pop();
    return module;
  };

  const entry = resolveModule(normalizedEntryUri, true);
  const dependencies = Array.from(modules.values()).filter((m) => m !== entry);

  for (const mod of [entry, ...dependencies]) {
    const nodesInsideMixins = new Set<Node>();
    walk(mod.program, (n) => {
      if (n.kind === "mixinDef" || n.kind === "mixinCall") {
        const body = n.kind === "mixinDef" ? n.body : (n.body || []);
        for (const child of body) {
          walk(child, (c) => nodesInsideMixins.add(c));
        }
      }
    });

    walk(mod.program, (node) => {
      if (node.kind === "mixinCall") {
        const parts = node.name.split(".");
        let binding: SymbolBinding | undefined;
        if (parts.length === 1) {
          binding = mod.scope.get(parts[0]);
        } else if (parts.length === 2) {
          const ns = mod.scope.get(parts[0]);
          if (ns?.kind === "namespace" && ns.target) {
            binding = ns.target.exports.get(parts[1]);
          }
        }
        if (!binding || binding.kind !== "mixin") {
          report(new RmuError({
            code: "unknown-mixin",
            category: "semantic",
            message: `Unknown mixin '${node.name}'`,
            loc: node.loc,
          }));
          return;
        }

        const params = binding.mixinDef!.params;
        const passedArgs = new Set<string>();
        for (const arg of node.args) {
          if (arg.kind === "spread") continue;
          if (passedArgs.has(arg.name)) continue;
          passedArgs.add(arg.name);
          const isKnown = params.some(p => p.pattern === arg.name) || params.some(p => p.pattern.startsWith("{"));
          if (!isKnown) {
            report(new RmuError({
              code: "unknown-argument",
              category: "semantic",
              message: `Unknown argument '${arg.name}' for mixin '${node.name}'`,
              loc: arg.loc,
            }));
          }
        }
        for (const p of params) {
          if (p.pattern.startsWith("{") || p.pattern.startsWith("...")) continue;
          if (!passedArgs.has(p.pattern) && p.default === null) {
            report(new RmuError({
              code: "missing-argument",
              category: "semantic",
              message: `Missing required argument '${p.pattern}' for mixin '${node.name}'`,
              loc: node.loc,
            }));
          }
        }

        if (node.body) {
          const seenBlocks = new Set<string>();
          for (const child of node.body) {
            if (child.kind === "block" && child.name !== null) {
              if (seenBlocks.has(child.name)) {
                report(new RmuError({
                  code: "duplicate-block",
                  category: "semantic",
                  message: `Duplicate block '${child.name}' in mixin call`,
                  loc: child.loc,
                }));
              }
              seenBlocks.add(child.name);
            }
          }
        }

        // For namespaced calls like `<+ns.foo />`, the callee in generated code must be `ns.foo`
        // because `ns` is the imported module object and `foo` is its property.
        const callee = parts.length === 2 ? node.name : binding.name;
        calls.set(node, { def: binding.mixinDef!, callee });
      }
      if (node.kind === "block") {
        if (!nodesInsideMixins.has(node)) {
          report(new RmuError({
            code: "block-outside-mixin",
            category: "semantic",
            message: "<block> is only allowed inside a <mixin>",
            loc: node.loc,
          }));
        }
      }
    });
  }

  return {
    program: { entry, dependencies, options, calls },
    errors,
  };
}

function resolveImportPath(path: string, fromUri: string, options: ResolvedOptions): string {
  if (path.startsWith("./") || path.startsWith("../")) {
    const base = dirname(new URL(fromUri).pathname);
    const resolved = resolve(base, path);
    return `file://${resolved}`;
  }
  if (path.startsWith("/")) {
    const root = options.root ? options.root : dirname(new URL(fromUri).pathname);
    const resolved = resolve(root, path.slice(1));
    return `file://${resolved}`;
  }
  throw new RmuError({
    code: "import-not-found",
    category: "semantic",
    message: `Unsupported import path: ${path}`,
    loc: { file: fromUri, line: 1, col: 1 },
  });
}