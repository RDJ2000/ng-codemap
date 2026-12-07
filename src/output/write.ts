import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { BuildResult } from '../build.js';
import { estimateTokens, hashText } from '../core/util.js';
import { formsByFile, renderFormsDoc } from '../trace.js';
import { renderStateDoc, stateByFile } from '../state-trace.js';
import { renderTriggersDoc, triggersByFile } from '../triggers.js';
import { renderFields, renderFileParts, renderIndexParts } from './markdown.js';
import { assertSafeOutDir, clearPreviousMap, removeOutput } from './safe-dir.js';

export const SCHEMA_VERSION = 1;

export interface Manifest {
  schemaVersion: number;
  angular?: string;
  /** relative path -> hash, for every input (ts and templates). */
  inputs: Record<string, string>;
  /** Every file written, so the next build deletes exactly those. */
  outputs: string[];
}

export interface WriteStats {
  files: number;
  sourceTokens: number;
  mapTokens: number;
  reductionPct: number;
}

/** Output path (relative to the output folder, forward slashes) -> file content. */
export type OutputFiles = Map<string, string>;

export interface RenderedOutputs {
  files: OutputFiles;
  stats: WriteStats;
}

/** Renders every output file in memory, without touching the disk. */
export function renderOutputs(result: BuildResult): RenderedOutputs {
  const files: OutputFiles = new Map();
  let sourceTokens = 0;
  let mapTokens = 0;
  const inputs: Record<string, string> = {};

  const forms = formsByFile(result.entries);
  const state = stateByFile(result.entries);
  const triggers = triggersByFile(result.entries);
  for (const e of result.entries) {
    const rendered = renderFileParts(e);
    const { parts } = rendered;
    let { main } = rendered;
    const models = forms.get(e.file);
    if (models) {
      const doc = renderFormsDoc(models);
      files.set(`files/${e.file}.forms.md`, doc.main);
      for (const p of doc.parts) files.set(`files/${e.file}.forms.${p.name}.md`, p.text);
      main += `forms: what changes each control and why -> files/${e.file}.forms.md\n`;
    }
    const stateModels = state.get(e.file);
    if (stateModels) {
      const doc = renderStateDoc(stateModels);
      // Only worth a file when some field is changed, listened to or sets something off.
      if (doc.main.includes('\n### ') || doc.parts.length) {
        files.set(`files/${e.file}.state.md`, doc.main);
        for (const p of doc.parts) files.set(`files/${e.file}.state.${p.name}.md`, p.text);
        main += `state: what changes each signal or field and why -> files/${e.file}.state.md\n`;
      }
    }
    const classes = triggers.get(e.file);
    if (classes?.some((c) => c.triggers.length)) {
      const doc = renderTriggersDoc(classes);
      files.set(`files/${e.file}.triggers.md`, doc.main);
      for (const p of doc.parts) files.set(`files/${e.file}.triggers.${p.name}.md`, p.text);
      main += `triggers: what each event or hook changes, and hotspots -> files/${e.file}.triggers.md\n`;
    }
    files.set(`files/${e.file}.md`, main);
    // Only the main entry is read by default; region files are read on demand.
    mapTokens += estimateTokens(main);
    for (const p of parts) files.set(`files/${e.file}.${p.name}.md`, p.text);
    Object.assign(inputs, e.inputs);
    for (const f of Object.keys(e.inputs)) {
      try {
        sourceTokens += estimateTokens(readFileSync(path.join(result.root, f), 'utf8'));
      } catch {
        // a file deleted while we were rendering: the next update will drop it
      }
    }
  }

  const notes = [...new Set([...result.env.warnings, ...result.entries.flatMap((e) => e.warnings)])];
  const index = renderIndexParts(result.entries, notes);
  files.set('INDEX.md', index.main);
  for (const [dir, text] of index.folders) files.set(`index/${dir}.md`, text);
  const fields = renderFields(result.entries);
  if (fields) files.set('FIELDS.md', fields);
  files.set('graph.json', JSON.stringify(result.entries, null, 1));
  const manifest: Manifest = { schemaVersion: SCHEMA_VERSION, angular: result.env.version, inputs, outputs: [...files.keys()] };
  files.set('manifest.json', JSON.stringify(manifest, null, 1));

  return {
    files,
    stats: {
      files: result.entries.length,
      sourceTokens,
      mapTokens,
      reductionPct: sourceTokens ? Math.round((1 - mapTokens / sourceTokens) * 100) : 0,
    },
  };
}

const writeOne = (outDir: string, name: string, content: string) => {
  const target = path.join(outDir, name);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
};

export interface SyncResult {
  written: string[];
  removed: string[];
  unchanged: number;
}

/**
 * Brings the output folder in line with `next`, touching only what changed compared to `previous`
 * (the last set written by this process). Unchanged files are not rewritten, so editors and
 * tools watching the folder are not disturbed.
 */
export function syncOutputs(outDir: string, next: OutputFiles, previous: OutputFiles): SyncResult {
  const written: string[] = [];
  const removed: string[] = [];
  let unchanged = 0;
  for (const [name, content] of next) {
    if (previous.get(name) === content) {
      unchanged++;
      continue;
    }
    writeOne(outDir, name, content);
    written.push(name);
  }
  for (const name of previous.keys()) {
    if (next.has(name)) continue;
    removeOutput(outDir, name);
    removed.push(name);
  }
  return { written, removed, unchanged };
}

/** Full write: replaces the previous map in the folder, leaving any other file there alone. */
export function writeOutput(result: BuildResult, outDir: string): WriteStats {
  assertSafeOutDir(result.root, outDir);
  const { files, stats } = renderOutputs(result);
  clearPreviousMap(outDir);
  mkdirSync(outDir, { recursive: true });
  // The manifest goes first: it marks the folder as ours even if writing is interrupted.
  writeOne(outDir, 'manifest.json', files.get('manifest.json')!);
  for (const [name, content] of files) writeOne(outDir, name, content);
  return stats;
}

/** Returns the inputs whose content changed or disappeared since the map was built. */
export function findStale(root: string, outDir: string): string[] {
  const manifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8')) as Manifest;
  const stale: string[] = [];
  for (const [file, hash] of Object.entries(manifest.inputs)) {
    try {
      if (hashText(readFileSync(path.join(root, file), 'utf8')) !== hash) stale.push(file);
    } catch {
      stale.push(file);
    }
  }
  return stale;
}
