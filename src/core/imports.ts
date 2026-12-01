import path from 'node:path';
import type { SourceFile } from 'ts-morph';
import { rel } from './util.js';

/**
 * Names imported from project files (relative specifiers) -> the module path relative to the root,
 * without extension. Used as a hint to resolve calls to helper functions in other files.
 */
export function relativeImports(sourceFile: SourceFile, root: string): Map<string, string> {
  const out = new Map<string, string>();
  const dir = path.dirname(sourceFile.getFilePath());
  for (const decl of sourceFile.getImportDeclarations()) {
    const spec = decl.getModuleSpecifierValue();
    if (!spec.startsWith('.')) continue;
    const hint = rel(root, path.resolve(dir, spec));
    for (const named of decl.getNamedImports()) out.set(named.getAliasNode()?.getText() ?? named.getName(), hint);
  }
  return out;
}
