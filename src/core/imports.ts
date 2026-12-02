import path from 'node:path';
import type { SourceFile } from 'ts-morph';
import { rel } from './util.js';

/** Where a file gets its names from: project module path (no extension), or EXTERNAL for a framework. */
export type ImportHints = Record<string, string>;

export const EXTERNAL = '';
const FRAMEWORK = /^(@angular\/|@ngrx\/|rxjs($|\/))/;

/**
 * Named and default imports of a file. Relative ones map to the module path relative to the root,
 * framework ones to EXTERNAL; anything else (path aliases, other packages) is unknown and left out.
 */
export function importHints(sourceFile: SourceFile, root: string): ImportHints {
  const out: ImportHints = {};
  const dir = path.dirname(sourceFile.getFilePath());
  for (const decl of sourceFile.getImportDeclarations()) {
    const spec = decl.getModuleSpecifierValue();
    const hint = spec.startsWith('.')
      ? rel(root, path.resolve(dir, spec)).replace(/\.(ts|js)$/, '')
      : FRAMEWORK.test(spec)
        ? EXTERNAL
        : undefined;
    if (hint === undefined) continue;
    for (const named of decl.getNamedImports()) out[named.getAliasNode()?.getText() ?? named.getName()] = hint;
    const byDefault = decl.getDefaultImport()?.getText();
    if (byDefault) out[byDefault] = hint;
  }
  return out;
}

/** Names imported from project files: used to resolve calls to helper functions in other files. */
export function relativeImports(sourceFile: SourceFile, root: string): Map<string, string> {
  return new Map(Object.entries(importHints(sourceFile, root)).filter(([, hint]) => hint !== EXTERNAL));
}

const isModule = (file: string, hint: string) =>
  file === hint || file === `${hint}.ts` || file === `${hint}/index.ts`;

/**
 * Which of the files declaring `name` does `from` mean? The explicit hint, then the file itself, then
 * its imports, then the only candidate. Undefined when that does not settle it: never a guess.
 */
export function pickFile(
  candidates: Iterable<string> | undefined,
  name: string,
  from: { file: string; imports: ImportHints },
  hint?: string,
): string | undefined {
  const files = [...new Set(candidates ?? [])];
  const hinted = hint ? files.find((f) => isModule(f, hint)) : undefined;
  if (hinted) return hinted;
  if (files.includes(from.file)) return from.file;
  const imported = Object.hasOwn(from.imports, name) ? from.imports[name] : undefined;
  if (imported === EXTERNAL) return undefined;
  const match = imported ? files.find((f) => isModule(f, imported)) : undefined;
  return match ?? (files.length === 1 ? files[0] : undefined);
}
