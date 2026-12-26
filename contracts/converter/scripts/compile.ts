// SPDX-License-Identifier: Apache-2.0

/** Compiles the contract into managed/ without proving keys, which take minutes and are needed only to deploy or to
 * prove, and puts what of the released build that gives in the library. */

import { join, resolve } from 'node:path';
import { compileContract } from '@native-token-converter/toolchain/compiler';
import { fillConverterFiles } from '../../../packages/library/scripts/converter-files.js';

const ROOT = resolve(import.meta.dirname, '..');
const SOURCE = join(ROOT, 'src', 'NativeTokenConverter.compact');
const OUTPUT = join(ROOT, 'managed');

const found = compileContract(SOURCE, OUTPUT, { withProvingKeys: false });

fillConverterFiles(OUTPUT);
console.log(`compiled with Compact ${found}, without proving keys`);
