// SPDX-License-Identifier: Apache-2.0

/** What the published package carries: the library and the released converter's build. What the library imports comes
 * from its installer. */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as library from '../src/index.js';
import { RELEASED_CONVERTERS } from '../src/released-converter.js';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/** The condition that leads the library's name to its source. Only this repository asks for it. */
const SOURCE = 'native-token-converter-source';
const INTERNAL = './internal/';

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null;

/** The object `value` is, or a failure that names it. */
function fieldsOf(value: unknown, what: string): Fields {
  if (!isObject(value)) {
    throw new Error(`${what} is not an object`);
  }
  return value;
}

const manifest = fieldsOf(JSON.parse(read('package.json')), 'package.json');
const fieldsIn = (name: string): Fields => fieldsOf(manifest[name], name);
const build = fieldsOf(JSON.parse(read('tsconfig.build.json')), 'tsconfig.build.json');
const { rootDir, outDir } = fieldsOf(build['compilerOptions'], 'compilerOptions');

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
    expect(manifest['files']).toEqual(['converter', outDir]);
  });

  it('is built from the library source alone', () => {
    expect(build['include']).toEqual(['src']);
    expect(rootDir).toBe('src');
  });

  it('points its entry and its types at what the build writes', () => {
    const entries = Object.keys(fieldsIn('exports'));
    expect(entries.filter((name) => !name.startsWith(INTERNAL))).toEqual(['.', './converter/*']);
    expect(fieldsIn('exports')['./converter/*']).toBe('./converter/*');
    for (const field of ['main', 'module', 'browser', 'bin', 'types']) {
      expect(manifest[field]).toBeUndefined();
    }
    const entry = fieldsOf(fieldsIn('exports')['.'], 'the entry');
    expect(Object.keys(entry)).toEqual([SOURCE, 'types', 'default']);
    expect(entry['default']).toBe(`./${String(outDir)}/index.js`);
    expect(entry['types']).toBe(`./${String(outDir)}/index.d.ts`);
  });

  it('offers what only this repository needs under its own condition, which no application asks for', () => {
    const internal = Object.entries(fieldsIn('exports')).filter(([name]) =>
      name.startsWith(INTERNAL),
    );
    expect(internal).not.toEqual([]);
    for (const [name, entry] of internal) {
      const conditions = fieldsOf(entry, name);
      expect(Object.keys(conditions)).toEqual([SOURCE]);
      expect(existsSync(new URL(`../${String(conditions[SOURCE])}`, import.meta.url))).toBe(true);
    }
  });

  it('checks it carries the whole converter, then builds, every time it is packed', () => {
    expect(fieldsIn('scripts')['prepack']).toBe(
      `tsx --conditions=${SOURCE} ${join('..', '..', 'tools', 'toolchain', 'src', 'converter-files.ts')} && npm run build`,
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
      'ClosedRequest',
      'ConverterError',
      'LostRequest',
      'MOST_IN_ONE_WRAP',
      'OWNERLESS',
      'OpenRequests',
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
    expect(Object.keys(fieldsIn('peerDependencies')).sort()).toEqual(
      [...importedByTheLibrary()].sort(),
    );
  });

  it('is tested against the oldest version of each it accepts', () => {
    for (const [name, range] of Object.entries(fieldsIn('peerDependencies'))) {
      expect(range).toMatch(/^[~^]\d+\.\d+\.\d+$/);
      expect(fieldsIn('devDependencies')[name]).toBe(String(range).slice(1));
    }
  });
});
