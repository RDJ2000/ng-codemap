// After tsc: put the viewer's static assets and the inlined libraries (with their licenses) into dist/.
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const view = path.join(root, 'dist/view');
mkdirSync(path.join(view, 'vendor'), { recursive: true });
cpSync(path.join(root, 'src/view/assets'), path.join(view, 'assets'), { recursive: true });

for (const [from, to] of [
  ['cytoscape/dist/cytoscape.min.js', 'cytoscape.min.js'],
  ['cytoscape/LICENSE', 'cytoscape.LICENSE'],
  ['cytoscape-dagre/dist/cytoscape-dagre.min.js', 'cytoscape-dagre.min.js'],
  ['cytoscape-dagre/LICENSE', 'cytoscape-dagre.LICENSE'],
]) {
  copyFileSync(path.join(root, 'node_modules', from), path.join(view, 'vendor', to));
}
