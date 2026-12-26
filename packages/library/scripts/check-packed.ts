// SPDX-License-Identifier: Apache-2.0

/** Packs the library, installs the file in an empty folder as an application would, and refuses it unless it imports
 * there and carries the whole released converter. */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { requireWhole } from './converter-files.js';

const LIBRARY = resolve(import.meta.dirname, '..');
const { name, devDependencies, peerDependencies } = JSON.parse(
  readFileSync(join(LIBRARY, 'package.json'), 'utf8'),
) as {
  readonly name: string;
  readonly devDependencies: Readonly<Record<string, string>>;
  readonly peerDependencies: Readonly<Record<string, string>>;
};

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
execFileSync(
  process.execPath,
  [
    '--input-type=module',
    '--eval',
    `const { converterOn } = await import('${name}');
     const { address } = converterOn('undeployed');
     import.meta.resolve('${name}/converter/' + address + '/keys/wrap.prover');`,
  ],
  { cwd: folder, stdio: 'inherit' },
);
console.log(`${packed} installs, imports and carries the whole released converter`);
