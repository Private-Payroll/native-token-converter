// SPDX-License-Identifier: Apache-2.0

/** What the published package carries: the library and the released converter's build. What the library imports comes
 * from its installer. */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as library from '../src/index.js';
import { RELEASED_CONVERTERS } from '../src/released-converter.js';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const manifest = JSON.parse(read('package.json')) as {
  readonly [field: string]: unknown;
  readonly files: readonly string[];
  readonly scripts: Readonly<Record<string, string>>;
  readonly exports: {
    readonly '.': Readonly<Record<string, string>>;
    readonly './converter/*': string;
  };
  readonly peerDependencies: Readonly<Record<string, string>>;
  readonly devDependencies: Readonly<Record<string, string>>;
};
const build = JSON.parse(read('tsconfig.build.json')) as {
  readonly include: readonly string[];
  readonly compilerOptions: { readonly rootDir: string; readonly outDir: string };
};

/** Every package a library source file imports, by name, however it imports it. A relative path is no package. */
const importedByTheLibrary = (): Set<string> => {
  const names = new Set<string>();
  for (const file of readdirSync(new URL('../src', import.meta.url))) {
    const source = read(`src/${file}`);
    for (const [, specifier] of source.matchAll(
      /(?:from|import|require)\s*\(?\s*['"]([^'".][^'"]*)['"]/g,
    )) {
      const parts = (specifier ?? '').split('/');
      names.add(parts[0]?.startsWith('@') ? `${parts[0]}/${String(parts[1])}` : (parts[0] ?? ''));
    }
  }
  return names;
};

describe('the published package', () => {
  it('carries what the build writes, and the released converter', () => {
    expect(manifest.files).toEqual(['converter', build.compilerOptions.outDir]);
  });

  it('is built from the library source alone', () => {
    expect(build.include).toEqual(['src']);
    expect(build.compilerOptions.rootDir).toBe('src');
  });

  it('points its entry and its types at what the build writes', () => {
    expect(Object.keys(manifest.exports)).toEqual(['.', './converter/*']);
    expect(manifest.exports['./converter/*']).toBe('./converter/*');
    for (const field of ['main', 'module', 'browser', 'bin', 'types']) {
      expect(manifest[field]).toBeUndefined();
    }
    const entry = manifest.exports['.'];
    expect(entry['default']).toBe(`./${build.compilerOptions.outDir}/index.js`);
    expect(entry['types']).toBe(`./${build.compilerOptions.outDir}/index.d.ts`);
  });

  it('checks it carries the whole converter, then builds, every time it is packed', () => {
    expect(manifest.scripts['prepack']).toBe(
      `tsx ${join('scripts', 'converter-files.ts')} && npm run build`,
    );
  });

  it('runs the compiled converter at the address it names, from the folder it carries', () => {
    const imported = /from '\.\.\/converter\/([^/]+)\/contract\/index\.js'/;
    const [, address] = imported.exec(read(join('src', 'compiled-converter.ts'))) ?? [];
    expect(address).toBe(RELEASED_CONVERTERS.at(-1)?.address);
  });

  it('exports what an application calls, and nothing else', () => {
    expect(Object.keys(library).sort()).toEqual([
      'COLOUR_BYTES',
      'ConverterError',
      'MOST_IN_ONE_WRAP',
      'OWNERLESS',
      'RELEASED_CONVERTERS',
      'converterDeploy',
      'converterOn',
      'deployState',
      'isWrappedNoteOf',
      'landed',
      'poolBalance',
      'readTokenList',
      'redeemRequest',
      'send',
      'tokenBehind',
      'wrapRequest',
      'wrappedColour',
    ]);
  });

  it('may be left out of a page part by part, because no file does anything when imported', () => {
    expect(manifest['sideEffects']).toBe(false);
  });

  it('installs nothing of its own, and asks its installer for exactly the packages it imports', () => {
    // The compiled converter imports the runtime by name, as the library does.
    expect(manifest['dependencies']).toBeUndefined();
    expect(Object.keys(manifest.peerDependencies).sort()).toEqual(
      [...importedByTheLibrary()].sort(),
    );
  });

  it('is tested against the oldest version of each it accepts', () => {
    for (const [name, range] of Object.entries(manifest.peerDependencies)) {
      expect(range).toMatch(/^[~^]\d+\.\d+\.\d+$/);
      expect(manifest.devDependencies[name]).toBe(range.slice(1));
    }
  });
});
