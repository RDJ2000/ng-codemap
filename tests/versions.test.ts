import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildMap } from '../src/build.js';
import { renderFile } from '../src/output/markdown.js';

const load = async (name: string) => {
  const result = await buildMap({ root: path.resolve(__dirname, 'fixtures', name) });
  const entry = result.entries.find((e) => e.file === 'src/app/item-list.component.ts')!;
  return { result, entry };
};

describe.each([
  ['ng16-app', 16],
  ['ng17-app', 17],
])('%s: real Angular %i compiler', (name, major) => {
  it('is a supported version and parses templates without warnings', async () => {
    const { result, entry } = await load(name);
    expect(result.env.major).toBe(major);
    expect(result.env.standaloneDefault).toBe(false);
    expect(result.env.compiler).not.toBeNull();
    expect([...result.env.warnings, ...result.entries.flatMap((e) => e.warnings)]).toEqual([]);
    expect(entry.templates[0]!.edges).toContainEqual(
      expect.objectContaining({ kind: 'event', to: 'ItemListComponent.pick' }),
    );
    expect(entry.templates[0]!.edges).toContainEqual(
      expect.objectContaining({ kind: 'child-bind', toName: 'BadgeComponent.cleared' }),
    );
  });
});

describe('template syntax of older versions', () => {
  it('Angular 16: structural directives and form controls', async () => {
    const md = renderFile((await load('ng16-app')).entry);
    expect(md).toContain('*ngIf=items.length ngIfElse=none');
    expect(md).toContain('*ngFor ngForOf=items');
    expect(md).toContain('controls: query(L2)');
  });

  it('Angular 17: built-in control flow and @defer', async () => {
    const blocks = (await load('ng17-app')).entry.templates[0]!.blocks.map((b) => b.label);
    expect(blocks).toEqual(['@if (items().length)', '@for (item of items())', '@else', '@defer (on idle)']);
  });
});
