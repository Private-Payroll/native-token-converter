// SPDX-License-Identifier: Apache-2.0

// An application using the library on a real chain, written as the example is: it serves the package's own converter
// folder to itself, proves with the keys in it, and pays with a wallet. Then everything that can stop a payment does.

import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, normalize, resolve } from 'node:path';
import { httpClientProofProvider } from '@midnightntwrk/midnight-js-http-client-proof-provider';
import { indexerPublicDataProvider } from '@midnightntwrk/midnight-js-indexer-public-data-provider';
import {
  createLedger9MidnightProvider,
  createLedger9WalletProvider,
} from '@midnightntwrk/midnight-js-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emptyWallet, NIGHT, type LocalWallet } from '@native-token-converter/local-chain/wallet';
import { ConverterError } from '../../../../packages/library/src/converter-error.js';
import { landed } from '../../../../packages/library/src/landed.js';
import { converterOn } from '../../../../packages/library/src/released-converter.js';
import {
  redeemRequest,
  wrapRequest,
  type ConverterRequest,
} from '../../../../packages/library/src/requests.js';
import { send, type ConverterProviders } from '../../../../packages/library/src/send.js';
import {
  OpenRequests,
  converterKeys,
  describeCoin,
  isPaid,
  pay,
  settle,
  standUp,
} from '../../../../packages/library/test/guide-example.js';
import { memoryDatabase } from '../../../../packages/library/test/made-here.js';
import {
  converterOnChain,
  errorMessages,
  shieldedAddressOf,
  type ConverterOnChain,
} from './converter-on-chain.js';

/** Which of the chain's genesis wallets pays: the converter's own chain test uses it too, and files run one at a time. */
const GENESIS_WALLET = 0;
const PACKAGE = resolve(import.meta.dirname, '../../../../packages/library');
const BACKING = Buffer.from(NIGHT, 'hex');
const MAYBE_PAID = /This may have been paid\. Try this same payment again; do not start a new one/;

/** The node's code for a coin the chain already holds, so no other failure passes for its refusal of a repeat. */
const ALREADY_THERE = /Custom error: 240\b/;

/** Every refusal, as a person was told it, printed once the tests have run. */
const told: string[] = [];
let server: Server;
let origin: string;
/** Paths served with one byte changed. */
const changedPaths = new Set<string>();
/** Which of them were asked for. */
const servedChanged = new Set<string>();
let second: LocalWallet;

/** The application's providers, with `wallet` paying and the keys read from the package's own folder. */
function providersFor(wallet: Pick<LocalWallet, 'walletProvider' | 'midnightProvider'>) {
  const { configuration } = on.chain;
  const zkConfigProvider = converterKeys(origin, configuration.networkId);
  return {
    config: { networkId: configuration.networkId, ttlSeconds: 3600 },
    publicDataProvider: indexerPublicDataProvider({
      queryURL: configuration.indexer,
      subscriptionURL: configuration.indexerWS,
    }),
    zkConfigProvider,
    proofProvider: httpClientProofProvider({ url: configuration.proofServer, zkConfigProvider }),
    walletProvider: wallet.walletProvider,
    midnightProvider: wallet.midnightProvider,
  } satisfies ConverterProviders;
}

async function serve(): Promise<void> {
  server = createServer((request, response) => {
    const path = normalize(new URL(request.url ?? '/', 'http://localhost').pathname);
    try {
      const bytes = readFileSync(join(PACKAGE, path));
      if (changedPaths.has(path)) {
        servedChanged.add(path);
        bytes.writeUInt8((bytes[0] ?? 0) ^ 1, 0);
      }
      response.end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

/** Puts the converter on a chain that starts without it, from the file the package carries. */
async function standUpFirst(chain: ConverterOnChain): Promise<void> {
  await serve();
  const { address } = converterOn(chain.chain.configuration.networkId);
  const providers = providersFor(chain.wallet);
  if ((await providers.publicDataProvider.queryContractState(address)) === null) {
    await standUp(providers, readFileSync(join(PACKAGE, 'converter', address, 'deploy')));
  }
}

const on = converterOnChain(GENESIS_WALLET, standUpFirst);

beforeAll(async () => {
  second = await emptyWallet(on.chain.configuration);
});
afterAll(async () => {
  console.log(`\nwhat a person was told\n${told.join('\n')}\n`);
  server.close();
  await second.stop();
});

const newStore = (): OpenRequests => new OpenRequests(memoryDatabase());
const wanted = (amount: bigint, to: string) => ({
  networkId: on.chain.configuration.networkId,
  token: NIGHT,
  amount,
  to,
});
const toSecond = (): string => shieldedAddressOf(second, on.chain.configuration.networkId);
const toSelf = (amount: bigint): ConverterRequest =>
  wrapRequest(wanted(amount, on.addresses().shielded));

/** The payer's providers, counting what is handed to the node. */
function counted() {
  const providers = providersFor(on.wallet);
  const count = { submitted: 0 };
  const midnightProvider = createLedger9MidnightProvider((tx) => {
    count.submitted += 1;
    return providers.midnightProvider.submitTx(tx);
  });
  return { providers: { ...providers, midnightProvider }, count };
}

/** What a person was told when `sending` failed, kept for the summary. */
async function refusal(what: string, sending: Promise<unknown>): Promise<ConverterError> {
  const error: unknown = await sending.then(
    () => new Error(`${what} went through, and should not have`),
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ConverterError)) {
    throw error;
  }
  told.push(
    `${what} [${error.stage}, sent before: ${String(error.sentBefore)}]\n  ${error.message}`,
  );
  return error;
}

/** The payer's coins of the NIGHT pool, by value, largest first. */
async function coins(): Promise<bigint[]> {
  const colour = on.colourOf(BACKING);
  const { shieldedCoins } = await on.wallet.holdings();
  return shieldedCoins
    .filter((coin) => coin.colour === colour)
    .map(({ value }) => value)
    .sort((a, b) => (a < b ? 1 : -1));
}

const holding = (total: bigint) =>
  on.wallet.waitFor(
    `${String(total)} wrapped`,
    (held) => (held.shielded[on.colourOf(BACKING)] ?? 0n) === total,
  );

describe('a wrap sent by an application', () => {
  it('is found by the wallet it was for, from its one address, and fills the pool', async () => {
    const before = await on.pool(BACKING);
    const store = newStore();
    const request = await settle(store, 'wrap', wanted(1_000n, toSecond()));
    expect(await store.stillOpen()).toEqual([request]);
    const { said } = await pay(providersFor(on.wallet), store, request);
    expect(said).toMatch(/^Paid in the transaction [0-9a-f]{64}$/);
    expect(await store.stillOpen()).toEqual([]);
    const colour = on.colourOf(BACKING);
    const held = await second.waitFor('the coin', ({ shieldedCoins }) =>
      shieldedCoins.some((coin) => coin.colour === colour),
    );
    expect(held.shieldedCoins.map(({ value }) => value)).toEqual([1_000n]);
    expect(await on.pool(BACKING)).toBe(before + 1_000n);
  });

  it('is answered as landed when it is sent again, and nothing is sent', async () => {
    const { providers, count } = counted();
    const store = newStore();
    const request = toSelf(500n);
    const first = await send(providers, request, store);
    const before = await on.pool(BACKING);
    expect(await isPaid(providers, store, request)).toBe('paid');
    expect((await send(providers, request, store)).txHash).toBe(first.txHash);
    expect(count.submitted).toBe(1);
    expect(await on.pool(BACKING)).toBe(before);
  });

  it('is refused by the chain a second time from a device that does not know of the first', async () => {
    const request = toSelf(300n);
    await send(providersFor(on.wallet), request, newStore());
    const before = await on.pool(BACKING);
    const error = await refusal(
      'the same wrap from a second device',
      send(providersFor(on.wallet), request, newStore()),
    );
    expect(error.stage).toBe('finished');
    expect(error.message).toMatch(MAYBE_PAID);
    expect(errorMessages(error)).toMatch(ALREADY_THERE);
    expect(await on.pool(BACKING)).toBe(before);
  });

  it('lands once when two tabs send it at once, and both learn that it landed', async () => {
    const { providers } = counted();
    const store = newStore();
    const request = toSelf(200n);
    const before = await on.pool(BACKING);
    const records = await Promise.all([
      send(providers, request, store),
      send(providers, request, store),
    ]);
    expect(records[0].txHash).toBe(records[1].txHash);
    expect(await store.attempts(request)).toHaveLength(2);
    expect(await on.pool(BACKING)).toBe(before + 200n);
  });
});

describe('a redeem sent by an application', () => {
  it('takes part of a coin and gives the change back', async () => {
    await on.wrapToWallet(BACKING, 10_000n);
    const total = (await coins()).reduce((sum, value) => sum + value, 0n);
    const [largest = 0n] = await coins();
    const amount = largest - 1n;
    const before = await on.pool(BACKING);
    const store = newStore();
    const request = await settle(store, 'redeem', wanted(amount, on.addresses().unshielded));
    expect((await pay(providersFor(on.wallet), store, request)).said).toMatch(/^Paid/);
    await holding(total - amount);
    expect(await on.pool(BACKING)).toBe(before - amount);
  });

  it('takes more than any one coin holds', async () => {
    await on.wrapToWallet(BACKING, 4_000n);
    await on.wrapToWallet(BACKING, 4_000n);
    const held = await coins();
    const total = held.reduce((sum, value) => sum + value, 0n);
    const amount = (held[0] ?? 0n) + 1n;
    const request = redeemRequest(wanted(amount, on.addresses().unshielded));
    await send(providersFor(on.wallet), request, newStore());
    await holding(total - amount);
  });

  it('pays once when it is sent again, by a tab that knows and by a device that does not', async () => {
    await on.wrapToWallet(BACKING, 1_000n);
    const { providers, count } = counted();
    const store = newStore();
    const request = redeemRequest(wanted(400n, on.addresses().unshielded));
    const total = (await coins()).reduce((sum, value) => sum + value, 0n);
    const first = await send(providers, request, store);
    await holding(total - 400n);
    const before = await on.pool(BACKING);
    expect((await send(providers, request, store)).txHash).toBe(first.txHash);
    expect(count.submitted).toBe(1);
    const error = await refusal(
      'the same redeem from a second device',
      send(providers, request, newStore()),
    );
    expect(error.message).toMatch(MAYBE_PAID);
    expect(errorMessages(error)).toMatch(ALREADY_THERE);
    expect(await on.pool(BACKING)).toBe(before);
  });

  it('pays once when two tabs send it at once', async () => {
    await on.wrapToWallet(BACKING, 1_000n);
    await on.wrapToWallet(BACKING, 1_000n);
    const providers = providersFor(on.wallet);
    const store = newStore();
    const request = redeemRequest(wanted(300n, on.addresses().unshielded));
    const before = await on.pool(BACKING);
    const records = await Promise.all([
      send(providers, request, store),
      send(providers, request, store),
    ]);
    expect(records[0].txHash).toBe(records[1].txHash);
    expect(await store.attempts(request)).toHaveLength(2);
    expect(await on.pool(BACKING)).toBe(before - 300n);
  });

  it('is refused by a wallet with no DUST, whose owner is told why', async () => {
    const error = await refusal(
      'a redeem from a wallet with no DUST',
      send(
        providersFor(second),
        redeemRequest(wanted(100n, on.addresses().unshielded)),
        newStore(),
      ),
    );
    expect(error.stage).toBe('asked');
    expect(error.sentBefore).toBe(false);
    expect(error.message).toMatch(/The wallet said: .*dust.*DUST for the fee/i);
    expect(error.message).not.toMatch(MAYBE_PAID);
  });
});

describe('reading the converter', () => {
  it('names a coin by its token, with what the pool holds, and never guesses', async () => {
    const { networkId } = on.chain.configuration;
    const list = {
      version: 1,
      networkId,
      tokens: [{ token: NIGHT, name: 'Night', symbol: 'NIGHT', decimals: 6 }],
    };
    const providers = providersFor(on.wallet);
    const held = (await on.pools())[NIGHT] ?? 0n;
    expect(await describeCoin(providers, on.colourOf(BACKING), list)).toBe(
      `wrapped NIGHT (${NIGHT}); the converter holds ${String(held)}`,
    );
    expect(await describeCoin(providers, NIGHT, list)).toBe('an unknown coin');
  });
});

describe('a payment that something stops', () => {
  it('says it paid nothing when the keys served are not the released ones, and sends nothing', async () => {
    const { address } = converterOn(on.chain.configuration.networkId);
    for (const [folder, file] of [
      ['keys', 'wrap.prover'],
      ['compiler', 'contract-manifest.json'],
    ] as const) {
      const path = `/converter/${address}/${folder}/${file}`;
      changedPaths.add(path);
      servedChanged.clear();
      const { providers, count } = counted();
      const error = await refusal(`a changed ${file}`, send(providers, toSelf(1n), newStore()));
      changedPaths.delete(path);
      expect(error.stage).toBe('not asked');
      expect([...servedChanged]).toEqual([path]);
      expect(errorMessages(error)).toMatch(/Integrity/);
      expect(count.submitted).toBe(0);
    }
  });

  it('says it paid nothing when the store will not save it, and asks the wallet nothing', async () => {
    const { walletProvider, ...providers } = providersFor(on.wallet);
    let asked = 0;
    const counting = createLedger9WalletProvider({
      getCoinPublicKey: () => walletProvider.getCoinPublicKey(),
      getEncryptionPublicKey: () => walletProvider.getEncryptionPublicKey(),
      balanceTx: (tx, ttl) => {
        asked += 1;
        return walletProvider.balanceTx(tx, ttl);
      },
    });
    const store = newStore();
    const request = toSelf(1n);
    const full = {
      attempts: () => store.attempts(request),
      save: () => Promise.reject(new Error('full')),
    };
    const error = await refusal(
      'the store refusing',
      send({ ...providers, walletProvider: counting }, request, full),
    );
    expect(asked).toBe(0);
    expect(error.stage).toBe('not asked');
    expect(error.sentBefore).toBe(false);
  });

  it('may have paid when the wallet is closed after it signed, and the same request then pays once', async () => {
    const providers = providersFor(on.wallet);
    const closed = createLedger9MidnightProvider(() => Promise.reject(new Error('disconnected')));
    const store = newStore();
    const request = toSelf(70n);
    const before = await on.pool(BACKING);
    const error = await refusal(
      'the wallet closed after it signed',
      send({ ...providers, midnightProvider: closed }, request, store),
    );
    expect(error.stage).toBe('finished');
    expect(error.message).toMatch(MAYBE_PAID);
    expect(await on.pool(BACKING)).toBe(before);
    await send(providers, request, store);
    expect(await on.pool(BACKING)).toBe(before + 70n);
  });

  it('may have paid when the indexer goes away as it is sent, and is found landed once it is back', async () => {
    const providers = providersFor(on.wallet);
    const { publicDataProvider } = providers;
    const away = indexerPublicDataProvider({
      queryURL: 'http://127.0.0.1:9/api/v4/graphql',
      subscriptionURL: 'ws://127.0.0.1:9/api/v4/graphql/ws',
    });
    const store = newStore();
    const request = toSelf(80n);
    const before = await on.pool(BACKING);
    const goingAway = Object.create(publicDataProvider) as typeof publicDataProvider;
    goingAway.watchForTxData = (txId, options) =>
      away.watchForTxData(txId, { ...options, maxWaitMs: 60_000 });
    const error = await refusal(
      'the indexer down once it was sent',
      send({ ...providers, publicDataProvider: goingAway }, request, store),
    );
    expect(error.stage).toBe('finished');
    expect(error.message).toMatch(MAYBE_PAID);
    expect(await landed(providers, request, store)).toBeDefined();
    await send(providers, request, store);
    expect(await on.pool(BACKING)).toBe(before + 80n);
  });
});
