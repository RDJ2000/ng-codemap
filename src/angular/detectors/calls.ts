import { Node, SyntaxKind } from 'ts-morph';
import { bodiesOf, callsIn, isUntracked, thisRefs, urlOf } from '../../core/ast.js';
import { relativeImports } from '../../core/imports.js';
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
      const memberNames = new Set(
        entry.symbols.filter((s) => s.kind === 'method' && s.owner === owner).map((s) => s.name),
      );
      const stateSymbols = new Map(
        entry.symbols.filter((s) => s.kind === 'property' && s.owner === owner && s.detail).map((s) => [s.name, s]),
      );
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
            else if (!stateSymbols.has(target) && base) {
              push({ kind: 'call', from, to: `${base}.${target}`, line, uncertain: true });
            }
            continue;
          }

          const viaField = /^this\.(\w+)\.(\w+)$/.exec(text);
          if (!viaField) continue;
          const field = viaField[1]!;
          const method = viaField[2]!;
          const state = stateSymbols.get(field);

          if (state && WRITE_METHODS.has(method)) {
            touched.add(field);
            push({ kind: 'write', from, to: field, line, ...(isUntracked(call, node) ? { detail: 'untracked' } : {}) });
            continue;
          }
          if (state && method === 'emit' && OUTPUT_DETAILS.has(state.detail ?? '')) {
            touched.add(field);
            push({ kind: 'emit', from, to: field, line });
            continue;
          }
          const type = fields.get(field);
          if (!type) continue;

          if (type === 'HttpClient' && HTTP_METHODS.has(method)) {
            const url = urlOf(call.getArguments()[0]);
            push({
              kind: 'http',
              from,
              to: `${method.toUpperCase()} ${url?.url ?? '?'}`,
              line,
              uncertain: url ? url.uncertain : true,
            });
            continue;
          }

          if (type === 'Store') {
            const arg = call.getArguments()[0];
            if (method === 'dispatch' && arg && Node.isCallExpression(arg)) {
              push({ kind: 'ngrx-emit', from, to: arg.getExpression().getText(), line });
              continue;
            }
            if ((method === 'select' || method === 'selectSignal') && arg && Node.isIdentifier(arg)) {
              push({ kind: 'ngrx-select', from, to: arg.getText(), line });
              continue;
            }
          }
          push({ kind: 'call', from, to: `${type}.${method}`, line });
        }

        // Reads of reactive state, excluding members only written or emitted here.
        for (const ref of thisRefs(node)) {
          if (ref === name || !stateSymbols.has(ref)) continue;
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
