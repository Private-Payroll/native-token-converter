// SPDX-License-Identifier: Apache-2.0

/** What deploying the converter sends and says when the chain has it, does not have it, or never shows it, checked
 * against an indexer and a wallet made here. */

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ContractState } from '@midnight-ntwrk/compact-runtime';
import {
  type Binding,
  ContractDeploy,
  CostModel,
  LedgerParameters,
  type Proof,
  type SignatureEnabled,
  Transaction,
} from '@midnightntwrk/ledger-v9';
import {
  LedgerTransaction,
  SucceedEntirely,
  WatchTimeoutError,
} from '@midnightntwrk/midnight-js-types';
import { Contract } from '@native-token-converter/contract/compiled';
import {
  keptManifest,
  newestConverter,
  releasedDeploy,
  stateOf,
} from '@native-token-converter/toolchain/released-deploy';
import { converterOn } from 'native-token-converter';
import { describe, expect, it } from 'vitest';

import { compiledContract, type ContractBuild, type ContractProviders } from '../src/contracts.js';
import { deployConverter } from '../src/deploy-converter.js';
import { LOCAL_NETWORK_ID } from '../src/services.js';

const ADDRESS = newestConverter().address;
const RELEASED_STATE = stateOf(releasedDeploy(ADDRESS));

const hasKeys = (value: unknown): value is { keys: Record<string, unknown> } =>
  typeof value === 'object' &&
  value !== null &&
  'keys' in value &&
  typeof value.keys === 'object' &&
  value.keys !== null;

/** The converter's contract and the keys it was released with, or with `wrapKeyOf`'s in place of the wrap circuit's, and
 * a manifest that vouches for them unless `vouched` is false. */
function releasedBuild(wrapKeyOf = 'wrap', vouched = true): ContractBuild<Contract> {
  const folder = mkdtempSync(join(tmpdir(), 'converter-build-'));
  mkdirSync(join(folder, 'keys'));
  mkdirSync(join(folder, 'compiler'));
  const manifest: unknown = JSON.parse(keptManifest(ADDRESS));
  if (!hasKeys(manifest)) {
    throw new Error('the kept manifest names no keys');
  }
  if (vouched) {
    manifest.keys['wrap.verifier'] = manifest.keys[`${wrapKeyOf}.verifier`];
  }
  writeFileSync(join(folder, 'compiler', 'contract-manifest.json'), JSON.stringify(manifest));
  for (const [circuit, keyOf] of [
    ['wrap', wrapKeyOf],
    ['redeem', 'redeem'],
  ] as const) {
    const key = RELEASED_STATE.operation(keyOf)?.verifierKey ?? '';
    writeFileSync(join(folder, 'keys', `${circuit}.verifier`), key);
  }
  return compiledContract<Contract>('NativeTokenConverter', Contract, folder);
}

/** A deploy carries nothing to prove, so the ledger takes it through each stage with a prover that is never asked. */
const proved = async (tx: LedgerTransaction<'Unproven', 'v9'>) => {
  const never = () => Promise.reject(new Error('a deploy has nothing to prove'));
  const prover = { check: never, prove: never, lookupKey: never };
  const unproven = tx.deserialize({ v9: Transaction });
  const proven = await unproven.prove(prover, CostModel.initialCostModel());
  return LedgerTransaction.seal('v9', 'Unbound', proven);
};
const bound = (tx: LedgerTransaction<'Unbound', 'v9'>) =>
  Promise.resolve(
    LedgerTransaction.seal('v9', 'Finalized', tx.deserialize({ v9: Transaction }).bind()),
  );

/** What `error` was caused by, each cause's message in turn. */
const causes = (error: unknown): string =>
  error instanceof Error ? `${error.message}\n${causes(error.cause)}` : '';

type SentTransaction = Transaction<SignatureEnabled, Proof, Binding>;

/** What the chain made here does, one deployment at a time. */
interface Chain {
  readonly networkId?: string;
  /** The state at the converter's address before anything is sent. */
  readonly before?: ContractState;
  /** What the indexer answers when it is first asked for the converter, in place of its state. */
  readonly firstAnswer?: () => Promise<never>;
  /** What the wallet answers once it is handed the transaction. */
  readonly submit?: () => Promise<string>;
  /** The state at the address once the deploy is waited for, or undefined when it never shows. */
  readonly after?: ContractState;
  /** Whether another transaction, with the same deploy, is what put it there. */
  readonly byAnother?: boolean;
  /** Whether the indexer can no longer be read once the deploy has landed. */
  readonly unreadableAfter?: boolean;
  readonly prove?: () => Promise<never>;
}

/** Whether `value` holds every provider a deploy goes through. Each is made only as far as these tests read it. */
const areProviders = (value: unknown): value is ContractProviders['providers'] =>
  typeof value === 'object' &&
  value !== null &&
  ['config', 'publicDataProvider', 'proofProvider', 'walletProvider', 'midnightProvider'].every(
    (name) => name in value,
  );

/** Providers on a chain made here, whose indexer knows of the converter's address only, every transaction its wallet was
 * handed, and the address of every deploy in them. */
function chainWhere(chain: Chain): {
  through: ContractProviders;
  submitted: string[];
  sent: SentTransaction[];
} {
  const submitted: string[] = [];
  const sent: SentTransaction[] = [];
  let held = chain.before;
  let ids: readonly string[] = [];
  let landed = false;
  let handed: LedgerTransaction<'Finalized', 'v9'> | undefined;
  const clock = {
    provingMilliseconds: 0,
    balancingMilliseconds: 0,
    submittedAt: undefined as number | undefined,
  };
  const eras = { supportedEras: ['v9'] };
  const providers: unknown = {
    config: { networkId: chain.networkId ?? 'undeployed', ttlSeconds: 3600 },
    publicDataProvider: {
      queryLatestProtocolVersion: () => Promise.resolve(2_001_300),
      queryContractState: (address: string) => {
        const state = address === ADDRESS ? held : undefined;
        if (!landed && chain.firstAnswer !== undefined) {
          return chain.firstAnswer();
        }
        if (landed && chain.unreadableAfter === true) {
          return Promise.reject(new Error('the indexer went away'));
        }
        return Promise.resolve(
          state === undefined
            ? null
            : {
                contractState: { deserialize: () => state },
                ledgerParameters: { deserialize: () => LedgerParameters.initialParameters() },
              },
        );
      },
      watchForDeployTxData: async (
        address: string,
        { maxWaitMs = 0 }: { maxWaitMs?: number } = {},
      ) => {
        // Long enough for what the wallet answers to be known first, as it is in ten minutes.
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (chain.after === undefined || address !== ADDRESS) {
          throw new WatchTimeoutError('watchForDeployTxData', address, maxWaitMs);
        }
        held = chain.after;
        landed = true;
        return {
          era: 'v9',
          status: SucceedEntirely,
          identifiers: chain.byAnother === true ? ['theirs'] : ids,
          fees: { paidFees: '7', estimatedFees: '7' },
          blockHash: 'cc'.repeat(32),
          blockHeight: 1,
          txId: ids[0],
          tx: handed,
        };
      },
    },
    proofProvider: { ...eras, proveTx: chain.prove ?? proved },
    walletProvider: { ...eras, balanceTx: bound },
    midnightProvider: {
      ...eras,
      submitTx: (tx: LedgerTransaction<'Finalized', 'v9'>) => {
        clock.submittedAt = 1;
        const given = tx.deserialize({ v9: Transaction });
        sent.push(given);
        handed = tx;
        ids = given.identifiers();
        for (const intent of given.intents?.values() ?? []) {
          for (const action of intent.actions) {
            submitted.push(action instanceof ContractDeploy ? action.address : 'not a deploy');
          }
        }
        return (chain.submit ?? (() => Promise.resolve('our id')))();
      },
    },
  };
  if (!areProviders(providers)) {
    throw new Error('a provider is missing');
  }
  return { through: { providers, clock }, submitted, sent };
}

describe('deploying the converter', () => {
  it('sends the kept deploy when the chain does not have the converter', async () => {
    const { through, submitted } = chainWhere({ after: RELEASED_STATE });
    const deployed = await deployConverter(through, releasedBuild());
    expect(deployed.address).toBe(ADDRESS);
    expect(submitted).toEqual([ADDRESS]);
    expect(deployed.measurement?.paidFees).toBe('7');
  });

  it('sends nothing when the converter is already there, and uses it', async () => {
    const { through, submitted } = chainWhere({ before: RELEASED_STATE });
    const deployed = await deployConverter(through, releasedBuild());
    expect(deployed.address).toBe(ADDRESS);
    expect(deployed.measurement).toBeUndefined();
    expect(submitted).toEqual([]);
  });

  it("uses the converter somebody else's copy of the deploy put there, measuring nothing", async () => {
    const { through, submitted } = chainWhere({ after: RELEASED_STATE, byAnother: true });
    const deployed = await deployConverter(through, releasedBuild());
    expect(submitted).toEqual([ADDRESS]);
    expect(deployed.measurement).toBeUndefined();
  });

  it('uses the converter when it landed though the connection was lost as it was sent', async () => {
    const { through } = chainWhere({
      submit: () => Promise.reject(new Error('socket closed')),
      after: RELEASED_STATE,
    });
    expect((await deployConverter(through, releasedBuild())).address).toBe(ADDRESS);
  });

  it('does not wait for a wallet that never answers once it has the transaction', async () => {
    const never = () => new Promise<string>(() => undefined);
    const landed = chainWhere({ submit: never, after: RELEASED_STATE });
    expect((await deployConverter(landed.through, releasedBuild())).address).toBe(ADDRESS);
    const lost = chainWhere({ submit: never });
    await expect(deployConverter(lost.through, releasedBuild())).rejects.toThrow(/was submitted/);
  });

  it('says the converter is there when it landed and could not then be read', async () => {
    const { through } = chainWhere({ after: RELEASED_STATE, unreadableAfter: true });
    await expect(deployConverter(through, releasedBuild())).rejects.toThrow(
      /there is a contract at the converter's address .* could not be read to be checked: the indexer went away/,
    );
  });

  it('stops waiting for a deploy that was taken and never included, and says running it again is safe', async () => {
    const { through, sent } = chainWhere({});
    const refusal = String(
      await deployConverter(through, releasedBuild()).catch((e: unknown) => e),
    );
    expect(refusal).toMatch(/was submitted, and it is not known to be on the chain/);
    expect(refusal).toMatch(/\b600000\b/);
    expect(refusal).toMatch(/Running this again is safe/);
    const until = /may still land until (\S+Z)\./.exec(refusal)?.[1] ?? '';
    const [intent] = [...(sent[0]?.intents?.values() ?? [])];
    expect(until.slice(0, 19)).toBe(intent?.ttl.toISOString().slice(0, 19));
  });

  it('names what the wallet answered as the cause when the deploy never lands', async () => {
    const closed = new Error('socket closed');
    const { through } = chainWhere({ submit: () => Promise.reject(closed) });
    const refusal: unknown = await deployConverter(through, releasedBuild()).catch(
      (e: unknown) => e,
    );
    expect(String(refusal)).toMatch(/not known to be on the chain: submitTx rejected/);
    expect(causes(refusal)).toMatch(/socket closed/);
  });

  it('sends nothing when the indexer cannot say whether the converter is there', async () => {
    const firstAnswer = () => Promise.reject(new Error('no answer'));
    const { through, submitted } = chainWhere({ firstAnswer, after: RELEASED_STATE });
    await expect(deployConverter(through, releasedBuild())).rejects.toThrow(
      /did not say whether the converter is at .*no answer\. Nothing was sent/,
    );
    expect(submitted).toEqual([]);
  });

  it('says nothing was sent, and why, when the deploy could not be made ready', async () => {
    const { through, submitted } = chainWhere({
      prove: () => Promise.reject(new Error('no proof server')),
    });
    const refusal: unknown = await deployConverter(through, releasedBuild()).catch(
      (e: unknown) => e,
    );
    expect(String(refusal)).toMatch(/was not submitted: .*Nothing was sent\.$/);
    expect(causes(refusal)).toMatch(/no proof server/);
    expect(submitted).toEqual([]);
  });

  it('refuses a network the library names no converter on, sending nothing', async () => {
    const { through, submitted } = chainWhere({ networkId: 'mainnet', after: RELEASED_STATE });
    await expect(deployConverter(through, releasedBuild())).rejects.toThrow(
      /names no converter on the network "mainnet"\. Nothing was sent/,
    );
    expect(submitted).toEqual([]);
  });

  it('is for the local chain as for any network, because the library names it', () => {
    // RED WHEN the library's word for a local chain is not the one the local chain runs under.
    expect(converterOn(LOCAL_NETWORK_ID).address).toBe(ADDRESS);
  });

  it('sends the same deploy on a network the library names', async () => {
    const { through, submitted, sent } = chainWhere({
      networkId: 'preprod',
      after: RELEASED_STATE,
    });
    await deployConverter(through, releasedBuild());
    expect(submitted).toEqual([ADDRESS]);
    expect(String(sent[0])).toMatch(/network_id: "preprod"/);
  });

  it('refuses a build whose keys are not the released ones, sending nothing', async () => {
    const { through, submitted } = chainWhere({ after: RELEASED_STATE });
    await expect(deployConverter(through, releasedBuild('redeem'))).rejects.toThrow(
      /the converter built here was not sent: .*differ from the release/,
    );
    expect(submitted).toEqual([]);
  });

  it("refuses a build whose key is not the one its compiler's manifest names, sending nothing", async () => {
    const { through, submitted } = chainWhere({ after: RELEASED_STATE });
    await expect(deployConverter(through, releasedBuild('redeem', false))).rejects.toThrow(
      /wrap\.verifier/,
    );
    expect(submitted).toEqual([]);
  });

  it('refuses what the chain holds at the address when it is not the converter, before sending and after', async () => {
    const other = ContractState.deserialize(RELEASED_STATE.serialize());
    const redeem = other.operation('redeem');
    if (redeem === undefined) {
      throw new Error('the released converter has no redeem circuit');
    }
    other.setOperation('wrap', redeem);
    for (const chain of [{ before: other }, { after: other }]) {
      const { through } = chainWhere(chain);
      await expect(deployConverter(through, releasedBuild())).rejects.toThrow(
        new RegExp(`the chain holds at ${ADDRESS}: .*differ from the release`),
      );
    }
  });
});
