import { Node, SyntaxKind, type ClassDeclaration } from 'ts-morph';

/**
 * A URL as syntax shows it. `ref` is a class member that a subclass may define, `unknown` a value we
 * cannot know, `param` a path variable, `hidden` a prefix added by a helper method.
 */
export type UrlPart =
  | { t: 'text' | 'ref' | 'unknown' | 'param'; v: string }
  | { t: 'hidden' };

const lastName = (n: Node): string =>
  Node.isIdentifier(n) ? n.getText() : Node.isPropertyAccessExpression(n) ? n.getName() : '?';

/** `get url() { return ... }` -> the returned expression. */
function getterExpression(cls: ClassDeclaration | undefined, name: string): Node | undefined {
  const body = cls?.getGetAccessor(name)?.getBody();
  const statements = body?.asKind(SyntaxKind.Block)?.getStatements() ?? [];
  return statements.length === 1 ? statements[0]!.asKind(SyntaxKind.ReturnStatement)?.getExpression() : undefined;
}

type Position = 'whole' | 'template' | 'concat';

/** Parts of the URL expression, or undefined when nothing about it can be told. */
export function urlParts(n: Node | undefined, cls?: ClassDeclaration, at: Position = 'whole', depth = 0): UrlPart[] | undefined {
  if (!n || depth > 4) return undefined;
  if (Node.isStringLiteral(n) || Node.isNoSubstitutionTemplateLiteral(n)) return [{ t: 'text', v: n.getLiteralValue() }];
  if (Node.isParenthesizedExpression(n)) return urlParts(n.getExpression(), cls, at, depth);

  const unnamed = (): UrlPart[] | undefined =>
    at === 'template' ? [{ t: 'param', v: lastName(n) }] : at === 'concat' ? [{ t: 'unknown', v: lastName(n) }] : undefined;

  if (Node.isTemplateExpression(n)) {
    const parts: UrlPart[] = [{ t: 'text', v: n.getHead().getLiteralText() }];
    for (const span of n.getTemplateSpans()) {
      parts.push(...(urlParts(span.getExpression(), cls, 'template', depth) ?? [{ t: 'param', v: '?' } as UrlPart]));
      parts.push({ t: 'text', v: span.getLiteral().getLiteralText() });
    }
    return parts;
  }
  if (Node.isBinaryExpression(n) && n.getOperatorToken().getKind() === SyntaxKind.PlusToken) {
    const side = (x: Node): UrlPart[] => urlParts(x, cls, 'concat', depth) ?? [{ t: 'unknown', v: lastName(x) }];
    return [...side(n.getLeft()), ...side(n.getRight())];
  }
  if (Node.isPropertyAccessExpression(n)) {
    const text = n.getText();
    const own = /^this\.(\w+)$/.exec(text)?.[1];
    if (own) {
      return urlParts(getterExpression(cls, own), cls, 'whole', depth + 1) ?? [{ t: 'ref', v: own }];
    }
    if (text.startsWith('this.')) return [{ t: 'unknown', v: text.slice('this.'.length) }];
    return unnamed();
  }
  // `this.url('/tasks')`: a base-URL helper. Its prefix is unknown.
  if (Node.isCallExpression(n) && /^this\.\w+$/.test(n.getExpression().getText())) {
    const inner = urlParts(n.getArguments()[0], cls, at, depth);
    return inner ? [{ t: 'hidden' }, ...inner] : undefined;
  }
  return unnamed();
}

/** Text of the URL, filling `ref`s from known literal members. */
export function renderUrl(parts: UrlPart[], literals: Record<string, string> = {}): { url: string; uncertain: boolean } {
  let url = '';
  let uncertain = false;
  for (const p of parts) {
    if (p.t === 'hidden') uncertain = true;
    else if (p.t === 'text') url += p.v;
    else if (p.t === 'param') url += `:${p.v}`;
    else if (p.t === 'ref' && Object.hasOwn(literals, p.v)) url += literals[p.v];
    else {
      url += `{${p.v}}`;
      uncertain = true;
    }
  }
  return { url, uncertain };
}

/** `readonly resource = 'patients'` members: values that cannot change at runtime. */
export function readonlyLiterals(cls: ClassDeclaration): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of cls.getProperties()) {
    const value = p.getInitializer()?.asKind(SyntaxKind.StringLiteral)?.getLiteralValue();
    if (p.isReadonly() && value !== undefined) out[p.getName()] = value;
  }
  return out;
}
