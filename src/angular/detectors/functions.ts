import type { Node } from 'ts-morph';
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
      for (const call of callsIn(node)) {
        const text = call.getExpression().getText();
        const line = call.getStartLineNumber();
        if (text === 'inject') {
          const type = call.getArguments()[0]?.getText();
          if (type) push({ kind: 'inject', from: name, to: type, line });
        } else if (imported.has(text)) {
          push({ kind: 'call', from: name, to: text, line, toFile: imported.get(text)! });
        }
      }
    }
  },
};
