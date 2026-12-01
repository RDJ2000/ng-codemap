import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AngularEnv, NgCompiler } from '../core/types.js';

function readJson(file: string): any | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function probeVersion(root: string): string | undefined {
  const installed = readJson(path.join(root, 'node_modules', '@angular', 'core', 'package.json'));
  if (installed?.version) return installed.version as string;
  const pkg = readJson(path.join(root, 'package.json'));
  const range: string | undefined =
    pkg?.dependencies?.['@angular/core'] ?? pkg?.devDependencies?.['@angular/core'];
  return range?.replace(/^[^\d]*/, '');
}

/** Resolve `@angular/compiler` from the target project, never from this tool. */
async function loadCompiler(root: string, warnings: string[]): Promise<NgCompiler | null> {
  try {
    const req = createRequire(path.join(root, 'package.json'));
    const file = req.resolve('@angular/compiler');
    const mod = await import(pathToFileURL(file).href);
    if (typeof mod.parseTemplate === 'function') return mod as NgCompiler;
    warnings.push('@angular/compiler found but exposes no parseTemplate; templates skipped.');
  } catch {
    warnings.push('@angular/compiler not found in the project (run npm install); templates skipped.');
  }
  return null;
}

export async function detectAngularEnv(root: string): Promise<AngularEnv> {
  const warnings: string[] = [];
  const version = probeVersion(root);
  const major = version ? Number.parseInt(version, 10) : undefined;
  if (major === undefined || Number.isNaN(major)) {
    warnings.push('Could not detect the Angular version; assuming standalone-by-default (19+).');
  } else if (major < 18 || major > 20) {
    warnings.push(`Angular ${version} is outside the tested range 18-20; output may be partial.`);
  }
  const hasMajor = major !== undefined && !Number.isNaN(major);
  const compiler = await loadCompiler(root, warnings);
  return {
    version,
    major: hasMajor ? major : undefined,
    standaloneDefault: hasMajor ? major >= 19 : true,
    compiler,
    warnings,
  };
}
