// SPDX-License-Identifier: Apache-2.0

/** The kept deploy of every converter the library releases, read from `contracts/converter/released`, and the full
 * comparison of a contract with the converter it holds. A kept deploy names no network and nobody signs it. */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ContractState } from '@midnight-ntwrk/compact-runtime';
import {
  ContractDeploy,
  ContractState as LedgerContractState,
  Intent,
  Transaction,
} from '@midnightntwrk/ledger-v9';
import { ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME } from '@midnightntwrk/midnight-js-utils';
import {
  OWNERLESS,
  deployState,
  type Constructible,
} from '../../../packages/library/src/deploy-state.js';
import {
  RELEASED_CONVERTERS,
  type ReleasedConverter,
} from '../../../packages/library/src/released-converter.js';
import { CONVERTER, importCompiledModule, keyedBuild, verifierKeys } from './keyed-builds.js';

/** Where every kept deploy is, each named by its address, with the compiler's manifest of its build beside it. */
export const RELEASED_FOLDER = join(import.meta.dirname, '../../../contracts/converter/released');

const DEPLOY_SUFFIX = '.deploy';
const MANIFEST_SUFFIX = `.${ZK_MANIFEST_FILE_NAME}`;

/** The address of every deploy kept in `folder`. */
export function keptAddresses(folder = RELEASED_FOLDER): string[] {
  return readdirSync(folder)
    .filter((file) => file.endsWith(DEPLOY_SUFFIX))
    .map((file) => file.slice(0, -DEPLOY_SUFFIX.length))
    .sort();
}

/** The compiler's own manifest of the build the deploy at `address` was made from, kept because it says which proving
 * keys redeem from that converter, which a later compiler may not make again. */
export function keptManifest(address: string, folder = RELEASED_FOLDER): string {
  return readFileSync(join(folder, `${address}${MANIFEST_SUFFIX}`), 'utf8');
}

/** The deploy kept for `address`, ready to go into a new transaction, and nothing else the file holds. Refuses a file
 * that is not of one deploy, of the contract at that address. */
export function releasedDeploy(address: string, folder = RELEASED_FOLDER): ContractDeploy {
  const file = `${address}${DEPLOY_SUFFIX}`;
  let kept;
  try {
    kept = Transaction.deserialize(
      'signature',
      'pre-proof',
      'pre-binding',
      readFileSync(join(folder, file)),
    );
  } catch (error) {
    throw new Error(`there is no deploy this ledger can read in ${file}`, { cause: error });
  }
  const [deploy, ...others] = [...(kept.intents?.values() ?? [])].flatMap(({ actions }) => actions);
  if (!(deploy instanceof ContractDeploy) || others.length > 0) {
    throw new Error(`${file} holds something other than one deploy`);
  }
  if (deploy.address !== address) {
    throw new Error(`${file} holds the deploy of ${deploy.address}, not of the address it is for`);
  }
  return deploy;
}

/** Makes a deploy of `state`, keeps it in `folder` beside `manifest`, and returns its address. Refuses a state already
 * kept: a second deploy of it would be a second address for one version of the converter. */
export async function keepDeploy(
  state: ContractState,
  manifest: string,
  folder = RELEASED_FOLDER,
): Promise<string> {
  const digest = await deployStateDigest(state);
  for (const address of keptAddresses(folder)) {
    if ((await deployStateDigest(stateOf(releasedDeploy(address, folder)))) === digest) {
      throw new Error(`this converter already has a kept deploy, ${address}. Nothing was written.`);
    }
  }
  const deploy = new ContractDeploy(LedgerContractState.deserialize(state.serialize()));
  // The network and the expiry are the sender's, set when it is sent; these are never read.
  const kept = Transaction.fromParts(
    'undeployed',
    undefined,
    undefined,
    Intent.new(new Date(0)).addDeploy(deploy),
  );
  writeFileSync(join(folder, `${deploy.address}${DEPLOY_SUFFIX}`), kept.serialize(), {
    flag: 'wx',
  });
  writeFileSync(join(folder, `${deploy.address}${MANIFEST_SUFFIX}`), manifest, { flag: 'wx' });
  return deploy.address;
}

/** The state `deploy` deploys, as compact-runtime reads it. */
export function stateOf(deploy: ContractDeploy): ContractState {
  return ContractState.deserialize(deploy.initialState.serialize());
}

/** The converter's deploy state, held by nobody, from its compiled contract and each circuit's verifier key. Its
 * constructor makes no coins, so the coin key it runs as is never used and is all zeros. */
export async function converterDeployState(
  contract: Constructible<undefined>,
  verifierKeys: Readonly<Record<string, Uint8Array>>,
): Promise<ContractState> {
  const built = await deployState({
    contract,
    args: [],
    initialPrivateState: undefined,
    coinPublicKey: '00'.repeat(32),
    verifierKeys,
    authority: OWNERLESS,
  });
  return built.state;
}

/** The converter's deploy state from its build with keys in this repository, and the compiler's manifest of that build. */
export async function converterBuiltHere(): Promise<{ state: ContractState; manifest: string }> {
  const root = join(import.meta.dirname, '..', '..', '..');
  const build = keyedBuild(join(root, CONVERTER.workspace), CONVERTER.name);
  const generated = await importCompiledModule<{
    Contract: new (witnesses: Record<string, never>) => Constructible<undefined> & {
      readonly provableCircuits: object;
    };
  }>(build);
  const contract = new generated.Contract({});
  const state = await converterDeployState(contract, await verifierKeys(contract, build));
  const manifest = readFileSync(join(build, ZK_MANIFEST_DIR, ZK_MANIFEST_FILE_NAME), 'utf8');
  return { state, manifest };
}

/** The SHA-256 of `state` less its balances, which change with every wrap and redeem: the same for a deploy and for
 * that contract read back from the chain while nothing has changed it. */
export async function deployStateDigest(state: ContractState): Promise<string> {
  const lessBalances = new ContractState();
  lessBalances.data = state.data;
  for (const name of state.operations()) {
    const operation = state.operation(name);
    if (operation !== undefined) {
      lessBalances.setOperation(name, operation);
    }
  }
  lessBalances.maintenanceAuthority = state.maintenanceAuthority;
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(lessBalances.serialize()));
  return Buffer.from(digest).toString('hex');
}

function readState(stateBytes: Uint8Array): ContractState | string {
  try {
    return ContractState.deserialize(stateBytes);
  } catch (error) {
    return `what was read is not a contract's state: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Every way `state`'s authority is not `OWNERLESS` at counter 0, or none. */
function authorityProblems(state: ContractState): string[] {
  const authority = state.maintenanceAuthority;
  const problems: string[] = [];
  if (authority.committee.length !== OWNERLESS.committee.length) {
    problems.push(
      `its authority names ${String(authority.committee.length)} key(s), and any key that can sign can replace its circuits`,
    );
  }
  if (authority.threshold < OWNERLESS.threshold) {
    problems.push(
      `its authority's threshold is ${String(authority.threshold)}, met with no signature at all, so anyone can change it`,
    );
  }
  if (authority.counter !== 0n) {
    problems.push(
      `its authority's counter is ${String(authority.counter)}, so it has been changed since it was deployed`,
    );
  }
  return problems;
}

/** Every way the contract state `stateBytes` differs from the converter whose deploy-state digest is `digest`, or none.
 * The authority is named first, because it decides whether anyone can change the contract or spend its coins. */
export async function problemsAgainst(stateBytes: Uint8Array, digest: string): Promise<string[]> {
  const state = readState(stateBytes);
  if (typeof state === 'string') {
    return [state];
  }
  const problems = authorityProblems(state);
  const found = await deployStateDigest(state);
  if (found !== digest) {
    problems.push(
      `its circuits, verifier keys, public data or authority differ from the release: digest ${found}, released ${digest}`,
    );
  }
  return problems;
}

/** The newest converter this release names, the only one a deployment sends. */
export function newestConverter(): ReleasedConverter {
  const converter = RELEASED_CONVERTERS.at(-1);
  if (converter === undefined) {
    throw new Error('this release of the library names no converter');
  }
  return converter;
}

/** Every way the contract state `stateBytes` differs from the kept deploy of the newest converter, or none: the check
 * a deployment makes of the state built here before it is sent, and of the contract once it is on the chain. */
export async function converterProblems(stateBytes: Uint8Array): Promise<string[]> {
  const released = stateOf(releasedDeploy(newestConverter().address));
  return problemsAgainst(stateBytes, await deployStateDigest(released));
}
