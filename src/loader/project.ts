import { existsSync } from 'node:fs';
import path from 'node:path';
import { Project } from 'ts-morph';

export interface LoadOptions {
  root: string;
  /** Glob patterns relative to root. Defaults to src/**\/*.ts (or all ts files when there is no src). */
  include?: string[];
}

function globs(opts: LoadOptions): string[] {
  const hasSrc = existsSync(path.join(opts.root, 'src'));
  const patterns = opts.include ?? [hasSrc ? 'src/**/*.ts' : '**/*.ts'];
  return [
    ...patterns.map((p) => path.join(opts.root, p).split(path.sep).join('/')),
    '!**/node_modules/**',
    '!**/dist/**',
    '!**/.codemap/**',
    '!**/*.d.ts',
    '!**/*.spec.ts',
  ];
}

/**
 * Parse-only project: no type checker is used, so it is fast and independent of the
 * project's TypeScript version. File discovery ignores tsconfig on purpose, because
 * Angular roots often have a tsconfig with empty "files".
 */
export function loadProject(opts: LoadOptions): Project {
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    skipLoadingLibFiles: true,
  });
  project.addSourceFilesAtPaths(globs(opts));
  return project;
}

/** Picks up files that appeared and drops files that disappeared since the project was loaded. */
export function syncProject(project: Project, opts: LoadOptions): void {
  project.addSourceFilesAtPaths(globs(opts));
  for (const sf of project.getSourceFiles()) {
    if (!existsSync(sf.getFilePath())) project.removeSourceFile(sf);
  }
}
