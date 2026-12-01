import { Node, SyntaxKind, type CallExpression } from 'ts-morph';
import type { DetectContext, Detector } from '../../core/types.js';

const FACTORY_DETAIL: Record<string, string> = {
  createAction: 'action',
  createActionGroup: 'actionGroup',
  createReducer: 'reducer',
  createSelector: 'selector',
  createFeatureSelector: 'featureSelector',
  createFeature: 'feature',
  signalStore: 'signalStore',
};

const idents = (args: Node[]) => args.filter((a) => Node.isIdentifier(a) || Node.isPropertyAccessExpression(a)).map((a) => a.getText());

function tag(ctx: DetectContext, name: string, node: Node, detail: string): void {
  const sym = ctx.entry.symbols.find((s) => !s.owner && s.name === name);
  if (sym) sym.detail = detail;
  else ctx.entry.symbols.push({ kind: 'const', name, start: node.getStartLineNumber(), end: node.getEndLineNumber(), detail });
}

/**
 * NgRx: action creators, reducers (which actions they handle), selectors (what they compose),
 * effects (which actions they listen for) and signalStore features.
 */
export const ngrxDetector: Detector = {
  name: 'ngrx',
  run(ctx) {
    const { sourceFile, entry } = ctx;

    for (const decl of sourceFile.getVariableDeclarations()) {
      const call = decl.getInitializer()?.asKind(SyntaxKind.CallExpression);
      if (!call) continue;
      const fn = call.getExpression().getText();
      const detail = FACTORY_DETAIL[fn];
      if (!detail) continue;
      const name = decl.getName();
      const line = decl.getStartLineNumber();
      const args = call.getArguments();

      if (fn === 'createReducer') {
        for (const on of call.getDescendantsOfKind(SyntaxKind.CallExpression)) {
          if (on.getExpression().getText() !== 'on') continue;
          const a = on.getArguments();
          for (const action of idents(a.slice(0, -1))) {
            entry.edges.push({ kind: 'ngrx-on', from: name, to: action, line: on.getStartLineNumber() });
          }
        }
      }
      if (fn === 'createSelector') {
        for (const input of idents(args.slice(0, -1))) {
          entry.edges.push({ kind: 'ngrx-select', from: name, to: input, line });
        }
      }
      if (fn === 'signalStore') {
        const features = args
          .filter(Node.isCallExpression)
          .map((a) => a.getExpression().getText())
          .filter((f) => f.startsWith('with'));
        tag(ctx, name, decl, `signalStore(${features.join(',')})`);
        continue;
      }
      if (fn === 'createFeature') {
        const featureName = call.getArguments()[0]?.asKind(SyntaxKind.ObjectLiteralExpression)?.getProperty('name')?.getText();
        tag(ctx, name, decl, `feature${featureName ? `(${featureName.replace(/^name:\s*/, '').replace(/['"]/g, '')})` : ''}`);
        continue;
      }
      tag(ctx, name, decl, detail);
    }

    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      for (const p of cls.getProperties()) {
        const init = p.getInitializer()?.asKind(SyntaxKind.CallExpression);
        if (!init || init.getExpression().getText() !== 'createEffect') continue;
        const sym = entry.symbols.find((s) => s.owner === owner && s.name === p.getName());
        if (sym) sym.detail = 'effect';
        const from = `${owner}.${p.getName()}`;
        const seen = new Set<string>();
        for (const c of init.getDescendantsOfKind(SyntaxKind.CallExpression) as CallExpression[]) {
          const callee = c.getExpression().getText();
          if (callee === 'ofType') {
            for (const action of idents(c.getArguments())) {
              entry.edges.push({ kind: 'ngrx-effect', from, to: action, line: c.getStartLineNumber() });
            }
          } else if (/^[A-Za-z_$][\w$]*$/.test(callee) && !seen.has(callee)) {
            // Only kept when the linker finds an action creator with this name.
            seen.add(callee);
            entry.edges.push({ kind: 'ngrx-emit', from, to: callee, line: c.getStartLineNumber(), uncertain: true });
          }
        }
      }
    }
  },
};
