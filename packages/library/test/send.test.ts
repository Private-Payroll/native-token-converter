// SPDX-License-Identifier: Apache-2.0

/** What sending a request does and tells a person, wherever a try stops and whatever another tab is doing. The local
 * chain tests show the same with real proofs, a node and a wallet. */

import { inspect } from 'node:util';

import { ErrorCodes } from '@midnightntwrk/dapp-connector-api';
import { Transaction } from '@midnightntwrk/midnight-js-protocol/v9';
import { LedgerTransaction, WatchTimeoutError } from '@midnightntwrk/midnight-js-types';
import { describe, expect, it } from 'vitest';

import {
  ClosedRequest,
  ConverterError,
  DECLINED as DECLINED_CODES,
} from '../src/converter-error.js';
import type { RequestStore } from '../src/landed.js';
import { OpenRequests } from '../src/open-requests.js';
import { type ConverterRequest, redeemRequest, wrapRequest } from '../src/requests.js';
import {
  ChainMadeHere,
  type Changes,
  LOCAL,
  memoryDatabase,
  sendKept,
  shieldedTo,
  TOKEN,
  unshieldedTo,
  walletError,
} from './made-here.js';

const MAYBE_PAID =
  'This may have been paid. Try this same payment again; do not start a new one, which could pay a second time.';
const PAID_NOTHING = 'This attempt did not reach your wallet, so it paid nothing.';
const TRY_AGAIN = `${PAID_NOTHING} You can try this same payment again.`;
const NOT_FINISHED = 'We did not get a finished payment back from your wallet.';
const DECLINED = 'Your wallet did not complete this payment.';

const wrap = (): ConverterRequest =>
  wrapRequest({ networkId: LOCAL, token: TOKEN, amount: 5n, to: shieldedTo(2) });
const redeem = (): ConverterRequest =>
  redeemRequest({ networkId: LOCAL, token: TOKEN, amount: 5n, to: unshieldedTo(7) });

const newStore = (): OpenRequests => new OpenRequests(memoryDatabase());

/** What `sending` told its caller when it did not end in a record. */
async function refusalOf(sending: Promise<unknown>): Promise<ConverterError> {
  const error: unknown = await sending.then(
    () => new Error('it was sent, and should have been refused'),
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof ConverterError)) {
    throw error;
  }
  return error;
}

/** `send` on a chain changed by `changes`, and what it told. */
async function refused(changes: Changes, request = wrap(), store: RequestStore = newStore()) {
  const chain = new ChainMadeHere(changes);
  const error = await refusalOf(sendKept(chain.providers, request, store));
  return { chain, error, request, store };
}

/** A promise, and what settles it. */
function gate(): { readonly opened: Promise<void>; readonly open: () => void } {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

describe('a request that is sent', () => {
  it('answers with the record of the transaction it landed in, for a wrap and a redeem', async () => {
    for (const request of [wrap(), redeem()]) {
      const chain = new ChainMadeHere();
      const store = newStore();
      const record = await sendKept(chain.providers, request, store);
      expect(chain.taken).toHaveLength(1);
      expect(record.tx).toBe(chain.taken[0]);
      expect(await store.attempts(request)).toEqual([record.txId]);
    }
  });

  it('is saved with its id before the wallet is asked anything', async () => {
    const request = wrap();
    const store = newStore();
    let atTheWallet: readonly string[] = [];
    const chain = new ChainMadeHere({
      balance: async (tx, finish) => {
        atTheWallet = await store.attempts(request);
        return finish(tx);
      },
    });
    const record = await sendKept(chain.providers, request, store);
    expect(atTheWallet).toEqual([record.txId]);
  });

  it('is watched for until its transaction would expire', async () => {
    const chain = new ChainMadeHere();
    const before = Date.now();
    await sendKept(chain.providers, wrap());
    const [watched] = chain.waits;
    // The ledger keeps an expiry in whole seconds.
    expect(watched?.maxWaitMs).toBeGreaterThan(3_590_000 - (Date.now() - before));
    expect(watched?.maxWaitMs).toBeLessThanOrEqual(3_600_000);
  });

  it('is watched for a minute at least when the wallet took longer than the transaction lives', async () => {
    const chain = new ChainMadeHere({
      balance: async (tx, finish) => {
        await new Promise((resolve) => setTimeout(resolve, 1_100));
        return finish(tx);
      },
    });
    const config = { networkId: LOCAL, ttlSeconds: 1 };
    await sendKept({ ...chain.providers, config }, wrap());
    expect(chain.waits.map(({ maxWaitMs }) => maxWaitMs)).toEqual([60_000]);
  });

  it('has landed though the wallet never answers once it has the transaction, or answers late with an error', async () => {
    const answers = [
      () => new Promise<string>(() => undefined),
      () =>
        new Promise<string>((_, reject) => {
          setTimeout(() => {
            reject(new Error('late'));
          }, 80);
        }),
    ];
    for (const answer of answers) {
      const chain = new ChainMadeHere({
        submit: (_, take) => {
          take();
          return answer();
        },
      });
      await sendKept(chain.providers, wrap());
      expect(chain.taken).toHaveLength(1);
    }
    // RED WHEN a late rejection is nobody's: the test run ends on an unhandled one.
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
});

describe('a request that is sent again', () => {
  it('is answered as landed, and nothing is sent', async () => {
    const request = wrap();
    const store = newStore();
    const chain = new ChainMadeHere();
    const first = await sendKept(chain.providers, request, store);
    const again = await sendKept(chain.providers, request, store);
    expect(again.txHash).toBe(first.txHash);
    expect(chain.taken).toHaveLength(1);
    expect(await store.attempts(request)).toHaveLength(1);
  });

  it('is sent under a new id when the first is not known to have landed', async () => {
    const request = wrap();
    const store = newStore();
    await refused({ submit: () => Promise.reject(new Error('the node is away')) }, request, store);
    const chain = new ChainMadeHere();
    const record = await sendKept(chain.providers, request, store);
    const ids = await store.attempts(request);
    expect(ids).toHaveLength(2);
    expect(ids.at(-1)).toBe(record.txId);
    expect(chain.waits[0]).toEqual({ txId: ids[0], maxWaitMs: 5_000 });
  });

  it('still says the first may have been paid, whatever the second comes to', async () => {
    const request = wrap();
    const store = newStore();
    await refused({ submit: () => Promise.reject(new Error('the node is away')) }, request, store);
    const seconds: [Changes, string][] = [
      [{ prove: () => Promise.reject(new Error('no proof server')) }, 'not asked'],
      [{ balance: () => Promise.reject(walletError('Rejected', 'no')) }, 'asked'],
      [{ there: false }, 'not asked'],
    ];
    for (const [changes, stage] of seconds) {
      const { error } = await refused(changes, request, store);
      expect(error.stage).toBe(stage);
      expect(error.sentBefore).toBe(true);
      expect(error.message).toContain(MAYBE_PAID);
    }
  });
});

describe('a request in two tabs that share a store', () => {
  it('lands once, and both learn that it landed', async () => {
    const request = wrap();
    const store = newStore();
    const chain = new ChainMadeHere({
      submit: (_, take) => {
        if (chain.taken.length > 0) {
          return Promise.reject(new Error('the chain has this coin'));
        }
        return Promise.resolve(take());
      },
    });
    const records = await Promise.all([
      sendKept(chain.providers, request, store),
      sendKept(chain.providers, request, store),
    ]);
    expect(chain.taken).toHaveLength(1);
    expect(records[0].txHash).toBe(records[1].txHash);
    expect(await store.attempts(request)).toHaveLength(2);
  });

  it('is not called unsent by one tab when the other saved its try after this one began', async () => {
    const request = wrap();
    const store = newStore();
    // RED WHEN only the store as it was at the start is read: this tab would say nothing was sent before.
    const { error } = await refused(
      {
        balance: async () => {
          await store.save(request, 'the other tab');
          throw walletError('Rejected', 'no');
        },
      },
      request,
      store,
    );
    expect(error.sentBefore).toBe(true);
    expect(error.message).toBe(`The wallet said: no. ${MAYBE_PAID}`);
  });

  it('is answered as landed by the tab whose own try was refused, when the other landed meanwhile', async () => {
    const request = wrap();
    const store = newStore();
    const cancelled = gate();
    const chain = new ChainMadeHere();
    const refusing = {
      ...chain.providers,
      walletProvider: {
        ...chain.providers.walletProvider,
        getCoinPublicKey: () => chain.providers.walletProvider.getCoinPublicKey(),
        getEncryptionPublicKey: () => chain.providers.walletProvider.getEncryptionPublicKey(),
        balanceTx: async () => {
          await cancelled.opened;
          throw walletError('Rejected', 'no');
        },
      },
    };
    const second = sendKept(refusing, request, store);
    const first = await sendKept(chain.providers, request, store);
    cancelled.open();
    expect((await second).txHash).toBe(first.txHash);
  });

  it('is not put to the wallet by one tab once the other has replaced it', async () => {
    const request = wrap();
    const store = newStore();
    const proving = gate();
    let asked = 0;
    const slow = new ChainMadeHere({
      prove: () => proving.opened,
      balance: (tx, finish) => {
        asked += 1;
        return Promise.resolve(finish(tx));
      },
    });
    const first = refusalOf(sendKept(slow.providers, request, store));
    const { error } = await refused(
      { balance: () => Promise.reject(walletError('Rejected', 'no')) },
      request,
      store,
    );
    expect(await store.closeIfUnpaid(error)).toBe(true);
    proving.open();
    const stopped = await first;
    expect(asked).toBe(0);
    expect(stopped.stage).toBe('not asked');
    expect(stopped.sentBefore).toBe(false);
    expect(stopped.message).toBe(
      `This application has closed this payment: it was made, or it was given up for another. ${PAID_NOTHING}`,
    );
  });

  it('may be replaced by a new one only once, by the tab that closed it', async () => {
    const request = wrap();
    const store = newStore();
    const { error } = await refused(
      { balance: () => Promise.reject(walletError('Rejected', 'no')) },
      request,
      store,
    );
    const answers = await Promise.all([1, 2, 3].map(() => store.closeIfUnpaid(error)));
    expect(answers).toEqual([true, false, false]);
    expect(await store.stillOpen()).toEqual([]);
  });

  it('cannot be replaced by one tab while the other has a try of its own', async () => {
    const request = wrap();
    const store = newStore();
    const { error } = await refused(
      { balance: () => Promise.reject(walletError('Rejected', 'no')) },
      request,
      store,
    );
    await store.save(request, 'the other tab');
    expect(await store.closeIfUnpaid(error)).toBe(false);
    expect(await store.attempts(request)).toEqual(['the other tab']);
  });
});

describe('a try that never reached the wallet', () => {
  it('leaves nothing saved, and says it paid nothing', async () => {
    const { error, request, store } = await refused({
      prove: () => Promise.reject(new Error('no proof server')),
    });
    expect(error).toMatchObject({
      stage: 'not asked',
      sentBefore: false,
      txId: undefined,
      walletCode: undefined,
      again: 'same',
      message: TRY_AGAIN,
    });
    expect(error.request).toBe(request);
    expect(await store.attempts(request)).toEqual([]);
  });

  it('is one for another network than the providers', async () => {
    const { error, chain } = await refused({ networkId: 'preprod' });
    expect(error.message).toBe(
      `This payment is for the network ${LOCAL}, and this application is on preprod. ${PAID_NOTHING}`,
    );
    expect(error.again).toBe('no');
    expect(chain.taken).toEqual([]);
  });

  it("does not pass off another service's code as the wallet's", async () => {
    const chain = new ChainMadeHere();
    const publicDataProvider = {
      ...chain.providers.publicDataProvider,
      queryBlock: () => Promise.reject(walletError('ECONNREFUSED', 'the indexer is away')),
    };
    const providers = { ...chain.providers, publicDataProvider };
    const error = await refusalOf(sendKept(providers, wrap()));
    expect(error).toMatchObject({ stage: 'not asked', walletCode: undefined, message: TRY_AGAIN });
  });

  it('is one the indexer finds no converter for', async () => {
    const { error } = await refused({ there: false });
    expect(error.message).toMatch(
      /^This application's indexer finds no converter at [0-9a-f]{64} on/,
    );
    expect(error.message).toContain(TRY_AGAIN);
  });

  it('is one whose request was changed since it was made', async () => {
    const { error } = await refused({}, { ...wrap(), amount: '0' });
    expect(error.message).toMatch(/An amount is a whole number above zero/);
    expect(error.again).toBe('no');
    expect(error.stage).toBe('not asked');
  });

  it('is one the store would not save, or did not keep', async () => {
    const stores: [RequestStore, RegExp, ConverterError['again']][] = [
      [
        { attempts: () => Promise.resolve([]), save: () => Promise.reject(new Error('full')) },
        /could not save this attempt/,
        'same',
      ],
      [
        { attempts: () => Promise.resolve([]), save: () => Promise.resolve() },
        /saved this attempt and then could not find it/,
        'same',
      ],
      [
        { attempts: () => Promise.resolve([]), save: () => Promise.reject(new ClosedRequest()) },
        /has closed this payment/,
        'no',
      ],
    ];
    for (const [store, sentence, again] of stores) {
      let asked = false;
      const { error } = await refused(
        {
          balance: (tx, finish) => {
            asked = true;
            return Promise.resolve(finish(tx));
          },
        },
        wrap(),
        store,
      );
      expect(asked).toBe(false);
      expect(error.stage).toBe('not asked');
      expect(error.message).toMatch(sentence);
      expect(error.again).toBe(again);
      // An id the store may have kept and no wallet was asked about, which may therefore be removed.
      expect(error.txId).toMatch(/^[0-9a-f]{66}$/);
    }
  });
});

describe('an error that is logged', () => {
  it('holds the request to send again, and does not print who is paid', async () => {
    // RED WHEN the request is a field that a log or an error report copies.
    const { error, request } = await refused({ there: false });
    expect(error.request).toBe(request);
    const logged = `${inspect(error, { depth: 9 })}${JSON.stringify(error)}${JSON.stringify(Object.assign({}, error))}`;
    expect(logged).not.toContain(request.to);
    expect(logged).not.toContain(request.nonce);
  });
});

describe('a store that cannot be read', () => {
  const unreadable = (from: number): RequestStore => {
    const store = newStore();
    let reads = 0;
    return {
      attempts: (request) => {
        reads += 1;
        return reads >= from
          ? Promise.reject(new Error('locked'))
          : store.open(request).then(() => store.attempts(request));
      },
      save: (request, txId) => store.save(request, txId),
    };
  };

  it('stops a request before anything is built, and is never taken as empty', async () => {
    const { error, chain } = await refused({}, wrap(), unreadable(1));
    expect(chain.taken).toEqual([]);
    expect(error.stage).toBe('not asked');
    expect(error.sentBefore).toBe(true);
    expect(error.message).toBe(
      `This application could not read its own record of this payment. ${MAYBE_PAID}`,
    );
  });

  it('is never taken as empty after a failure either, whose own cause is kept', async () => {
    const no = walletError('Rejected', 'no');
    const { error } = await refused({ balance: () => Promise.reject(no) }, wrap(), unreadable(3));
    expect(error.sentBefore).toBe(true);
    expect(error.cause).toBe(no);
    expect(error.walletCode).toBe('Rejected');
  });
});

describe('a wallet that gave no finished payment', () => {
  it('and refused, or holds too little, is reported at once without a warning of a payment', async () => {
    expect(DECLINED_CODES).toEqual([ErrorCodes.Rejected, ErrorCodes.InsufficientFunds]);
    for (const code of DECLINED_CODES) {
      const answer = walletError(code, 'the reason');
      const { error, chain, store, request } = await refused({
        balance: () => Promise.reject(answer),
      });
      expect(chain.waits).toEqual([]);
      expect(error.message).toContain(DECLINED);
      expect(error.message).toContain('The wallet said: the reason.');
      expect(error.message).toMatch(/You can try this same payment again\.$/);
      expect(error.message).not.toMatch(/may have been paid|second|separate/);
      expect(error).toMatchObject({
        stage: 'asked',
        sentBefore: false,
        walletCode: code,
        again: 'same',
      });
      expect(error.cause).toBe(answer);
      expect(await store.attempts(request)).toEqual([error.txId]);
    }
  });

  it('for any other cause is told apart from a refusal, and warned that a new request is a second payment', async () => {
    for (const code of ['Disconnected', 'InternalError', undefined]) {
      const { error } = await refused({
        balance: () => Promise.reject(walletError(code, 'the reason')),
      });
      expect(error.message).toContain(NOT_FINISHED);
      expect(error.again).toBe('same');
      expect(error.message).toMatch(/a new one would be a separate payment\.$/);
      expect(error.walletCode).toBe(code);
    }
  });

  it('and answers with something that is no error of this realm is still heard', async () => {
    const answer = { code: 'Rejected', message: 'the reason' };
    const { error } = await refused({
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- wallets do.
      balance: () => Promise.reject(answer),
    });
    expect(error.walletCode).toBe('Rejected');
    expect(error.message).toBe(
      `${DECLINED} The wallet said: the reason. You can try this same payment again.`,
    );
  });

  it("is not given one of Midnight.js's own codes as its own", async () => {
    const { error } = await refused({
      balance: () => Promise.reject(new WatchTimeoutError('watchForTxData', 'id', 1)),
    });
    expect(error.walletCode).toBeUndefined();
  });

  it('is told what the payment needs: the token to wrap, the private coin to redeem', async () => {
    const short: Changes = { balance: () => Promise.reject(walletError(undefined, 'too little')) };
    const said = await Promise.all([refused(short, wrap()), refused(short, redeem())]);
    expect(
      said.map(({ error }) => /enough of the ([a-z ]+), and enough DUST/.exec(error.message)?.[1]),
    ).toEqual(['token', 'private coin']);
  });

  it('does not have its words repeated when they are too long for a person', async () => {
    const { error } = await refused({
      balance: () => Promise.reject(walletError(undefined, 'x'.repeat(201))),
    });
    expect(error.message).not.toContain('The wallet said');
  });

  it('does not warn of a payment the second time either, once the first refused try was removed', async () => {
    const request = wrap();
    const database = memoryDatabase();
    const store = new OpenRequests(database);
    const no: Changes = { balance: () => Promise.reject(walletError('Rejected', 'no')) };
    const first = await refused(no, request, store);
    await database.update(request.nonce, (entry) => ({
      request,
      closed: false,
      txIds: (entry?.txIds ?? []).filter((id) => id !== first.error.txId),
    }));
    const second = await refused(no, request, store);
    expect(second.error.sentBefore).toBe(false);
    expect(second.error.txId).not.toBe(first.error.txId);
  });
});

describe('a payment the wallet finished', () => {
  it('may have been paid when the node refuses it or is away, and says so', async () => {
    const { error, chain } = await refused({
      submit: () => Promise.reject(walletError('Rejected', 'no')),
    });
    expect(error).toMatchObject({
      stage: 'finished',
      sentBefore: false,
      walletCode: undefined,
      again: 'same',
    });
    expect(error.message).toBe(MAYBE_PAID);
    expect(chain.waits.map(({ maxWaitMs }) => maxWaitMs).at(-1)).toBe(60_000);
  });

  it('is found landed though sending it failed', async () => {
    const chain = new ChainMadeHere({
      submit: (_, take) => {
        setTimeout(take, 20);
        return Promise.reject(new Error('the connection was lost'));
      },
    });
    await sendKept(chain.providers, wrap());
    expect(chain.taken).toHaveLength(1);
  });

  it('is not known to have landed while the indexer is down', async () => {
    const { error, chain } = await refused({ indexerDown: () => true });
    expect(chain.taken).toHaveLength(1);
    expect(error.stage).toBe('finished');
    expect(error.message).toBe(MAYBE_PAID);
  });

  /** What happens to `request` when the wallet gives back `swapped` in place of the payment it was asked for. */
  async function givenBack(swapped: Changes['balance'], request = wrap()): Promise<void> {
    const { error, chain } = await refused({ ...(swapped && { balance: swapped }) }, request);
    expect(chain.taken).toEqual([]);
    expect(error.stage).toBe('finished');
    expect(error.message).toBe(
      `Your wallet gave back another payment than the one it was asked for, so it was not sent on. ${MAYBE_PAID}`,
    );
  }

  it("is not sent when it is another request's", async () => {
    const other = await sendKept(new ChainMadeHere().providers, wrap());
    await givenBack(() => Promise.resolve(other.tx));
  });

  it('is not sent when it is the same request under an id that was not saved', async () => {
    const request = wrap();
    const other = await sendKept(new ChainMadeHere().providers, request);
    await givenBack(() => Promise.resolve(other.tx), request);
  });

  it('is not sent when its call was taken out and its id kept', async () => {
    let ids: readonly string[][] = [];
    await givenBack((tx) => {
      const emptied = tx.deserialize({ v9: Transaction });
      const before = emptied.identifiers();
      const intents = [...(emptied.intents ?? [])].map(([segment, intent]) => {
        intent.actions = [];
        return [segment, intent] as const;
      });
      emptied.intents = new Map(intents);
      const bound = emptied.bind();
      ids = [before, bound.identifiers()];
      return Promise.resolve(LedgerTransaction.seal('v9', 'Finalized', bound));
    });
    expect(ids[1]).toEqual(ids[0]);
  });
});
