/** Regressions for bugs found on a real Angular 18 + NgRx app. */
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildMap, type BuildResult } from '../src/build.js';
import { buildGraph, reach } from '../src/graph/build-graph.js';
import { renderFile, renderIndex } from '../src/output/markdown.js';

const root = path.resolve(__dirname, 'fixtures/clinic-patterns');

let result: BuildResult;
const entry = (f: string) => {
  const e = result.entries.find((x) => x.file === `src/app/${f}`);
  if (!e) throw new Error(`no entry for ${f}`);
  return e;
};
const md = (f: string) => renderFile(entry(f));
beforeAll(async () => {
  result = await buildMap({ root });
});

describe('A1: createReducer inside createFeature', () => {
  it('lists every handled action with the line of its on() call', () => {
    const on = entry('state/visits.reducer.ts').edges.filter((x) => x.kind === 'ngrx-on');
    expect(on.map((x) => [x.from, x.to, x.line])).toEqual([
      ['visitsFeature', 'VisitsActions.load', 8],
      ['visitsFeature', 'VisitsActions.loadSuccess', 9],
      ['visitsFeature', 'VisitsActions.loadFailure', 10],
      ['visitsFeature', 'VisitsActions.saveFailure', 10],
    ]);
    expect(md('state/visits.reducer.ts')).toMatch(
      /const visitsFeature L4-15 \(feature\(visits\)\) handles VisitsActions\.load L8, VisitsActions\.loadSuccess L9, VisitsActions\.loadFailure L10, VisitsActions\.saveFailure L10/,
    );
  });
});

describe('A2: actions emitted through createActionGroup', () => {
  it('reports Group.event(...) calls in effects, linked to the event line', () => {
    const emitted = entry('state/visits.effects.ts').edges.filter((x) => x.kind === 'ngrx-emit');
    expect(emitted.map((x) => x.to)).toEqual(['VisitsActions.loadSuccess', 'VisitsActions.loadFailure']);
    expect(emitted[0]).toMatchObject({ toFile: 'src/app/state/visits.actions.ts', toRange: [7, 7] });
  });

  it('does not report ordinary method calls as emitted actions', () => {
    const emitted = entry('state/visits.effects.ts').edges.filter((x) => x.kind === 'ngrx-emit').map((x) => x.to);
    expect(emitted.join()).not.toMatch(/update|success\(|toasts|api/);
    expect(md('state/visits.effects.ts')).toContain('dispatch VisitsActions.loadSuccess:L7, VisitsActions.loadFailure:L8');
  });

  it('stays compact: one mention of the actions file, no actions$.pipe call', () => {
    const line = md('state/visits.effects.ts').split('\n').find((l) => l.includes('load$(effect)'))!;
    expect(line.match(/visits\.actions\.ts/g)).toHaveLength(1);
    expect(line).not.toContain('Actions.pipe');
  });
});

describe('A3: selections through inject(Store)', () => {
  it('records selectSignal and select on inject(Store), and feature selectors', () => {
    const selects = entry('pages/visit-list.component.ts').edges.filter((x) => x.kind === 'ngrx-select');
    expect(selects.map((x) => [x.from.split('.')[1], x.to])).toEqual([
      ['ids', 'selectVisitIds'],
      ['error', 'visitsFeature.selectError'],
      ['rows$', 'selectVisitIds'],
    ]);
    const text = md('pages/visit-list.component.ts');
    expect(text).toContain('ids(selectSignal) select selectVisitIds @src/app/state/visits.reducer.ts:L17');
    expect(text).not.toContain('Store.select');
  });
});

describe('A3, same assumption elsewhere: inject(FormBuilder).group', () => {
  it('labels a form built straight from inject()', () => {
    expect(entry('pages/visit-list.component.ts').symbols.find((s) => s.name === 'search')?.detail).toBe('FormGroup(q)');
  });
});

describe('B1: lazy child routes', () => {
  const routes = () => result.entries.flatMap((e) => e.routes);

  it('prefixes lazy routes with the parent path, through two levels', () => {
    const inBilling = entry('billing/billing.routes.ts').routes.map((r) => r.path);
    expect(inBilling).toEqual(['/billing', '/billing', '/billing/new', '/billing/archive']);
    expect(entry('billing/archive.routes.ts').routes.map((r) => r.path)).toEqual(['/billing/archive/:year']);
  });

  it('shows guards inherited from ancestors, but not canDeactivate', () => {
    const year = routes().find((r) => r.path === '/billing/archive/:year')!;
    expect(year.inherited).toEqual(['authGuard', 'roleGuard']);
    expect(year.parentData).toBe("{ roles: ['admin'] }");
    const shellChild = entry('app.routes.ts').routes.find((r) => r.path === '/billing')!;
    expect(shellChild.inherited).toEqual(['authGuard']);
    expect(renderIndex(result.entries, [])).toContain('/billing/new -> InvoiceListComponent guards: leaveGuard inherited: authGuard,roleGuard');
  });

  it('keeps line numbers pointing into the child file', () => {
    expect(entry('billing/billing.routes.ts').routes.map((r) => r.line)).toEqual([5, 8, 9, 10]);
  });

  it('nests lazy routes under their parent in the graph', () => {
    const graph = buildGraph(result.entries);
    const parent = graph.nodes.find((n) => n.kind === 'route' && n.file?.endsWith('app.routes.ts') && n.label === '/billing')!;
    const year = graph.nodes.find((n) => n.label === '/billing/archive/:year')!;
    const nested = new Map(graph.links.filter((l) => l.kind === 'nests').map((l) => [l.to, l.from]));
    let at: string | undefined = year.id;
    const chain: string[] = [];
    while ((at = nested.get(at!))) chain.push(at);
    expect(chain).toContain(parent.id);
  });
});

describe('B2: writes to inherited state', () => {
  it('records a write to a signal declared in the base class', () => {
    const writes = entry('pages/visit-list.component.ts')
      .edges.filter((x) => x.kind === 'write' && x.from.endsWith('.filterBy'))
      .map((x) => x.to);
    expect(writes).toEqual(['status', 'page']);
    expect(md('pages/visit-list.component.ts')).toContain('filterBy writes status,page');
  });
});

describe('B3: template calls on injected stores and services', () => {
  const events = () => entry('billing/invoice-list.component.ts').templates[0]!.edges.filter((x) => x.kind === 'event');

  it('names the method on the store or service instead of the field', () => {
    expect(events().map((x) => x.to)).toEqual([
      'BillingStore.setFilter',
      'BillingStore.markPaid',
      'Toasts.success',
      'InvoiceListComponent.router',
    ]);
    // signalStore methods are parsed, so the link goes to the method itself.
    expect(events()[0]).toMatchObject({ toFile: 'src/app/billing/billing.store.ts', toRange: [11, 11] });
    expect(events()[2]).toMatchObject({ toFile: 'src/app/shared/api.service.ts', toRange: [13, 15] });
    expect(md('billing/invoice-list.component.ts')).toContain('(click) -> BillingStore.setFilter @src/app/billing/billing.store.ts:L11');
  });

  it('keeps the graph chain going through the store method', () => {
    const graph = buildGraph(result.entries);
    const click = graph.nodes.find((n) => n.kind === 'event' && n.label.includes('markPaid'))!;
    expect(click).toBeDefined();
    const labels = [...reach(graph, click.id, 'down')].map((id) => graph.nodes.find((n) => n.id === id)!.label);
    expect(labels).toContain('BillingStore.markPaid');
  });
});

describe('C1: signalStore members', () => {
  const members = () => entry('billing/billing.store.ts').symbols.filter((s) => s.owner === 'BillingStore');

  it('lists state keys, computed names and methods with their lines', () => {
    expect(members().map((s) => [s.name, s.detail, s.start, s.end])).toEqual([
      ['filter', 'state', 6, 6],
      ['loading', 'state', 6, 6],
      ['visible', 'computed', 8, 8],
      ['setFilter', undefined, 11, 11],
      ['markPaid', undefined, 12, 12],
    ]);
    const text = md('billing/billing.store.ts');
    expect(text).toContain('state: filter, loading');
    expect(text).toContain('computed: visible L8');
    expect(text).toContain('methods: setFilter L11, markPaid L12');
  });

  it('says so when a custom feature may add members it cannot see', () => {
    expect(md('billing/billing.store.ts')).toContain('other features: withLogger?');
  });
});

describe('C2: createActionGroup events', () => {
  it('lists the generated creator names with the line of each event', () => {
    expect(md('state/visits.actions.ts')).toContain('events: load L6, loadSuccess L7, loadFailure L8, saveFailure L9');
  });
});

describe('C3: single-return methods', () => {
  it('keeps the expression of a method that is just a return', () => {
    expect(md('pages/visit-list.component.ts')).toContain("hasChanges reads status = return ( this.status() !== 'all' );");
  });

  it('does not keep bodies of other methods', () => {
    expect(entry('pages/visit-list.component.ts').symbols.find((s) => s.name === 'reset')?.body).toBeUndefined();
  });
});

describe('C4: URLs built in a base class', () => {
  const http = (f: string) => entry(f).edges.filter((x) => x.kind === 'http').map((x) => [x.from, x.detail, x.to, x.uncertain]);

  it('expands the getter and marks what is unknown', () => {
    expect(http('shared/crud.service.ts')).toEqual([
      ['CrudService.getAll', undefined, 'GET {config.baseUrl}/{resource}', true],
      ['CrudService.getById', undefined, 'GET {config.baseUrl}/{resource}/:id', true],
    ]);
    expect(md('shared/crud.service.ts')).toContain('[GET {config.baseUrl}/{resource}?]');
  });

  it('shows the concrete endpoints on each subclass', () => {
    expect(http('shared/patients.service.ts')).toEqual([
      ['PatientsService', 'getAll', 'GET {config.baseUrl}/patients', true],
      ['PatientsService', 'getById', 'GET {config.baseUrl}/patients/:id', true],
    ]);
    expect(md('shared/patients.service.ts')).toContain(
      'inherited endpoints: getAll GET {config.baseUrl}/patients? | getById GET {config.baseUrl}/patients/:id?',
    );
  });
});
