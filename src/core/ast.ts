import { Node, SyntaxKind, type CallExpression, type ClassDeclaration } from 'ts-morph';

export interface Body {
  name: string;
  node: Node;
  kind: 'method' | 'ctor' | 'accessor' | 'arrow' | 'property';
}

export const isFn = (n: Node): boolean => Node.isArrowFunction(n) || Node.isFunctionExpression(n);

/** Every executable part of a class: methods, constructor, accessors, arrow props and property initializers. */
export function bodiesOf(cls: ClassDeclaration): Body[] {
  const out: Body[] = [];
  const seen = new Set<string>();
  const add = (b: Body) => {
    const key = `${b.kind}:${b.name}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(b);
  };
  for (const m of cls.getMethods()) add({ name: m.getName(), node: m, kind: 'method' });
  for (const c of cls.getConstructors()) add({ name: 'constructor', node: c, kind: 'ctor' });
  for (const a of [...cls.getGetAccessors(), ...cls.getSetAccessors()]) {
    add({ name: a.getName(), node: a, kind: 'accessor' });
  }
  for (const p of cls.getProperties()) {
    const init = p.getInitializer();
    if (init) add({ name: p.getName(), node: init, kind: isFn(init) ? 'arrow' : 'property' });
  }
  return out;
}

/**
 * What a method is called on, when syntax alone tells: `this.field.m()` (using the injected type of
 * the field) or `inject(Type).m()`.
 */
export function receiverOf(
  callee: Node,
  fields: Map<string, string>,
): { method: string; field?: string; type?: string } | undefined {
  if (!Node.isPropertyAccessExpression(callee)) return undefined;
  const method = callee.getName();
  const target = callee.getExpression();
  if (Node.isPropertyAccessExpression(target) && target.getExpression().getKind() === SyntaxKind.ThisKeyword) {
    const field = target.getName();
    return { method, field, type: fields.get(field) };
  }
  if (Node.isCallExpression(target) && target.getExpression().getText() === 'inject') {
    const type = target.getArguments()[0]?.getText();
    return type ? { method, type } : undefined;
  }
  return undefined;
}

export function stringValue(n: Node | undefined): string | undefined {
  return (
    n?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue() ??
    n?.asKind(SyntaxKind.NoSubstitutionTemplateLiteral)?.getLiteralValue()
  );
}

export interface ArrayItem {
  node: Node;
  text: string;
  /** True for spreads or non-literal arrays we cannot enumerate. */
  opaque: boolean;
}

/** Elements of an array literal; anything else (a variable, a call) becomes one opaque item. */
export function arrayItems(n: Node | undefined): ArrayItem[] {
  if (!n) return [];
  const arr = n.asKind(SyntaxKind.ArrayLiteralExpression);
  if (!arr) return [{ node: n, text: n.getText(), opaque: true }];
  return arr.getElements().map((el) => ({
    node: el,
    text: Node.isSpreadElement(el) ? el.getText() : el.getText(),
    opaque: Node.isSpreadElement(el),
  }));
}

/** Property initializer of an object literal by name (PropertyAssignment only). */
export function objProp(obj: Node | undefined, name: string): Node | undefined {
  return obj?.asKind(SyntaxKind.ObjectLiteralExpression)?.getProperty(name)?.asKind(SyntaxKind.PropertyAssignment)?.getInitializer();
}

/** Call expressions inside a node, including the node itself when it is a call (property initializers). */
export function callsIn(node: Node): CallExpression[] {
  const self = node.asKind(SyntaxKind.CallExpression);
  const inner = node.getDescendantsOfKind(SyntaxKind.CallExpression);
  return self ? [self, ...inner] : inner;
}

const WRITE_CALLS = new Set(['set', 'update', 'next', 'mutate']);

/** True when a node sits inside an `untracked(...)` call (stopping at `boundary`). */
export function isUntracked(node: Node, boundary?: Node): boolean {
  for (let p = node.getParent(); p && p !== boundary?.getParent(); p = p.getParent()) {
    if (Node.isCallExpression(p) && p.getExpression().getText() === 'untracked') return true;
  }
  return false;
}

/** `this.x.set/update/next/mutate(...)` targets inside a node, with whether they run untracked. */
export function writeTargets(node: Node): { name: string; untracked: boolean }[] {
  const out = new Map<string, boolean>();
  for (const call of callsIn(node)) {
    const m = /^this\.(\w+)\.(set|update|next|mutate)$/.exec(call.getExpression().getText());
    if (!m) continue;
    const untracked = isUntracked(call, node);
    // A tracked write wins: it is the more significant fact.
    out.set(m[1]!, (out.get(m[1]!) ?? true) && untracked);
  }
  return [...out].map(([name, untracked]) => ({ name, untracked }));
}

/** Whitespace-collapsed body of a small function-like node, or undefined when it is longer than `limit`. */
export function shortBody(node: Node, limit: number): string | undefined {
  let text: string | undefined;
  if (Node.isArrowFunction(node) || Node.isFunctionExpression(node) || Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node) || Node.isGetAccessorDeclaration(node)) {
    const body = node.getBody();
    if (!body) return undefined;
    text = Node.isBlock(body) ? body.getText().slice(1, -1) : body.getText();
  } else {
    text = node.getText();
  }
  const collapsed = text.replace(/(^|\s)\/\/[^\n]*/g, '$1').replace(/\s+/g, ' ').trim();
  return collapsed && collapsed.length <= limit ? collapsed : undefined;
}

/**
 * Names whose value is *read* via `this.<name>` inside a node: skips write-only uses
 * (`this.x.set(...)`) and anything inside `untracked(...)`, so it reflects reactive dependencies.
 */
export function readRefs(node: Node): Set<string> {
  const out = new Set<string>();
  const self = node.asKind(SyntaxKind.PropertyAccessExpression);
  const all = self ? [self, ...node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)] : node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression);
  for (const pa of all) {
    if (pa.getExpression().getKind() !== SyntaxKind.ThisKeyword) continue;
    let skip = false;
    for (let p = pa.getParent(); p && p !== node.getParent(); p = p.getParent()) {
      if (Node.isCallExpression(p) && p.getExpression().getText() === 'untracked') {
        skip = true;
        break;
      }
    }
    const parent = pa.getParent();
    if (Node.isPropertyAccessExpression(parent) && WRITE_CALLS.has(parent.getName()) && Node.isCallExpression(parent.getParent())) skip = true;
    if (!skip) out.add(pa.getName());
  }
  return out;
}

/** Names referenced as `this.<name>` anywhere inside a node. */
export function thisRefs(node: Node): Set<string> {
  const out = new Set<string>();
  const self = node.asKind(SyntaxKind.PropertyAccessExpression);
  for (const pa of self ? [self, ...node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)] : node.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (pa.getExpression().getKind() === SyntaxKind.ThisKeyword) out.add(pa.getName());
  }
  return out;
}

/** `import('./x').then(m => m.Foo)` -> { spec: './x', name: 'Foo' } */
export function lazyImportOf(n: Node | undefined): { spec: string; name?: string } | undefined {
  if (!n) return undefined;
  const body = Node.isArrowFunction(n) ? n.getBody() : n;
  const calls = body.getKind() === SyntaxKind.CallExpression ? [body, ...body.getDescendantsOfKind(SyntaxKind.CallExpression)] : [];
  for (const c of calls) {
    const call = c.asKind(SyntaxKind.CallExpression);
    if (call?.getExpression().getKind() !== SyntaxKind.ImportKeyword) continue;
    const spec = stringValue(call.getArguments()[0]);
    if (!spec) continue;
    const text = body.getText();
    const m = /\.then\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\.(\w+)/.exec(text) ?? /\.then\(\s*\(?\s*\{\s*(\w+)\s*\}/.exec(text);
    return { spec, name: m?.[1] };
  }
  return undefined;
}
