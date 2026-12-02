import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildMap } from '../src/build.js';
import { writeOutput } from '../src/output/write.js';

let base: string;
let root: string;
const at = (...p: string[]) => path.join(root, ...p);
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const build = async (out: string) => writeOutput(await buildMap({ root }), path.resolve(root, out));

beforeEach(() => {
  base = mkdtempSync(path.join(os.tmpdir(), 'ng-codemap-out-'));
  root = path.join(base, 'project');
  put(at('src/a.ts'), 'export class A { one() {} }\n');
  put(at('src/b.ts'), 'export class B { two() {} }\n');
  put(at('docs/guide.md'), 'keep me');
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('output folder safety', () => {
  it.each(['.', '..', 'src', 'docs'])('refuses --out %s and deletes nothing', async (out) => {
    await expect(build(out)).rejects.toThrow(/Refusing to write/);
    expect(existsSync(at('src/a.ts'))).toBe(true);
    expect(readFileSync(at('docs/guide.md'), 'utf8')).toBe('keep me');
    expect(existsSync(at('docs/INDEX.md'))).toBe(false);
  });

  it('refuses a link that leads back to the project', async () => {
    symlinkSync(root, path.join(base, 'alias'), 'junction');
    await expect(build('../alias')).rejects.toThrow(/Refusing to write/);
    expect(existsSync(at('src/a.ts'))).toBe(true);
  });

  it('is not fooled by an unrelated manifest.json', async () => {
    put(at('docs/manifest.json'), '{"name":"web app"}');
    await expect(build('docs')).rejects.toThrow(/Refusing to write/);
  });

  it('accepts a new or empty folder', async () => {
    mkdirSync(at('empty'));
    await build('empty');
    await build('fresh/map');
    expect(existsSync(at('empty/INDEX.md'))).toBe(true);
    expect(existsSync(at('fresh/map/INDEX.md'))).toBe(true);
  });

  it('on a rebuild removes stale entries and keeps files it did not write', async () => {
    await build('.codemap');
    put(at('.codemap/notes.md'), 'mine');
    put(at('.codemap/architecture.html'), 'stale page');
    rmSync(at('src/b.ts'));
    await build('.codemap');
    expect(existsSync(at('.codemap/files/src/b.ts.md'))).toBe(false);
    expect(existsSync(at('.codemap/architecture.html'))).toBe(false);
    expect(readFileSync(at('.codemap/notes.md'), 'utf8')).toBe('mine');
  });

  it('upgrades a folder written by 0.1.0, whose manifest lists no outputs', async () => {
    await build('.codemap');
    const file = at('.codemap/manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    delete manifest.outputs;
    writeFileSync(file, JSON.stringify(manifest));
    put(at('.codemap/files/src/b.ts.r1.md'), 'old region');
    rmSync(at('src/b.ts'));
    await build('.codemap');
    expect(existsSync(at('.codemap/files/src/b.ts.md'))).toBe(false);
    expect(existsSync(at('.codemap/files/src/b.ts.r1.md'))).toBe(false);
  });

  it('never deletes outside the folder, whatever the manifest says', async () => {
    await build('.codemap');
    const file = at('.codemap/manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    symlinkSync(at('docs'), at('.codemap/linked'), 'junction');
    manifest.outputs.push('../docs/guide.md', at('docs/guide.md'), 'linked/guide.md');
    writeFileSync(file, JSON.stringify(manifest));
    await build('.codemap');
    expect(readFileSync(at('docs/guide.md'), 'utf8')).toBe('keep me');
  });
});
