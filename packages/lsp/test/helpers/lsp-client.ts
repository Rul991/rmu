import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
* Minimal LSP client over stdio + a bundling helper, so integration tests run
* the exact artifact that ships inside the VS Code extension.
*
* Framing note: `Content-Length` counts BYTES, so the receive buffer is kept
* as a Buffer and bodies are sliced by byte length — slicing a decoded string
* would corrupt any message containing multi-byte UTF-8 (e.g. hover docs).
*/
const SERVER_SRC = join(import.meta.dir, "..", "..", "src", "server.ts");

export interface Message {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
}

export interface BuiltServer {
  file: string;
  code: string;
  cleanup: () => Promise<void>;
}

export async function buildServer(): Promise<BuiltServer> {
  const dir = await mkdtemp(join(tmpdir(), "rmu-lsp-"));
  const result = await Bun.build({
    entrypoints: [SERVER_SRC],
    outdir: dir,
    target: "node",
    format: "cjs",
    external: ["vscode"],
  });
  if (!result.success) {
    await rm(dir, { recursive: true, force: true });
    throw new Error("failed to bundle the lsp server");
  }
  const file = join(dir, "server.js");
  const code = await Bun.file(file).text();
  return { file, code, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export class LspClient {
  readonly proc: Bun.Subprocess<"pipe", "pipe", "pipe">;
  readonly notifications: Message[] = [];
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly stderrChunks: string[] = [];
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;

  constructor(serverFile: string) {
    const proc = Bun.spawn([process.execPath, serverFile], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.proc = proc;
    this.reader = proc.stdout.getReader() as unknown as ReadableStreamDefaultReader<Uint8Array>;
    void (async () => {
      const stderr = proc.stderr.getReader();
      const decode = new TextDecoder();
      for (;;) {
        const chunk = await stderr.read();
        if (chunk.done) break;
        this.stderrChunks.push(decode.decode(chunk.value, { stream: true }));
      }
    })();
  }

  stderrText(): string {
    return this.stderrChunks.join("");
  }

  send(message: Message): void {
    const body = JSON.stringify(message);
    this.proc.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    this.send({ jsonrpc: "2.0", id, method, params });
    return this.response(id);
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  async response(id: number): Promise<unknown> {
    for (;;) {
      const message = await this.nextMessage();
      if (message.id === id) return message.result;
    }
  }

  /** Resolves with the first notification matching method + predicate. */
  async waitForNotification(
    method: string,
    predicate: (params: unknown) => boolean,
    timeoutMs = 10_000,
  ): Promise<unknown> {
    const existing = this.notifications.find(
      (message) => message.method === method && predicate(message.params),
    );
    if (existing !== undefined) return existing.params;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const message = await this.nextMessage(deadline);
      if (message.method === method && predicate(message.params)) return message.params;
    }
  }

  private async nextMessage(deadline = Date.now() + 10_000): Promise<Message> {
    const separator = Buffer.from("\r\n\r\n", "ascii");
    for (;;) {
      const headerEnd = this.buffer.indexOf(separator);
      if (headerEnd >= 0) {
        const match = /Content-Length: (\d+)/i.exec(this.buffer.slice(0, headerEnd).toString("ascii"));
        if (match !== null) {
          const length = Number(match[1]);
          const bodyStart = headerEnd + separator.length;
          if (this.buffer.length >= bodyStart + length) {
            const body = this.buffer.slice(bodyStart, bodyStart + length).toString("utf8");
            this.buffer = this.buffer.slice(bodyStart + length);
            const message = JSON.parse(body) as Message;
            if (message.id === undefined) this.notifications.push(message);
            return message;
          }
        }
      }
      if (Date.now() > deadline) {
        throw new Error(`timed out waiting for the LSP server. stderr:\n${this.stderrText()}`);
      }
      const chunk = await this.reader.read();
      if (chunk.done) {
        throw new Error(`LSP server closed stdout. stderr:\n${this.stderrText()}`);
      }
      this.buffer = Buffer.concat([this.buffer, Buffer.from(chunk.value)]);
    }
  }

  /** Graceful shutdown at the protocol level; returns the shutdown result. */
  async dispose(): Promise<unknown> {
    let shutdownResult: unknown = null;
    try {
      shutdownResult = await this.request("shutdown", null);
      this.notify("exit", null);
    } catch {
      /* the assertions already covered the interesting parts */
    }
    const exited = Promise.race([
      this.proc.exited,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
    ]);
    if ((await exited) === null) this.proc.kill();
    await this.proc.exited;
    return shutdownResult;
  }
}

export async function withServer<T>(fn: (client: LspClient) => Promise<T>): Promise<T> {
  const server = await buildServer();
  try {
    expectSelfContained(server.code);
    const client = new LspClient(server.file);
    try {
      const init = (await client.request("initialize", {
        processId: null,
        rootUri: null,
        capabilities: {},
      })) as { capabilities: Record<string, unknown> };
      client.notify("initialized", {});
      const result = await fn(client);
      return withCapabilities(result, init);
    } finally {
      await client.dispose();
    }
  } finally {
    await server.cleanup();
  }
}

function expectSelfContained(code: string): void {
  if (code.includes('require("vscode-languageserver') || code.includes("require('vscode-languageserver")) {
    throw new Error("the lsp bundle must not keep vscode-languageserver external");
  }
}

function withCapabilities<T>(result: T, init: { capabilities: Record<string, unknown> }): T {
  void init;
  return result;
}