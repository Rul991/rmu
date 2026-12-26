import { describe, expect, it } from "bun:test";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ENTRY = join(import.meta.dir, "..", "src", "index.ts");
const FIXTURES = join(import.meta.dir, "fixtures");

interface Result {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[], cwd: string = FIXTURES): Promise<Result> {
  const proc = Bun.spawn([process.execPath, ENTRY, ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode: await proc.exited, stdout, stderr };
}

async function withTemp<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "rmu-cli-"));
  try {
    return await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("cli: render", () => {
  it("writes HTML to stdout", async () => {
    const result = await run(["render", "simple.rmu"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('<div class="box">hi</div>\n');
  });

  it("applies --data", async () => {
    const result = await run(["render", "data.rmu", "--data", "data.json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("<p>hi</p>\n");
  });

  it("supports --format pretty and --indent", async () => {
    const result = await run(["render", "simple.rmu", "--format", "pretty", "--indent", "2"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('<div class="box">hi</div>\n');
  });

  it("reports diagnostics with exit 1", async () => {
    const result = await run(["render", "broken.rmu"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("──>");
    expect(result.stderr).toContain("Unexpected closing tag");
  });

  it("reports missing files with exit 2", async () => {
    const result = await run(["render", "nope.rmu"]);
    expect(result.exitCode).toBe(2);
  });
});

describe("cli: compile", () => {
  it("writes static HTML by default", async () => {
    await withTemp(async (dir) => {
      const result = await run(["compile", "simple.rmu", "--out", dir]);
      expect(result.exitCode).toBe(0);
      const file = Bun.file(join(dir, "simple.html"));
      expect(await file.text()).toBe('<div class="box">hi</div>\n');
    });
  });

  it("writes a JS module with --js", async () => {
    await withTemp(async (dir) => {
      const result = await run(["compile", "simple.rmu", "--js", "--out", dir]);
      expect(result.exitCode).toBe(0);
      const text = await Bun.file(join(dir, "simple.js")).text();
      expect(text).toContain("export default");
      expect(text).toContain("new (Function)");
    });
  });

  it("reads root from rulmarkup.config.ts", async () => {
    const result = await run(["render", "site/index.rmu"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("<b>hello</b>\n");
  });
});

describe("cli: check", () => {
  it("is silent on success", async () => {
    const result = await run(["check", "simple.rmu"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("fails on a broken template", async () => {
    const result = await run(["check", "broken.rmu"]);
    expect(result.exitCode).toBe(1);
  });

  it("shows the offending source line from an imported file", async () => {
    await withTemp(async (dir) => {
      await writeFile(join(dir, "main.rmu"), '<import path="./lib.rmu" />\n', "utf8");
      await writeFile(join(dir, "lib.rmu"), "<div>\n  <span></div>\n", "utf8");
      const result = await run(["check", "main.rmu"], dir);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("lib.rmu:2:");
      expect(result.stderr).toContain("<span></div>");
    });
  });
});

describe("cli: fmt", () => {
  it("--check reports unformatted files", async () => {
    const result = await run(["fmt", "--check", "unformatted.rmu"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("unformatted.rmu");
  });

  it("formats in place and is idempotent", async () => {
    await withTemp(async (dir) => {
      await cp(join(FIXTURES, "unformatted.rmu"), join(dir, "a.rmu"));
      const first = await run(["fmt", "a.rmu"], dir);
      expect(first.exitCode).toBe(0);
      expect(await Bun.file(join(dir, "a.rmu")).text()).toBe(
        "<div>\n    <span>x</span>\n</div>\n",
      );
      const second = await run(["fmt", "--check", "a.rmu"], dir);
      expect(second.exitCode).toBe(0);
    });
  });
});

describe("cli: usage", () => {
  it("prints help", async () => {
    const result = await run(["--help"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("rmu compile");
  });

  it("rejects unknown commands", async () => {
    const result = await run(["nope", "simple.rmu"]);
    expect(result.exitCode).toBe(2);
  });
});
