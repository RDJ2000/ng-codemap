import { Node, SyntaxKind } from 'ts-morph';
import { arrayItems, objProp } from '../../core/ast.js';
import type { Detector, Edge } from '../../core/types.js';

const USE_KEYS = ['useClass', 'useExisting', 'useValue', 'useFactory'] as const;

/** Name of whatever declares this `providers` array: a class decorator, a variable, or the module. */
function ownerOf(node: Node): string {
  for (const a of node.getAncestors()) {
    if (Node.isClassDeclaration(a)) return a.getName() ?? '<anonymous>';
    if (Node.isVariableDeclaration(a)) return a.getName();
  }
  return '<module>';
}

/**
 * `providers` / `viewProviders` arrays (decorators, app config, routes) and `bootstrapApplication`.
 * Interceptors passed to `withInterceptors([...])` become their own provide edges.
 */
export const providersDetector: Detector = {
  name: 'providers',
  run({ sourceFile, entry }) {
    const seen = new Set<string>();
    const push = (e: Edge) => {
      const key = `${e.kind}|${e.from}|${e.to}|${e.detail ?? ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      entry.edges.push(e);
    };

    for (const pa of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
      const key = pa.getName();
      if (key !== 'providers' && key !== 'viewProviders') continue;
      const from = ownerOf(pa);
      for (const item of arrayItems(pa.getInitializer())) {
        const line = item.node.getStartLineNumber();
        const n = item.node;
        if (item.opaque) {
          push({ kind: 'provide', from, to: item.text, line, uncertain: true });
        } else if (Node.isIdentifier(n) || Node.isPropertyAccessExpression(n)) {
          push({ kind: 'provide', from, to: n.getText(), line });
        } else if (Node.isObjectLiteralExpression(n)) {
          const token = objProp(n, 'provide')?.getText();
          if (!token) continue;
          const use = USE_KEYS.map((k) => [k, objProp(n, k)] as const).find(([, v]) => v);
          push({
            kind: 'provide',
            from,
            to: token,
            line,
            ...(use?.[1] ? { detail: `${use[0]} ${use[1].getText().slice(0, 40)}` } : {}),
          });
        } else if (Node.isCallExpression(n)) {
          const callee = n.getExpression().getText();
          push({ kind: 'provide', from, to: callee, line });
          // provideRouter(routes), provideEffects(Fx), provideStore({ tasks: tasksReducer }): what they wire in.
          for (const arg of n.getArguments()) {
            const named = Node.isIdentifier(arg)
              ? [arg]
              : Node.isObjectLiteralExpression(arg)
                ? arg.getProperties().map((p) => p.asKind(SyntaxKind.PropertyAssignment)?.getInitializer()).filter((v) => v && Node.isIdentifier(v))
                : [];
            for (const id of named) {
              if (id) push({ kind: 'provide', from, to: id.getText(), line, detail: `via ${callee}` });
            }
          }
          for (const inner of n.getDescendantsOfKind(SyntaxKind.CallExpression)) {
            if (inner.getExpression().getText() !== 'withInterceptors') continue;
            for (const i of arrayItems(inner.getArguments()[0])) {
              push({ kind: 'provide', from, to: i.text, line: i.node.getStartLineNumber(), detail: 'interceptor' });
            }
          }
        }
      }
    }

    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.getExpression().getText() !== 'bootstrapApplication') continue;
      const target = call.getArguments()[0]?.getText();
      if (target) push({ kind: 'bootstrap', from: '<main>', to: target, line: call.getStartLineNumber() });
    }
  },
};
