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

const segment = (n: Node): string => {
  if (Node.isIdentifier(n)) return n.getText();
  if (Node.isPropertyAccessExpression(n)) return n.getName();
  return '?';
};

/**
 * Best-effort URL from an argument: string literal, template literal (substitutions become
 * `:name`) or a `+` concatenation (non-literal parts become `{name}` and mark it uncertain).
 */
export function urlOf(n: Node | undefined): { url: string; uncertain: boolean } | undefined {
  if (!n) return undefined;
  const plain = stringValue(n);
  if (plain !== undefined) return { url: plain, uncertain: false };

  if (Node.isTemplateExpression(n)) {
    let url = n.getHead().getLiteralText();
    for (const span of n.getTemplateSpans()) {
      url += `:${segment(span.getExpression())}${span.getLiteral().getLiteralText()}`;
    }
    return { url, uncertain: false };
  }
  if (Node.isParenthesizedExpression(n)) return urlOf(n.getExpression());
  // `this.url('/tasks')`: a base-URL helper. The prefix is unknown, so the path is marked uncertain.
  if (Node.isCallExpression(n) && /^this\.\w+$/.test(n.getExpression().getText())) {
    const inner = urlOf(n.getArguments()[0]);
    return inner ? { url: inner.url, uncertain: true } : undefined;
  }
  if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const l = urlOf(n.getLeft());
    const r = urlOf(n.getRight());
    const part = (x: typeof l, node: Node) => x ?? { url: `{${segment(node)}}`, uncertain: true };
    const a = part(l, n.getLeft());
    const b = part(r, n.getRight());
    return { url: a.url + b.url, uncertain: a.uncertain || b.uncertain || !l || !r };
  }
  return undefined;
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
