import type { FileEntry, RouteEntry } from './core/types.js';

const join = (prefix: string, path: string) =>
  '/' + [prefix, path].map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

interface Mount {
  entry: FileEntry;
  line: number;
}

/**
 * Lazy route tables are declared as if they were at the root. This gives each one the path, guards
 * and data of the `loadChildren` route(s) that mount it, through any number of levels. A table is
 * only moved when the lazy import names it; `forChild` tables nobody can be shown to mount keep
 * their own path, prefixed with "?".
 */
export function composeRoutes(entries: FileEntry[]): void {
  const key = (file: string, table: string) => `${file}|${table}`;
  const tables = new Map<string, { entry: FileEntry; routes: RouteEntry[] }>();
  for (const entry of entries) {
    for (const route of entry.routes) {
      const k = key(entry.file, route.table);
      const table = tables.get(k) ?? { entry, routes: [] };
      table.routes.push(route);
      tables.set(k, table);
    }
  }

  // Which loadChildren routes point at which table?
  const mounts = new Map<string, Mount[]>();
  for (const entry of entries) {
    for (const route of entry.routes) {
      if (route.kind !== 'lazy-routes' || !route.targetFile) continue;
      const target = route.targetFile;
      const child = entries.find((e) => e.file === `${target}.ts` || e.file === `${target}/index.ts` || e.file === target);
      if (!child || !route.target) continue;
      const names = [...new Set(child.routes.map((r) => r.table))];
      // `.then(m => m.NAME)` names the table; a default import is only unambiguous with one table.
      const table = names.includes(route.target) ? route.target : route.target.startsWith('(') && names.length === 1 ? names[0] : undefined;
      if (!table) continue;
      const k = key(child.file, table);
      mounts.set(k, [...(mounts.get(k) ?? []), { entry, line: route.line }]);
    }
  }

  const done = new Map<string, RouteEntry[]>();
  const compose = (k: string, active: Set<string>): RouteEntry[] => {
    const ready = done.get(k);
    if (ready) return ready;
    const { routes } = tables.get(k)!;
    const from = mounts.get(k);
    if (!from || active.has(k)) return routes;
    active.add(k);
    const out: RouteEntry[] = [];
    for (const mount of from) {
      const declared = mount.entry.routes.find((r) => r.line === mount.line)!;
      // The mounting route may itself live in a lazy table: use its composed form(s).
      const parents = compose(key(mount.entry.file, declared.table), active).filter((r) => r.line === mount.line);
      for (const p of parents) {
        for (const r of routes) {
          const data = r.data ? undefined : (r.parentData ?? p.data ?? p.parentData);
          out.push({
            ...r,
            path: join(p.path, r.path),
            inherited: [...p.inherited, ...p.inheritable, ...r.inherited],
            parent: r.parent ?? { file: mount.entry.file, line: p.line },
            ...(data ? { parentData: data } : {}),
            forChild: false,
          });
        }
      }
    }
    active.delete(k);
    done.set(k, out);
    return out;
  };

  const composed = new Map<string, RouteEntry[]>();
  for (const k of tables.keys()) {
    const routes = compose(k, new Set());
    composed.set(
      k,
      !mounts.has(k) ? routes.map((r) => (r.forChild ? { ...r, path: `?${r.path}` } : r)) : routes,
    );
  }

  for (const entry of entries) {
    if (!entry.routes.length) continue;
    const names = [...new Set(entry.routes.map((r) => r.table))];
    entry.routes = names.flatMap((table) => composed.get(key(entry.file, table))!);
    for (const edge of entry.edges) {
      if (edge.kind !== 'route') continue;
      const route = entry.routes.find((r) => r.line === edge.line);
      if (route) edge.from = route.path;
    }
  }
}
