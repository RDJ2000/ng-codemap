import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBuilder } from '../src/build.js';
import { renderOutputs, syncOutputs } from '../src/output/write.js';
import { watchProject, type WatchUpdate } from '../src/watch.js';

const dirs: string[] = [];
function project(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ng-codemap-watch-'));
  dirs.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const A = 'export class A {\n  one() {\n    return 1;\n  }\n}\n';
const B = 'export class B {\n  two() {\n    return 2;\n  }\n}\n';
const C = 'export interface Item {\n  name: string;\n}\n';

async function until(cond: () => boolean, ms = 8000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for the watcher');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('incremental builder', () => {
  it('reuses cached analysis and re-analyses only what changed', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B, 'src/c.ts': C });
    const builder = createBuilder({ root });

    expect((await builder.build()).stats).toEqual({ reused: 0, reparsed: 3 });
    expect((await builder.build()).stats).toEqual({ reused: 3, reparsed: 0 });

    writeFileSync(path.join(root, 'src/a.ts'), A.replace('one()', 'uno()'));
    await builder.update([path.join(root, 'src/a.ts')]);
    const edited = await builder.build();
    expect(edited.stats).toEqual({ reused: 2, reparsed: 1 });
    expect(edited.entries.find((e) => e.file === 'src/a.ts')!.symbols.map((s) => s.name)).toContain('uno');
  });

  it('re-analyses everything when a project-wide fact changes (a model field name)', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B, 'src/c.ts': C });
    const builder = createBuilder({ root });
    await builder.build();
    writeFileSync(path.join(root, 'src/c.ts'), C.replace('name', 'title'));
    await builder.update([path.join(root, 'src/c.ts')]);
    expect((await builder.build()).stats).toEqual({ reused: 0, reparsed: 3 });
  });

  it('picks up new files and drops deleted ones', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B });
    const builder = createBuilder({ root });
    await builder.build();

    writeFileSync(path.join(root, 'src/c.ts'), C);
    await builder.update([path.join(root, 'src/c.ts')]);
    expect((await builder.build()).entries.map((e) => e.file)).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);

    rmSync(path.join(root, 'src/b.ts'));
    await builder.update([path.join(root, 'src/b.ts')]);
    expect((await builder.build()).entries.map((e) => e.file)).toEqual(['src/a.ts', 'src/c.ts']);
  });

  it('does not let linking leak into the cache (repeated builds are identical)', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B });
    const builder = createBuilder({ root });
    const first = renderOutputs(await builder.build()).files;
    const second = renderOutputs(await builder.build()).files;
    expect([...second]).toEqual([...first]);
  });
});

describe('output sync', () => {
  it('writes only the files whose content changed and removes stale ones', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B });
    const out = path.join(root, '.codemap');
    const builder = createBuilder({ root });
    const first = renderOutputs(await builder.build()).files;
    const initial = syncOutputs(out, first, new Map());
    expect(initial.written.length).toBe(first.size);

    writeFileSync(path.join(root, 'src/a.ts'), A.replace('return 1', 'return 10'));
    await builder.update([path.join(root, 'src/a.ts')]);
    const second = renderOutputs(await builder.build()).files;
    const result = syncOutputs(out, second, first);
    // a.ts's entry, plus the always-changing hash holders: graph.json and manifest.json.
    expect(result.written.sort()).toEqual(['files/src/a.ts.md', 'graph.json', 'manifest.json'].sort());
    expect(result.unchanged).toBe(second.size - 3);
    expect(readFileSync(path.join(out, 'files/src/a.ts.md'), 'utf8')).toContain('h:');

    rmSync(path.join(root, 'src/b.ts'));
    await builder.update([path.join(root, 'src/b.ts')]);
    const third = renderOutputs(await builder.build()).files;
    expect(syncOutputs(out, third, second).removed).toContain('files/src/b.ts.md');
    expect(existsSync(path.join(out, 'files/src/b.ts.md'))).toBe(false);
  });
});

describe('watch', () => {
  it('updates the map on disk when files are edited, added and deleted', async () => {
    const root = project({ 'src/a.ts': A, 'src/b.ts': B });
    const out = path.join(root, '.codemap');
    const updates: WatchUpdate[] = [];
    const watcher = watchProject({ root, outDir: out, debounceMs: 60, onUpdate: (u) => updates.push(u) });
    try {
      const initial = await watcher.ready;
      expect(initial.initial).toBe(true);
      expect(readFileSync(path.join(out, 'files/src/a.ts.md'), 'utf8')).toContain('one');

      // edit
      writeFileSync(path.join(root, 'src/a.ts'), A.replace('one()', 'uno()'));
      await until(() => updates.some((u) => !u.initial && u.changed.includes('src/a.ts')));
      expect(readFileSync(path.join(out, 'files/src/a.ts.md'), 'utf8')).toContain('uno');
      const edit = updates.find((u) => !u.initial)!;
      expect(edit.reparsed).toBe(1);
      expect(edit.written).not.toContain('files/src/b.ts.md');

      // add
      writeFileSync(path.join(root, 'src/c.ts'), C);
      await until(() => existsSync(path.join(out, 'files/src/c.ts.md')));
      expect(readFileSync(path.join(out, 'INDEX.md'), 'utf8')).toContain('src/c.ts');

      // delete
      rmSync(path.join(root, 'src/b.ts'));
      await until(() => !existsSync(path.join(out, 'files/src/b.ts.md')));
      expect(readFileSync(path.join(out, 'INDEX.md'), 'utf8')).not.toContain('src/b.ts');
    } finally {
      watcher.close();
    }
  });

  it('ignores changes inside the output folder and other non-source files', async () => {
    const root = project({ 'src/a.ts': A });
    const out = path.join(root, '.codemap');
    const updates: WatchUpdate[] = [];
    const watcher = watchProject({ root, outDir: out, debounceMs: 40, onUpdate: (u) => updates.push(u) });
    try {
      await watcher.ready;
      writeFileSync(path.join(root, 'notes.txt'), 'hello');
      writeFileSync(path.join(out, 'scratch.md'), 'hello');
      await new Promise((r) => setTimeout(r, 400));
      expect(updates.filter((u) => !u.initial)).toEqual([]);
    } finally {
      watcher.close();
    }
  });
});
