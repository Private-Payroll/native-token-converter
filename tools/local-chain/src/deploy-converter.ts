// SPDX-License-Identifier: Apache-2.0

/** Deploys the converter the library releases, on a network the library names it on: always the one
 * kept deploy, so running it again uses the converter that is there and can never make a second. */

import { join } from 'node:path';
import type { Constructible } from '../../../packages/library/src/deploy-state.js';
import { converterOn } from '../../../packages/library/src/released-converter.js';
import { submitTxAsync } from '@midnightntwrk/midnight-js-contracts';
import type { FinalizedTxRead, MidnightProvider } from '@midnightntwrk/midnight-js-types';
import { intentTtl } from '@midnightntwrk/midnight-js-utils';
import { Transaction, type ContractDeploy } from '@midnightntwrk/ledger-v9';
import {
  CONVERTER,
  keyedBuild,
  verifierKeys,
} from '@native-token-converter/toolchain/keyed-builds';
import {
  converterDeployState,
  converterProblems,
  releasedDeploy,
} from '@native-token-converter/toolchain/released-deploy';
import {
  compiledContract,
  deployTransaction,
  deployedState,
  importCompiledModule,
  measure,
  messageOf,
  onChain,
  resetClock,
  type ArgumentlessBuild,
  type ContractBuild,
  type ContractProviders,
  type Measurement,
  type OnChain,
  type StatelessContract,
} from './contracts.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');

/** The converter's build with keys in this repository. The caller names its type, as for `importCompiledModule`. */
export async function converterBuild<C extends StatelessContract>(): Promise<ContractBuild<C>> {
  const directory = keyedBuild(join(ROOT, CONVERTER.workspace), CONVERTER.name);
  const { Contract } = await importCompiledModule<{
    Contract: new (witnesses: Record<string, never>) => C & Constructible<undefined>;
  }>(directory);
  return compiledContract<C>(CONVERTER.name, Contract, directory);
}

/** The converter on a chain, and what deploying it measured: undefined when another transaction put it there, or when
 * the measurements could not be read, which does not make the converter any less there. */
export interface DeployedConverter<C extends StatelessContract> extends OnChain<C> {
  readonly measurement: Measurement | undefined;
}

/** How long the converter's deploy is given to reach the chain once the wallet has it, in minutes. */
const MINUTES_TO_LAND = 10;

/** The record of the deploy that put the converter at its address, and whether it is the one sent here. */
interface Landed {
  readonly record: FinalizedTxRead;
  readonly ours: boolean;
  readonly finalizedAt: number;
}

/** Sends the kept `deploy` and waits, with a limit, until the chain has a contract at its address, whoever's deploy put
 * it there. Says "nothing was sent" only of a failure before the wallet was handed the transaction. */
async function sendTheConverter(
  { providers, clock }: ContractProviders,
  deploy: ContractDeploy,
): Promise<Landed> {
  resetClock(clock);
  const expires = intentTtl(providers.config);
  const unprovenTx = deployTransaction(deploy, providers.config, expires);
  let refused: unknown;
  // Resolves with the transaction's ids as the wallet is handed it. A wallet may then answer only once the transaction
  // is final, or never, so its answer is not waited for.
  const ids = await new Promise<readonly string[]>((handedOver, notSent) => {
    const wallet = providers.midnightProvider;
    const midnightProvider: MidnightProvider = {
      supportedEras: wallet.supportedEras,
      submitTx(tx) {
        handedOver(tx.deserialize({ v9: Transaction }).identifiers());
        return wallet.submitTx(tx);
      },
    };
    submitTxAsync({ ...providers, midnightProvider }, { unprovenTx }).catch((error: unknown) => {
      refused = error;
      notSent(
        new Error(
          `the deploy of ${deploy.address} was not submitted: ${messageOf(error)}. Nothing was sent.`,
          { cause: error },
        ),
      );
    });
  });
  const record = await providers.publicDataProvider
    .watchForDeployTxData(deploy.address, { maxWaitMs: MINUTES_TO_LAND * 60_000 })
    .catch((error: unknown) => {
      const cause = refused ?? error;
      throw new Error(
        `the deploy of ${deploy.address} was submitted, and it is not known to be on the chain: ${messageOf(cause)}. ` +
          `It may still land until ${expires.toISOString()}. Running this again is safe: it uses the converter if it is there, ` +
          'and otherwise sends the same deploy, so there is never a second converter, at worst a second fee.',
        { cause },
      );
    });
  const ours = record.identifiers.some((id) => ids.includes(id));
  return { record, ours, finalizedAt: performance.now() };
}

/** Refuses anything but the released converter at `address`, as the chain holds it now. */
async function checkOnChain(through: ContractProviders, address: string): Promise<void> {
  const state = await deployedState(through, address).catch((error: unknown) => {
    throw new Error(
      `there is a contract at the converter's address ${address}, and it could not be read to be checked: ` +
        `${messageOf(error)}. Running this again checks it and sends nothing.`,
      { cause: error },
    );
  });
  const found = await converterProblems(state.serialize());
  if (found.length > 0) {
    throw new Error(`the converter the chain holds at ${address}: ${found.join('; ')}`);
  }
}

/** The address of the converter the library names on a network. */
function releasedAddressOn(networkId: string): string {
  try {
    return converterOn(networkId).address;
  } catch (cause) {
    throw new Error(`${messageOf(cause)}. Nothing was sent.`, { cause });
  }
}

/** Puts the newest converter the library releases on the chain, or uses it when it is already there, sending nothing.
 * Refuses any other network or build before sending, and anything but that converter on the chain. */
export async function deployConverter<C extends StatelessContract>(
  through: ContractProviders,
  build: ArgumentlessBuild<C>,
): Promise<DeployedConverter<C>> {
  const plain: ContractBuild<C> = build;
  const address = releasedAddressOn(through.providers.config.networkId);
  const keys = await verifierKeys(plain.contract, plain.buildDirectory);
  const state = await converterDeployState(plain.contract, keys);
  const built = await converterProblems(state.serialize());
  if (built.length > 0) {
    throw new Error(`the converter built here was not sent: ${built.join('; ')}`);
  }
  const held = await through.providers.publicDataProvider
    .queryContractState(address)
    .catch((error: unknown) => {
      throw new Error(
        `the indexer did not say whether the converter is at ${address}: ${messageOf(error)}. Nothing was sent.`,
        { cause: error },
      );
    });
  const landed =
    held === null ? await sendTheConverter(through, releasedDeploy(address)) : undefined;
  await checkOnChain(through, address);
  const measurement =
    landed?.ours === true && landed.record.era === 'v9'
      ? await measure('deploy', landed.record, address, through, landed.finalizedAt).catch(
          () => undefined,
        )
      : undefined;
  return { ...onChain(through, plain, address), measurement };
}
