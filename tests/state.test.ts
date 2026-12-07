import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMap, type BuildResult } from '../src/build.js';
import { buildGraph } from '../src/graph/build-graph.js';
import { renderOutputs } from '../src/output/write.js';
import { buildState, findFields, renderFieldTrace, traceField, type StateModel } from '../src/state-trace.js';

let result: BuildResult;
let models: StateModel[];
beforeAll(async () => {
  result = await buildMap({ root: path.resolve(__dirname, 'fixtures', 'state-app') });
  models = buildState(result.entries);
});

const trace = (query: string) => {
  const found = findFields(models, query);
  expect(found, query).toHaveLength(1);
  return { model: found[0]!.model, ...traceField(found[0]!.model, found[0]!.field) };
};
const changes = (query: string) =>
  trace(query).changes.map((c) => `L${c.write.line} ${c.write.op}${c.write.by ? ` by ${c.write.by}` : ''} <- ${c.causes.map((x) => x.trigger).join(', ')}`);

describe('state fields', () => {
  it('finds signals, subjects, inputs and assigned fields, but not injected services', () => {
    const fields = (owner: string) => models.find((m) => m.owner === owner)!.fields.map((f) => `${f.name}:${f.kind}`).sort();
    expect(fields('CartComponent')).toEqual([
      'lastCount:field', 'loading:field', 'log:field', 'open:field', 'page:signal', 'pageSize:signal', 'title:input',
    ]);
    expect(fields('CartStore')).toEqual(['changed$:BehaviorSubject', 'count:computed', 'items:signal']);
  });
});

describe('what changes a field', () => {
  it('lists writes in methods, callbacks, effects and template statements with their triggers', () => {
    expect(changes('CartComponent.page')).toEqual([
      'L21 set <- effect L20',
      'L38 set <- (click) template L4',
      'L3 set <- (click) template L3',
    ]);
    expect(trace('CartComponent.page').changes[1]!.write.after).toEqual(['if (!this.open) return']);
    expect(changes('CartComponent.open')).toEqual(['L2 = <- (click) template L2']);
  });

  it('includes writes from other classes and the triggers there', () => {
    expect(changes('CartStore.items')).toEqual([
      "L14 set <- http.get<string[]>('/api/cart') emits",
      'L20 update <- ShopComponent: (click) template L8',
      'L37 set by CartComponent <- CartComponent: (click) template L4',
    ]);
    // The service method that subscribed is called from a component's lifecycle hook.
    const t = trace('CartStore.items');
    expect(renderFieldTrace(t.model, t)).toContain("emits (L13), set up in load L12\n      <- CartComponent: ngOnInit");
  });

  it('shows a parent template binding as a write to an input', () => {
    expect(changes('CartComponent.title')).toEqual([expect.stringMatching(/^L8 bound by ShopComponent <- ShopComponent template \[title\] L8/)]);
  });

  it('follows inherited fields and fields written in subscriptions to another class', () => {
    expect(changes('CartComponent.loading')).toEqual([
      'L26 = <- ngOnInit',
      'L5 = <- CartStore.changed$.subscribe',
      'L9 = <- (click) template L6',
    ]);
    expect(changes('CartComponent.log')).toEqual(['L30 push <- CartStore.changed$.subscribe']);
  });
});

describe('what a change sets off', () => {
  it('follows computed signals and subscriptions in other classes', () => {
    const t = trace('CartStore.items');
    expect(t.runs).toContain('count (computed) L9');
    expect(trace('CartStore.changed$').runs).toEqual([
      'CartComponent changed$.subscribe in ngOnInit → writes CartComponent.lastCount, CartComponent.log, CartComponent.loading',
    ]);
  });

  it('reports effects that write each other\'s inputs', () => {
    const t = trace('CartComponent.page');
    expect(t.runs.slice(0, 2)).toEqual(['effect L17 in constructor → writes pageSize', 'effect L20 in constructor → writes page']);
    expect(t.loops).toEqual(['page → effect L20 → page', 'page → effect L17 → pageSize → effect L20 → page']);
  });

  it('lists who reads a field, including other classes', () => {
    const t = trace('CartStore.items');
    expect(t.readBy.derived).toEqual(['count L9']);
    expect(renderFieldTrace(trace('CartComponent.page').model, trace('CartComponent.page'))).toContain('Possible loops');
    expect(trace('CartComponent.log').readBy.members).toEqual([]);
    expect(renderFieldTrace(trace('CartComponent.loading').model, trace('CartComponent.loading'))).toContain('template src/app/cart.component.html L5');
  });
});

describe('output', () => {
  it('writes a state document and links it from the file entry', () => {
    const { files } = renderOutputs(result);
    expect(files.get('files/src/app/cart.component.ts.md')).toContain('files/src/app/cart.component.ts.state.md');
    expect(files.get('files/src/app/cart.component.ts.state.md')).toContain('### CartComponent.page');
  });

  it('draws writes and listeners in the graph', () => {
    const graph = buildGraph(result.entries);
    const ids = new Set(graph.nodes.map((n) => n.id));
    expect(graph.links.filter((l) => !ids.has(l.from) || !ids.has(l.to))).toEqual([]);
    const page = graph.nodes.find((n) => n.label === 'CartComponent.page')!;
    expect(page.notes?.length).toBeGreaterThan(0);
  });
});

describe('found on a real project', () => {
  it('counts a method called from another class\'s template as a trigger', () => {
    const t = trace('CartStore.items');
    expect(renderFieldTrace(t.model, t)).toContain('<- ShopComponent: (click) template L8');
  });

  it('counts a template calling an inherited method as a trigger', () => {
    expect(changes('CartComponent.loading')).toContain('L9 = <- (click) template L6');
  });
});
