// SPDX-License-Identifier: Apache-2.0

/** That one run loads one copy of the library. A second, from what `npm run build` last wrote, would test old code, and
 * its errors would not be instances of this one's. */

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

import * as byName from 'native-token-converter';
import { describe, expect, it } from 'vitest';

import * as source from '../src/index.js';

const ROOT = resolve(import.meta.dirname, '../../..');
const LIBRARY = resolve(import.meta.dirname, '..');
const GENERATED = new Set(['node_modules', 'dist', 'managed', 'managed-keys', 'converter']);

/** Every TypeScript file under `folder` that is kept here rather than generated. */
const sourceFiles = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      const generated = GENERATED.has(entry.name) && path !== join(ROOT, 'contracts', 'converter');
      return generated ? [] : sourceFiles(path);
    }
    return entry.name.endsWith('.ts') ? [path] : [];
  });

/** Every file `file` reaches by a relative path, however it imports it. */
const reachedFrom = (file: string): string[] =>
  [
    ...readFileSync(file, 'utf8').matchAll(
      /(?:from|import|importActual|mock|require)\s*\(?\s*['"`](\.[^'"`]*)['"`]/g,
    ),
  ].map(([, path]) => resolve(dirname(file), path ?? ''));

const isIn = (folder: string, path: string): boolean => !relative(folder, path).startsWith('..');

describe('the library in this repository', () => {
  it('is the same module by its name as by its own files', () => {
    expect({ ...byName }).toEqual({ ...source });
    expect(byName.ConverterError).toBe(source.ConverterError);
    expect(byName.OpenRequests).toBe(source.OpenRequests);
  });

  // Any other version would have npm install a published copy beside this one.
  it('is asked for at its own version by every workspace that names it', () => {
    const versionIn = (folder: string, pattern: RegExp): string | undefined =>
      pattern.exec(readFileSync(join(ROOT, folder, 'package.json'), 'utf8'))?.[1];
    const own = versionIn('packages/library', /"version": "([^"]+)"/);
    const asked = ['contracts', 'tools'].flatMap((parent) =>
      readdirSync(join(ROOT, parent)).flatMap(
        (each) => versionIn(join(parent, each), /"native-token-converter": "([^"]+)"/) ?? [],
      ),
    );
    expect(asked).not.toEqual([]);
    expect(new Set(asked)).toEqual(new Set([own]));
  });

  it('is reached by its name from every file outside it, and its built copy by none', () => {
    const files = ['contracts', 'packages', 'scripts', 'test', 'tools'].flatMap((each) =>
      sourceFiles(join(ROOT, each)),
    );
    expect(files).toContain(join(ROOT, 'contracts', 'converter', 'test', 'converter.test.ts'));
    const byPath = files.flatMap((file) =>
      reachedFrom(file)
        .filter((path) =>
          isIn(LIBRARY, file) ? isIn(join(LIBRARY, 'dist'), path) : isIn(LIBRARY, path),
        )
        .map((path) => `${relative(ROOT, file)} -> ${relative(ROOT, path)}`),
    );
    expect(byPath).toEqual([]);
  });
});
