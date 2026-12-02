import path from 'node:path';
import { SyntaxKind, type Node } from 'ts-morph';
import { arrayItems, objProp, stringValue } from '../../core/ast.js';
import type { AngularKind, AngularMeta, Detector } from '../../core/types.js';
import { rel } from '../../core/util.js';

const KINDS: AngularKind[] = ['Component', 'Injectable', 'Directive', 'Pipe', 'NgModule'];

/** Decorator arrays that wire other classes in: key -> detail label. */
const LISTS: Record<string, string> = {
  imports: 'imports',
  declarations: 'declarations',
  exports: 'exports',
};

/**
 * An inline template with the same line breaks as the source: an escaped `\n` must not add a line
 * and a backslash at a line end must not remove one, or every later line number would be off.
 */
function sourceLinesOf(n: Node | undefined): string | undefined {
  if (stringValue(n) === undefined) return undefined;
  return n!
    .getText()
    .slice(1, -1)
    .replace(/\\(\r\n|[\s\S])/g, (_, c: string) => (/^[\r\n]/.test(c) ? c : /[nrt]/.test(c) ? ' ' : c));
}

const unquote =(s: string) => s.replace(/^['"`]|['"`]$/g, '');

/** Reads Angular decorators: kind, selector/pipe name, standalone, template, imports, host. */
export const angularMetaDetector: Detector = {
  name: 'angular-meta',
  run({ sourceFile, entry, env, root, shared }) {
    for (const cls of sourceFile.getClasses()) {
      const className = cls.getName() ?? '<anonymous>';
      for (const kind of KINDS) {
        const dec = cls.getDecorator(kind);
        if (!dec) continue;
        const obj = dec.getArguments()[0]?.asKind(SyntaxKind.ObjectLiteralExpression);
        const meta: AngularMeta = { kind, className };
        const line = dec.getStartLineNumber();

        const selector = stringValue(objProp(obj, kind === 'Pipe' ? 'name' : 'selector'));
        if (selector) meta.selector = selector;

        if (kind === 'Component' || kind === 'Directive' || kind === 'Pipe') {
          const flag = objProp(obj, 'standalone')?.getText();
          meta.standalone = flag === 'true' ? true : flag === 'false' ? false : env.standaloneDefault;
        }

        const hostObj = objProp(obj, 'host')?.asKind(SyntaxKind.ObjectLiteralExpression);
        if (hostObj) {
          meta.host = hostObj.getProperties().map((p) => unquote(p.asKind(SyntaxKind.PropertyAssignment)?.getName() ?? p.getText()));
        }

        if (kind === 'Component') {
          const url = stringValue(objProp(obj, 'templateUrl'));
          const inlineNode = objProp(obj, 'template');
          const inlineText = sourceLinesOf(inlineNode);
          if (url) {
            const abs = path.resolve(path.dirname(sourceFile.getFilePath()), url);
            meta.templateFile = rel(root, abs);
            shared.components.push({ className, templatePath: abs });
          } else if (inlineNode && inlineText !== undefined) {
            meta.inlineTemplate = true;
            shared.components.push({
              className,
              inline: { text: inlineText, lineOffset: inlineNode.getStartLineNumber() - 1 },
            });
          }
        }

        if (kind === 'Component' || kind === 'Directive' || kind === 'NgModule') {
          for (const [key, detail] of Object.entries(LISTS)) {
            for (const item of arrayItems(objProp(obj, key))) {
              entry.edges.push({
                kind: 'import',
                from: className,
                to: item.text,
                line: item.node.getStartLineNumber(),
                detail,
                ...(item.opaque ? { uncertain: true } : {}),
              });
            }
          }
        }
        if (kind === 'NgModule') {
          for (const item of arrayItems(objProp(obj, 'bootstrap'))) {
            entry.edges.push({ kind: 'bootstrap', from: className, to: item.text, line });
          }
        }
        entry.meta.push(meta);
      }
    }
  },
};
