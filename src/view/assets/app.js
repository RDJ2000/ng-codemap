/* ng-codemap architecture viewer. Plain browser JavaScript; data is inlined by `ng-codemap view`. */
(() => {
  const data = JSON.parse(document.getElementById('graph-data').textContent);
  cytoscape.use(window.cytoscapeDagre);

  const FLOW = new Set(['handles', 'emits', 'calls', 'writes', 'feeds', 'dispatches', 'triggers', 'reduces', 'selects', 'requests', 'changes', 'listens']);
  const GROUPS = {
    ui: { label: 'UI (route, component)', shape: 'round-rectangle' },
    event: { label: 'User event', shape: 'cut-rectangle' },
    logic: { label: 'Method / function', shape: 'rectangle' },
    state: { label: 'State / NgRx', shape: 'barrel' },
    form: { label: 'Form control / listener', shape: 'round-tag' },
    service: { label: 'Service / guard', shape: 'hexagon' },
    network: { label: 'HTTP endpoint', shape: 'tag' },
  };
  const GROUP_OF = {
    route: 'ui', component: 'ui', directive: 'ui', pipe: 'ui',
    event: 'event',
    method: 'logic', function: 'logic', class: 'logic',
    state: 'state', action: 'state', effect: 'state', reducer: 'state', selector: 'state',
    service: 'service', guard: 'service',
    endpoint: 'network',
    control: 'form', listener: 'form',
  };

  const nodes = new Map(data.nodes.map((n) => [n.id, n]));
  const out = new Map();
  const inc = new Map();
  for (const l of data.links) {
    if (!out.has(l.from)) out.set(l.from, []);
    if (!inc.has(l.to)) inc.set(l.to, []);
    out.get(l.from).push(l);
    inc.get(l.to).push(l);
  }

  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...children) => {
    const e = document.createElement(tag);
    Object.assign(e, props);
    e.append(...children.filter(Boolean));
    return e;
  };
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const base = (file) => file.split('/').pop();
  const where = (n) => (n.file ? `${base(n.file)}:${n.line}` : n.sub || '');
  const range = (n) => (n.file ? `${n.file}:L${n.line}${n.end && n.end !== n.line ? `-${n.end}` : ''}` : '');

  /**
   * Breadth-first closure over links accepted by `accept`; returns id -> depth.
   * A `stop` link (a change that fires no listener) reaches its target without continuing beyond it.
   */
  function reach(starts, direction, accept) {
    const depth = new Map(starts.map((s) => [s, 0]));
    const ends = new Set();
    const queue = [...starts];
    for (let i = 0; i < queue.length; i++) {
      const id = queue[i];
      for (const l of (direction === 'down' ? out : inc).get(id) || []) {
        if (!accept(l)) continue;
        const next = direction === 'down' ? l.to : l.from;
        if (l.stop && direction === 'up' && depth.get(id) !== 0) continue;
        if (l.stop && direction === 'down') {
          if (!depth.has(next)) {
            ends.add(next);
            depth.set(next, depth.get(id) + 1);
          }
        } else if (!depth.has(next) || ends.delete(next)) {
          depth.set(next, depth.get(id) + 1);
          queue.push(next);
        }
      }
    }
    return depth;
  }
  const isFlow = (l) => FLOW.has(l.kind);

  // ---------- views ----------
  let view = { mode: 'routes', focus: null, direction: 'both' };
  let current = { ids: new Set(), links: [], starts: [] };

  function routesView() {
    const routes = data.nodes.filter((n) => n.kind === 'route').map((n) => n.id);
    const accept = (l) => l.kind === 'renders' || l.kind === 'nests' || l.kind === 'guards';
    const ids = new Set(reach(routes, 'down', accept).keys());
    return { ids, links: data.links.filter((l) => accept(l) && ids.has(l.from) && ids.has(l.to)), starts: routes };
  }

  function traceView(focus, direction) {
    const down = direction !== 'up' ? reach([focus], 'down', isFlow) : new Map([[focus, 0]]);
    const up = direction !== 'down' ? reach([focus], 'up', isFlow) : new Map([[focus, 0]]);
    const ids = new Set([...down.keys(), ...up.keys()]);
    const links = data.links.filter((l) => isFlow(l) && ((down.has(l.from) && down.has(l.to)) || (up.has(l.from) && up.has(l.to))));
    return { ids, links, starts: [focus] };
  }

  /** A component: where it is routed, who renders it, what it renders, what it injects, its user events. */
  function componentView(focus) {
    const ids = new Set([focus]);
    for (const l of inc.get(focus) || []) if (l.kind === 'renders') ids.add(l.from);
    for (const id of reach([focus], 'down', (l) => l.kind === 'renders').keys()) ids.add(id);
    for (const id of reach([focus], 'down', (l) => l.kind === 'injects').keys()) ids.add(id);
    return { ids, links: data.links.filter((l) => ['renders', 'injects'].includes(l.kind) && ids.has(l.from) && ids.has(l.to)), starts: [focus] };
  }

  /** User events written in a component's own template. */
  const eventsOf = (component) => data.nodes.filter((n) => n.kind === 'event' && n.sub === component.label);

  const controlsOf = (component) => data.nodes.filter((n) => n.kind === 'control' && n.sub === component.label && n.file === component.file);

  // ---------- drawing ----------
  const cy = cytoscape({ container: $('cy'), minZoom: 0.1, maxZoom: 2.5 });

  function style() {
    const rules = [
      { selector: 'node', style: {
        label: 'data(text)', 'text-wrap': 'wrap', 'text-valign': 'center', 'text-halign': 'center',
        'font-size': 11, 'font-family': 'system-ui, Segoe UI, sans-serif', color: css('--ink'),
        'background-color': css('--surface'), 'border-width': 2.5, width: 'data(width)', height: 42 } },
      { selector: 'edge', style: {
        width: 1.5, 'line-color': css('--muted'), 'target-arrow-color': css('--muted'), 'target-arrow-shape': 'triangle',
        'curve-style': 'bezier', label: 'data(text)', 'font-size': 9, color: css('--muted'),
        'text-background-color': css('--surface'), 'text-background-opacity': 1, 'text-background-padding': 2, opacity: 0.85 } },
      { selector: 'edge[?uncertain]', style: { 'line-style': 'dashed' } },
      { selector: '.focus', style: { 'border-width': 5 } },
      { selector: 'node:selected', style: { 'border-width': 5, 'background-color': css('--panel') } },
      { selector: '.faded', style: { opacity: 0.15 } },
    ];
    for (const key of Object.keys(GROUPS)) {
      rules.push({ selector: `node[group = "${key}"]`, style: { shape: GROUPS[key].shape, 'border-color': css(`--g-${key}`) } });
    }
    cy.style(rules);
  }

  function draw() {
    current = view.mode === 'trace' ? traceView(view.focus, view.direction)
      : view.mode === 'component' ? componentView(view.focus)
      : routesView();

    const elements = [];
    for (const id of current.ids) {
      const n = nodes.get(id);
      const lines = [n.label, `${n.kind}${where(n) ? ` · ${where(n)}` : ''}`];
      // Pointed shapes (hexagon, tag) need extra room so the text stays inside.
      const pad = ['service', 'network', 'form'].includes(GROUP_OF[n.kind]) ? 56 : 30;
      const width = Math.min(360, Math.max(...lines.map((t) => t.length)) * 6.2 + pad);
      elements.push({ data: { id, text: lines.join('\n'), group: GROUP_OF[n.kind] || 'logic', width }, classes: id === view.focus ? 'focus' : '' });
    }
    current.links.forEach((l, i) => {
      elements.push({ data: { id: `e${i}`, source: l.from, target: l.to, text: l.label ? `${l.kind} ${l.label}` : l.kind, uncertain: !!l.uncertain } });
    });

    cy.elements().remove();
    cy.add(elements);
    style();
    if (view.mode === 'routes') treeLayout();
    else cy.layout({ name: 'dagre', rankDir: 'LR', nodeSep: 18, rankSep: 80, edgeSep: 8, fit: false }).run();
    fit();

    $('empty').style.display = current.ids.size ? 'none' : 'grid';
    const focus = view.focus && nodes.get(view.focus);
    $('view-title').textContent = view.mode === 'routes' ? `Route map · ${current.ids.size} nodes`
      : `${view.mode === 'trace' ? 'Trace' : 'Component'}: ${focus.label} · ${current.ids.size} nodes`;
    $('directions').hidden = view.mode !== 'trace';
    for (const b of document.querySelectorAll('[data-direction]')) b.setAttribute('aria-pressed', String(b.dataset.direction === view.direction));
    $('show-routes').setAttribute('aria-pressed', String(view.mode === 'routes'));
  }

  /**
   * Indented tree for the route map: top-level routes in the first column, one row per branch,
   * each step (child route, page, child component, guard) one column to the right. A node that is
   * used in several places (a shared guard or component) is placed once.
   */
  function treeLayout() {
    const order = { nests: 0, renders: 1, guards: 2 };
    const children = new Map();
    const nested = new Set();
    for (const l of current.links) {
      if (!children.has(l.from)) children.set(l.from, []);
      children.get(l.from).push(l);
      if (l.kind === 'nests') nested.add(l.to);
    }
    const placed = new Map();
    let row = 0;
    const place = (id, depth) => {
      const kids = (children.get(id) || []).slice().sort((a, b) => order[a.kind] - order[b.kind]);
      placed.set(id, { depth, row });
      let first = true;
      for (const l of kids) {
        if (placed.has(l.to)) continue;
        if (!first) row++;
        place(l.to, depth + 1);
        first = false;
      }
    };
    const roots = current.starts.filter((id) => !nested.has(id)).sort((a, b) => nodes.get(a).line - nodes.get(b).line);
    for (const id of [...roots, ...current.starts]) {
      if (placed.has(id)) continue;
      place(id, 0);
      row++;
    }

    const widths = [];
    for (const [id, p] of placed) widths[p.depth] = Math.max(widths[p.depth] || 0, cy.getElementById(id).data('width'));
    const x = [];
    widths.reduce((left, w, i) => {
      x[i] = left + w / 2;
      return left + w + 90;
    }, 0);
    cy.nodes().forEach((n) => {
      const p = placed.get(n.id()) || { depth: 0, row: row++ };
      n.position({ x: x[p.depth], y: p.row * 60 });
    });
  }

  /**
   * Fit, but never shrink text below a readable size. When the graph is bigger than the screen,
   * start at its beginning (left/top), or keep the traced node in view.
   */
  function fit() {
    const margin = 24;
    if (!cy.elements().length) return;
    const box = cy.elements().boundingBox();
    const ideal = Math.min((cy.width() - 2 * margin) / box.w, (cy.height() - 2 * margin) / box.h);
    const zoom = Math.max(0.55, Math.min(1, ideal));
    cy.zoom(zoom);
    cy.center();
    const target = view.focus ? cy.getElementById(view.focus) : null;
    if (box.w * zoom > cy.width() - 2 * margin) {
      const x = target && target.length ? cy.width() / 2 - target.position('x') * zoom : margin - box.x1 * zoom;
      // Never leave empty space before the first column or after the last one.
      cy.pan({ x: Math.min(margin - box.x1 * zoom, Math.max(x, cy.width() - margin - box.x2 * zoom)), y: cy.pan().y });
    }
    if (box.h * zoom > cy.height() - 2 * margin) {
      const y = target && target.length ? cy.height() / 2 - target.position('y') * zoom : margin - box.y1 * zoom;
      cy.pan({ x: cy.pan().x, y });
    }
  }

  // ---------- navigation ----------
  const hashFor = (v) => (v.mode === 'routes' ? '#routes' : `#${v.mode}=${encodeURIComponent(v.focus)}&dir=${v.direction}`);
  function go(next) {
    const hash = hashFor({ ...view, ...next });
    if (location.hash === hash) fromHash();
    else location.hash = hash;
  }
  function fromHash() {
    const m = /^#(trace|component)=([^&]+)(?:&dir=(both|up|down))?/.exec(location.hash);
    const focus = m && decodeURIComponent(m[2]);
    view = m && nodes.has(focus) ? { mode: m[1], focus, direction: m[3] || 'both' } : { mode: 'routes', focus: null, direction: 'both' };
    draw();
    details(view.focus);
  }
  /** What clicking an item in a list does: components get their structure, everything else its flow. */
  function open(id) {
    const n = nodes.get(id);
    if (n.kind === 'route') {
      go({ mode: 'routes' });
      setTimeout(() => select(id), 0);
    } else go({ mode: n.kind === 'component' ? 'component' : 'trace', focus: id, direction: 'both' });
  }

  function select(id) {
    const node = cy.getElementById(id);
    if (!node.length) return;
    cy.elements().unselect();
    node.select();
    const up = node.predecessors();
    const down = node.successors();
    cy.elements().addClass('faded');
    node.union(up).union(down).removeClass('faded');
    cy.center(node);
    details(id);
  }

  // ---------- details ----------
  /** Only a page opened from <project>/<mapDir>/ knows where the project is on disk. */
  function editorLink(n) {
    if (location.protocol !== 'file:' || !n.file) return null;
    const path = decodeURIComponent(location.pathname);
    const at = path.lastIndexOf(`/${data.mapDir}/`);
    if (at < 0) return null;
    return encodeURI(`vscode://file${path.slice(0, at + 1)}${n.file}:${n.line}`);
  }

  function contextText(focus) {
    const steps = [];
    if (focus) {
      // Everything on the paths through this node, in causal order.
      const up = reach([focus], 'up', isFlow);
      const down = reach([focus], 'down', isFlow);
      const order = new Map();
      for (const [id, d] of up) order.set(id, -d);
      for (const [id, d] of down) if (!order.has(id)) order.set(id, d);
      steps.push(...[...order].sort((a, b) => a[1] - b[1]).map(([id]) => nodes.get(id)));
    } else {
      steps.push(...[...current.ids].map((id) => nodes.get(id)));
    }
    const title = focus ? `Flow through ${nodes.get(focus).label}` : $('view-title').textContent;
    const lines = steps.map((n, i) => `${i + 1}. [${n.kind}] ${n.label}${range(n) ? ` — ${range(n)}` : ''}`);
    const notes = focus && nodes.get(focus).notes;
    if (notes && notes.length) lines.push(`${nodes.get(focus).label}:`, ...notes.map((x) => `- ${x.text}`));
    return `${title}\nRead only these line ranges (static analysis; dynamic behaviour may be missing):\n${lines.join('\n')}\n`;
  }

  async function copy(text) {
    $('copy-box').hidden = true;
    try {
      await navigator.clipboard.writeText(text);
      $('copied').textContent = `Copied ${text.split('\n').filter((l) => /^\d+\. /.test(l)).length} steps.`;
    } catch {
      // Clipboard can be blocked for local files: show the text to copy by hand.
      $('copy-box').hidden = false;
      $('copy-box').value = text;
      $('copy-box').select();
      $('copied').textContent = 'Clipboard unavailable: press Ctrl+C.';
    }
  }

  function row(id, note) {
    const n = nodes.get(id);
    const swatch = el('span', { className: 'swatch' });
    swatch.style.setProperty('--c', `var(--g-${GROUP_OF[n.kind] || 'logic'})`);
    const button = el('button', { type: 'button', onclick: () => (cy.getElementById(id).length ? select(id) : open(id)) },
      swatch, n.label, el('span', { className: 'sub', textContent: note || `${n.kind}${where(n) ? ` · ${where(n)}` : ''}` }));
    return el('li', {}, button);
  }

  function section(title, items) {
    if (!items.length) return null;
    return el('div', {}, el('h3', { textContent: title }), el('ul', { className: 'list' }, ...items));
  }

  function details(id) {
    const box = $('details');
    box.replaceChildren();
    $('copied').textContent = '';
    $('copy-box').hidden = true;
    if (!id) {
      box.append(
        el('h2', { textContent: 'How to use' }),
        el('p', { textContent: 'Click a node to see its details and highlight its path. Double-click to trace it. Search finds any component, method, action, endpoint, form control or state field. Dashed links were matched with incomplete information.' }),
      );
      return;
    }
    const n = nodes.get(id);
    box.append(el('h2', { textContent: n.label }), el('div', { className: 'sub', textContent: [n.kind, n.sub].filter(Boolean).join(' · ') }));
    if (n.file) box.append(el('div', { className: 'path', textContent: range(n) }));

    const actions = el('div', { className: 'actions' });
    actions.append(
      el('button', { type: 'button', textContent: 'Trace this', onclick: () => go({ mode: 'trace', focus: id, direction: 'both' }) }),
      el('button', { type: 'button', textContent: 'Copy context for AI', onclick: () => copy(contextText(id)) }),
    );
    const link = editorLink(n);
    if (link) actions.append(el('a', { href: link, textContent: 'Open in VS Code' }));
    box.append(actions);

    if (n.kind === 'component') box.append(section('User events in its template', eventsOf(n).map((e) => row(e.id))) || '');
    if (n.kind === 'component') box.append(section('Form controls', controlsOf(n).map((c) => row(c.id))) || '');
    if (n.notes) {
      const items = n.notes.map((x) => {
        const href = editorLink(x);
        return el('li', { className: 'note' }, href ? el('a', { href, textContent: x.text }) : x.text);
      });
      box.append(section(n.kind === 'control' || n.kind === 'state' ? 'Changed by' : 'Details', items) || '');
    }
    const verbs = (l, other) => `${l.kind}${l.label ? ` ${l.label}` : ''} · ${nodes.get(other).kind}`;
    box.append(
      section('Comes from', (inc.get(id) || []).map((l) => row(l.from, verbs(l, l.from)))) || '',
      section('Leads to', (out.get(id) || []).map((l) => row(l.to, verbs(l, l.to)))) || '',
    );
  }

  // ---------- sidebar ----------
  const TABS = {
    Routes: (n) => n.kind === 'route',
    Components: (n) => n.kind === 'component',
    Events: (n) => n.kind === 'event',
    Forms: (n) => n.kind === 'control' || (n.kind === 'listener' && n.id.startsWith('listener:')),
    State: (n) => n.kind === 'state' && !!n.notes,
    Endpoints: (n) => n.kind === 'endpoint',
  };
  let tab = 'Routes';

  function list() {
    const q = $('search').value.trim().toLowerCase();
    const matches = data.nodes
      .filter(q ? (n) => `${n.label} ${n.sub || ''} ${n.file || ''}`.toLowerCase().includes(q) : TABS[tab])
      .sort((a, b) => a.label.localeCompare(b.label));
    const items = matches.slice(0, 200).map((n) => {
      const item = row(n.id, n.kind === 'event' ? `${n.sub} · ${where(n)}` : undefined);
      item.firstChild.onclick = () => open(n.id);
      return item;
    });
    if (!items.length) items.push(el('li', { className: 'sub', textContent: 'Nothing matches.' }));
    if (matches.length > 200) items.push(el('li', { className: 'sub', textContent: `${matches.length - 200} more: refine the search.` }));
    $('list').replaceChildren(...items);
    for (const b of $('tabs').children) b.setAttribute('aria-pressed', String(!q && b.textContent === tab));
  }

  $('tabs').append(...Object.keys(TABS).map((name) => el('button', { type: 'button', textContent: name, onclick: () => { tab = name; $('search').value = ''; list(); } })));
  $('search').addEventListener('input', list);
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && document.activeElement !== $('search')) { e.preventDefault(); $('search').focus(); }
  });
  $('show-routes').onclick = () => go({ mode: 'routes' });
  $('fit').onclick = () => cy.fit(undefined, 30);
  for (const b of document.querySelectorAll('[data-direction]')) b.onclick = () => go({ direction: b.dataset.direction });

  cy.on('tap', 'node', (e) => select(e.target.id()));
  cy.on('dbltap', 'node', (e) => go({ mode: 'trace', focus: e.target.id(), direction: 'both' }));
  cy.on('tap', (e) => {
    if (e.target === cy) { cy.elements().unselect().removeClass('faded'); details(view.focus); }
  });

  for (const [key, g] of Object.entries(GROUPS)) {
    const swatch = el('span', { className: 'swatch' });
    swatch.style.setProperty('--c', `var(--g-${key})`);
    $('legend').append(el('span', {}, swatch, g.label));
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', style);
  addEventListener('hashchange', fromHash);
  list();
  fromHash();
  window.ngCodemap = { cy, open, contextText };
})();
