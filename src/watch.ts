import { watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { createBuilder, type BuildOptions } from './build.js';
import { renderOutputs, syncOutputs, writeOutput, type OutputFiles, type WriteStats } from './output/write.js';

export interface WatchOptions extends BuildOptions {
  /** Output folder, absolute. */
  outDir: string;
  /** Quiet period after the last change before rebuilding. Default 300 ms. */
  debounceMs?: number;
  /** Called after the initial build and after every update. */
  onUpdate?: (info: WatchUpdate) => void;
  onError?: (err: unknown) => void;
}

export interface WatchUpdate {
  /** True for the first, full build. */
  initial: boolean;
  /** Source and template files that triggered this update (relative to the root). */
  changed: string[];
  written: string[];
  removed: string[];
  reused: number;
  reparsed: number;
  ms: number;
  stats: WriteStats;
}

export interface Watcher {
  /** Resolves once the initial build is written and the watcher is listening. */
  ready: Promise<WatchUpdate>;
  close(): void;
}

const IGNORED = new Set(['node_modules', '.git', 'dist', '.codemap', '.angular', '.nx']);
const WATCHED = /\.(ts|html)$/;

/**
 * Keeps the map fresh while you work: watches the project, and on each burst of changes refreshes
 * only the touched files, re-analyses what depends on them and rewrites only the output files
 * whose content changed.
 */
export function watchProject(opts: WatchOptions): Watcher {
  const root = path.resolve(opts.root);
  const outDir = path.resolve(opts.outDir);
  const debounceMs = opts.debounceMs ?? 300;
  const builder = createBuilder({ ...opts, root });
  let previous: OutputFiles = new Map();
  let timer: NodeJS.Timeout | undefined;
  let running = false;
  let closed = false;
  const pending = new Set<string>();

  const run = async (changed: string[], initial: boolean): Promise<WatchUpdate> => {
    const t0 = performance.now();
    if (!initial) await builder.update(changed);
    const result = await builder.build();
    const { files, stats } = renderOutputs(result);
    let written: string[];
    let removed: string[] = [];
    if (initial) {
      writeOutput(result, outDir);
      written = [...files.keys()];
    } else {
      ({ written, removed } = syncOutputs(outDir, files, previous));
    }
    previous = files;
    return {
      initial,
      changed: changed.map((p) => path.relative(root, p).split(path.sep).join('/')),
      written,
      removed,
      reused: result.stats?.reused ?? 0,
      reparsed: result.stats?.reparsed ?? 0,
      ms: Math.round(performance.now() - t0),
      stats,
    };
  };

  const flush = async () => {
    timer = undefined;
    if (running || closed) return;
    running = true;
    try {
      while (pending.size && !closed) {
        const batch = [...pending];
        pending.clear();
        opts.onUpdate?.(await run(batch, false));
      }
    } catch (err) {
      opts.onError?.(err);
    } finally {
      running = false;
      // Changes that arrived while the last batch was being written.
      if (pending.size && !closed) schedule();
    }
  };

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void flush(), debounceMs);
  }

  let fsw: FSWatcher | undefined;
  const ready = run([], true).then((info) => {
    if (closed) return info;
    fsw = fsWatch(root, { recursive: true }, (_event, filename) => {
      if (!filename) return;
      const parts = filename.toString().split(/[\\/]/);
      if (parts.some((p) => IGNORED.has(p))) return;
      if (!WATCHED.test(parts[parts.length - 1] ?? '') && parts[parts.length - 1] !== 'package.json') return;
      pending.add(path.join(root, ...parts));
      schedule();
    });
    fsw.on('error', (err) => opts.onError?.(err));
    opts.onUpdate?.(info);
    return info;
  });

  return {
    ready,
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      fsw?.close();
    },
  };
}
