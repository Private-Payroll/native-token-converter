// SPDX-License-Identifier: Apache-2.0

/** Compiles every contract in the repository with proving and verifier keys, then refuses the converter's build unless
 * it is the one the library releases, and puts it in the library, which cannot be packed without it. */

import { relative, resolve } from 'node:path';
import {
  fillConverterFiles,
  requireWhole,
} from '../../../packages/library/scripts/converter-files.js';
import { compileContract } from './compiler.js';
import { CONVERTER, contractSources, keyedBuildDirectory } from './keyed-builds.js';
import { converterBuiltHere, converterProblems } from './released-deploy.js';

const ROOT = resolve(import.meta.dirname, '..', '..', '..');

const sources = contractSources(ROOT);
if (sources.length === 0) {
  throw new Error(`there is no contracts/*/src/*.compact under ${ROOT} to compile`);
}
for (const { workspace, name, source } of sources) {
  const directory = keyedBuildDirectory(workspace, name);
  console.log(`compiling ${relative(ROOT, source)} with keys into ${relative(ROOT, directory)}`);
  compileContract(source, directory, { withProvingKeys: true });
}
console.log(`compiled ${String(sources.length)} contracts with keys`);

const { state } = await converterBuiltHere();
const problems = await converterProblems(state.serialize());
if (problems.length > 0) {
  throw new Error(
    `the converter built here is not the one the library releases: ${problems.join('; ')}. ` +
      'Either the source, the compiler or this machine differs; a new version of the converter is ' +
      'released as a new entry in the library, never by editing a released one.',
  );
}
fillConverterFiles(keyedBuildDirectory(resolve(ROOT, CONVERTER.workspace), CONVERTER.name));
requireWhole();
console.log('the converter built here is the one the library releases, and the library carries it');
