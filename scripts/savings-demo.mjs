// Simulates the token cost of four realistic tasks: reading whole files vs. reading the map + mapped line ranges.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2]);
const entries = JSON.parse(readFileSync(path.join(root, '.codemap/graph.json'), 'utf8'));
const tok = (t) => Math.ceil(t.length / 4);
const read = (f) => readFileSync(path.join(root, f), 'utf8');
const A = 'src/app/';

const whole = (...files) => files.reduce((n, f) => n + tok(read(A + f)), 0);
const index = tok(readFileSync(path.join(root, '.codemap/INDEX.md'), 'utf8'));
const entry = (f, ...parts) => {
  let t = tok(readFileSync(path.join(root, '.codemap/files', A + f + '.md'), 'utf8'));
  for (const p of parts) t += tok(readFileSync(path.join(root, '.codemap/files', A + f + `.${p}.md`), 'utf8'));
  return t;
};
const sym = (f, name) => {
  const e = entries.find((x) => x.file === A + f);
  const s = e.symbols.find((x) => x.name === name);
  if (!s) throw new Error(`no symbol ${name} in ${f}`);
  return s;
};
const slice = (f, name) => {
  const s = sym(f, name);
  return tok(read(A + f).split(/\r?\n/).slice(s.start - 1, s.end).join('\n'));
};
const lines = (f, a, b) => tok(read(A + f).split(/\r?\n/).slice(a - 1, b).join('\n'));

const tasks = [
  {
    name: 'Where is task deletion handled, and what does it trigger?',
    naive: whole(
      'features/tasks/task-board.component.ts', 'features/tasks/task-board.component.html',
      'features/tasks/task-card.component.ts', 'features/tasks/task-card.component.html',
      'features/tasks/tasks.actions.ts', 'features/tasks/tasks.reducer.ts',
      'features/tasks/tasks.effects.ts', 'features/tasks/tasks.api.ts'),
    map: index + entry('features/tasks/task-card.component.ts') + entry('features/tasks/task-board.component.ts') + entry('features/tasks/tasks.effects.ts') +
      slice('features/tasks/task-card.component.ts', 'remove') + slice('features/tasks/task-board.component.ts', 'remove') +
      slice('features/tasks/tasks.effects.ts', 'persistRemove$') + slice('features/tasks/tasks.api.ts', 'remove') + slice('features/tasks/tasks.reducer.ts', 'tasksReducer'),
  },
  {
    name: 'Add a "page jump" input to the reports table pager',
    naive: whole('features/reports/reports.component.ts', 'features/reports/reports.component.html', 'core/models.ts', 'core/tokens.ts', 'features/tasks/tasks.selectors.ts'),
    map: index + entry('features/reports/reports.component.ts', 'r4') + slice('features/reports/reports.component.ts', 'goTo') + slice('features/reports/reports.component.ts', 'pageCount') +
      lines('features/reports/reports.component.html', 59, 71),
  },
  {
    name: 'Add response caching to the projects API',
    naive: whole('features/projects/projects.service.ts', 'core/base-api.service.ts', 'core/tokens.ts', 'features/projects/project-list.component.ts', 'features/projects/project-list.component.html',
      'features/projects/project-detail.component.ts', 'features/projects/project.resolver.ts', 'core/auth.interceptor.ts', 'core/error.interceptor.ts'),
    map: index + entry('features/projects/projects.service.ts') + entry('core/base-api.service.ts') + entry('features/projects/project.resolver.ts') +
      slice('features/projects/projects.service.ts', 'ProjectsService') + slice('core/base-api.service.ts', 'BaseApi'),
  },
  {
    name: 'Restrict the reports page to admins (check the current guard chain)',
    naive: whole('app.routes.ts', 'core/role.guard.ts', 'core/auth.guard.ts', 'core/auth.service.ts', 'app.component.ts', 'app.component.html', 'app.config.ts', 'core/models.ts'),
    map: index + entry('app.routes.ts') + entry('core/role.guard.ts') + entry('core/auth.service.ts') +
      slice('core/role.guard.ts', 'canActivate') + lines('app.routes.ts', 19, 24) + lines('app.component.html', 3, 7),
  },
];

let n0 = 0;
let n1 = 0;
console.log('task'.padEnd(72), 'whole files'.padStart(12), 'map + slices'.padStart(13), 'saved'.padStart(7));
for (const t of tasks) {
  n0 += t.naive;
  n1 += t.map;
  console.log(t.name.padEnd(72), String(t.naive).padStart(12), String(t.map).padStart(13), `${Math.round((1 - t.map / t.naive) * 100)}%`.padStart(7));
}
console.log('total'.padEnd(72), String(n0).padStart(12), String(n1).padStart(13), `${Math.round((1 - n1 / n0) * 100)}%`.padStart(7));
console.log(`(INDEX.md alone is ${index} tokens; whole app source is ${entries.reduce((n, e) => n + tok(read(e.file)), 0)} tokens)`);
