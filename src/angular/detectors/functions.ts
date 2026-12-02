import { Node, SyntaxKind } from 'ts-morph';
import { callsIn, isFn } from '../../core/ast.js';
import { relativeImports } from '../../core/imports.js';
import type { Detector, Edge } from '../../core/types.js';

/**
 * Top-level functions and arrow-function constants (functional guards, resolvers, interceptors,
 * helpers): their `inject(...)` calls and calls to functions imported from other project files.
 */
export const functionsDetector: Detector = {
  name: 'functions',
  run({ sourceFile, entry, root }) {
    const imported = relativeImports(sourceFile, root);
    const targets: { name: string; node: Node }[] = [];
    for (const fn of sourceFile.getFunctions()) {
      const name = fn.getName();
      if (name) targets.push({ name, node: fn });
    }
    for (const stmt of sourceFile.getVariableStatements()) {
      for (const decl of stmt.getDeclarations()) {
        const init = decl.getInitializer();
        if (init && isFn(init)) targets.push({ name: decl.getName(), node: init });
      }
    }

    for (const { name, node } of targets) {
      const seen = new Set<string>();
      const push = (e: Edge) => {
        const key = `${e.kind}|${e.to}`;
        if (seen.has(key)) return;
        seen.add(key);
        entry.edges.push(e);
      };
      // `const store = inject(Store)` inside the function, or `inject(Store)` used directly.
      const stores = new Set<string>(['inject(Store)']);
      for (const decl of node.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
        if (decl.getInitializer()?.getText() === 'inject(Store)') stores.add(decl.getName());
      }

      for (const call of callsIn(node)) {
        const expr = call.getExpression();
        const text = expr.getText();
        const line = call.getStartLineNumber();
        if (Node.isPropertyAccessExpression(expr) && stores.has(expr.getExpression().getText())) {
          const arg = call.getArguments()[0];
          const method = expr.getName();
          if ((method === 'select' || method === 'selectSignal') && arg && (Node.isIdentifier(arg) || Node.isPropertyAccessExpression(arg))) {
            push({ kind: 'ngrx-select', from: name, to: arg.getText(), line });
          } else if (method === 'dispatch' && arg && Node.isCallExpression(arg)) {
            push({ kind: 'ngrx-emit', from: name, to: arg.getExpression().getText(), line });
          }
        } else if (text === 'inject') {
          const type = call.getArguments()[0]?.getText();
          if (type) push({ kind: 'inject', from: name, to: type, line });
        } else if (imported.has(text)) {
          push({ kind: 'call', from: name, to: text, line, toFile: imported.get(text)! });
        }
      }
    }
  },
};
