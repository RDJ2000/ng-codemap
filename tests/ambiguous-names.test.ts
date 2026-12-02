/** The same class name, selector or pipe in several files must never produce a link to the wrong one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMap, type BuildResult } from '../src/build.js';
import { buildGraph, reach } from '../src/graph/build-graph.js';
import { renderFile } from '../src/output/markdown.js';

// Inside the repository, so the template compiler is found in its node_modules.
const root = mkdtempSync(path.resolve(__dirname, 'fixtures/tmp-names-'));
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
};
let result: BuildResult;
const entry = (f: string) => result.entries.find((e) => e.file === `src/${f}`)!;

const service = (pad: string, signal: string) => `${pad}import { signal } from '@angular/core';
export class ListBase { readonly ${signal} = signal(0); shared() {} }
export class Api extends ListBase { load() {} }
`;
const badge = (pad: string) => `${pad}import { Component } from '@angular/core';
@Component({ selector: 'app-badge', template: '' })
export class Badge {}
`;

beforeAll(async () => {
  put('package.json', '{"dependencies":{"@angular/core":"^20.0.0"}}');
  put('src/a/api.ts', service('', 'pageA'));
  put('src/z/api.ts', service('\n\n\n', 'pageZ'));
  put('src/a/badge.ts', badge(''));
  put('src/z/badge.ts', badge('\n\n\n'));
  put('src/store.ts', 'export class Store { dispatch() {} }\n');
  put(
    'src/uses-a.ts',
    `import { Component, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { Api, ListBase } from './a/api';
import { Badge } from './a/badge';
@Component({ selector: 'app-uses-a', imports: [Badge], template: '<app-badge />' })
export class UsesA extends ListBase {
  private api = inject(Api);
  private store = inject(Store);
  go() { this.api.load(); this.api.shared(); this.pageA.set(1); this.store.dispatch(x); }
}
`,
  );
  put(
    'src/unclear.ts',
    `import { Component, inject } from '@angular/core';
import { Api } from '@lib/api';
@Component({ selector: 'app-unclear', template: '<app-badge />' })
export class Unclear {
  private api = inject(Api);
  go() { this.api.load(); }
}
`,
  );
  put(
    'src/escapes.ts',
    `import { Component } from '@angular/core';
@Component({
  selector: 'app-escapes',
  template: \`
    <p title="a\\nb\\\\">x</p>
    <button (click)="go()">first</button>
    <p>one \\
    two</p>
    <button (click)="go()">\\\`</button>
  \`,
})
export class Escapes { go() {} }
`,
  );
  result = await buildMap({ root });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('repeated names', () => {
  it('follows the imports of the referring file, also for base classes', () => {
    const calls = entry('uses-a.ts').edges.filter((x) => x.kind === 'call');
    expect(calls.find((x) => x.to === 'Api.load')).toMatchObject({ toFile: 'src/a/api.ts', toRange: [3, 3] });
    expect(calls.find((x) => x.to === 'Api.shared')).toMatchObject({ toFile: 'src/a/api.ts', toName: 'ListBase.shared' });
    expect(entry('uses-a.ts').edges).toContainEqual(expect.objectContaining({ kind: 'write', to: 'pageA' }));
    const used = entry('uses-a.ts').templates[0]!.edges.find((x) => x.kind === 'uses-component');
    expect(used).toMatchObject({ toName: 'Badge', toFile: 'src/a/badge.ts' });
  });

  it('leaves the link out and marks the call when it cannot tell', () => {
    const e = entry('unclear.ts');
    const call = e.edges.find((x) => x.kind === 'call')!;
    expect(call).toMatchObject({ to: 'Api.load', uncertain: true });
    expect(call.toFile).toBeUndefined();
    expect(renderFile(e)).toContain('-> Api.load?');
    expect(e.edges.find((x) => x.kind === 'inject')!.toFile).toBeUndefined();
    expect(e.templates[0]!.edges.filter((x) => x.kind === 'uses-component')).toEqual([]);
  });

  it('does not link a framework class to a project class of the same name', () => {
    expect(entry('uses-a.ts').edges.find((x) => x.kind === 'inject' && x.to === 'Store')!.toFile).toBeUndefined();
  });

  it('continues graph chains through inherited methods', () => {
    const graph = buildGraph(result.entries);
    const go = graph.nodes.find((n) => n.label === 'UsesA.go')!;
    const labels = [...reach(graph, go.id, 'down')].map((id) => graph.nodes.find((n) => n.id === id)!);
    expect(labels.find((n) => n.label === 'ListBase.shared')?.file).toBe('src/a/api.ts');
  });
});

describe('inline template line numbers', () => {
  it('are not shifted by escapes or line continuations', () => {
    expect(entry('escapes.ts').templates[0]!.edges.filter((x) => x.kind === 'event').map((x) => x.line)).toEqual([6, 9]);
  });
});
