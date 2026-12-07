import { Node, SyntaxKind, type ClassDeclaration } from 'ts-morph';
import { isFn, readRefs } from '../../core/ast.js';
import type { ClassState, StateFieldDecl, StateListener, StateWrite } from '../../core/state-types.js';
import type { CodeSymbol, Detector } from '../../core/types.js';
import { conditionOf, contextIn, earlyExits, followStream, lineAt, memberName, short, type Callbacks } from './form-trace.js';

/** Signals and subjects that code writes to. */
const WRITABLE = /^(signal|linkedSignal|model|BehaviorSubject|ReplaySubject|Subject|resource|rxResource)\b/;
/** Members that hold state but are only derived or bound, never set here. */
const DERIVED = /^(computed|toSignal|selectSignal|readonly|input|@Input|httpResource)\b/;
const SIGNAL_WRITES = new Set(['set', 'update', 'mutate']);
const SUBJECT_WRITES = new Set(['next']);
const ARRAY_WRITES = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill']);
const COLLECTION_WRITES = new Set(['add', 'delete', 'clear']);
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '||=', '&&=', '??=']);
const SUBJECTS = /^(BehaviorSubject|ReplaySubject|Subject)\b/;

/** Which members are state, and of what kind. Plain fields count only if code assigns them. */
function fieldsOf(cls: ClassDeclaration, owner: string, symbols: CodeSymbol[], injected: Map<string, string>): Map<string, StateFieldDecl> {
  const out = new Map<string, StateFieldDecl>();
  const assigned = new Set<string>();
  cls.forEachDescendant((n) => {
    const left = Node.isBinaryExpression(n) && ASSIGN.has(n.getOperatorToken().getText()) ? n.getLeft()
      : (Node.isPostfixUnaryExpression(n) || Node.isPrefixUnaryExpression(n)) ? n.getOperand() : undefined;
    const name = left && /^this\.([\w$]+)/.exec(left.getText())?.[1];
    if (name) assigned.add(name);
    if (Node.isCallExpression(n)) {
      const m = /^this\.([\w$]+)\.([\w$]+)$/.exec(n.getExpression().getText());
      if (m && (ARRAY_WRITES.has(m[2]!) || COLLECTION_WRITES.has(m[2]!))) assigned.add(m[1]!);
    }
  });
  for (const s of symbols) {
    if (s.owner !== owner || s.kind !== 'property' || injected.has(s.name)) continue;
    const detail = s.detail ?? '';
    // Forms, outputs, queries and host bindings are traced elsewhere or are not state.
    if (/^(Form|Untyped|output|@Output|viewChild|viewChildren|contentChild|contentChildren|@ViewChild|@ContentChild|@HostBinding)/.test(detail)) continue;
    if (WRITABLE.test(detail) || DERIVED.test(detail)) out.set(s.name, { name: s.name, kind: detail.split('(')[0]!, line: s.start, end: s.end });
    else if (!detail && assigned.has(s.name)) out.set(s.name, { name: s.name, kind: 'field', line: s.start, end: s.end });
  }
  // Fields declared only through assignments in a base class are found in that class.
  return out;
}

function analyse(cls: ClassDeclaration, symbols: CodeSymbol[], injected: Map<string, string>, inherited: Map<string, string>): ClassState | undefined {
  const sf = cls.getSourceFile();
  const owner = cls.getName() ?? '<anonymous>';
  const line = (n: Node) => lineAt(sf, n.getStart());
  const fields = fieldsOf(cls, owner, symbols, injected);
  /** Own and inherited state, by name and kind. */
  const kinds = new Map<string, string>([...inherited, ...[...fields.values()].map((f) => [f.name, f.kind] as const)]);
  const methods = new Set([
    ...cls.getMethods().map((m) => m.getName()),
    ...cls.getProperties().filter((p) => { const i = p.getInitializer(); return i && isFn(i); }).map((p) => p.getName()),
  ]);

  const calls: Node[] = [];
  const accesses: Node[] = [];
  const assigns: Node[] = [];
  cls.forEachDescendant((n) => {
    if (Node.isCallExpression(n)) calls.push(n);
    else if (Node.isPropertyAccessExpression(n)) accesses.push(n);
    else if (Node.isBinaryExpression(n) && ASSIGN.has(n.getOperatorToken().getText())) assigns.push(n);
    else if (Node.isPostfixUnaryExpression(n) || Node.isPrefixUnaryExpression(n)) {
      if ([SyntaxKind.PlusPlusToken, SyntaxKind.MinusMinusToken].includes(n.getOperatorToken())) assigns.push(n);
    }
  });

  // ---- listeners: subscriptions to subjects, and effects ----
  const callbacks: Callbacks = new Map();
  const found: { listener: Omit<StateListener, 'context'>; node: Node; refs: Node[] }[] = [];
  const register = (fns: Node[]) => {
    const id = found.length;
    for (const fn of fns) callbacks.set(fn.compilerNode, [...(callbacks.get(fn.compilerNode) ?? []), id]);
    return id;
  };
  for (const node of accesses) {
    const pa = node.asKindOrThrow(SyntaxKind.PropertyAccessExpression);
    const text = pa.getText();
    // `this.items$` or `this.store.items$`, followed by `.pipe(...)` / `.subscribe(...)`
    let target: string | undefined;
    let type: string | undefined;
    const own = /^this\.([\w$]+)$/.exec(text);
    const other = /^this\.([\w$]+)\.([\w$]+)$/.exec(text);
    if (own && SUBJECTS.test(kinds.get(own[1]!) ?? '')) target = own[1];
    else if (other && injected.has(other[1]!) && /\$$|Subject$|Changes$/.test(other[2]!)) {
      target = other[2];
      type = injected.get(other[1]!)!.replace(/<.*$/, '');
    }
    if (!target) continue;
    const parent = pa.getParent();
    if (!Node.isPropertyAccessExpression(parent) || !['pipe', 'subscribe'].includes(parent.getName())) continue;
    const chain = followStream(pa);
    if (!chain.callbacks.length && !chain.methodRefs.length) continue;
    const id = register(chain.callbacks);
    found.push({
      listener: { id, kind: 'subscribe', targets: [target], ...(type ? { type } : {}), line: line(pa), end: lineAt(sf, chain.top.getEnd()), operators: chain.operators },
      node: pa,
      refs: chain.methodRefs,
    });
  }
  for (const node of calls) {
    const call = node.asKindOrThrow(SyntaxKind.CallExpression);
    if (call.getExpression().getText() !== 'effect') continue;
    const fn = call.getArguments()[0];
    if (!fn || !isFn(fn)) continue;
    const reads = [...readRefs(fn)].filter((r) => kinds.has(r)).sort();
    const id = register([fn]);
    found.push({ listener: { id, kind: 'effect', targets: reads, line: line(call), end: lineAt(sf, call.getEnd()), operators: [] }, node: call, refs: [] });
  }

  const contextOf = (n: Node) => contextIn(n, cls, memberName(n, cls), callbacks);
  const where = (n: Node) => {
    const condition = conditionOf(n);
    const after = earlyExits(n);
    return { line: line(n), context: contextOf(n), ...(condition ? { condition } : {}), ...(after.length ? { after } : {}) };
  };

  // ---- writes ----
  const writes: StateWrite[] = [];
  for (const node of calls) {
    const call = node.asKindOrThrow(SyntaxKind.CallExpression);
    const text = call.getExpression().getText();
    const value = () => {
      const args = call.getArguments();
      return args.length ? { value: short(args.map((a) => a.getText()).join(', '), 50) } : {};
    };
    const own = /^this\.([\w$]+)\.([\w$]+)$/.exec(text);
    if (own) {
      const [, target, op] = own as unknown as [string, string, string];
      const kind = kinds.get(target) ?? '';
      const fits = WRITABLE.test(kind)
        ? SIGNAL_WRITES.has(op) || (SUBJECTS.test(kind) && SUBJECT_WRITES.has(op))
        : kind === 'field' && (ARRAY_WRITES.has(op) || COLLECTION_WRITES.has(op));
      if (fits) writes.push({ target, op, ...value(), ...where(call) });
      continue;
    }
    const other = /^this\.([\w$]+)\.([\w$]+)\.(set|update|mutate|next)$/.exec(text);
    if (other && injected.has(other[1]!)) {
      writes.push({ target: other[2]!, type: injected.get(other[1]!)!.replace(/<.*$/, ''), op: other[3]!, ...value(), ...where(call) });
    }
  }
  for (const node of assigns) {
    const isBinary = Node.isBinaryExpression(node);
    const left = isBinary ? node.getLeft() : (node as unknown as { getOperand(): Node }).getOperand();
    const text = left.getText();
    const op = isBinary ? node.getOperatorToken().getText() : Node.isPostfixUnaryExpression(node) ? node.getText().slice(-2) : node.getText().slice(0, 2);
    const value = isBinary ? { value: short(node.getRight().getText(), 50) } : {};
    const own = /^this\.([\w$]+)((?:\.[\w$]+)*)$/.exec(text);
    const ownKind = own ? kinds.get(own[1]!) : undefined;
    // A field a base class declares: this class does not know its kind, the model merges it.
    const inheritedField = own && !ownKind && !!cls.getExtends() && !cls.getProperty(own[1]!) && !injected.has(own[1]!) && !methods.has(own[1]!);
    if (own && (ownKind === 'field' || ownKind === '@Input' || inheritedField)) {
      writes.push({ target: own[1]!, op: own[2] ? `${own[2]} ${op}` : op, ...value, ...where(node) });
      continue;
    }
    const other = /^this\.([\w$]+)\.([\w$]+)((?:\.[\w$]+)*)$/.exec(text);
    if (other && injected.has(other[1]!)) {
      writes.push({ target: other[2]!, type: injected.get(other[1]!)!.replace(/<.*$/, ''), op: other[3] ? `${other[3]} ${op}` : op, ...value, ...where(node) });
    }
  }

  // ---- calls between members, and reads ----
  const memberCalls: ClassState['calls'] = [];
  for (const node of calls) {
    const call = node.asKindOrThrow(SyntaxKind.CallExpression);
    const local = /^(?:this|super)\.([\w$]+)$/.exec(call.getExpression().getText())?.[1];
    if (local && !kinds.has(local)) memberCalls.push({ to: local, line: line(call), context: contextOf(call) });
    for (const arg of call.getArguments() as Node[]) {
      const passed = /^this\.([\w$]+)(?:\.bind\(this\))?$/.exec(arg.getText())?.[1];
      if (passed && methods.has(passed)) memberCalls.push({ to: passed, line: line(arg), context: contextOf(arg) });
    }
  }
  const reads: Record<string, Set<string>> = {};
  for (const node of accesses) {
    const pa = node.asKindOrThrow(SyntaxKind.PropertyAccessExpression);
    if (pa.getExpression().getKind() !== SyntaxKind.ThisKeyword || !kinds.has(pa.getName())) continue;
    const parent = pa.getParent();
    // A write is not a read: `this.x = 1`, `this.x.set(1)`, `this.x++`.
    if (Node.isBinaryExpression(parent) && parent.getLeft() === pa && parent.getOperatorToken().getText() === '=') continue;
    if (Node.isPropertyAccessExpression(parent) && [...SIGNAL_WRITES, ...SUBJECT_WRITES, ...ARRAY_WRITES, ...COLLECTION_WRITES].includes(parent.getName())) continue;
    if ((Node.isPostfixUnaryExpression(parent) || Node.isPrefixUnaryExpression(parent)) && /\+\+|--/.test(parent.getText())) continue;
    (reads[pa.getName()] ??= new Set()).add(memberName(pa, cls));
  }

  const listeners: StateListener[] = found.map(({ listener, node }) => ({ ...listener, context: contextOf(node) }));
  for (const { listener, refs } of found) {
    for (const arg of refs) {
      const to = /^this\.([\w$]+)/.exec(arg.getText())![1]!;
      memberCalls.push({ to, line: line(arg), context: { member: memberName(arg, cls), via: { kind: 'listener', ids: [listener.id] } } });
    }
  }
  if (!fields.size && !writes.length && !listeners.length) return undefined;
  return {
    owner,
    fields: [...fields.values()],
    writes: writes.sort((a, b) => a.line - b.line),
    listeners,
    calls: memberCalls,
    reads: Object.fromEntries(Object.entries(reads).map(([k, v]) => [k, [...v].filter((m) => m !== k)])),
  };
}

/** State facts: what writes each signal, subject and assigned field, and what listens to it. */
export const stateTraceDetector: Detector = {
  name: 'state-trace',
  run({ sourceFile, entry, shared }) {
    const out: ClassState[] = [];
    for (const cls of sourceFile.getClasses()) {
      const name = cls.getName() ?? '<anonymous>';
      const state = analyse(cls, entry.symbols, shared.fields.get(name) ?? new Map(), shared.baseState.get(name) ?? new Map());
      if (state) out.push(state);
    }
    if (out.length) entry.state = out;
  },
};
