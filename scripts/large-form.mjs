// Generates a very large reactive-form component and times the build with and without form tracing.
//   npm run build && node scripts/large-form.mjs [sections] [architecture-page.html]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultDetectors } from '../dist/angular/detectors/index.js';
import { buildMap } from '../dist/build.js';
import { buildGraph } from '../dist/graph/build-graph.js';
import { renderOutputs } from '../dist/output/write.js';
import { renderArchitectureHtml } from '../dist/view/render.js';

const sections = Number(process.argv[2]) || 500;
const root = mkdtempSync(path.join(os.tmpdir(), 'ngcm-large-'));
mkdirSync(path.join(root, 'src'), { recursive: true });
writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"@angular/core":"^20.0.0"}}');

const each = (f) => Array.from({ length: sections }, (_, i) => f(i)).join('');
const source = `import { Component, OnInit, inject, signal } from '@angular/core';
import { FormBuilder, Validators } from '@angular/forms';

@Component({ selector: 'app-huge', templateUrl: './huge.component.html' })
export class HugeComponent implements OnInit {
  private fb = inject(FormBuilder);
${each((i) => `  count${i} = signal(0);
  status${i} = 'idle';
`)}  form = this.fb.group({
${each((i) => `    field${i}: [''],\n    total${i}: [0],\n`)}  });

  ngOnInit() {
${each((i) => `    this.watch${i}();\n`)}  }
${each((i) => `
  private watch${i}() {
    this.form.get('field${i}')!.valueChanges.subscribe((value) => {
      if (value) {
        this.recalc${i}(value);
      } else {
        this.form.get('total${i}')!.reset();
      }
    });
  }

  recalc${i}(value: string) {
    const total = this.form.controls['total${i}'];
    total.setValue(value.length, { emitEvent: false });
    total.updateValueAndValidity();
    this.status${i} = 'busy';
    this.count${i}.update((n) => n + 1);
    this.form.get('field${(i + 1) % sections}')!.setValidators(Validators.required);
  }

  clear${i}() {
    this.form.patchValue({ field${i}: '' });
    this.form.get('total${i}')?.disable();
  }
`)}}
`;
writeFileSync(path.join(root, 'src/huge.component.ts'), source);
writeFileSync(path.join(root, 'src/huge.component.html'), `<form [formGroup]="form">\n${each((i) => `  <input formControlName="field${i}" (blur)="clear${i}()" /> {{ status${i} }}\n`)}</form>\n`);

const time = async (label, fn) => {
  const start = performance.now();
  const value = await fn();
  console.log(`${label}: ${Math.round(performance.now() - start)} ms`);
  return value;
};
console.log(`component: ${source.split('\n').length} lines`);
await time('analysis without form and state tracing', () => buildMap({ root, detectors: defaultDetectors.filter((d) => d.name !== 'form-trace' && d.name !== 'state-trace') }));
const result = await time('analysis with both', () => buildMap({ root }));
await time('render outputs without forms and state', () => renderOutputs({ ...result, entries: result.entries.map((e) => ({ ...e, forms: undefined, state: undefined })) }));
const { files } = await time('render all outputs', () => renderOutputs(result));
const graph = await time('architecture graph', () => buildGraph(result.entries));
const kb = (text) => Math.round(text.length / 1024);
const index = files.get('files/src/huge.component.ts.forms.md');
const parts = [...files].filter(([name]) => /\.forms\.p\d+\.md$/.test(name)).map(([, text]) => text);
const stateParts = [...files].filter(([name]) => /\.state\.p\d+\.md$/.test(name)).map(([, text]) => text);
console.log(`state: ${stateParts.length} parts, largest ${Math.max(0, ...stateParts.map((t) => Math.round(t.length / 1024)))} kB`);
const triggerDoc = files.get('files/src/huge.component.ts.triggers.md');
const triggerParts = [...files].filter(([name]) => name.includes('.triggers.p')).length;
console.log(`triggers index: ${kb(triggerDoc)} kB, ${triggerParts} parts`);
console.log(`forms index: ${kb(index)} kB, ${parts.length} parts, largest ${Math.max(0, ...parts.map(kb))} kB; graph: ${graph.nodes.length} nodes, ${graph.links.length} links`);
if (result.entries.some((e) => e.warnings.length)) console.log(result.entries.flatMap((e) => e.warnings));
if (process.argv[3]) writeFileSync(process.argv[3], renderArchitectureHtml(graph, { title: 'large form', mapDir: '.codemap' }));
rmSync(root, { recursive: true, force: true });
