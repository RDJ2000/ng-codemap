import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { defaultDetectors } from './angular/detectors/index.js';
import { scanInjects } from './angular/detectors/di.js';
import { stateKindOf } from './angular/detectors/state.js';
import type { AngularEnv, Detector, FileEntry, SharedState } from './core/types.js';
import { importHints, pickFile, type ImportHints } from './core/imports.js';
import { hashText, rel } from './core/util.js';
import { detectAngularEnv } from './loader/angular-env.js';
import { linkEntries } from './link.js';
import { loadProject, syncProject } from './loader/project.js';

export interface BuildOptions {
  root: string;
  include?: string[];
  detectors?: Detector[];
}

export interface BuildStats {
  /** Files whose cached analysis was reused. */
  reused: number;
  /** Files analysed from scratch. */
  reparsed: number;
}

export interface BuildResult {
  root: string;
  env: AngularEnv;
  entries: FileEntry[];
  stats?: BuildStats;
}

/**
 * A reusable, incremental builder. It keeps the parsed project in memory and caches each file's
 * analysis; `update()` refreshes only the files that changed on disk and `build()` re-analyses only
 * files whose own content, templates or project-wide facts (model fields, enums, inherited injections)
 * changed. Linking across files always runs, because it is cheap.
 */
export interface Builder {
  readonly root: string;
  update(changed: string[]): Promise<void>;
  build(): Promise<BuildResult>;
}

interface Cached {
  key: string;
  entry: FileEntry;
}

export function createBuilder(opts: BuildOptions): Builder {
  const root = path.resolve(opts.root);
  const detectors = opts.detectors ?? defaultDetectors;
  const project = loadProject({ root, include: opts.include });
  const cache = new Map<string, Cached>();
  let env: AngularEnv | undefined;

  const inputsUnchanged = (entry: FileEntry): boolean =>
    Object.entries(entry.inputs).every(([file, hash]) => {
      if (file === entry.file) return true; // the ts file itself is covered by its own hash
      try {
        return hashText(readFileSync(path.join(root, file), 'utf8')) === hash;
      } catch {
        return false;
      }
    });

  return {
    root,

    async update(changed) {
      // A new install can change the Angular version or compiler: detect them again.
      if (changed.some((p) => path.basename(p) === 'package.json')) env = undefined;
      for (const p of changed) {
        if (!p.endsWith('.ts')) continue;
        const sf = project.getSourceFile(p.split(path.sep).join('/'));
        if (sf && existsSync(p)) sf.refreshFromFileSystemSync();
      }
      syncProject(project, { root, include: opts.include });
    },

    async build() {
      env ??= await detectAngularEnv(root);
      const files = project.getSourceFiles();

      // Prepass: project-wide facts a file's analysis depends on.
      // Classes are identified by `file#Name`: names repeat across a project.
      const ownFields = new Map<string, Map<string, string>>();
      const ownState = new Map<string, Map<string, string>>();
      const baseNames = new Map<string, { base: string; file: string }>();
      const classFiles = new Map<string, string[]>();
      const imports = new Map<string, ImportHints>();
      const fieldNames = new Set<string>();
      const enumMembers = new Map<string, Set<string>>();
      for (const sf of files) {
        const file = rel(root, sf.getFilePath());
        imports.set(file, importHints(sf, root));
        for (const i of sf.getInterfaces()) for (const p of i.getProperties()) fieldNames.add(p.getName());
        for (const en of sf.getEnums()) enumMembers.set(en.getName(), new Set(en.getMembers().map((m) => m.getName())));
        for (const cls of sf.getClasses()) {
          const name = cls.getName();
          if (!name) continue;
          const id = `${file}#${name}`;
          classFiles.set(name, [...(classFiles.get(name) ?? []), file]);
          const injected = scanInjects(cls).fields;
          ownFields.set(id, injected);
          const state = new Map<string, string>();
          for (const p of cls.getProperties()) {
            const kind = stateKindOf(p, injected);
            if (kind) state.set(p.getName(), kind);
          }
          ownState.set(id, state);
          const base = cls.getExtends()?.getExpression().getText();
          if (base) baseNames.set(id, { base, file });
        }
      }
      const bases = new Map<string, string>();
      for (const [id, { base, file }] of baseNames) {
        const found = pickFile(classFiles.get(base), base, { file, imports: imports.get(file)! });
        if (found) bases.set(id, `${found}#${base}`);
      }
      /** For every class, what its ancestors declare (nearest ancestor wins). */
      const inherit = (own: Map<string, Map<string, string>>) => {
        const out = new Map<string, Map<string, string>>();
        for (const name of own.keys()) {
          const chain: string[] = [];
          for (let c = bases.get(name); c && !chain.includes(c) && c !== name; c = bases.get(c)) chain.unshift(c);
          const merged = new Map<string, string>();
          for (const ancestor of chain) for (const [k, v] of own.get(ancestor) ?? []) merged.set(k, v);
          if (merged.size) out.set(name, merged);
        }
        return out;
      };
      const baseFields = inherit(ownFields);
      const baseState = inherit(ownState);
      /** The part of such a map that concerns one file, by class name. */
      const inFile = (all: Map<string, Map<string, string>>, file: string) =>
        new Map([...all].filter(([id]) => id.startsWith(`${file}#`)).map(([id, v]) => [id.slice(file.length + 1), v]));

      // Anything that makes a cached analysis invalid for every file at once.
      const signature = hashText(
        JSON.stringify([
          env.version,
          Boolean(env.compiler),
          [...fieldNames].sort(),
          [...enumMembers].map(([k, v]) => [k, [...v].sort()]).sort(),
          [...baseFields].map(([k, v]) => [k, [...v]]).sort(),
          [...baseState].map(([k, v]) => [k, [...v]]).sort(),
        ]),
      );

      const entries: FileEntry[] = [];
      const seen = new Set<string>();
      const stats: BuildStats = { reused: 0, reparsed: 0 };

      for (const sourceFile of files) {
        const relPath = rel(root, sourceFile.getFilePath());
        seen.add(relPath);
        const hash = hashText(sourceFile.getFullText());
        const key = `${hash}|${signature}`;
        let entry: FileEntry;
        const cached = cache.get(relPath);
        if (cached && cached.key === key && inputsUnchanged(cached.entry)) {
          entry = cached.entry;
          stats.reused++;
        } else {
          entry = {
            file: relPath,
            hash,
            lineCount: sourceFile.getEndLineNumber(),
            inputs: { [relPath]: hash },
            imports: imports.get(relPath)!,
            meta: [],
            symbols: [],
            edges: [],
            templates: [],
            routes: [],
            regions: [],
            fieldDecls: [],
            fieldRefs: [],
            warnings: [],
          };
          const shared: SharedState = { components: [], fields: new Map(), baseFields: inFile(baseFields, relPath), baseState: inFile(baseState, relPath), fieldNames, enumMembers };
          for (const d of detectors) {
            try {
              d.run({ root, relPath, sourceFile, env, entry, shared });
            } catch (err) {
              entry.warnings.push(`${d.name}: ${err instanceof Error ? err.message : String(err)}`);
            }
          }
          cache.set(relPath, { key, entry });
          stats.reparsed++;
        }
        // Linking mutates edges, so it works on a copy and the cached analysis stays pristine.
        if (entry.symbols.length || entry.edges.length || entry.routes.length) entries.push(structuredClone(entry));
      }
      for (const key of [...cache.keys()]) if (!seen.has(key)) cache.delete(key);

      entries.sort((a, b) => a.file.localeCompare(b.file));
      linkEntries(entries);
      return { root, env, entries, stats };
    },
  };
}

export async function buildMap(opts: BuildOptions): Promise<BuildResult> {
  return createBuilder(opts).build();
}
