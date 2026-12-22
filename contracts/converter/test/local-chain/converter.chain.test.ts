// SPDX-License-Identifier: Apache-2.0

// The converter on a real chain: held by nobody, wrapping NIGHT, redeeming it, and still the released
// converter afterwards. Run with `npm run test:local-chain`.

import { ProviderFailedError, submitTx } from '@midnightntwrk/midnight-js-contracts';
import { FailFallible } from '@midnightntwrk/midnight-js-types';
import { describe, expect, it } from 'vitest';
import { call, deployTransaction } from '@native-token-converter/local-chain/contracts';
import { NIGHT, shieldedCoinInfo, type Holdings } from '@native-token-converter/local-chain/wallet';
import { releasedDeploy } from '@native-token-converter/toolchain/released-deploy';
import { RELEASED_CONVERTERS } from '../../../../packages/library/src/released-converter.js';
import { converterOnChain, errorMessages } from './converter-on-chain.js';

/** Which of the chain's genesis wallets pays. Every chain test file takes its own, so no two spend the same coins. */
const GENESIS_WALLET = 0;

/** How much NIGHT is wrapped and redeemed, in its smallest unit. */
const AMOUNT = 1_000_000n;
const BACKING = Buffer.from(NIGHT, 'hex');

const on = converterOnChain(GENESIS_WALLET);

const night = (holdings: Holdings): bigint => holdings.unshielded[NIGHT] ?? 0n;

/** How many coins of the NIGHT pool's colour the wallet holds, synced to the chain's tip. */
async function coinsOfPool(): Promise<number> {
  const colour = on.colourOf(BACKING);
  const held = await on.wallet.holdings();
  return held.shieldedCoins.filter((each) => each.colour === colour).length;
}

describe('the converter on a local chain', () => {
  it('is deployed held by nobody: no key in its committee, one signature needed, never changed', async () => {
    expect(await on.authority()).toEqual({ committee: 0, threshold: 1, counter: 0n });
    expect(await on.problems()).toEqual([]);
  });

  it('is at the address the library releases, whose kept deploy put it there', () => {
    expect(on.converter.address).toBe(RELEASED_CONVERTERS.at(-1)?.address);
  });

  it('is used, and nothing is sent, when its deployment is run again', async () => {
    const again = await on.runDeployment();
    expect(again.address).toBe(on.converter.address);
    expect(again.measurement).toBeUndefined();
    expect(again.through.clock.submittedAt).toBeUndefined();
  });

  it('is not made a second time by the same deploy sent again, which the chain refuses', async () => {
    const { providers } = on.converter.through;
    const { address } = on.converter;
    const second = await submitTx(providers, {
      unprovenTx: deployTransaction(releasedDeploy(address), providers.config),
    });
    expect(second.status).toBe(FailFallible);
    expect(await on.problems()).toEqual([]);
  });

  it('refuses a change signed by a key outside its committee, and is still held by nobody', async () => {
    const refusal: unknown = await on.changeWithAKeyOutsideItsCommittee().catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(ProviderFailedError);
    // The node's code for a key that is not in the committee, so a submission that never reached the
    // node does not pass for its refusal.
    expect(errorMessages(refusal)).toMatch(/Custom error: 134\b/);
    expect(await on.authority()).toEqual({ committee: 0, threshold: 1, counter: 0n });
  });

  it('is not deployed by the deploy for every other contract, which sends nothing', async () => {
    await expect(on.deployThroughTheGeneralDeploy()).rejects.toThrow(/only by deployConverter/);
  });

  it('takes the NIGHT it wraps into its pool and mints a coin of the pool colour, which the wallet finds', async () => {
    const nightBefore = night(await on.wallet.holdings());
    const poolBefore = await on.pool(BACKING);

    const coin = await on.wrapToWallet(BACKING, AMOUNT);

    expect(coin.value).toBe(AMOUNT);
    expect(await on.pool(BACKING)).toBe(poolBefore + AMOUNT);
    await on.wallet.waitFor(
      `${String(nightBefore - AMOUNT)} NIGHT`,
      (held) => night(held) === nightBefore - AMOUNT,
    );
  });

  it('redeems a coin of the pool colour for the NIGHT it is worth, paid to the wallet', async () => {
    const nightBefore = night(await on.wallet.holdings());
    const coinsBefore = await coinsOfPool();
    const coin = await on.wrapToWallet(BACKING, AMOUNT);
    const poolBefore = await on.pool(BACKING);

    await on.measured(call(on.converter, 'redeem', [BACKING, shieldedCoinInfo(coin), on.toUser()]));

    expect(await on.pool(BACKING)).toBe(poolBefore - AMOUNT);
    await on.wallet.waitFor(
      `${String(nightBefore)} NIGHT again`,
      (held) => night(held) === nightBefore,
    );
    // The wallet ends with as many coins of the pool colour as it held before
    // the wrap: the redeem paid none back to it.
    expect(await coinsOfPool()).toBe(coinsBefore);
  });

  it('is still the converter the library releases after it has wrapped and redeemed', async () => {
    expect(await on.problems()).toEqual([]);
  });
});
