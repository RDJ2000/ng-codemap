import {
  Node,
  SyntaxKind,
  type CallExpression,
  type ObjectLiteralExpression,
  type SourceFile,
  type VariableDeclaration,
} from 'ts-morph';
import { relativeImports } from '../../core/imports.js';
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

/** NgRx's own rule for turning an event name into the creator name: 'Load Success' -> loadSuccess. */
export function toActionName(event: string): string {
  return event
    .trim()
    .split(' ')
    .map((word, i) => (i === 0 ? word.charAt(0).toLowerCase() : word.charAt(0).toUpperCase()) + word.slice(1))
    .join('');
}

function tag(ctx: DetectContext, name: string, node: Node, detail: string) {
  let sym = ctx.entry.symbols.find((s) => !s.owner && s.name === name);
  if (sym) sym.detail = detail;
  else {
    sym = { kind: 'const', name, start: node.getStartLineNumber(), end: node.getEndLineNumber(), detail };
    ctx.entry.symbols.push(sym);
  }
  return sym;
}

/** The outermost variable a call is part of: `x` in `const x = createFeature({ reducer: createReducer(...) })`. */
function declaringVariable(node: Node): VariableDeclaration | undefined {
  return node.getAncestors().filter(Node.isVariableDeclaration).pop();
}

function actionGroupEvents(call: CallExpression): { name: string; line: number }[] {
  const events = call
    .getArguments()[0]
    ?.asKind(SyntaxKind.ObjectLiteralExpression)
    ?.getProperty('events')
    ?.asKind(SyntaxKind.PropertyAssignment)
    ?.getInitializer()
    ?.asKind(SyntaxKind.ObjectLiteralExpression);
  return (events?.getProperties() ?? []).flatMap((p) => {
    const name = p.asKind(SyntaxKind.PropertyAssignment)?.getName();
    return name ? [{ name: toActionName(name.replace(/^['"`]|['"`]$/g, '')), line: p.getStartLineNumber() }] : [];
  });
}

/** The object literal a signalStore feature contributes: given directly or returned by its factory. */
function featureObject(arg: Node | undefined, sourceFile: SourceFile): ObjectLiteralExpression | undefined {
  if (!arg) return undefined;
  if (Node.isObjectLiteralExpression(arg)) return arg;
  if (Node.isParenthesizedExpression(arg)) return featureObject(arg.getExpression(), sourceFile);
  if (Node.isIdentifier(arg)) {
    return sourceFile.getVariableDeclaration(arg.getText())?.getInitializer()?.asKind(SyntaxKind.ObjectLiteralExpression);
  }
  if (Node.isArrowFunction(arg) || Node.isFunctionExpression(arg)) {
    const body = arg.getBody();
    if (!Node.isBlock(body)) return featureObject(body, sourceFile);
    const returned = body.getStatements().map((s) => s.asKind(SyntaxKind.ReturnStatement)).find(Boolean);
    return featureObject(returned?.getExpression(), sourceFile);
  }
  return undefined;
}

const FEATURE_KINDS: Record<string, { kind: 'property' | 'method'; detail?: string }> = {
  withState: { kind: 'property', detail: 'state' },
  withComputed: { kind: 'property', detail: 'computed' },
  withProps: { kind: 'property', detail: 'prop' },
  withMethods: { kind: 'method' },
};

/**
 * Members a signalStore declares, with their lines. Anything not written as a literal object (custom
 * features, spreads, values built elsewhere) is reported as opaque instead of guessed.
 */
function signalStoreMembers(call: CallExpression, store: string, ctx: DetectContext): string[] {
  const opaque: string[] = [];
  for (const arg of call.getArguments()) {
    const feature = arg.asKind(SyntaxKind.CallExpression);
    const name = feature?.getExpression().getText() ?? arg.getText().slice(0, 30);
    if (name === 'withHooks') continue; // lifecycle hooks are not members
    const spec = FEATURE_KINDS[name];
    const object = spec ? featureObject(feature!.getArguments()[0], ctx.sourceFile) : undefined;
    if (!spec || !object) {
      opaque.push(name);
      continue;
    }
    for (const p of object.getProperties()) {
      const named = Node.isPropertyAssignment(p) || Node.isShorthandPropertyAssignment(p) || Node.isMethodDeclaration(p);
      if (!named) {
        opaque.push(p.getText().slice(0, 30));
        continue;
      }
      ctx.entry.symbols.push({
        kind: spec.kind,
        owner: store,
        name: p.getName().replace(/^['"]|['"]$/g, ''),
        start: p.getStartLineNumber(),
        end: p.getEndLineNumber(),
        ...(spec.detail ? { detail: spec.detail } : {}),
      });
    }
  }
  return opaque;
}

/**
 * NgRx: action creators and groups, reducers (which actions they handle), selectors (what they
 * compose), effects (which actions they listen for and may emit) and signalStore features.
 */
export const ngrxDetector: Detector = {
  name: 'ngrx',
  run(ctx) {
    const { sourceFile, entry, root, relPath } = ctx;

    for (const decl of sourceFile.getVariableDeclarations()) {
      const call = decl.getInitializer()?.asKind(SyntaxKind.CallExpression);
      if (!call) continue;
      const fn = call.getExpression().getText();
      const detail = FACTORY_DETAIL[fn];
      if (!detail) continue;
      const name = decl.getName();
      const line = decl.getStartLineNumber();
      const args = call.getArguments();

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
        const store = tag(ctx, name, decl, `signalStore(${features.join(',')})`);
        const opaque = signalStoreMembers(call, name, ctx);
        if (opaque.length) store.opaque = opaque;
        continue;
      }
      if (fn === 'createFeature') {
        const featureName = call.getArguments()[0]?.asKind(SyntaxKind.ObjectLiteralExpression)?.getProperty('name')?.getText();
        tag(ctx, name, decl, `feature${featureName ? `(${featureName.replace(/^name:\s*/, '').replace(/['"]/g, '')})` : ''}`);
        continue;
      }
      const sym = tag(ctx, name, decl, detail);
      if (fn === 'createActionGroup') sym.events = actionGroupEvents(call);
    }

    // Reducers, wherever they are written: on their own or inside createFeature.
    for (const reducer of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (reducer.getExpression().getText() !== 'createReducer') continue;
      const owner = declaringVariable(reducer)?.getName();
      if (!owner) continue;
      for (const arg of reducer.getArguments()) {
        const on = arg.asKind(SyntaxKind.CallExpression);
        if (on?.getExpression().getText() !== 'on') continue;
        // every argument but the last (the handler) is an action
        for (const action of idents(on.getArguments().slice(0, -1))) {
          entry.edges.push({ kind: 'ngrx-on', from: owner, to: action, line: on.getStartLineNumber() });
        }
      }
    }

    // `Group.event(...)` can only be an action if `Group` is a project declaration; the linker checks that.
    const imported = relativeImports(sourceFile, root);
    const local = new Set(sourceFile.getVariableDeclarations().map((d) => d.getName()));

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
          const expr = c.getExpression();
          const callee = expr.getText();
          if (callee === 'ofType') {
            for (const action of idents(c.getArguments())) {
              entry.edges.push({ kind: 'ngrx-effect', from, to: action, line: c.getStartLineNumber() });
            }
            continue;
          }
          // `loadSuccess(...)` or `Group.loadSuccess(...)`. Only kept if the linker finds such an action.
          const group = Node.isPropertyAccessExpression(expr) ? expr.getExpression() : undefined;
          const head = group && Node.isIdentifier(group) ? group.getText() : Node.isIdentifier(expr) ? callee : undefined;
          if (!head || seen.has(callee)) continue;
          const hint = imported.get(head) ?? (local.has(head) ? relPath : undefined);
          if (group && !hint) continue;
          seen.add(callee);
          entry.edges.push({ kind: 'ngrx-emit', from, to: callee, line: c.getStartLineNumber(), uncertain: true, ...(hint ? { toFile: hint } : {}) });
        }
      }
    }
  },
};
