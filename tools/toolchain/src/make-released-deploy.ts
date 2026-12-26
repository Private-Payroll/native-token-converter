// SPDX-License-Identifier: Apache-2.0

/** Makes the one deploy of a new version of the converter from its build with keys, keeps it for the library to
 * release, and prints its address and its manifest's hash. Run once for each version, after `npm run compile:keys`; it sends nothing. */

import { computeSha256Hex } from '@midnightntwrk/midnight-js-utils';
import { converterBuiltHere, keepDeploy } from './released-deploy.js';

const { state, manifest } = await converterBuiltHere();
console.log(`kept the converter's deploy. Its address is ${await keepDeploy(state, manifest)}`);
console.log(`its manifestHash is ${computeSha256Hex(Buffer.from(manifest))}`);
