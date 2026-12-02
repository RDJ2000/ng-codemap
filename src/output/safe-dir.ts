import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';

/** Files the tool always writes under these names, directly in the output folder. */
const FIXED = ['INDEX.md', 'FIELDS.md', 'graph.json', 'architecture.html'];

interface OwnedManifest {
  schemaVersion: number;
  inputs: Record<string, string>;
  /** Missing in maps written by 0.1.0. */
  outputs?: string[];
}

/** The real location of a path, also when its last parts do not exist yet. */
function real(p: string): string {
  const abs = path.resolve(p);
  if (existsSync(abs)) return realpathSync.native(abs);
  const parent = path.dirname(abs);
  return parent === abs ? abs : path.join(real(parent), path.basename(abs));
}

const isInside = (parent: string, child: string) => {
  const rel = path.relative(parent, child);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

function readManifest(outDir: string): OwnedManifest | undefined {
  try {
    const m = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8')) as Partial<OwnedManifest> | null;
    const ours = typeof m?.schemaVersion === 'number' && !!m.inputs && typeof m.inputs === 'object' && !Array.isArray(m.inputs);
    return ours ? (m as OwnedManifest) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Refuses output folders the tool must not write to: the project itself, a folder containing it, or
 * a non-empty folder that does not hold a code map.
 */
export function assertSafeOutDir(root: string, outDir: string): void {
  const r = real(root);
  const o = real(outDir);
  if (path.relative(r, o) === '' || isInside(o, r)) {
    throw new Error(`Refusing to write to ${outDir}: it is, or contains, the project folder. Use a folder of its own, such as .codemap.`);
  }
  if (!existsSync(outDir)) return;
  if (!lstatSync(o).isDirectory()) throw new Error(`Refusing to write to ${outDir}: it is a file.`);
  if (readdirSync(outDir).length && !readManifest(outDir)) {
    throw new Error(
      `Refusing to write to ${outDir}: it is not empty and does not contain a code map. Choose a new or empty folder, ` +
        'or delete it yourself if it is a leftover map.',
    );
  }
}

/** Names 0.1.0 wrote, worked out from its manifest, which did not list them. */
function legacyOutputs(outDir: string, manifest: OwnedManifest): string[] {
  const names: string[] = [];
  for (const input of Object.keys(manifest.inputs)) {
    const entry = `files/${input}.md`;
    names.push(entry, `index/${path.posix.dirname(input)}.md`);
    const dir = path.join(outDir, path.dirname(entry));
    const prefix = `${path.basename(input)}.r`;
    if (!isInside(outDir, dir) || !existsSync(dir)) continue;
    for (const f of readdirSync(dir)) {
      if (f.startsWith(prefix) && /^\d+\.md$/.test(f.slice(prefix.length))) names.push(path.posix.join(path.posix.dirname(entry), f));
    }
  }
  return names;
}

/** Deletes one output file and the folders it leaves empty; never anything outside `outDir`. */
export function removeOutput(outDir: string, name: string): void {
  const base = real(outDir);
  const target = path.resolve(base, name);
  // A folder inside the map could be a link to somewhere else: compare real locations.
  if (!isInside(base, target) || !isInside(base, path.join(real(path.dirname(target)), path.basename(target)))) return;
  try {
    unlinkSync(target);
  } catch {
    return; // already gone
  }
  for (let dir = path.dirname(target); isInside(base, dir); dir = path.dirname(dir)) {
    try {
      rmdirSync(dir); // only succeeds when empty
    } catch {
      break;
    }
  }
}

/** Removes the previous map, and only that: files the tool did not write stay. */
export function clearPreviousMap(outDir: string): void {
  const manifest = existsSync(outDir) ? readManifest(outDir) : undefined;
  if (!manifest) return;
  const listed = Array.isArray(manifest.outputs) ? manifest.outputs.filter((x) => typeof x === 'string') : legacyOutputs(outDir, manifest);
  for (const name of new Set([...listed, ...FIXED])) {
    // The manifest marks the folder as ours, so it is replaced last, not deleted.
    if (name !== 'manifest.json') removeOutput(outDir, name);
  }
}
