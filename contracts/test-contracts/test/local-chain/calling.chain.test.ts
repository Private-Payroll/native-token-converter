// SPDX-License-Identifier: Apache-2.0

// A contract calling the converter on a real chain: what it may take, hold and redeem, and what is
// refused, each read back afterwards so that a refusal that left something behind would show.

import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { encodeContractAddress, encodeUserAddress, toHex } from '@midnight-ntwrk/compact-runtime';
import {
  ScopedTransactionIdentityMismatchError,
  TxNotWellFormedError,
  ZswapOutputResolutionError,
  withContractScopedTransaction,
  type Ledger9ContractProviders,
  type Ledger9TransactionContext,
} from '@midnightntwrk/midnight-js-contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keyedBuild } from '@native-token-converter/toolchain/keyed-builds';
import {
  call,
  compiledContract,
  contractBalances,
  contractProviders,
  contractState,
  deploy,
  importCompiledModule,
  type Deployed,
} from '@native-token-converter/local-chain/contracts';
import { OWNERLESS } from '../../../../packages/library/src/released-converter.js';
import { NIGHT, shieldedCoinInfo, type Holdings } from '@native-token-converter/local-chain/wallet';
import {
  CONVERTER_BUILD,
  converterOnChain,
  errorMessages,
  type Converter,
} from '../../../converter/test/local-chain/converter-on-chain.js';

type CallerModule = typeof import('../../managed-keys/CallingContract/contract/index.js');
type Caller = import('../../managed-keys/CallingContract/contract/index.js').Contract<undefined>;

const CALLER_BUILD = keyedBuild(join(import.meta.dirname, '..', '..'), 'CallingContract');

/**
 * Which of the chain's genesis wallets pays. Every chain test file takes its
 * own, so no two spend the same coins.
 */
const GENESIS_WALLET = 2;

/** How much NIGHT each flow wraps and redeems, in its smallest unit. */
const AMOUNT = 1_000_000n;
const BACKING = Buffer.from(NIGHT, 'hex');

const on = converterOnChain(GENESIS_WALLET);
let callerModule: CallerModule;
const refusals: string[] = [];

beforeAll(async () => {
  callerModule = await importCompiledModule<CallerModule>(CALLER_BUILD);
});

afterAll(() => {
  console.log(`\nrefusals, as each was given\n${refusals.join('\n')}\n`);
});

/** A contract as a circuit takes a reference to it. */
const reference = (address: string): { bytes: Uint8Array } => ({
  bytes: encodeContractAddress(address),
});
const nonce = (): Uint8Array => randomBytes(32);
const night = (holdings: Holdings): bigint => holdings.unshielded[NIGHT] ?? 0n;
/** The wallet's user address, as the calling contract's `to` takes it. */
const userAddress = (): { bytes: Uint8Array } => ({
  bytes: encodeUserAddress(on.wallet.unshieldedAddress),
});

/** A calling contract deployed for one test, holding nothing, able to call the converter. */
async function freshCaller(): Promise<Deployed<Caller>> {
  const callees = [{ address: on.converter.address, buildDirectory: CONVERTER_BUILD }];
  return on.measured(
    deploy(
      contractProviders(on.wallet, on.chain.configuration, CALLER_BUILD, { callees }),
      compiledContract<Caller>('CallingContract', callerModule.Contract, CALLER_BUILD),
      OWNERLESS,
    ),
  );
}

async function heldBy(
  caller: Deployed<Caller>,
): Promise<{ readonly color: Uint8Array; readonly value: bigint } | undefined> {
  const state = callerModule.ledger(await contractState(caller.through, caller.address));
  return state.holding ? state.coins.lookup(state.heldNonce) : undefined;
}

async function nightOf(caller: Deployed<Caller>): Promise<bigint> {
  return (await contractBalances(caller.through, caller.address))[NIGHT] ?? 0n;
}

/** What refused `attempt`: the error, and every message in it and its causes, kept for the summary. */
async function refusal(
  what: string,
  attempt: Promise<unknown>,
): Promise<{ readonly error: unknown; readonly text: string }> {
  try {
    await attempt;
  } catch (error) {
    const text = errorMessages(error);
    refusals.push(`${what}\n  ${text}`);
    return { error, text };
  }
  throw new Error(`${what} was accepted, and should have been refused`);
}

async function walletNight(): Promise<bigint> {
  return night(await on.wallet.holdings());
}

function walletNightIs(amount: bigint): Promise<Holdings> {
  return on.wallet.waitFor(`${String(amount)} NIGHT`, (held) => night(held) === amount);
}

async function walletCoinsOf(colour: string): Promise<number> {
  const held = await on.wallet.holdings();
  return held.shieldedCoins.filter((each) => each.colour === colour).length;
}

/** A calling contract deployed for one test, holding a coin of AMOUNT it had the converter mint to it. */
async function callerHoldingACoin(): Promise<Deployed<Caller>> {
  const caller = await freshCaller();
  await on.measured(
    call(caller, 'wrapToSelf', [reference(on.converter.address), BACKING, AMOUNT, nonce()]),
  );
  expect((await heldBy(caller))?.value).toBe(AMOUNT);
  return caller;
}

describe('a contract the converter mints to', () => {
  it('wraps public tokens to itself and keeps the minted coin, which is of the pool colour', async () => {
    const caller = await freshCaller();
    const nightBefore = await walletNight();
    const poolBefore = await on.pool(BACKING);
    await on.measured(
      call(caller, 'wrapToSelf', [reference(on.converter.address), BACKING, AMOUNT, nonce()]),
    );

    const held = await heldBy(caller);
    expect(toHex(held?.color ?? new Uint8Array())).toBe(on.colourOf(BACKING));
    expect(held?.value).toBe(AMOUNT);
    expect(await on.pool(BACKING)).toBe(poolBefore + AMOUNT);
    await walletNightIs(nightBefore - AMOUNT);
  });

  it('is refused a mint to itself that it does not claim, and nothing moves', async () => {
    const caller = await freshCaller();
    const nightBefore = await walletNight();
    const poolBefore = await on.pool(BACKING);
    const { error, text } = await refusal(
      'a mint to the calling contract that it does not claim',
      call(caller, 'wrapToSelfUnclaimed', [
        reference(on.converter.address),
        BACKING,
        AMOUNT,
        nonce(),
      ]),
    );
    // Midnight.js refuses this before anything is proved, so the node's own verdict is not measured here.
    expect(error).toBeInstanceOf(ZswapOutputResolutionError);
    expect(text).toMatch(/must be claimed as received by that contract/);

    expect(await heldBy(caller)).toBeUndefined();
    expect(await on.pool(BACKING)).toBe(poolBefore);
    expect(await walletNight()).toBe(nightBefore);
  });
});

describe('a coin the wallet gives the contract', () => {
  it('is taken and kept in a call of its own, and redeemed through the contract', async () => {
    const caller = await freshCaller();
    const colour = on.colourOf(BACKING);
    const coinsBefore = await walletCoinsOf(colour);
    const coin = await on.wrapToWallet(BACKING, AMOUNT);
    const nightBefore = await walletNight();
    await on.measured(call(caller, 'deposit', [shieldedCoinInfo(coin)]));

    expect(toHex((await heldBy(caller))?.color ?? new Uint8Array())).toBe(colour);
    await on.wallet.waitFor('the given coin gone from the wallet', (held) =>
      held.shieldedCoins.every((each) => each.nonce !== coin.nonce),
    );

    const poolBefore = await on.pool(BACKING);
    await on.measured(
      call(caller, 'redeemHeld', [
        reference(on.converter.address),
        reference(on.converter.address),
        BACKING,
        userAddress(),
      ]),
    );
    expect(await heldBy(caller)).toBeUndefined();
    expect(await on.pool(BACKING)).toBe(poolBefore - AMOUNT);
    await walletNightIs(nightBefore + AMOUNT);
    expect(await walletCoinsOf(colour)).toBe(coinsBefore);
  });

  it('cannot be minted to the wallet and taken by the contract in one transaction', async () => {
    const caller = await freshCaller();
    const converter = on.converter;
    const poolBefore = await on.pool(BACKING);
    const { error } = await refusal(
      'wrap to the wallet, then deposit that coin, in one transaction',
      // The harness holds providers for any circuit; a scope wants them for one.
      withContractScopedTransaction<Converter, 'wrap'>(
        converter.through.providers as Ledger9ContractProviders<Converter, 'wrap'>,
        async (scope) => {
          const wrapped = await converter.callTx.wrap(
            scope,
            BACKING,
            AMOUNT,
            on.toWallet(),
            nonce(),
          );
          // A scope is typed to one contract; the cast shows what Midnight.js does with a second at run time.
          const sameScope = scope as unknown as Ledger9TransactionContext<Caller, 'deposit'>;
          await caller.callTx.deposit(sameScope, wrapped.private.result);
        },
      ),
    );
    expect(error).toBeInstanceOf(ScopedTransactionIdentityMismatchError);
    expect(await on.pool(BACKING)).toBe(poolBefore);
  });
});

describe('a contract that holds a coin, redeeming it through the converter', () => {
  it('sends the coin it holds to the converter and redeems it to a user address', async () => {
    const colour = on.colourOf(BACKING);
    const coinsBefore = await walletCoinsOf(colour);
    const caller = await callerHoldingACoin();
    const nightBefore = await walletNight();
    const poolBefore = await on.pool(BACKING);
    await on.measured(
      call(caller, 'redeemHeld', [
        reference(on.converter.address),
        reference(on.converter.address),
        BACKING,
        userAddress(),
      ]),
    );

    expect(await heldBy(caller)).toBeUndefined();
    expect(await on.pool(BACKING)).toBe(poolBefore - AMOUNT);
    await walletNightIs(nightBefore + AMOUNT);
    expect(await walletCoinsOf(colour)).toBe(coinsBefore);
  });

  it('redeems a coin it holds with itself as the payee and receives the payout in the same call', async () => {
    const colour = on.colourOf(BACKING);
    const coinsBefore = await walletCoinsOf(colour);
    const caller = await callerHoldingACoin();
    const nightBefore = await walletNight();
    const poolBefore = await on.pool(BACKING);
    await on.measured(
      call(caller, 'redeemHeldToSelf', [
        reference(on.converter.address),
        reference(on.converter.address),
        BACKING,
      ]),
    );

    expect(await heldBy(caller)).toBeUndefined();
    expect(await on.pool(BACKING)).toBe(poolBefore - AMOUNT);
    expect(await nightOf(caller)).toBe(AMOUNT);
    expect(await walletNight()).toBe(nightBefore);
    expect(await walletCoinsOf(colour)).toBe(coinsBefore);
  });

  it('is refused a payout to itself that it does not receive, and keeps its coin and the pool its backing', async () => {
    const caller = await callerHoldingACoin();
    const poolBefore = await on.pool(BACKING);
    const { error, text } = await refusal(
      'a payout to the calling contract that it does not receive',
      call(caller, 'redeemHeldToSelfUnreceived', [
        reference(on.converter.address),
        reference(on.converter.address),
        BACKING,
      ]),
    );
    // No contract in the transaction receives this payment. The ledger's own rule refuses it, run by
    // Midnight.js before anything is proved, so the node's verdict is not measured here.
    expect(error).toBeInstanceOf(TxNotWellFormedError);
    expect(text).toMatch(/claimed_unshielded_spends is not a subset of real_unshielded_spends/);

    expect((await heldBy(caller))?.value).toBe(AMOUNT);
    expect(await on.pool(BACKING)).toBe(poolBefore);
    expect(await nightOf(caller)).toBe(0n);
  });
});
