import { Node } from 'ts-morph';
import { bodiesOf, callsIn } from '../../core/ast.js';
import type { Detector } from '../../core/types.js';

const MAX_FLOWS = 3;

/**
 * RxJS pipelines per member: `source |> op1,op2 -> subscribe`. Only the operator names are kept,
 * which is enough to tell where a stream starts, how it is shaped and whether it is consumed.
 */
export const rxjsDetector: Detector = {
  name: 'rxjs',
  run({ sourceFile, entry }) {
    for (const cls of sourceFile.getClasses()) {
      const owner = cls.getName() ?? '<anonymous>';
      for (const { name, node } of bodiesOf(cls)) {
        const flows: string[] = [];
        for (const call of callsIn(node)) {
          const expr = call.getExpression();
          if (!Node.isPropertyAccessExpression(expr) || expr.getName() !== 'pipe') continue;
          const source = expr.getExpression().getText().replace(/\s+/g, ' ').replace(/^this\./, '').slice(0, 40);
          const ops = call
            .getArguments()
            .filter(Node.isCallExpression)
            .map((a) => a.getExpression().getText());
          const parent = call.getParent();
          const consumed =
            Node.isPropertyAccessExpression(parent) && parent.getName() === 'subscribe' ? ' -> subscribe' : '';
          flows.push(`${source} |> ${ops.join(',') || '(none)'}${consumed}`);
        }
        if (!flows.length) continue;
        const sym = entry.symbols.find(
          (s) => s.owner === owner && s.name === name && (s.kind === 'method' || s.kind === 'property'),
        );
        if (sym) sym.flow = flows.slice(0, MAX_FLOWS);
      }
    }
  },
};
