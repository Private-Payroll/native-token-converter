// SPDX-License-Identifier: Apache-2.0

/** The released converter's own deploy, for standing it up on a local chain. */

import { ContractDeploy, Intent, Transaction } from '@midnightntwrk/midnight-js-protocol/v9';
import { LedgerTransaction, type MidnightConfig } from '@midnightntwrk/midnight-js-types';
import { intentTtl } from '@midnightntwrk/midnight-js-utils';
import { converterOn } from './released-converter.js';

/** The one contract deploy in `bytes`. Refuses bytes that hold anything else, or the deploy of another address than
 * `address`, which is the hash of all that is deployed. */
export function deployFrom(bytes: Uint8Array, address: string): ContractDeploy {
  let kept;
  try {
    kept = Transaction.deserialize('signature', 'pre-proof', 'pre-binding', bytes);
  } catch (cause) {
    throw new Error(`these bytes hold no deploy this ledger can read, for ${address}`, { cause });
  }
  const [deploy, ...others] = [...(kept.intents?.values() ?? [])].flatMap(({ actions }) => actions);
  if (!(deploy instanceof ContractDeploy) || others.length > 0) {
    throw new Error(`these bytes hold something other than one deploy, for ${address}`);
  }
  if (deploy.address !== address) {
    throw new Error(`these bytes hold the deploy of ${deploy.address}, not of ${address}`);
  }
  return deploy;
}

/** `deploy` in a new, unproven transaction for the network of `config`. Never through Midnight.js's `deployContract`,
 * which always gives a contract a key that can change it. */
export function deployTransaction(
  deploy: ContractDeploy,
  config: MidnightConfig,
  expires = intentTtl(config),
): LedgerTransaction<'Unproven', 'v9'> {
  const intent = Intent.new(expires).addDeploy(deploy);
  const tx = Transaction.fromParts(config.networkId, undefined, undefined, intent);
  return LedgerTransaction.seal('v9', 'Unproven', tx);
}

/**
 * The transaction that puts the released converter on a network this release names, for Midnight.js's `submitTx`. It
 * sends nothing. The converter is already on a public network; a local chain starts without it.
 *
 * @param bytes The package's own `converter/<address>/deploy` file.
 * @param config The application's Midnight.js configuration.
 * @returns The unproven transaction.
 * @throws When the network has no released converter, or the bytes are not exactly its deploy.
 */
export function converterDeploy(
  bytes: Uint8Array,
  config: MidnightConfig,
): LedgerTransaction<'Unproven', 'v9'> {
  return deployTransaction(deployFrom(bytes, converterOn(config.networkId).address), config);
}
