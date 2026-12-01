import { Node, SyntaxKind } from 'ts-morph';
import type { Detector } from '../../core/types.js';

/**
 * Field usage index, TypeScript side: where interface properties and enum members are used.
 * Matching is by name only (no type checker), so unrelated objects that share a property name
 * can appear; `this.x` accesses are skipped because they are class members, not model fields.
 * Enum members are matched exactly as `Enum.Member`.
 */
export const fieldsDetector: Detector = {
  name: 'fields',
  run({ sourceFile, entry, shared, relPath }) {
    if (!shared.fieldNames.size && !shared.enumMembers.size) return;
    const seen = new Set<string>();
    const add = (name: string, line: number) => {
      const key = `${name}@${line}`;
      if (seen.has(key)) return;
      seen.add(key);
      entry.fieldRefs.push({ name, file: relPath, line });
    };

    sourceFile.forEachDescendant((node) => {
      const line = node.getStartLineNumber();
      if (Node.isPropertyAccessExpression(node)) {
        const target = node.getExpression();
        const name = node.getName();
        if (Node.isIdentifier(target) && shared.enumMembers.get(target.getText())?.has(name)) {
          add(`${target.getText()}.${name}`, line);
        } else if (shared.fieldNames.has(name) && target.getKind() !== SyntaxKind.ThisKeyword) {
          add(name, line);
        }
      } else if (Node.isPropertyAssignment(node) || Node.isShorthandPropertyAssignment(node)) {
        if (shared.fieldNames.has(node.getName())) add(node.getName(), line);
      } else if (Node.isBindingElement(node)) {
        const name = node.getPropertyNameNode()?.getText() ?? node.getName();
        if (shared.fieldNames.has(name)) add(name, line);
      } else if (Node.isStringLiteral(node) && !Node.isImportDeclaration(node.getParent())) {
        const value = node.getLiteralValue();
        if (shared.fieldNames.has(value)) add(value, line);
      }
    });
  },
};
