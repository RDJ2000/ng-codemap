import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Graph } from '../graph/build-graph.js';

export const VIEW_FILE = 'architecture.html';

/** Third-party code inlined into the page (both MIT). */
const VENDOR = [
  { file: 'cytoscape.min.js', from: 'cytoscape/dist/cytoscape.min.js', name: 'cytoscape.js' },
  { file: 'cytoscape-dagre.min.js', from: 'cytoscape-dagre/dist/cytoscape-dagre.min.js', name: 'cytoscape-dagre (includes dagre)' },
];

const here = import.meta.dirname;

const asset = (name: string) => readFileSync(path.join(here, 'assets', name), 'utf8');

/** The published package carries the libraries in `vendor/`; a source checkout reads node_modules. */
function vendor(file: string, from: string): string {
  const bundled = path.join(here, 'vendor', file);
  return readFileSync(existsSync(bundled) ? bundled : path.join(here, '..', '..', 'node_modules', from), 'utf8');
}

const inlineScript = (code: string) => `<script>\n${code.replace(/<\/script/gi, '<\\/script')}\n</script>`;
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export interface ViewOptions {
  /** Project name shown in the page header. */
  title: string;
  /** Map folder relative to the project root, used to build editor links. */
  mapDir: string;
}

/**
 * One self-contained HTML file: no server, CDN or network (the content security policy forbids it).
 * It holds the graph, not source code.
 */
export function renderArchitectureHtml(graph: Graph, opts: ViewOptions): string {
  const data = JSON.stringify({ ...graph, mapDir: opts.mapDir.split(path.sep).join('/') }).replace(/</g, '\\u003c');
  const title = escapeHtml(`${opts.title} architecture`);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:">
<title>${title}</title>
<!-- Bundles ${VENDOR.map((v) => v.name).join(' and ')}, MIT licensed. -->
<style>
${asset('app.css')}
</style>
</head>
<body>
<header>
  <h1>${title}</h1>
  <span id="view-title"></span>
  <span id="directions" role="group" aria-label="Trace direction">
    <button type="button" data-direction="up">What leads here</button>
    <button type="button" data-direction="both">Both</button>
    <button type="button" data-direction="down">What it does</button>
  </span>
  <button type="button" id="show-routes">Route map</button>
  <button type="button" id="fit">Fit</button>
</header>
<aside id="side">
  <input id="search" type="search" placeholder="Search ( / )" aria-label="Search">
  <div class="tabs" id="tabs"></div>
  <ul class="list" id="list"></ul>
</aside>
<main id="graph">
  <div id="cy"></div>
  <div id="empty">No routes or links to show. Search for a component or method on the left.</div>
  <div id="legend"></div>
</main>
<aside id="info">
  <div id="details"></div>
  <p id="copied" role="status"></p>
  <textarea id="copy-box" hidden readonly aria-label="Context to copy"></textarea>
</aside>
<script type="application/json" id="graph-data">${data}</script>
${VENDOR.map((v) => inlineScript(vendor(v.file, v.from))).join('\n')}
${inlineScript(asset('app.js'))}
</body>
</html>
`;
}
