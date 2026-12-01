import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { initInstructions, snippet } from '../src/init.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'ng-codemap-init-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const read = (root: string, f: string) => readFileSync(path.join(root, f), 'utf8');

describe('init', () => {
  it('creates the instruction files for claude, copilot and cursor', () => {
    const root = tmp();
    const actions = initInstructions(root);
    expect(actions.map((a) => [a.file, a.action])).toEqual([
      ['CLAUDE.md', 'created'],
      ['.github/copilot-instructions.md', 'created'],
      ['.cursor/rules/ng-codemap.mdc', 'created'],
    ]);
    expect(existsSync(path.join(root, 'AGENTS.md'))).toBe(false);
    expect(read(root, 'CLAUDE.md')).toContain('.codemap/INDEX.md');
    expect(read(root, 'CLAUDE.md')).toContain('.codemap/FIELDS.md');
    // Cursor needs frontmatter to always apply the rule.
    expect(read(root, '.cursor/rules/ng-codemap.mdc').startsWith('---\n')).toBe(true);
    expect(read(root, '.cursor/rules/ng-codemap.mdc')).toContain('alwaysApply: true');
  });

  it('keeps existing content, appends the block once, and is idempotent', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'CLAUDE.md'), '# My project\n\nUse tabs.\n');
    expect(initInstructions(root, { targets: ['claude'] })[0]!.action).toBe('updated');
    const once = read(root, 'CLAUDE.md');
    expect(once.startsWith('# My project\n\nUse tabs.\n')).toBe(true);
    expect(once.match(/ng-codemap:start/g)).toHaveLength(1);

    expect(initInstructions(root, { targets: ['claude'] })[0]!.action).toBe('unchanged');
    expect(read(root, 'CLAUDE.md')).toBe(once);
  });

  it('refreshes the block in place when the output folder changes, leaving the rest alone', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'CLAUDE.md'), 'before\n');
    initInstructions(root, { targets: ['claude'] });
    writeFileSync(path.join(root, 'CLAUDE.md'), read(root, 'CLAUDE.md') + '\nafter\n');

    const result = initInstructions(root, { targets: ['claude'], out: 'docs/map' });
    expect(result[0]!.action).toBe('updated');
    const text = read(root, 'CLAUDE.md');
    expect(text).toContain('docs/map/INDEX.md');
    expect(text).not.toContain('`.codemap/INDEX.md`');
    expect(text.startsWith('before\n')).toBe(true);
    expect(text.trimEnd().endsWith('after')).toBe(true);
    expect(text.match(/ng-codemap:start/g)).toHaveLength(1);
  });

  it('preserves CRLF line endings of existing files', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'CLAUDE.md'), '# Title\r\n\r\ntext\r\n');
    initInstructions(root, { targets: ['claude'] });
    const text = read(root, 'CLAUDE.md');
    expect(text).toContain('\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('dry run reports but writes nothing', () => {
    const root = tmp();
    const actions = initInstructions(root, { dryRun: true });
    expect(actions.every((a) => a.action === 'created')).toBe(true);
    expect(existsSync(path.join(root, 'CLAUDE.md'))).toBe(false);
  });

  it('remove strips the block, keeps other content, and deletes files that held only the block', () => {
    const root = tmp();
    writeFileSync(path.join(root, 'CLAUDE.md'), '# Mine\n\nKeep this.\n');
    initInstructions(root, { targets: ['claude', 'cursor'] });

    const removed = initInstructions(root, { targets: ['claude', 'cursor', 'copilot'], remove: true });
    expect(removed.map((a) => a.action)).toEqual(['removed', 'removed', 'absent']);
    expect(read(root, 'CLAUDE.md')).toBe('# Mine\n\nKeep this.\n');
    expect(existsSync(path.join(root, '.cursor/rules/ng-codemap.mdc'))).toBe(false);
  });

  it('snippet names the map folder it is given', () => {
    expect(snippet('out/map/')).toContain('`out/map/INDEX.md`');
  });
});
