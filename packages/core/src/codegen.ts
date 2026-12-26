import type {
  Attr,
  BlockNode,
  EachNode,
  ForNode,
  IfNode,
  ImportNode,
  InterpPart,
  JsBlockNode,
  MixinCallNode,
  MixinDefNode,
  MixinParam,
  Node,
  ProgramNode,
  SourceLoc,
  TagNode,
  TextNode,
  TextPart,
  VoidTagNode,
  WhileNode,
} from "./ast";
import { RmuError } from "./errors";
import type { ResolvedModule, ResolvedProgram } from "./resolver";
import { resolveSourceSync } from "./resolver";
import type { CompileOptions } from "./options";

export interface CodeChunk {
  kind: "expr" | "js";
  code: string;
  loc: SourceLoc;
}

export interface GeneratedCode {
  body: string;
  params: string[];
  chunks: CodeChunk[];
  loc: SourceLoc;
}

export interface GenerateMode {
  async: boolean;
}

export const DATA_PARAM = "__rmu_data";
export const RUNTIME_PARAM = "__rmu_rt";
const OUT = "__rmu_out";
const RT = RUNTIME_PARAM;

export function generate(resolved: ResolvedProgram, mode: GenerateMode): GeneratedCode {
  applyLayout(resolved.entry.program);
  for (const mod of resolved.dependencies) applyLayout(mod.program);
  return new CodeGenerator(resolved, mode.async).run();
}

export function generateCode(source: string, options: CompileOptions = {}): string {
  const resolved = resolveSourceSync(source, options.filename || "<anonymous>", options);
  const result = generate(resolved, { async: false });
  return result.body;
}

/* ------------------------------------------------------------------ *
 * Layout pass: control constructs are transparent for indentation
 * ------------------------------------------------------------------ */
const RAW_TEXT_ELEMENTS = new Set(["pre", "textarea", "script", "style"]);
type LayoutControlNode =
  | JsBlockNode
  | IfNode
  | EachNode
  | ForNode
  | WhileNode
  | ImportNode
  | MixinDefNode
  | BlockNode;

interface BodyRef {
  body: Node[];
  indent: number;
}

interface LineState {
  lineStart: boolean;
}

function isLayoutControl(node: Node): node is LayoutControlNode {
  switch (node.kind) {
    case "js":
    case "if":
    case "each":
    case "for":
    case "while":
    case "import":
    case "mixinDef":
    case "block":
      return true;
    default:
      return false;
  }
}

function controlBodies(node: LayoutControlNode): BodyRef[] {
  switch (node.kind) {
    case "if": {
      const refs: BodyRef[] = node.branches.map((branch) => ({
        body: branch.body,
        indent: branch.loc.col - 1,
      }));
      if (node.alternate !== null) {
        refs.push({ body: node.alternate, indent: (node.alternateLoc ?? node.loc).col - 1 });
      }
      return refs;
    }
    case "each":
    case "for":
    case "while":
    case "mixinDef":
      return [{ body: node.body, indent: node.loc.col - 1 }];
    case "block":
      return [{ body: node.children, indent: node.loc.col - 1 }];
    default:
      return [];
  }
}

function subLists(node: Node): Node[][] {
  switch (node.kind) {
    case "program":
    case "tag":
    case "block":
      return [node.children];
    case "mixinDef":
    case "each":
    case "for":
    case "while":
      return [node.body];
    case "mixinCall":
      return node.body === null ? [] : [node.body];
    case "if": {
      const lists = node.branches.map((branch) => branch.body);
      if (node.alternate !== null) lists.push(node.alternate);
      return lists;
    }
    default:
      return [];
  }
}

function firstTextPart(node: Node | undefined): TextPart | null {
  if (node === undefined || node.kind !== "text") return null;
  const part = node.parts[0];
  return part !== undefined && part.kind === "text" ? part : null;
}

function lastTextPart(node: Node | undefined): TextPart | null {
  if (node === undefined || node.kind !== "text") return null;
  const part = node.parts[node.parts.length - 1];
  return part !== undefined && part.kind === "text" ? part : null;
}

function endsWithLineBreak(node: Node | undefined): boolean {
  const part = lastTextPart(node);
  return part !== null && /\n[ \t]*$/.test(part.value);
}

function startsWithLineBreak(node: Node | undefined): boolean {
  const part = firstTextPart(node);
  return part !== null && /^[ \t]*\n/.test(part.value);
}

function bodyIsBlock(body: Node[]): boolean {
  if (body.length === 0) return true;
  const first = firstTextPart(body[0]);
  return first !== null && first.value.startsWith("\n") && endsWithLineBreak(body[body.length - 1]);
}

function bodyIndentUnit(body: Node[], indent: number): number {
  const part = firstTextPart(body[0]);
  if (part === null) return 0;
  const match = /^\n([ \t]*)/.exec(part.value);
  if (match === null) return 0;
  return Math.max(0, match[1].length - indent);
}

function stripIndent(line: string, amount: number): string {
  let i = 0;
  while (i < amount && i < line.length && (line[i] === " " || line[i] === "\t")) i++;
  return line.slice(i);
}

function dedentText(value: string, amount: number, state: LineState): string {
  if (value === "") return value;
  const lines = value.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (i === 0 && !state.lineStart) continue;
    lines[i] = stripIndent(lines[i], amount);
  }
  state.lineStart = value.endsWith("\n");
  return lines.join("\n");
}

function dedentNodes(nodes: Node[], amount: number, state: LineState, erased: Set<Node>): void {
  if (amount <= 0) return;
  for (const node of nodes) {
    switch (node.kind) {
      case "text":
        for (const part of node.parts) {
          if (part.kind === "text") part.value = dedentText(part.value, amount, state);
          else state.lineStart = false;
        }
        break;
      case "tag":
        state.lineStart = false;
        if (!RAW_TEXT_ELEMENTS.has(node.name.toLowerCase())) {
          dedentNodes(node.children, amount, state, erased);
        }
        state.lineStart = false;
        break;
      case "voidTag":
      case "comment":
      case "doctype":
        state.lineStart = false;
        break;
      case "js":
        break;
      case "if":
      case "each":
      case "for":
      case "while":
      case "mixinDef":
      case "mixinCall":
      case "block":
      case "import":
        for (const list of subLists(node)) dedentNodes(list, amount, state, erased);
        state.lineStart = erased.has(node);
        break;
      case "program":
        for (const list of subLists(node)) dedentNodes(list, amount, state, erased);
        break;
    }
  }
}

function layoutList(nodes: Node[], erased: Set<Node>, fileBoundaries: boolean): void {
  const standalone = nodes.map((node, i) => {
    if (!isLayoutControl(node)) return false;
    const prev = nodes[i - 1];
    const next = nodes[i + 1];
    const startOk = prev === undefined ? fileBoundaries : endsWithLineBreak(prev);
    const endOk = next === undefined ? fileBoundaries : startsWithLineBreak(next);
    return startOk && endOk && controlBodies(node).every((ref) => bodyIsBlock(ref.body));
  });

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (standalone[i] === true && isLayoutControl(node)) {
      const prev = lastTextPart(nodes[i - 1]);
      const next = firstTextPart(nodes[i + 1]);
      if (prev !== null) prev.value = prev.value.replace(/[ \t]+$/, "");
      for (const ref of controlBodies(node)) {
        const unit = bodyIndentUnit(ref.body, ref.indent);
        layoutList(ref.body, erased, false);
        const tail = lastTextPart(ref.body[ref.body.length - 1]);
        if (tail !== null) {
          tail.value = tail.value.replace(/[ \t]+$/, "");
          if (node.kind === "mixinDef") tail.value = tail.value.replace(/\n$/, "");
        }
        const head = firstTextPart(ref.body[0]);
        if (head !== null && head.value.startsWith("\n")) head.value = head.value.slice(1);
        dedentNodes(ref.body, unit, { lineStart: true }, erased);
      }
      if (next !== null) next.value = next.value.replace(/^[ \t]*\n/, "");
      erased.add(node);
      continue;
    }
    for (const list of subLists(node)) layoutList(list, erased, false);
  }
}

const LAID_OUT = new WeakSet<ProgramNode>();

function applyLayout(program: ProgramNode): void {
  if (LAID_OUT.has(program)) return;
  LAID_OUT.add(program);
  layoutList(program.children, new Set<Node>(), true);
}

/* ------------------------------------------------------------------ *
 * Emitter
 * ------------------------------------------------------------------ */
function hasContent(nodes: Node[]): boolean {
  return nodes.some(
    (node) =>
      node.kind !== "text" ||
      node.parts.some((part) => part.kind === "interp" || part.value.trim() !== ""),
  );
}

/**
 * Topologically sort modules so that dependencies are emitted before dependents.
 * Uses DFS-based cycle detection.
 */
function topoSortDependencies(modules: ResolvedModule[]): ResolvedModule[] {
  const visited = new Set<string>();
  const inStack = new Set<string>();
  const result: ResolvedModule[] = [];

  function visit(mod: ResolvedModule): void {
    if (visited.has(mod.id)) return;
    if (inStack.has(mod.id)) {
      throw new RmuError({
        code: "import-cycle",
        category: "semantic",
        message: `Circular dependency detected during code generation`,
        loc: { file: mod.id, line: 1, col: 1 },
      });
    }

    inStack.add(mod.id);

    // Visit all imports first
    for (const imp of mod.imports) {
      if (imp.target !== mod) {
        visit(imp.target);
      }
    }

    inStack.delete(mod.id);
    visited.add(mod.id);
    result.push(mod);
  }

  for (const mod of modules) {
    visit(mod);
  }

  return result;
}

class CodeGenerator {
  private readonly resolved: ResolvedProgram;
  private readonly isAsync: boolean;
  private lines: string[] = [];
  private readonly chunks: CodeChunk[] = [];
  private readonly indentCache = new Map<MixinDefNode, boolean>();
  private indent = 0;
  private pending = "";
  private counter = 0;
  private module: ResolvedModule;
  private blocksVar: string | null = null;

  constructor(resolved: ResolvedProgram, isAsync: boolean) {
    this.resolved = resolved;
    this.isAsync = isAsync;
    this.module = resolved.entry;
  }

  run(): GeneratedCode {
    // Sort dependencies topologically to ensure correct initialization order
    const sortedDeps = topoSortDependencies(this.resolved.dependencies);
    
    // Emit dependency modules in topological order
    for (const dep of sortedDeps) {
      this.emitModule(dep);
    }

    this.module = this.resolved.entry;
    this.blocksVar = null;

    const entry = this.fnSource(
      [DATA_PARAM],
      () => {
        this.line(`with (${DATA_PARAM} || {}) {`);
        this.indent = 1;
        this.importBindings(this.resolved.entry);
        this.mixinDefs(this.resolved.entry);
        this.children(this.resolved.entry.program.children);
        this.flush();
        this.indent = 0;
        this.line("}");
      },
      "render",
    );

    this.stmtMultiline(`return ${this.await}(${entry})(${DATA_PARAM});`);

    return {
      body: this.lines.join("\n"),
      params: [DATA_PARAM, RUNTIME_PARAM],
      chunks: this.chunks,
      loc: this.resolved.entry.program.loc,
    };
  }

  private get await(): string {
    return this.isAsync ? "await " : "";
  }

  private fresh(prefix: string): string {
    return `__rmu_${prefix}${this.counter++}`;
  }

  private line(text: string): void {
    this.lines.push("  ".repeat(this.indent) + text);
  }

  private stmt(text: string): void {
    this.flush();
    this.line(text);
  }

  private stmtMultiline(text: string): void {
    this.flush();
    const pad = "  ".repeat(this.indent);
    for (const line of text.split("\n")) this.lines.push(line === "" ? "" : pad + line);
  }

  private text(value: string): void {
    this.pending += value;
  }

  private flush(): void {
    if (this.pending === "") return;
    this.line(`${OUT} += ${JSON.stringify(this.pending)};`);
    this.pending = "";
  }

  private expr(code: string, loc: SourceLoc): string {
    this.chunks.push({ kind: "expr", code, loc });
    return `(${code})`;
  }

  private jsCode(code: string, loc: SourceLoc): string {
    this.chunks.push({ kind: "js", code, loc });
    return code;
  }

  private capture(emit: () => void): string[] {
    const lines = this.lines;
    const indent = this.indent;
    const pending = this.pending;
    const mod = this.module;
    const blocks = this.blocksVar;
    this.lines = [];
    this.indent = 0;
    this.pending = "";
    emit();
    this.flush();
    const out = this.lines;
    this.lines = lines;
    this.indent = indent;
    this.pending = pending;
    this.module = mod;
    this.blocksVar = blocks;
    return out;
  }

  private fnSource(
    params: string[],
    body: () => void,
    kind: "render" | "plain",
    trimTrailingNewline = false,
  ): string {
    const inner = this.capture(() => {
      if (kind === "render") this.line(`let ${OUT} = "";`);
      body();
      this.flush();
      if (kind === "render") {
        this.line(
          trimTrailingNewline ? `return ${OUT}.replace(/\\n$/, "");` : `return ${OUT};`,
        );
      }
    });
    const head = `${this.isAsync ? "async " : ""}(${params.join(", ")}) => {`;
    return [head, ...inner.map((line) => (line === "" ? "" : `  ${line}`)), "}"].join("\n");
  }

  private emitModule(mod: ResolvedModule): void {
    const source = this.fnSource(
      [DATA_PARAM],
      () => {
        this.module = mod;
        this.blocksVar = null;
        this.line(`with (${DATA_PARAM} || {}) {`);
        this.indent = 1;
        this.importBindings(mod);
        this.mixinDefs(mod);
        for (const child of mod.program.children) {
          if (child.kind === "js") this.js(child);
        }
        const entries = [...mod.exports.keys()].map((name) => `${JSON.stringify(name)}: ${name}`);
        this.stmt(`return { ${entries.join(", ")} };`);
        this.indent = 0;
        this.line("}");
      },
      "plain",
    );

    this.stmtMultiline(`const ${mod.moduleVar} = ${this.await}(${source})(${DATA_PARAM});`);
  }

  private importBindings(mod: ResolvedModule): void {
    const emitted = new Set<string>();
    for (const imp of mod.imports) {
      const names: string[] = [];
      const namespaces: { name: string; moduleVar: string }[] = [];

      for (const binding of imp.bindings) {
        if (emitted.has(binding.name)) continue;
        emitted.add(binding.name);

        if (binding.kind === "namespace") {
          namespaces.push({ name: binding.name, moduleVar: binding.moduleVar! });
        } else if (binding.exportName === binding.name) {
          names.push(binding.name);
        } else {
          names.push(`${binding.exportName}: ${binding.name}`);
        }
      }

      if (names.length > 0) {
        this.stmt(`const { ${names.join(", ")} } = ${imp.target.moduleVar};`);
      }
      for (const ns of namespaces) {
        this.stmt(`const ${ns.name} = ${ns.moduleVar};`);
      }
    }
  }

  private mixinDefs(mod: ResolvedModule): void {
    for (const node of mod.mixins.values()) this.mixinDef(node);
  }

  private mixinDef(node: MixinDefNode): void {
    const args = this.fresh("a");
    const blocks = this.fresh("b");
    const source = this.fnSource(
      [args, blocks],
      () => {
        this.blocksVar = blocks;
        this.bindParams(node.params, args);
        this.children(node.body);
      },
      "render",
      true,
    );

    this.stmtMultiline(`const ${node.name} = ${source};`);
  }

  private bindParams(params: MixinParam[], args: string): void {
    const taken = params
      .filter((p) => !p.pattern.startsWith("{") && !p.pattern.startsWith("..."))
      .map((p) => p.pattern);

    for (const param of params) {
      if (param.pattern.startsWith("...")) {
        const name = param.pattern.slice(3).trim();
        this.stmt(`const ${name} = ${RT}.rest(${args}, ${JSON.stringify(taken)});`);
        continue;
      }
      if (param.pattern.startsWith("{")) {
        this.stmt(`const ${param.pattern} = ${args};`);
        continue;
      }
      const read = `${args}[${JSON.stringify(param.pattern)}]`;
      if (param.default === null) {
        this.stmt(`const ${param.pattern} = ${read};`);
        continue;
      }
      this.chunks.push({ kind: "expr", code: param.default, loc: param.loc });
      this.stmt(`const ${param.pattern} = ${read} === undefined ? (${param.default}) : ${read};`);
    }
  }

  private indentable(def: MixinDefNode): boolean {
    const cached = this.indentCache.get(def);
    if (cached !== undefined) return cached;
    this.indentCache.set(def, true);
    const result = this.scanIndentable(def.body, new Set<MixinDefNode>([def]));
    this.indentCache.set(def, result);
    return result;
  }

  private scanIndentable(nodes: Node[], seen: Set<MixinDefNode>): boolean {
    for (const node of nodes) {
      if (node.kind === "tag" && RAW_TEXT_ELEMENTS.has(node.name.toLowerCase())) return false;
      if (node.kind === "mixinCall") {
        const call = this.resolved.calls.get(node);
        if (call === undefined) return false;
        if (!seen.has(call.def)) {
          seen.add(call.def);
          if (!this.scanIndentable(call.def.body, seen)) return false;
        }
      }
      for (const list of subLists(node)) {
        if (!this.scanIndentable(list, seen)) return false;
      }
    }
    return true;
  }

  private children(nodes: Node[]): void {
    for (const node of nodes) this.node(node);
  }

  private node(node: Node): void {
    switch (node.kind) {
      case "tag":
      case "voidTag":
        this.tag(node);
        break;
      case "text":
        this.textNode(node);
        break;
      case "comment":
        this.text(`<!--${node.value}-->`);
        break;
      case "doctype":
        this.text(node.value);
        break;
      case "js":
        this.js(node);
        break;
      case "if":
        this.ifNode(node);
        break;
      case "while":
        this.whileNode(node);
        break;
      case "each":
        this.eachNode(node);
        break;
      case "for":
        this.forNode(node);
        break;
      case "mixinCall":
        this.mixinCall(node);
        break;
      case "block":
        this.blockNode(node);
        break;
      case "import":
      case "mixinDef":
        break;
      case "program":
        this.children(node.children);
        break;
    }
  }

  private tag(node: TagNode | VoidTagNode): void {
    this.text(`<${node.name}`);
    for (const attribute of node.attrs) this.attribute(attribute);
    if (node.kind === "voidTag") {
      this.text(">");
      return;
    }
    if (node.selfClosing) {
      this.text(`></${node.name}>`);
      return;
    }
    this.text(">");
    this.children(node.children);
    this.text(`</${node.name}>`);
  }

  private attribute(attribute: Attr): void {
    switch (attribute.kind) {
      case "static":
        this.text(` ${attribute.name}="${attribute.value.replace(/"/g, "&quot;")}"`);
        break;
      case "expr":
        this.stmt(
          `${OUT} += ${RT}.attr(${JSON.stringify(attribute.name)}, ${this.expr(attribute.expr, attribute.loc)});`,
        );
        break;
      case "interp":
        this.stmt(
          `${OUT} += ${RT}.attrRaw(${JSON.stringify(attribute.name)}, ${this.concat(attribute.parts, "attr")});`,
        );
        break;
      case "spread":
        this.stmt(`${OUT} += ${RT}.attrs(${this.expr(attribute.expr, attribute.loc)});`);
        break;
    }
  }

  private textNode(node: TextNode): void {
    if (node.parts.every((part) => part.kind === "text")) {
      for (const part of node.parts) {
        if (part.kind === "text") this.text(part.value);
      }
      return;
    }
    this.stmt(`${OUT} += ${this.concat(node.parts, "text")};`);
  }

  private concat(parts: InterpPart[], mode: "text" | "attr" | "value"): string {
    const pieces: string[] = [];
    for (const part of parts) {
      if (part.kind === "text") {
        const value = mode === "attr" ? part.value.replace(/"/g, "&quot;") : part.value;
        if (value !== "") pieces.push(JSON.stringify(value));
        continue;
      }
      const helper = mode !== "value" && part.escape ? "escape" : "raw";
      pieces.push(`${RT}.${helper}(${this.expr(part.expr, part.loc)})`);
    }
    return pieces.length === 0 ? '""' : pieces.join(" + ");
  }

  private js(node: JsBlockNode): void {
    this.flush();
    this.chunks.push({ kind: "js", code: node.code, loc: node.loc });
    for (const line of node.code.split("\n")) this.lines.push(line);
  }

  private ifNode(node: IfNode): void {
    const [head, ...rest] = node.branches;
    this.stmt(`if (${this.expr(head.cond, head.condLoc)}) {`);
    this.indent++;
    this.children(head.body);
    for (const branch of rest) {
      this.flush();
      this.indent--;
      this.line(`} else if (${this.expr(branch.cond, branch.condLoc)}) {`);
      this.indent++;
      this.children(branch.body);
    }
    if (node.alternate !== null) {
      this.flush();
      this.indent--;
      this.line("} else {");
      this.indent++;
      this.children(node.alternate);
    }
    this.flush();
    this.indent--;
    this.line("}");
  }

  private whileNode(node: WhileNode): void {
    this.stmt(`while (${this.expr(node.cond, node.condLoc)}) {`);
    this.indent++;
    this.children(node.body);
    this.close();
  }

  private eachNode(node: EachNode): void {
    this.stmt(`for (const ${node.as} of ${this.expr(node.of, node.ofLoc)}) {`);
    this.indent++;
    this.children(node.body);
    this.close();
  }

  private forNode(node: ForNode): void {
    const init = node.init === null ? "" : this.jsCode(node.init, node.loc);
    const cond = node.cond === null ? "" : this.expr(node.cond, node.loc);
    const inc = node.inc === null ? "" : this.jsCode(node.inc, node.loc);
    this.stmt(`for (${init}; ${cond}; ${inc}) {`);
    this.indent++;
    this.children(node.body);
    this.close();
  }

  private close(): void {
    this.flush();
    this.indent--;
    this.line("}");
  }

  private mixinCall(node: MixinCallNode): void {
    const resolved = this.resolved.calls.get(node);
    if (resolved === undefined) {
      throw new RmuError({
        code: "unknown-mixin",
        category: "semantic",
        message: `Unknown mixin '${node.name}'`,
        loc: node.loc,
      });
    }

    const args = this.argsObject(node.args);
    const blocks = this.blocksObject(node.body);
    const call = `${this.await}${resolved.callee}(${args}, ${blocks})`;
    const value = this.indentable(resolved.def) ? `${RT}.indent(${call}, ${OUT})` : call;
    this.stmtMultiline(`${OUT} += ${value};`);
  }

  private argsObject(attrs: Attr[]): string {
    const pieces: string[] = [];
    for (const attr of attrs) {
      switch (attr.kind) {
        case "static":
          pieces.push(`${JSON.stringify(attr.name)}: ${JSON.stringify(attr.value)}`);
          break;
        case "expr":
          pieces.push(`${JSON.stringify(attr.name)}: ${this.expr(attr.expr, attr.loc)}`);
          break;
        case "interp":
          pieces.push(`${JSON.stringify(attr.name)}: ${this.concat(attr.parts, "value")}`);
          break;
        case "spread":
          pieces.push(`...${this.expr(attr.expr, attr.loc)}`);
          break;
      }
    }
    return pieces.length === 0 ? "{}" : `{ ${pieces.join(", ")} }`;
  }

  private blocksObject(body: Node[] | null): string {
    if (body === null) return "{}";
    const parts: string[] = [];
    const rest: Node[] = [];
    for (const child of body) {
      if (child.kind === "block" && child.name !== null) {
        parts.push(`${JSON.stringify(child.name)}: ${this.blockThunk(child.children)}`);
      } else {
        rest.push(child);
      }
    }
    if (hasContent(rest)) parts.push(`"default": ${this.blockThunk(rest)}`);
    return parts.length === 0 ? "{}" : `{ ${parts.join(", ")} }`;
  }

  private blockThunk(nodes: Node[]): string {
    return this.fnSource([], () => this.children(nodes), "render");
  }

  private blockNode(node: BlockNode): void {
    const blocks = this.blocksVar;
    if (blocks === null) {
      throw new RmuError({
        code: "block-outside-mixin",
        category: "semantic",
        message: "<block> is only allowed inside a <mixin>",
        loc: node.loc,
      });
    }

    const access = `${blocks}[${JSON.stringify(node.name ?? "default")}]`;
    if (node.children.length === 0) {
      this.stmt(`${OUT} += ${access} ? ${this.await}${access}() : "";`);
      return;
    }

    this.stmt(`if (${access}) {`);
    this.indent++;
    this.stmt(`${OUT} += ${this.await}${access}();`);
    this.flush();
    this.indent--;
    this.line("} else {");
    this.indent++;
    this.children(node.children);
    this.flush();
    this.indent--;
    this.line("}");
  }
}
