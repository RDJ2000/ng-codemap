import path from 'node:path';
import { Node, SyntaxKind, type ArrayLiteralExpression } from 'ts-morph';
import { arrayItems, lazyImportOf, objProp, stringValue } from '../../core/ast.js';
import type { DetectContext, Detector, RouteEntry } from '../../core/types.js';
import { rel } from '../../core/util.js';

const GUARD_KEYS = ['canActivate', 'canActivateChild', 'canDeactivate', 'canMatch'];
/** Guards on a parent that also run for its children (canDeactivate applies to its own route only). */
const INHERITED_KEYS = ['canActivate', 'canActivateChild', 'canMatch'];
const ROUTER_CALLS = new Set(['provideRouter', 'RouterModule.forRoot', 'RouterModule.forChild']);

const joinPath = (prefix: string, p: string) =>
  '/' + [prefix, p].map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

function parseTable(
  arr: ArrayLiteralExpression,
  prefix: string,
  table: string,
  ctx: DetectContext,
  above?: RouteEntry,
  forChild = false,
): void {
  const dir = path.dirname(ctx.sourceFile.getFilePath());
  for (const el of arr.getElements()) {
    const obj = el.asKind(SyntaxKind.ObjectLiteralExpression);
    if (!obj) continue;
    const line = obj.getStartLineNumber();
    const full = joinPath(prefix, stringValue(objProp(obj, 'path')) ?? '');

    const component = objProp(obj, 'component')?.getText();
    const lazyComp = lazyImportOf(objProp(obj, 'loadComponent'));
    const lazyChildren = lazyImportOf(objProp(obj, 'loadChildren'));
    const redirectTo = stringValue(objProp(obj, 'redirectTo'));
    const guards = GUARD_KEYS.flatMap((k) => arrayItems(objProp(obj, k)).map((i) => i.text));
    const resolveObj = objProp(obj, 'resolve')?.asKind(SyntaxKind.ObjectLiteralExpression);
    const resolvers = (resolveObj?.getProperties() ?? []).map((p) => {
      const pa = p.asKind(SyntaxKind.PropertyAssignment);
      return pa ? `${pa.getName()}=${pa.getInitializer()?.getText() ?? '?'}` : p.getText();
    });

    const dataRaw = objProp(obj, 'data')?.getText().replace(/\s+/g, ' ').trim();
    const dataText = dataRaw && dataRaw.length <= 80 ? dataRaw : undefined;
    const lazy = lazyComp ?? lazyChildren;
    const targetFile = lazy?.spec.startsWith('.') ? rel(ctx.root, path.resolve(dir, lazy.spec)) : undefined;
    const children = objProp(obj, 'children')?.asKind(SyntaxKind.ArrayLiteralExpression);

    const route: RouteEntry = {
      path: full,
      line,
      kind: redirectTo !== undefined ? 'redirect' : component ? 'component' : lazyComp ? 'lazy-component' : lazyChildren ? 'lazy-routes' : 'layout',
      target: component ?? lazy?.name ?? (lazy ? `(default of ${lazy.spec})` : undefined),
      targetFile,
      redirectTo,
      ...(dataText ? { data: dataText } : {}),
      guards,
      resolvers,
      table,
      inheritable: INHERITED_KEYS.flatMap((k) => arrayItems(objProp(obj, k)).map((i) => i.text)),
      inherited: above ? [...above.inherited, ...above.inheritable] : [],
      ...(above ? { parent: { file: ctx.relPath, line: above.line } } : {}),
      ...(!dataText && (above?.data ?? above?.parentData) ? { parentData: above!.data ?? above!.parentData } : {}),
      ...(forChild ? { forChild: true } : {}),
    };
    ctx.entry.routes.push(route);
    if (route.target && !route.target.startsWith('(')) {
      ctx.entry.edges.push({ kind: 'route', from: full, to: route.target, line, ...(targetFile ? { toFile: targetFile } : {}) });
    }
    if (children) parseTable(children, full, table, ctx, route, forChild);
  }
}

/** Route tables: `Routes`-typed arrays plus arrays handed to provideRouter / RouterModule.forRoot/forChild. */
export const routesDetector: Detector = {
  name: 'routes',
  run(ctx) {
    const visited = new Set<Node>();
    // Variables handed to RouterModule.forChild: their mount path is decided elsewhere.
    const childTables = new Set(
      ctx.sourceFile
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .filter((c) => c.getExpression().getText() === 'RouterModule.forChild')
        .map((c) => c.getArguments()[0]?.getText()),
    );
    const handle = (arr: ArrayLiteralExpression, table: string) => {
      if (visited.has(arr)) return;
      visited.add(arr);
      parseTable(arr, '', table, ctx, undefined, table === 'RouterModule.forChild' || childTables.has(table));
    };

    for (const decl of ctx.sourceFile.getVariableDeclarations()) {
      const type = decl.getTypeNode()?.getText() ?? '';
      const init = decl.getInitializer()?.asKind(SyntaxKind.ArrayLiteralExpression);
      if (init && (/\bRoutes\b/.test(type) || /\bRoute\[\]/.test(type))) handle(init, decl.getName());
    }

    for (const call of ctx.sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      const callee = call.getExpression().getText();
      if (!ROUTER_CALLS.has(callee)) continue;
      const arg = call.getArguments()[0];
      if (!arg) continue;
      const arr = arg.asKind(SyntaxKind.ArrayLiteralExpression);
      if (arr) handle(arr, callee);
      else if (Node.isIdentifier(arg)) {
        const decl = ctx.sourceFile.getVariableDeclaration(arg.getText());
        const init = decl?.getInitializer()?.asKind(SyntaxKind.ArrayLiteralExpression);
        if (init) handle(init, arg.getText());
      }
    }
  },
};
