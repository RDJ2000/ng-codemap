import { Node, SyntaxKind } from 'ts-morph';
import { isFn, shortBody } from '../../core/ast.js';
import { readonlyLiterals } from '../../core/url.js';
import type { Detector } from '../../core/types.js';

const range = (n: Node) => ({ start: n.getStartLineNumber(), end: n.getEndLineNumber() });

/** `{ body }` for small bodies only, so the map stays compact. */
const bodyField = (n: Node, limit: number): { body?: string } => {
  const body = shortBody(n, limit);
  return body ? { body } : {};
};

/** Interfaces worth tagging on a class because they make it a guard, resolver or interceptor. */
const NOTABLE_IMPLEMENTS = new Set([
  'HttpInterceptor',
  'CanActivate',
  'CanActivateChild',
  'CanDeactivate',
  'CanMatch',
  'Resolve',
  'ControlValueAccessor',
  'Validator',
  'AsyncValidator',
  'ErrorHandler',
]);

const NOTABLE_TYPES: Record<string, string> = {
  HttpInterceptorFn: 'interceptor',
  CanActivateFn: 'guard',
  CanActivateChildFn: 'guard',
  CanDeactivateFn: 'guard',
  CanMatchFn: 'guard',
  ResolveFn: 'resolver',
  ValidatorFn: 'validator',
};

const REGION_START = /^\s*\/\/\s*#?region\s+(.+?)\s*$/i;
const REGION_END = /^\s*\/\/\s*#?endregion\b/i;
const BANNER = /^\s*\/\/\s*[-=*_~#]{3,}\s*([A-Za-z][^-=*_~#]*?)\s*[-=*_~#]*\s*$/;

/** Author-marked regions: `// #region x ... // #endregion` and `// ===== x =====` banners. */
export function findRegions(text: string): { name: string; start: number; end: number }[] {
  const lines = text.split('\n');
  const out: { name: string; start: number; end: number }[] = [];
  const stack: { name: string; start: number }[] = [];
  let banner: { name: string; start: number } | undefined;
  const closeBanner = (end: number) => {
    if (banner && end >= banner.start) out.push({ ...banner, end });
    banner = undefined;
  };
  lines.forEach((l, i) => {
    const line = i + 1;
    const start = REGION_START.exec(l);
    if (start) {
      stack.push({ name: start[1]!, start: line });
    } else if (REGION_END.test(l)) {
      const open = stack.pop();
      if (open) out.push({ ...open, end: line });
    } else {
      const b = BANNER.exec(l);
      if (b) {
        closeBanner(line - 1);
        banner = { name: b[1]!, start: line };
      }
    }
  });
  closeBanner(lines.length);
  return out.sort((a, b) => a.start - b.start);
}

/** Plain TypeScript symbols with exact line ranges. */
export const symbolsDetector: Detector = {
  name: 'symbols',
  run({ sourceFile, entry }) {
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      const impl = cls
        .getImplements()
        .map((i) => i.getExpression().getText())
        .filter((n) => NOTABLE_IMPLEMENTS.has(n));
      const literals = readonlyLiterals(cls);
      entry.symbols.push({
        kind: 'class',
        name: owner,
        ...range(cls),
        ...(impl.length ? { detail: impl.join(',') } : {}),
        ...(Object.keys(literals).length ? { literals } : {}),
      });

      const base = cls.getExtends()?.getExpression().getText();
      if (base) entry.edges.push({ kind: 'extends', from: owner, to: base, line: cls.getStartLineNumber() });

      for (const p of cls.getProperties()) {
        const init = p.getInitializer();
        if (init && isFn(init)) {
          entry.symbols.push({ kind: 'method', name: p.getName(), owner, ...range(p), detail: 'arrow' });
        } else {
          entry.symbols.push({ kind: 'property', name: p.getName(), owner, ...range(p) });
        }
      }
      for (const c of cls.getConstructors()) {
        entry.symbols.push({ kind: 'method', name: 'constructor', owner, ...range(c) });
      }
      for (const m of cls.getMethods()) {
        // Guards, resolvers and interceptors carry their logic in one method: keep it readable.
        // So is a method that only returns an expression: its body is the rule it implements.
        const statements = m.getBody()?.asKind(SyntaxKind.Block)?.getStatements() ?? [];
        const onlyReturns = statements.length === 1 && !!statements[0]!.asKind(SyntaxKind.ReturnStatement)?.getExpression();
        const body = impl.length ? bodyField(m, 450) : onlyReturns ? bodyField(m, 160) : {};
        entry.symbols.push({ kind: 'method', name: m.getName(), owner, ...range(m), ...body });
      }
      for (const g of cls.getGetAccessors()) {
        entry.symbols.push({ kind: 'method', name: g.getName(), owner, ...range(g), detail: 'get', ...bodyField(g, 160) });
      }
      for (const s of cls.getSetAccessors()) {
        entry.symbols.push({ kind: 'method', name: s.getName(), owner, ...range(s), detail: 'set' });
      }
    }

    entry.regions = findRegions(sourceFile.getFullText());

    const names = (list: string[]) => `{${list.slice(0, 10).join(',')}${list.length > 10 ? ',…' : ''}}`;
    for (const i of sourceFile.getInterfaces()) {
      entry.symbols.push({
        kind: 'interface',
        name: i.getName(),
        ...range(i),
        detail: names(i.getProperties().map((p) => p.getName())),
      });
      for (const p of i.getProperties()) {
        entry.fieldDecls.push({ name: p.getName(), owner: i.getName(), line: p.getStartLineNumber() });
      }
    }
    for (const en of sourceFile.getEnums()) {
      entry.symbols.push({ kind: 'enum', name: en.getName(), ...range(en), detail: names(en.getMembers().map((m) => m.getName())) });
      for (const m of en.getMembers()) {
        entry.fieldDecls.push({ name: `${en.getName()}.${m.getName()}`, owner: en.getName(), line: m.getStartLineNumber() });
      }
    }
    for (const t of sourceFile.getTypeAliases()) {
      const text = t.getTypeNode()?.getText().replace(/\s+/g, ' ') ?? '';
      entry.symbols.push({
        kind: 'type',
        name: t.getName(),
        ...range(t),
        ...(text && text.length <= 48 ? { detail: text } : {}),
      });
    }

    for (const fn of sourceFile.getFunctions()) {
      entry.symbols.push({ kind: 'function', name: fn.getName() ?? '<anonymous>', ...range(fn), ...bodyField(fn, 220) });
    }

    // Exported constants (route tables, functional guards, tokens) and any InjectionToken.
    for (const stmt of sourceFile.getVariableStatements()) {
      for (const decl of stmt.getDeclarations()) {
        const init = decl.getInitializer();
        const isToken = init?.asKind(SyntaxKind.NewExpression)?.getExpression().getText() === 'InjectionToken';
        if (!stmt.isExported() && !isToken) continue;
        const typeText = decl.getTypeNode()?.getText();
        const notable = typeText ? NOTABLE_TYPES[typeText.replace(/<.*$/, '')] : undefined;
        entry.symbols.push({
          kind: isToken ? 'token' : init && isFn(init) ? 'function' : 'const',
          name: decl.getName(),
          ...range(decl),
          ...(notable ? { detail: notable } : typeText && typeText.length <= 24 && !isToken ? { detail: typeText } : {}),
          ...(init && isFn(init) ? bodyField(init, 260) : {}),
        });
      }
    }
  },
};
