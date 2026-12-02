import { Node, SyntaxKind } from 'ts-morph';
import { bodiesOf, callsIn, isUntracked, receiverOf, thisRefs } from '../../core/ast.js';
import { relativeImports } from '../../core/imports.js';
import { readonlyLiterals, renderUrl, urlParts } from '../../core/url.js';
import type { Detector, Edge } from '../../core/types.js';

const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const WRITE_METHODS = new Set(['set', 'update', 'next', 'mutate']);
const OUTPUT_DETAILS = new Set(['output', '@Output']);

/**
 * Call, read, write, emit, HTTP and Store edges inside every executable member of a class,
 * resolved by syntax only (no type checker):
 *  - this.method()         -> same-class (or inherited) method
 *  - this.field.method()   -> InjectedType.method (including fields inherited from base classes)
 *  - this.state.set(...)   -> write; this.out.emit(...) -> emit
 *  - this.http.get(url)    -> http edge when the field type is HttpClient
 *  - this.store.dispatch/select -> NgRx edges when the field type is Store
 *  - helper(...)           -> call to a function imported from another project file
 * Anything we cannot resolve is skipped rather than guessed.
 */
export const callsDetector: Detector = {
  name: 'calls',
  run({ sourceFile, entry, shared, root }) {
    const imported = relativeImports(sourceFile, root);
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      const fields = shared.fields.get(owner) ?? new Map<string, string>();
      const base = cls.getExtends()?.getExpression().getText();
      const literals = readonlyLiterals(cls);
      const memberNames = new Set(
        entry.symbols.filter((s) => s.kind === 'method' && s.owner === owner).map((s) => s.name),
      );
      // state members, including the ones declared in base classes (possibly other files): name -> kind
      const stateNames = new Map<string, string>(shared.baseState.get(owner) ?? []);
      for (const s of entry.symbols) {
        if (s.kind === 'property' && s.owner === owner && s.detail) stateNames.set(s.name, s.detail);
      }
      const seen = new Set<string>();
      const push = (e: Edge) => {
        const key = `${e.kind}|${e.from}|${e.to}`;
        if (seen.has(key)) return;
        seen.add(key);
        entry.edges.push(e);
      };

      for (const { name, node } of bodiesOf(cls)) {
        const from = `${owner}.${name}`;
        const touched = new Set<string>(); // written or emitted: not counted as plain reads

        for (const call of callsIn(node)) {
          const text = call.getExpression().getText();
          const line = call.getStartLineNumber();

          const helper = imported.get(text);
          if (helper) {
            push({ kind: 'call', from, to: text, line, toFile: helper });
            continue;
          }

          const local = /^this\.(\w+)$/.exec(text);
          if (local) {
            const target = local[1]!;
            if (memberNames.has(target)) push({ kind: 'call', from, to: `${owner}.${target}`, line });
            else if (!stateNames.has(target) && base) {
              push({ kind: 'call', from, to: `${base}.${target}`, line, uncertain: true });
            }
            continue;
          }

          // `this.field.method()` or `inject(Type).method()`
          const receiver = receiverOf(call.getExpression(), fields);
          if (!receiver) continue;
          const { method, field } = receiver;
          const state = field ? stateNames.get(field) : undefined;

          if (field && state !== undefined && WRITE_METHODS.has(method)) {
            touched.add(field);
            push({ kind: 'write', from, to: field, line, ...(isUntracked(call, node) ? { detail: 'untracked' } : {}) });
            continue;
          }
          if (field && state !== undefined && method === 'emit' && OUTPUT_DETAILS.has(state)) {
            touched.add(field);
            push({ kind: 'emit', from, to: field, line });
            continue;
          }
          const type = receiver.type;
          // `actions$.pipe(...)` is how every effect starts: the `listens` edges already say it.
          if (!type || type === 'Actions') continue;

          if (type === 'HttpClient' && HTTP_METHODS.has(method)) {
            const parts = urlParts(call.getArguments()[0], cls);
            const url = parts ? renderUrl(parts, literals) : undefined;
            push({
              kind: 'http',
              from,
              to: `${method.toUpperCase()} ${url?.url ?? '?'}`,
              line,
              uncertain: url ? url.uncertain : true,
              ...(parts?.some((p) => p.t === 'ref') ? { urlParts: parts } : {}),
            });
            continue;
          }

          if (type === 'Store') {
            const arg = call.getArguments()[0];
            if (method === 'dispatch' && arg && Node.isCallExpression(arg)) {
              push({ kind: 'ngrx-emit', from, to: arg.getExpression().getText(), line });
              continue;
            }
            // a selector by name, or a member such as `feature.selectLoading`
            const named = arg && (Node.isIdentifier(arg) || (Node.isPropertyAccessExpression(arg) && !arg.getText().startsWith('this.')));
            if ((method === 'select' || method === 'selectSignal') && arg && named) {
              push({ kind: 'ngrx-select', from, to: arg.getText(), line });
              continue;
            }
          }
          push({ kind: 'call', from, to: `${type}.${method}`, line });
        }

        // Reads of reactive state, excluding members only written or emitted here.
        for (const ref of thisRefs(node)) {
          if (ref === name || !stateNames.has(ref)) continue;
          if (touched.has(ref) && !readsAsValue(node, ref)) continue;
          push({ kind: 'read', from, to: ref, line: node.getStartLineNumber() });
        }
      }
    }
  },
};

/** True when `this.<name>` is used for something other than `.set/.update/.next/.mutate/.emit(...)`. */
function readsAsValue(node: Node, name: string): boolean {
  return node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression).some((pa) => {
    if (pa.getName() !== name || pa.getExpression().getKind() !== SyntaxKind.ThisKeyword) return false;
    const parent = pa.getParent();
    return !(
      Node.isPropertyAccessExpression(parent) &&
      (WRITE_METHODS.has(parent.getName()) || parent.getName() === 'emit')
    );
  });
}
