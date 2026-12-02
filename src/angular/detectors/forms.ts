import { Node, SyntaxKind } from 'ts-morph';
import { receiverOf } from '../../core/ast.js';
import type { Detector } from '../../core/types.js';

const FORM_CLASSES = new Set(['FormGroup', 'FormArray', 'FormControl', 'FormRecord']);
const BUILDERS = new Set(['FormBuilder', 'NonNullableFormBuilder', 'UntypedFormBuilder']);
const BUILDER_METHODS: Record<string, string> = {
  group: 'FormGroup',
  array: 'FormArray',
  control: 'FormControl',
  record: 'FormRecord',
};

/** Reactive forms: labels the property that holds a FormGroup/FormControl/FormArray and its control names. */
export const formsDetector: Detector = {
  name: 'forms',
  run({ sourceFile, entry, shared }) {
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      const fields = shared.fields.get(owner) ?? new Map<string, string>();

      const label = (node: Node, kind: string, arg: Node | undefined) => {
        // Which property does this expression end up in?
        let target: string | undefined;
        const parent = node.getParent();
        if (Node.isPropertyDeclaration(parent)) target = parent.getName();
        else if (Node.isBinaryExpression(parent)) {
          target = /^this\.(\w+)$/.exec(parent.getLeft().getText())?.[1];
        }
        if (!target) return;
        const keys =
          arg?.asKind(SyntaxKind.ObjectLiteralExpression)
            ?.getProperties()
            .map((p) => p.asKind(SyntaxKind.PropertyAssignment)?.getName() ?? p.asKind(SyntaxKind.ShorthandPropertyAssignment)?.getName())
            .filter((k): k is string => !!k) ?? [];
        const sym = entry.symbols.find((s) => s.owner === owner && s.name === target && s.kind === 'property');
        if (sym) sym.detail = `${kind}${keys.length ? `(${keys.join(',')})` : ''}`;
      };

      for (const node of cls.getDescendants()) {
        if (Node.isNewExpression(node)) {
          const name = node.getExpression().getText();
          if (FORM_CLASSES.has(name)) label(node, name, node.getArguments()[0]);
        } else if (Node.isCallExpression(node)) {
          // `this.fb.group()` or `inject(FormBuilder).group()`
          const receiver = receiverOf(node.getExpression(), fields);
          if (!receiver?.type) continue;
          const kind = BUILDER_METHODS[receiver.method];
          if (BUILDERS.has(receiver.type) && kind) label(node, kind, node.getArguments()[0]);
        }
      }
    }
  },
};
