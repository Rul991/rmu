# Performance

`bun run bench` measures the paths that matter for daily use and the SPEC.md §8 target (`rmu compile` over 1000 files):

1. `renderSync`: compile and render a representative template with a conditional, a loop and class arrays;
2. `formatSource`: `.rmu` formatter throughput;
3. `rmu compile`: compile a generated 1000-file corpus with `--concurrency 8` and verify every output file exists.

## Recorded run

Environment: Bun 1.4.5, linux-x64, local SSD. The command was `bun run bench` with its defaults (2000 iterations, 1000 files).

| Benchmark | Iterations | Time | Throughput |
|---|---:|---:|---:|
| `renderSync` | 2000 | 331 ms | ~6 048 ops/s |
| `formatSource` | 2000 | 92 ms | ~21 685 ops/s |
| `rmu compile` | 1000 files | 491 ms | ~2 035 files/s |

The 1000-file CLI compile, including process startup, finishes in about half a second on this machine and satisfies the §8 goal. Results vary by machine. Run `bun run bench -- --json` locally or in CI to compare.

## Profiling notes

- Compile time is mostly `new Function` instantiation and parsing per template, roughly 0.2 ms for a small template. Rendering itself is string concatenation through runtime helpers.
- `formatSource` tokenizes the source twice: once for tag reflow and once for indentation. At about 21k docs/s for small templates it is not a bottleneck.
- The CLI uses a bounded promise pool over files and loads `rulmarkup.config.*` once per invocation. Imports are resolved and parsed per entry file. A cross-file compilation cache is a possible future optimization for projects with large shared import graphs.
- For a CPU profile:

  ```bash
  bun --cpu-prof --cpu-prof-dir=/tmp/rmu-prof run scripts/bench.ts --files 500 --iterations 1000
  ```

Benchmarks are not part of `bun test`. They write only to a temporary directory, which is removed after the CLI measurement.
