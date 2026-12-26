// SPDX-License-Identifier: Apache-2.0

/** What goes into the folder the package carries the converter in, from a build without keys, and what may be packed. */

import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONVERTER_FILES,
  fillConverterFiles,
  missingFrom,
  requireWhole,
} from '../scripts/converter-files.js';

const WITHOUT_KEYS = resolve(import.meta.dirname, '../../../contracts/converter/managed');
const inBuild = (folder: string, files: string[]) => files.map((file) => `${folder}/${file}`);
const [MODULE = '', TYPES = '', MAP = ''] = inBuild('contract', [
  'index.js',
  'index.d.ts',
  'index.js.map',
]);
const NEEDS_KEYS = [
  MAP,
  ...inBuild('keys', ['redeem.prover', 'redeem.verifier', 'wrap.prover', 'wrap.verifier']),
  ...inBuild('zkir', ['redeem.bzkir', 'wrap.bzkir']),
];

const newFolder = (): string => mkdtempSync(join(tmpdir(), 'converter-files-'));

/** A folder of converters holding the build without keys, and the converter's own folder in it. */
function filled(): { converters: string; folder: string } {
  const converters = newFolder();
  const folder = join(converters, basename(CONVERTER_FILES));
  fillConverterFiles(WITHOUT_KEYS, folder);
  return { converters, folder };
}

/** A copy of the build without keys, with `path` changed by `change`. */
function buildWith(path: string, change: (text: string) => string): string {
  const build = newFolder();
  cpSync(WITHOUT_KEYS, build, { recursive: true });
  writeFileSync(join(build, path), change(readFileSync(join(build, path), 'utf8')));
  return build;
}

describe('the converter the package carries', () => {
  it('is, from a build without keys, every released file but the ones only keys give', () => {
    const folder = join(newFolder(), 'converter');
    expect(fillConverterFiles(WITHOUT_KEYS, folder).sort()).toEqual(NEEDS_KEYS);
    expect(existsSync(join(folder, 'deploy'))).toBe(true);
  });

  it('is never a contract that differs from the released one, and what was there stays', () => {
    const folder = join(newFolder(), 'converter');
    fillConverterFiles(WITHOUT_KEYS, folder);
    const before = readFileSync(join(folder, MODULE));
    for (const path of [MODULE, TYPES]) {
      const changed = buildWith(path, (text) => text.replace('wrap', 'warp'));
      expect(() => fillConverterFiles(changed, folder)).toThrow(
        `is not the released one: its ${path} differs`,
      );
    }
    expect(readFileSync(join(folder, MODULE))).toEqual(before);
  });

  it('is not whole when a file of it is changed, its manifest included', () => {
    const folder = join(newFolder(), 'converter');
    fillConverterFiles(WITHOUT_KEYS, folder);
    for (const path of [
      ...inBuild('zkir', ['wrap.zkir']),
      ...inBuild('compiler', ['contract-manifest.json']),
    ]) {
      const kept = readFileSync(join(folder, path));
      writeFileSync(join(folder, path), `${kept.toString('utf8')} `);
      expect(missingFrom(folder)).toContain(path);
      writeFileSync(join(folder, path), kept);
    }
    expect(missingFrom(folder).sort()).toEqual(NEEDS_KEYS);
  });

  it('refuses to be packed without the keys, naming the command that makes them', () => {
    const { converters } = filled();
    expect(() => {
      requireWhole(converters);
    }).toThrow(/keys\/redeem\.prover.* is missing or changed\. Run npm run compile:keys first/);
  });

  it('is not whole without its own deploy', () => {
    const { folder } = filled();
    expect(missingFrom(folder)).not.toContain('deploy');
    writeFileSync(join(folder, 'deploy'), 'another');
    expect(missingFrom(folder)).toContain('deploy');
  });

  it('is in the folder the library imports it from, once the contract is compiled', () => {
    expect(missingFrom(CONVERTER_FILES).filter((path) => !NEEDS_KEYS.includes(path))).toEqual([]);
  });
});
