// SPDX-License-Identifier: Apache-2.0

/** That every address the library releases has its own kept deploy of a converter held by nobody, and that a contract
 * differing from it in any way, its authority first, is told apart. */

import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ChargedState,
  ContractMaintenanceAuthority,
  ContractOperation,
  ContractState,
  StateValue,
  sampleSigningKey,
  signatureVerifyingKey,
} from '@midnight-ntwrk/compact-runtime';
import { Intent, MaintenanceUpdate, Transaction } from '@midnightntwrk/ledger-v9';
import {
  parseZkArtifactManifest,
  verifyZkArtifactIntegrity,
} from '@midnightntwrk/midnight-js-utils';
import { describe, expect, it } from 'vitest';
import { Contract } from '../../../contracts/converter/managed/contract/index.js';
import { RELEASED_CONVERTERS } from '../../../packages/library/src/released-converter.js';
import { A_VERIFIER_KEY } from '../../../packages/library/test/verifier-key.js';
import {
  RELEASED_FOLDER,
  converterDeployState,
  converterProblems,
  deployStateDigest,
  keepDeploy,
  keptAddresses,
  keptManifest,
  newestConverter,
  problemsAgainst,
  releasedDeploy,
  stateOf,
} from '../src/released-deploy.js';

const KEYS = { wrap: A_VERIFIER_KEY, redeem: A_VERIFIER_KEY };
const NEWEST = newestConverter().address;

/** Each circuit `state` was deployed with, by name, and its verifier key. */
function keysOf(state: ContractState): Record<string, Uint8Array> {
  const names = state.operations().map(String);
  return Object.fromEntries(
    names.map((name) => [name, state.operation(name)?.verifierKey ?? new Uint8Array()]),
  );
}

const emptyFolder = (): string => mkdtempSync(join(tmpdir(), 'released-deploy-'));

/** A folder holding `bytes` as the deploy kept for `address`. */
function folderWith(address: string, bytes: Uint8Array): string {
  const folder = emptyFolder();
  writeFileSync(join(folder, `${address}.deploy`), bytes);
  return folder;
}

const keptBytes = (): Uint8Array => readFileSync(join(RELEASED_FOLDER, `${NEWEST}.deploy`));

/** `state` as the chain would hold it, changed by `change`. */
function changed(state: ContractState, change: (copy: ContractState) => void): Uint8Array {
  const copy = ContractState.deserialize(state.serialize());
  change(copy);
  return copy.serialize();
}

const withAuthority =
  (committee: number, threshold: number, counter: bigint) => (copy: ContractState) => {
    const keys = Array.from({ length: committee }, () => signatureVerifyingKey(sampleSigningKey()));
    copy.maintenanceAuthority = new ContractMaintenanceAuthority(keys, threshold, counter);
  };

describe('every released address, on every network,', () => {
  it('has its own kept deploy, and no other deploy is kept', () => {
    const released = RELEASED_CONVERTERS.map(({ address }) => address);
    expect(keptAddresses()).toEqual([...released].sort());
    expect(released.map((address) => releasedDeploy(address).address)).toEqual(released);
  });

  it('is a converter held by nobody and never changed', async () => {
    for (const { address } of RELEASED_CONVERTERS) {
      const state = stateOf(releasedDeploy(address));
      expect(await problemsAgainst(state.serialize(), await deployStateDigest(state))).toEqual([]);
    }
  });

  it('is of a version no other address has', async () => {
    const digests = await Promise.all(
      RELEASED_CONVERTERS.map(({ address }) => deployStateDigest(stateOf(releasedDeploy(address)))),
    );
    expect(new Set(digests).size).toBe(RELEASED_CONVERTERS.length);
  });

  it("has the compiler's manifest of the build it was made from, which names its proving keys", () => {
    for (const { address } of RELEASED_CONVERTERS) {
      const manifest = parseZkArtifactManifest(keptManifest(address));
      const keys = Object.entries(keysOf(stateOf(releasedDeploy(address))));
      expect(keys.map(([name]) => name).sort()).toEqual(['redeem', 'wrap']);
      for (const [name, bytes] of keys) {
        const relativePath = `keys/${name}.verifier`;
        verifyZkArtifactIntegrity({ manifest, relativePath, bytes, mode: 'require' });
        expect(manifest.files.get(`keys/${name}.prover`)?.hash).toMatch(/^[0-9a-f]{64}$/);
      }
    }
  });

  it("deploys, for the newest, the public data this repository's contract starts with", async () => {
    const keys = keysOf(stateOf(releasedDeploy(NEWEST)));
    const here = await converterDeployState(new Contract({}), keys);
    expect(await converterProblems(here.serialize())).toEqual([]);
  });
});

describe('a kept deploy', () => {
  it('is refused when its file is missing', () => {
    expect(() => releasedDeploy(NEWEST, emptyFolder())).toThrow(/no deploy this ledger can read/);
  });

  it('is refused under any address but its own', () => {
    const other = 'ab'.repeat(32);
    expect(() => releasedDeploy(other, folderWith(other, keptBytes()))).toThrow(
      `holds the deploy of ${NEWEST}, not of the address it is for`,
    );
  });

  it('is refused when a byte of what it deploys is changed, its address being the hash of that', () => {
    const kept = keptBytes();
    const state = releasedDeploy(NEWEST).initialState.serialize();
    const refused = [];
    for (let at = 0; at < kept.length; at += 25) {
      const bytes = Uint8Array.from(kept, (byte, index) => (index === at ? byte ^ 1 : byte));
      const folder = folderWith(NEWEST, bytes);
      try {
        // The few bytes that are not the deploy's, such as the network, leave the same deploy.
        expect(releasedDeploy(NEWEST, folder).initialState.serialize()).toEqual(state);
      } catch (error) {
        expect(String(error)).toMatch(/no deploy this ledger can read|holds the deploy of/);
        refused.push(at);
      }
    }
    expect(refused.filter((at) => at < state.length)).toHaveLength(Math.ceil(state.length / 25));
  });

  it('is refused when the file does more than deploy one contract, or nothing', () => {
    const deploy = releasedDeploy(NEWEST);
    const holding = (intent: Intent<never, never, never>): Uint8Array =>
      Transaction.fromParts('undeployed', undefined, undefined, intent).serialize();
    const none = Intent.new(new Date(0));
    const two = none.addDeploy(deploy).addDeploy(deploy);
    const update = none.addMaintenanceUpdate(new MaintenanceUpdate(NEWEST, [], 0n));
    for (const intent of [none, two, update]) {
      const folder = folderWith(NEWEST, holding(intent as never));
      expect(() => releasedDeploy(NEWEST, folder)).toThrow(/something other than one deploy/);
    }
  });
});

describe('keeping the deploy of a new version', () => {
  it('writes the deploy and its manifest under the address, and refuses a second for the same version', async () => {
    const folder = emptyFolder();
    const state = await converterDeployState(new Contract({}), KEYS);
    const address = await keepDeploy(state, 'the manifest', folder);
    expect(keptAddresses(folder)).toEqual([address]);
    expect(keptManifest(address, folder)).toBe('the manifest');
    const kept = stateOf(releasedDeploy(address, folder));
    expect(await deployStateDigest(kept)).toBe(await deployStateDigest(state));
    await expect(keepDeploy(state, 'the manifest', folder)).rejects.toThrow(
      `already has a kept deploy, ${address}. Nothing was written.`,
    );
    expect(keptAddresses(folder)).toEqual([address]);
  });

  it('keeps another version beside it', async () => {
    const folder = emptyFolder();
    mkdirSync(folder, { recursive: true });
    const first = await converterDeployState(new Contract({}), KEYS);
    const second = await converterDeployState(new Contract({}), { wrap: A_VERIFIER_KEY });
    const addresses = [await keepDeploy(first, '', folder), await keepDeploy(second, '', folder)];
    expect(keptAddresses(folder)).toEqual(addresses.sort());
  });
});

describe('whether a contract is the released converter', () => {
  const built = async (): Promise<{ state: ContractState; digest: string }> => {
    const state = await converterDeployState(new Contract({}), KEYS);
    return { state, digest: await deployStateDigest(state) };
  };

  it('finds nothing wrong with the converter as it was deployed', async () => {
    const { state, digest } = await built();
    expect(await problemsAgainst(state.serialize(), digest)).toEqual([]);
  });

  it('finds nothing wrong once its pools hold tokens, which change with every wrap and redeem', async () => {
    const { state, digest } = await built();
    const withPool = changed(state, (copy) => {
      copy.balance = new Map([[{ tag: 'unshielded', raw: '01'.repeat(32) }, 5n]]);
    });
    expect(await problemsAgainst(withPool, digest)).toEqual([]);
  });

  it('refuses a contract whose committee holds a key, which can replace its circuits', async () => {
    const { state, digest } = await built();
    expect(await problemsAgainst(changed(state, withAuthority(1, 1, 0n)), digest)).toEqual([
      expect.stringMatching(/authority names 1 key\(s\)/),
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses a contract whose threshold no signature is needed for, which anyone can change', async () => {
    const { state, digest } = await built();
    expect(await problemsAgainst(changed(state, withAuthority(0, 0, 0n)), digest)).toEqual([
      expect.stringMatching(/threshold is 0, met with no signature at all/),
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses a contract that has been changed since it was deployed', async () => {
    const { state, digest } = await built();
    expect(await problemsAgainst(changed(state, withAuthority(0, 1, 1n)), digest)).toEqual([
      expect.stringMatching(/counter is 1, so it has been changed/),
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses a contract with a circuit added', async () => {
    const { state, digest } = await built();
    const added = changed(state, (copy) => {
      const operation = new ContractOperation();
      operation.verifierKey = A_VERIFIER_KEY;
      copy.setOperation('payOut', operation);
    });
    expect(await problemsAgainst(added, digest)).toEqual([
      expect.stringMatching(/differ from the release: digest [0-9a-f]{64}/),
    ]);
  });

  it('refuses a contract with a circuit missing', async () => {
    const { digest } = await built();
    const fewer = await converterDeployState(new Contract({}), { wrap: A_VERIFIER_KEY });
    expect(await problemsAgainst(fewer.serialize(), digest)).toEqual([
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses a contract whose circuit has another verifier key', async () => {
    const { digest } = await built();
    const other = new Uint8Array(A_VERIFIER_KEY);
    other[500] = (other[500] ?? 0) ^ 1;
    const rekeyed = await converterDeployState(new Contract({}), { ...KEYS, redeem: other });
    expect(await problemsAgainst(rekeyed.serialize(), digest)).toEqual([
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses a contract with other public data', async () => {
    const { state, digest } = await built();
    const other = changed(state, (copy) => {
      copy.data = new ChargedState(StateValue.newArray().arrayPush(StateValue.newNull()));
    });
    expect(await problemsAgainst(other, digest)).toEqual([
      expect.stringMatching(/differ from the release/),
    ]);
  });

  it('refuses bytes that are not a contract state', async () => {
    const { digest } = await built();
    expect(await problemsAgainst(new Uint8Array([1, 2, 3]), digest)).toEqual([
      expect.stringMatching(/not a contract's state/),
    ]);
  });

  it('is asked of the newest kept deploy by a deployment', async () => {
    const { state } = await built();
    const kept = stateOf(releasedDeploy(NEWEST)).serialize();
    expect(await converterProblems(kept)).toEqual([]);
    expect(await converterProblems(state.serialize())).toEqual([
      expect.stringMatching(/differ from the release/),
    ]);
  });
});
