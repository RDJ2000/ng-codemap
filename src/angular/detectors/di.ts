import { Node, SyntaxKind, type ClassDeclaration } from 'ts-morph';
import type { Detector } from '../../core/types.js';

const injectArg = (call: Node): string | undefined =>
  call.asKind(SyntaxKind.CallExpression)?.getArguments()[0]?.getText();

export interface InjectScan {
  /** field name -> injected type/token */
  fields: Map<string, string>;
  /** every injection point with its line */
  injects: { to: string; line: number }[];
}

/**
 * Dependency injection inside one class: `inject(X)` (field initializers, `this.x = inject(X)`,
 * anywhere else), constructor parameters and `@Inject(TOKEN)`.
 */
export function scanInjects(cls: ClassDeclaration): InjectScan {
  const fields = new Map<string, string>();
  const injects: InjectScan['injects'] = [];
  const seen = new Set<string>();
  const add = (to: string, line: number) => {
    const key = `${to}@${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    injects.push({ to, line });
  };

  for (const p of cls.getProperties()) {
    const init = p.getInitializer()?.asKind(SyntaxKind.CallExpression);
    if (!init || init.getExpression().getText() !== 'inject') continue;
    const type = injectArg(init);
    if (!type) continue;
    fields.set(p.getName(), type);
    add(type, p.getStartLineNumber());
  }

  for (const ctor of cls.getConstructors()) {
    for (const param of ctor.getParameters()) {
      const token = param.getDecorator('Inject')?.getArguments()[0]?.getText();
      const type = token ?? param.getTypeNode()?.getText();
      if (!type) continue;
      if (param.getScope() || param.isReadonly()) fields.set(param.getName(), type);
      add(type, param.getStartLineNumber());
    }
  }

  for (const call of cls.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.getExpression().getText() !== 'inject') continue;
    if (call.getFirstAncestorByKind(SyntaxKind.ClassDeclaration) !== cls) continue;
    const type = injectArg(call);
    if (!type) continue;
    // `this.x = inject(Y)` also registers the field for call resolution.
    const parent = call.getParent();
    if (Node.isBinaryExpression(parent)) {
      const m = /^this\.(\w+)$/.exec(parent.getLeft().getText());
      if (m) fields.set(m[1]!, type);
    }
    add(type, call.getStartLineNumber());
  }
  return { fields, injects };
}

/** Injection edges and the field -> type map (own fields plus those inherited from base classes). */
export const diDetector: Detector = {
  name: 'di',
  run({ sourceFile, entry, shared }) {
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      const own = scanInjects(cls);
      shared.fields.set(owner, new Map([...(shared.baseFields.get(owner) ?? []), ...own.fields]));
      for (const i of own.injects) entry.edges.push({ kind: 'inject', from: owner, to: i.to, line: i.line });
    }
  },
};
