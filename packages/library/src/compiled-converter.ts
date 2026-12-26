// SPDX-License-Identifier: Apache-2.0

/** The released converter's compiled contract, as Midnight.js calls it. */

import { CompiledContract } from '@midnightntwrk/midnight-js-protocol/v9/compact-js';
import { Contract } from '../converter/709628ee6239582e127cbf0a96469a1d066ff2e57f4d18de15dd3c7468519fa8/contract/index.js';

/** The converter declares no private state. */
export type Converter = Contract<undefined>;

/** The compiled converter. Its keys are read through the application's own key provider, never from the path named here. */
export const compiledConverter = CompiledContract.make<Converter, undefined>(
  'NativeTokenConverter',
  Contract,
).pipe(CompiledContract.withVacantWitnesses, CompiledContract.withCompiledFileAssets('converter'));
