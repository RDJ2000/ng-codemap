import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { findRegions } from '../src/angular/detectors/symbols.js';
import { buildMap, type BuildResult } from '../src/build.js';
import { renderFields, renderFile, renderFileParts, renderIndexParts } from '../src/output/markdown.js';

const fixture = (name: string) => path.resolve(__dirname, 'fixtures', name);

async function load(name: string) {
  const result = await buildMap({ root: fixture(name) });
  const byFile = (f: string) => {
    const e = result.entries.find((x) => x.file === f);
    if (!e) throw new Error(`no entry for ${f}`);
    return e;
  };
  return { result, byFile };
}

describe('orders-app fixture (Angular 20)', () => {
  let result: BuildResult;
  let byFile: Awaited<ReturnType<typeof load>>['byFile'];
  beforeAll(async () => {
    ({ result, byFile } = await load('orders-app'));
  });

  it('detects the Angular version from package.json', () => {
    expect(result.env.major).toBe(20);
    expect(result.env.standaloneDefault).toBe(true);
    expect(result.env.compiler).not.toBeNull();
  });

  it('gives exact line ranges for class and methods', () => {
    const e = byFile('src/app/orders/orders.component.ts');
    const sym = (name: string) => e.symbols.find((s) => s.name === name)!;
    expect([sym('OrdersComponent').start, sym('OrdersComponent').end]).toEqual([6, 36]);
    expect([sym('ngOnInit').start, sym('ngOnInit').end]).toEqual([17, 19]);
    expect([sym('onDelete').start, sym('onDelete').end]).toEqual([29, 31]);
    expect([sym('onOpen').start, sym('onOpen').end]).toEqual([33, 35]);
  });

  it('reads component metadata, state and DI', () => {
    const e = byFile('src/app/orders/orders.component.ts');
    expect(e.meta[0]).toMatchObject({ kind: 'Component', selector: 'app-orders', standalone: true });
    expect(e.symbols.find((s) => s.name === 'orders')?.detail).toBe('signal');
    expect(e.edges.filter((x) => x.kind === 'inject').map((x) => x.to)).toEqual(['OrdersService', 'Router']);
  });

  it('resolves call, write and http edges and links them across files', () => {
    const comp = byFile('src/app/orders/orders.component.ts');
    expect(comp.edges).toContainEqual(
      expect.objectContaining({
        kind: 'call',
        from: 'OrdersComponent.onDelete',
        to: 'OrdersService.remove',
        toFile: 'src/app/orders/orders.service.ts',
        toRange: [13, 15],
      }),
    );
    expect(comp.edges).toContainEqual(expect.objectContaining({ kind: 'write', from: 'OrdersComponent.load', to: 'orders' }));
    expect(byFile('src/app/orders/orders.service.ts').edges).toContainEqual(
      expect.objectContaining({ kind: 'http', to: 'GET /api/orders' }),
    );
  });

  it('maps template blocks and handlers with line ranges', () => {
    const tpl = byFile('src/app/orders/orders.component.ts').templates[0]!;
    expect(tpl.file).toBe('src/app/orders/orders.component.html');
    expect(tpl.blocks.map((b) => [b.label, b.start, b.end])).toEqual([
      ['@if (loading())', 2, 11],
      ['@else', 4, 11],
      ['@for (o of orders())', 5, 10],
    ]);
    expect(tpl.edges).toContainEqual(
      expect.objectContaining({ kind: 'event', line: 8, to: 'OrdersComponent.onDelete', toRange: [29, 31] }),
    );
    expect(Object.keys(tpl.reads)).toEqual(expect.arrayContaining(['loading', 'orders']));
  });

  it('handles inline templates with *ngFor / *ngIf and file-relative lines', () => {
    const tpl = byFile('src/app/products/products.component.ts').templates[0]!;
    expect(tpl.inline).toBe(true);
    expect(tpl.blocks.map((b) => b.label).join(' ')).toMatch(/ngFor.*ngIf/);
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'event', line: 8, to: 'ProductsComponent.select' }));
  });

  it('renders a compact entry', () => {
    const md = renderFile(byFile('src/app/orders/orders.component.ts'));
    expect(md).toContain(
      'L29-31 onDelete -> OrdersService.remove @src/app/orders/orders.service.ts:L13-15, OrdersComponent.load',
    );
    expect(md).toContain('state: L14 orders(signal) | L15 loading(signal)');
  });
});

describe('ng18-app fixture (NgModule era, real Angular 18 compiler)', () => {
  let result: BuildResult;
  let byFile: Awaited<ReturnType<typeof load>>['byFile'];
  beforeAll(async () => {
    ({ result, byFile } = await load('ng18-app'));
  });

  it('probes Angular 18: module-based by default', () => {
    expect(result.env.major).toBe(18);
    expect(result.env.standaloneDefault).toBe(false);
    expect(result.env.compiler).not.toBeNull();
    expect(result.entries.flatMap((e) => e.warnings)).toEqual([]);
  });

  it('maps the NgModule wiring', () => {
    const e = byFile('src/app/app.module.ts');
    const of = (detail: string) => e.edges.filter((x) => x.kind === 'import' && x.detail === detail).map((x) => x.to);
    expect(of('declarations')).toEqual(['AppComponent', 'ProductListComponent', 'ProductCardComponent', 'ShortenPipe', 'HighlightDirective']);
    expect(of('imports')).toContain('RouterModule.forRoot(routes)');
    expect(e.edges).toContainEqual(expect.objectContaining({ kind: 'provide', to: 'HTTP_INTERCEPTORS', detail: expect.stringContaining('useClass AuthInterceptor') }));
    expect(e.edges).toContainEqual(expect.objectContaining({ kind: 'bootstrap', to: 'AppComponent' }));
  });

  it('parses routes with guards and lazy modules', () => {
    const routes = byFile('src/app/app-routing.ts').routes;
    expect(routes.map((r) => [r.path, r.kind, r.target])).toEqual([
      ['/', 'redirect', undefined],
      ['/products', 'component', 'ProductListComponent'],
      ['/admin', 'lazy-routes', 'AdminModule'],
    ]);
    expect(routes[1]!.guards).toEqual(['AuthGuard']);
  });

  it('resolves inheritance, @Input/@Output, HostListener, forms and tags guards', () => {
    const e = byFile('src/app/products/product-list.component.ts');
    const detail = (n: string) => e.symbols.find((s) => s.name === n)?.detail;
    expect(e.meta[0]).toMatchObject({ standalone: false });
    expect(detail('title')).toBe('@Input');
    expect(detail('selected')).toBe('@Output');
    expect(detail('form')).toBe('FormGroup(query,category)');
    expect(detail('onResize')).toBe('@HostListener(window:resize)');
    expect(e.edges).toContainEqual(
      expect.objectContaining({ kind: 'call', to: 'BaseComponent.track', toFile: 'src/app/shared/base.component.ts' }),
    );
    expect(byFile('src/app/core/auth.guard.ts').symbols.find((s) => s.name === 'AuthGuard')?.detail).toBe('CanActivate');
    expect(byFile('src/app/core/auth.interceptor.ts').symbols.find((s) => s.name === 'AuthInterceptor')?.detail).toBe('HttpInterceptor');
  });

  it('builds urls from template literals and concatenation', () => {
    const http = byFile('src/app/products/products.service.ts').edges.filter((x) => x.kind === 'http');
    expect(http).toContainEqual(expect.objectContaining({ to: 'GET /api/products/:q', uncertain: false }));
    expect(http).toContainEqual(expect.objectContaining({ to: 'POST {base}/refresh', uncertain: true }));
  });

  it('links template usage of pipes, directives, child components and their inputs/outputs', () => {
    const tpl = byFile('src/app/products/product-list.component.ts').templates[0]!;
    expect(Object.keys(tpl.pipes)).toEqual(expect.arrayContaining(['shorten', 'currency']));
    expect(Object.keys(tpl.controls)).toEqual(['query', 'category']);
    const find = (kind: string, to: string) => tpl.edges.find((x) => x.kind === kind && x.to === to);
    expect(find('uses-pipe', 'ShortenPipe')?.toFile).toBe('src/app/shared/shorten.pipe.ts');
    expect(find('uses-directive', 'HighlightDirective')).toBeDefined();
    expect(find('uses-component', 'app-product-card')?.toName).toBe('ProductCardComponent');
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'child-bind', from: '[product]', toName: 'ProductCardComponent.product' }));
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'child-bind', from: '(picked)', toName: 'ProductCardComponent.picked' }));
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'event', to: 'ProductListComponent.onPick' }));
  });
});

describe('ng19-app fixture (standalone, signals, NgRx, real Angular 19 compiler)', () => {
  let result: BuildResult;
  let byFile: Awaited<ReturnType<typeof load>>['byFile'];
  beforeAll(async () => {
    ({ result, byFile } = await load('ng19-app'));
  });

  it('probes Angular 19: standalone by default', () => {
    expect(result.env.major).toBe(19);
    expect(result.env.standaloneDefault).toBe(true);
    expect(result.entries.flatMap((e) => e.warnings)).toEqual([]);
  });

  it('parses nested and lazy routes with guards and resolvers', () => {
    const routes = byFile('src/app/app.routes.ts').routes;
    expect(routes.map((r) => r.path)).toEqual(['/', '/orders', '/orders/:id']);
    expect(routes[1]).toMatchObject({ kind: 'lazy-component', target: 'OrdersComponent', guards: ['authGuard'], resolvers: ['orders=ordersResolver'] });
    expect(routes[1]!.targetFile).toBe('src/app/orders/orders.component');
  });

  it('records app config providers, interceptors and bootstrap', () => {
    const cfg = byFile('src/app/app.config.ts').edges.filter((x) => x.kind === 'provide');
    expect(cfg.map((x) => x.to)).toEqual(['provideRouter', 'routes', 'provideHttpClient', 'authInterceptor', 'provideStore', 'ordersReducer']);
    expect(cfg.find((x) => x.to === 'authInterceptor')!.detail).toBe('interceptor');
    expect(cfg.find((x) => x.to === 'routes')!.detail).toBe('via provideRouter');
    expect(byFile('src/main.ts').edges).toContainEqual(expect.objectContaining({ kind: 'bootstrap', to: 'AppComponent' }));
    expect(byFile('src/app/core/auth.guard.ts').symbols.find((s) => s.name === 'authGuard')?.detail).toBe('guard');
  });

  it('maps signal state, dependencies and effects', () => {
    const e = byFile('src/app/orders/orders.component.ts');
    const sym = (n: string) => e.symbols.find((s) => s.name === n)!;
    expect(sym('filter').detail).toBe('model');
    expect(sym('pageSize').detail).toBe('input.required');
    expect(sym('picked').detail).toBe('output');
    expect(sym('visible')).toMatchObject({ detail: 'computed', deps: ['filter', 'orders', 'pageSize'] });
    expect(e.symbols.find((s) => s.detail === 'effect')?.deps).toEqual(['visible']);
    expect(sym('count$').flow).toEqual(['toObservable(this.visible) |> map']);
  });

  it('maps NgRx actions, reducers, selectors, effects and Store usage', () => {
    const actions = byFile('src/app/orders/orders.actions.ts');
    expect(actions.symbols.map((s) => s.detail)).toEqual(['action', 'action']);
    expect(byFile('src/app/orders/orders.reducer.ts').edges.filter((x) => x.kind === 'ngrx-on').map((x) => x.to)).toEqual(['loadOrders', 'loadOrdersSuccess']);
    expect(byFile('src/app/orders/orders.selectors.ts').edges).toContainEqual(expect.objectContaining({ kind: 'ngrx-select', from: 'selectOrders', to: 'selectOrdersState' }));
    const effects = byFile('src/app/orders/orders.effects.ts').edges;
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'ngrx-effect', to: 'loadOrders', toFile: 'src/app/orders/orders.actions.ts' }));
    expect(effects).toContainEqual(expect.objectContaining({ kind: 'ngrx-emit', to: 'loadOrdersSuccess' }));
    const comp = byFile('src/app/orders/orders.component.ts').edges;
    expect(comp).toContainEqual(expect.objectContaining({ kind: 'ngrx-emit', from: 'OrdersComponent.reload', to: 'loadOrders' }));
    expect(comp).toContainEqual(expect.objectContaining({ kind: 'ngrx-select', from: 'OrdersComponent.orders', to: 'selectOrders' }));
  });

  it('maps new control-flow syntax: @let, @defer, @switch, @for/@empty, @placeholder, ng-content', () => {
    const tpl = byFile('src/app/orders/orders.component.ts').templates[0]!;
    const labels = tpl.blocks.map((b) => b.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        '@let total = visible().length',
        '@defer (on viewport)',
        '@switch (total)',
        '@case (0)',
        '@default',
        '@for (o of visible())',
        '@empty',
        '@placeholder',
        '<ng-content select="footer">',
      ]),
    );
    expect(tpl.pipes).toHaveProperty('async');
    expect(Object.keys(tpl.reads)).toEqual(expect.arrayContaining(['visible', 'filter', 'count$']));
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'child-bind', from: '[order]', toName: 'OrderRowComponent.order' }));
    expect(tpl.edges).toContainEqual(expect.objectContaining({ kind: 'child-bind', from: '(remove)', toName: 'OrderRowComponent.remove' }));
  });
});

/** The TaskBoard demo app (examples/taskboard): signals, computed, effects, NgRx, guards, base classes. */
describe('taskboard example app', () => {
  const root = path.resolve(__dirname, '../examples/taskboard');
  let result: BuildResult;
  const entry = (f: string) => {
    const e = result.entries.find((x) => x.file === `src/app/${f}`);
    if (!e) throw new Error(`no entry for ${f}`);
    return e;
  };
  beforeAll(async () => {
    result = await buildMap({ root });
  });

  it('maps interfaces, enums and type aliases', () => {
    const models = entry('core/models.ts').symbols;
    const by = (n: string) => models.find((s) => s.name === n)!;
    expect(by('Task')).toMatchObject({ kind: 'interface', detail: expect.stringContaining('projectId') });
    expect(by('TaskStatus')).toMatchObject({ kind: 'enum', detail: '{Todo,Doing,Done}' });
    expect(by('Priority')).toMatchObject({ kind: 'type', detail: "'low' | 'medium' | 'high'" });
  });

  it('resolves HTTP calls in subclasses through fields inherited from a base class', () => {
    const http = entry('features/tasks/tasks.api.ts').edges.filter((x) => x.kind === 'http');
    expect(http.map((x) => x.to)).toEqual(['GET /tasks', 'POST /tasks', 'PATCH /tasks/:id', 'DELETE /tasks/:id']);
    expect(http.every((x) => x.uncertain)).toBe(true); // base URL prefix is not known statically
    expect(entry('core/auth.service.ts').edges).toContainEqual(expect.objectContaining({ kind: 'http', to: 'POST /login' }));
  });

  it('records injection and helper calls in functional guards and interceptors', () => {
    const guard = entry('core/auth.guard.ts').edges.filter((x) => x.kind === 'inject').map((x) => x.to);
    expect(guard).toEqual(['AuthService', 'Router']);
    expect(entry('core/error.interceptor.ts').edges).toContainEqual(expect.objectContaining({ kind: 'inject', to: 'NotificationService' }));
  });

  it('links calls to helper functions imported from other files', () => {
    const edges = entry('features/tasks/task-board.component.ts').edges;
    expect(edges).toContainEqual(
      expect.objectContaining({ kind: 'call', from: 'TaskBoardComponent.columns', to: 'groupByStatus', toFile: 'src/app/features/tasks/task-utils.ts', toRange: [19, 29] }),
    );
  });

  it('keeps only reactive dependencies and ignores services, untracked and write-only uses', () => {
    const board = entry('features/tasks/task-board.component.ts').symbols;
    expect(board.find((s) => s.name === 'columns')!.deps).toEqual(['filter', 'tasks']);
    expect(board.find((s) => s.detail === 'effect')!.deps).toEqual(['error']); // `notify` is a service
    const reports = entry('features/reports/reports.component.ts').symbols;
    expect(reports.find((s) => s.detail === 'effect')!.deps).toEqual(['filtered']); // `page` is set in untracked()
    expect(entry('core/auth.service.ts').symbols.find((s) => s.name === 'user')).toMatchObject({ detail: 'readonly', deps: ['_user'] });
  });

  it('tracks output emits and NgRx selections', () => {
    const card = entry('features/tasks/task-card.component.ts').edges;
    expect(card).toContainEqual(expect.objectContaining({ kind: 'emit', from: 'TaskCardComponent.advance', to: 'moved' }));
    expect(card.some((x) => x.kind === 'read' && x.to === 'moved')).toBe(false);
    expect(entry('features/tasks/task-board.component.ts').edges).toContainEqual(
      expect.objectContaining({ kind: 'ngrx-select', from: 'TaskBoardComponent.tasks', to: 'selectTasks' }),
    );
  });

  it('wires providers into app config', () => {
    const cfg = entry('app.config.ts').edges.filter((x) => x.kind === 'provide').map((x) => x.to);
    expect(cfg).toEqual(expect.arrayContaining(['routes', 'TasksEffects', 'tasksReducer', 'authInterceptor', 'errorInterceptor', 'API_URL']));
  });

  it('keeps short bodies, route data and untracked writes so the map answers logic questions', () => {
    const guard = entry('core/role.guard.ts').symbols.find((s) => s.name === 'canActivate')!;
    expect(guard.body).toContain("route.data['role']");
    expect(guard.body).toContain("createUrlTree(['/projects'])");
    expect(entry('features/tasks/task-utils.ts').symbols.find((s) => s.name === 'isOverdue')!.body).toBe(
      '!!task.dueDate && task.status !== TaskStatus.Done && Date.parse(task.dueDate) < now',
    );
    expect(entry('core/auth.guard.ts').symbols.find((s) => s.name === 'authGuard')!.body).toContain('auth.isLoggedIn()');
    expect(entry('app.routes.ts').routes.find((r) => r.path === '/reports')!.data).toBe("{ role: 'admin' }");
    const effect = entry('features/reports/reports.component.ts').symbols.find((s) => s.detail === 'effect')!;
    expect(effect.writes).toEqual(['page(untracked)']);
    expect(entry('features/reports/reports.component.ts').edges).toContainEqual(
      expect.objectContaining({ kind: 'write', to: 'page', detail: 'untracked' }),
    );
  });

  it('builds a field usage index that lists every file touching a model field', () => {
    const fields = renderFields(result.entries)!;
    const line = fields.split('\n').find((l) => l.startsWith('Task.dueDate'))!;
    for (const file of [
      'reports.component.ts', 'reports.component.html', 'task-card.component.ts', 'task-card.component.html',
      'task-form.component.ts', 'task-form.component.html', 'task-utils.ts',
    ]) {
      expect(line).toContain(file);
    }
    expect(line).toContain('models.ts:L31');
    expect(fields).toMatch(/TaskStatus\.Done \[src\/app\/core\/models\.ts:L4\]: .*task-utils\.ts L23,L32/);
  });

  it('splits the 45-member reports component along its #region markers', () => {
    const reports = entry('features/reports/reports.component.ts');
    const { main, parts } = renderFileParts(reports);
    expect(parts.length).toBe(7);
    expect(main).toMatch(/r\d Filters L\d+-\d+ \(7\)/);
    expect(main).toMatch(/r\d Pagination/);
    expect(main.length).toBeLessThan(renderFile(reports, { splitThreshold: 1000 }).length / 2);
  });
});

describe('index tiering', () => {
  it('lists folders instead of files once a project is big, with file lists per folder', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ng-codemap-many-'));
    for (const dir of ['a', 'b']) {
      mkdirSync(path.join(root, 'src', dir), { recursive: true });
      for (let i = 0; i < 25; i++) writeFileSync(path.join(root, 'src', dir, `f${i}.ts`), `export function fn${dir}${i}() {}\n`);
    }
    const result = await buildMap({ root });
    const index = renderIndexParts(result.entries, []);
    expect(index.main).toContain('## Folders');
    expect(index.main).toContain('src/a (25 files)');
    expect(index.main).not.toContain('f3.ts');
    expect([...index.folders.keys()].sort()).toEqual(['src/a', 'src/b']);
    expect(index.folders.get('src/a')).toContain('- src/a/f3.ts - fna3');
  });

  it('keeps a flat file list for small projects', async () => {
    const result = await buildMap({ root: fixture('orders-app') });
    const index = renderIndexParts(result.entries, []);
    expect(index.main).toContain('## Files');
    expect(index.folders.size).toBe(0);
  });
});

describe('huge classes', () => {
  it('finds author regions and banners', () => {
    const regions = findRegions(['a', '// #region Filters', 'x', '// #endregion', '// ===== Export =====', 'y'].join('\n'));
    expect(regions).toEqual([
      { name: 'Filters', start: 2, end: 4 },
      { name: 'Export', start: 5, end: 6 },
    ]);
  });

  it('splits a class with many members into an outline plus region files', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'ng-codemap-big-'));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    const group = (prefix: string, field: string) =>
      Array.from({ length: 22 }, (_, i) => `  ${prefix}${i}() {\n    this.${field}.set(${i});\n    ${i > 0 ? `this.${prefix}${i - 1}();` : ''}\n  }`).join('\n');
    writeFileSync(
      path.join(root, 'src/big.component.ts'),
      `import { Component, signal } from '@angular/core';
@Component({ selector: 'app-big', template: '' })
export class BigComponent {
  filters = signal(0);
  exports = signal(0);
${group('applyFilter', 'filters')}
${group('buildExport', 'exports')}
}
`,
    );
    const result = await buildMap({ root });
    const entry = result.entries.find((e) => e.file === 'src/big.component.ts')!;
    const full = renderFile(entry, { splitThreshold: 1000 });
    const { main, parts } = renderFileParts(entry);
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(main).toContain('regions (44 members');
    expect(main.length).toBeLessThan(full.length / 2);
    expect(parts.map((p) => p.text).join('')).toContain('applyFilter5');
    // Each region groups members that belong together.
    const filterPart = parts.find((p) => p.text.includes('applyFilter0'))!;
    expect(filterPart.text).not.toContain('buildExport0');
  });
});
