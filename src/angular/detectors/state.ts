import { SyntaxKind, type ClassDeclaration, type PropertyDeclaration } from 'ts-morph';
import { readRefs, receiverOf, shortBody, writeTargets } from '../../core/ast.js';
import type { CodeSymbol, Detector } from '../../core/types.js';

/** Function-style Angular APIs that create reactive state or view/content bindings. */
const STATE_CALLS = new Set([
  'signal',
  'computed',
  'linkedSignal',
  'model',
  'input',
  'output',
  'viewChild',
  'viewChildren',
  'contentChild',
  'contentChildren',
  'toSignal',
  'resource',
  'rxResource',
  'httpResource',
]);

/** Calls whose argument expresses a dependency on other members. */
const DERIVED = new Set(['computed', 'linkedSignal', 'toSignal']);

const STATE_CLASSES = new Set(['BehaviorSubject', 'ReplaySubject', 'Subject']);
const STATE_DECORATORS = ['Input', 'Output', 'ViewChild', 'ViewChildren', 'ContentChild', 'ContentChildren'];

function findSymbol(symbols: CodeSymbol[], owner: string, name: string): CodeSymbol | undefined {
  return symbols.find((s) => s.owner === owner && s.name === name && (s.kind === 'property' || s.kind === 'method'));
}

/** What kind of state a property holds, judged from its initializer and decorators. */
export function stateKindOf(p: PropertyDeclaration, fields: Map<string, string> = new Map()): string | undefined {
  let detail: string | undefined;
  const init = p.getInitializer();
  const call = init?.asKind(SyntaxKind.CallExpression);
  if (call) {
    const text = call.getExpression().getText();
    const base = text.split('.')[0] ?? '';
    const receiver = receiverOf(call.getExpression(), fields);
    if (STATE_CALLS.has(base)) detail = text;
    // `this.store.selectSignal(x)` or `inject(Store).selectSignal(x)`
    else if (receiver?.method === 'selectSignal' && (receiver.type === 'Store' || receiver.field)) detail = 'selectSignal';
    else if (/^this\.\w+\.asReadonly$/.test(text)) detail = 'readonly';
  }
  const created = init?.asKind(SyntaxKind.NewExpression);
  if (created) {
    const name = created.getExpression().getText();
    if (STATE_CLASSES.has(name)) detail = name;
  }
  for (const d of STATE_DECORATORS) {
    if (p.getDecorator(d)) detail = `@${d}`;
  }
  const hb = p.getDecorator('HostBinding');
  if (hb) detail = `@HostBinding(${hb.getArguments()[0]?.getText().replace(/['"]/g, '') ?? ''})`;
  return detail;
}

const classOf =(node: { getFirstAncestorByKind: ClassDeclaration['getFirstAncestorByKind'] }) =>
  node.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);

/**
 * Labels class members that carry state or Angular wiring: signals and their dependencies,
 * subjects, store selections, inputs/outputs/queries (decorator and function style),
 * host bindings/listeners and effects. Dependencies only list other state members that are read
 * reactively (not written, not inside `untracked`).
 */
export const stateDetector: Detector = {
  name: 'state',
  run({ sourceFile, entry, shared }) {
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';

      // Pass 1: what kind of member is each property?
      for (const p of cls.getProperties()) {
        const sym = findSymbol(entry.symbols, owner, p.getName());
        if (!sym) continue;
        const detail = stateKindOf(p, shared.fields.get(owner));
        if (detail) sym.detail = detail;
      }

      // Accessors: @Input() set x(v), @HostBinding() get y()
      const accessors = [
        ...cls.getSetAccessors().map((a) => ({ acc: a, label: 'set' })),
        ...cls.getGetAccessors().map((a) => ({ acc: a, label: 'get' })),
      ];
      for (const { acc, label } of accessors) {
        const sym = entry.symbols.find(
          (s) => s.owner === owner && s.name === acc.getName() && s.kind === 'method' && s.detail === label,
        );
        if (!sym) continue;
        const input = acc.getDecorator('Input');
        const hb = acc.getDecorator('HostBinding');
        if (input) sym.detail = `${sym.detail} @Input`;
        else if (hb) sym.detail = `${sym.detail} @HostBinding(${hb.getArguments()[0]?.getText().replace(/['"]/g, '') ?? ''})`;
      }

      // @HostListener('click', ['$event']) onClick() {}
      for (const m of cls.getMethods()) {
        const hl = m.getDecorator('HostListener');
        if (!hl) continue;
        const sym = findSymbol(entry.symbols, owner, m.getName());
        if (sym) sym.detail = `@HostListener(${hl.getArguments()[0]?.getText().replace(/['"]/g, '') ?? ''})`;
      }

      // Pass 2: dependencies between state members.
      const stateNames = new Set([
        ...(shared.baseState.get(owner)?.keys() ?? []),
        ...entry.symbols.filter((s) => s.kind === 'property' && s.owner === owner && s.detail).map((s) => s.name),
      ]);
      for (const p of cls.getProperties()) {
        const sym = findSymbol(entry.symbols, owner, p.getName());
        const call = p.getInitializer()?.asKind(SyntaxKind.CallExpression);
        if (!sym || !call) continue;
        const text = call.getExpression().getText();
        const derived = DERIVED.has(text.split('.')[0] ?? '') || sym.detail === 'readonly' || sym.detail === 'selectSignal';
        if (!derived || sym.detail === 'selectSignal') continue;
        const deps = [...readRefs(call)].filter((d) => d !== p.getName() && stateNames.has(d)).sort();
        if (deps.length) sym.deps = deps;
        // The derivation itself, when short enough to be worth reading in the map.
        const base = text.split('.')[0];
        if (base === 'computed' || base === 'linkedSignal') {
          const arg = call.getArguments()[0];
          const body = arg ? shortBody(arg, 180) : undefined;
          if (body) sym.body = body;
        }
      }

      // effect(() => ...) anywhere in the class (constructor, field initializer).
      for (const call of cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        if (call.getExpression().getText() !== 'effect' || classOf(call) !== cls) continue;
        const deps = [...readRefs(call)].filter((d) => stateNames.has(d)).sort();
        const writes = writeTargets(call).map((w) => (w.untracked ? `${w.name}(untracked)` : w.name));
        entry.symbols.push({
          kind: 'method',
          name: `effect@L${call.getStartLineNumber()}`,
          owner,
          start: call.getStartLineNumber(),
          end: call.getEndLineNumber(),
          detail: 'effect',
          ...(deps.length ? { deps } : {}),
          ...(writes.length ? { writes } : {}),
        });
      }
    }
  },
};
