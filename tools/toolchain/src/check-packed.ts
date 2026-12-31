// SPDX-License-Identifier: Apache-2.0

/** Packs the library, installs the file in an empty folder as an application would, and refuses it unless it imports
 * there, carries the whole released converter, and keeps this repository's own entries and source to itself. */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { requireWhole } from './converter-files.js';

const LIBRARY = resolve(import.meta.dirname, '../../../packages/library');
interface Manifest {
  readonly name: string;
  readonly exports: object;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
}
const isManifest = (value: unknown): value is Manifest =>
  typeof value === 'object' &&
  value !== null &&
  'name' in value &&
  typeof value.name === 'string' &&
  ['exports', 'devDependencies', 'peerDependencies'].every((field) => field in value);

const manifest: unknown = JSON.parse(readFileSync(join(LIBRARY, 'package.json'), 'utf8'));
if (!isManifest(manifest)) {
  throw new Error("the library's package.json lacks a field this check reads");
}
const { name, devDependencies, peerDependencies } = manifest;
const internal = Object.keys(manifest.exports)
  .filter((entry) => entry.startsWith('./internal/'))
  .map((entry) => name + entry.slice(1));

const folder = mkdtempSync(join(tmpdir(), 'packed-'));
const npm = (args: readonly string[], cwd: string): void => {
  execFileSync('npm', args, { cwd, stdio: 'inherit' });
};
npm(['pack', '--pack-destination', folder], LIBRARY);
const packed = readdirSync(folder).find((file) => file.endsWith('.tgz')) ?? '';
writeFileSync(join(folder, 'package.json'), '{ "type": "module", "private": true }\n');
const peers = Object.keys(peerDependencies).map((peer) => `${peer}@${devDependencies[peer] ?? ''}`);
npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', `./${packed}`, ...peers], folder);

const installed = join(folder, 'node_modules', name);
requireWhole(join(installed, 'converter'));
const PACKED = ['LICENSE', 'README.md', 'converter', 'dist', 'package.json'];
const unexpected = readdirSync(installed).filter((entry) => !PACKED.includes(entry));
if (unexpected.length > 0) {
  throw new Error(
    `the package carries what an application does not need: ${unexpected.join(', ')}`,
  );
}
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '--eval',
    `const { converterOn } = await import('${name}');
     const { address } = converterOn('undeployed');
     import.meta.resolve('${name}/converter/' + address + '/keys/wrap.prover');
     for (const entry of ${JSON.stringify(internal)}) {
       const refused = await import(entry).then(() => 'nothing', ({ code }) => code);
       if (refused !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') {
         throw new Error(entry + ' is for this repository alone, and importing it met ' + refused);
       }
     }`,
  ],
  { cwd: folder, stdio: 'inherit' },
);
console.log(
  `${packed} installs, imports, carries the whole released converter and refuses ${String(internal.length)} internal entries`,
);
