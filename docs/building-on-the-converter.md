# Building on the converter

How to let the people who use your application turn a public Midnight token into a private coin, and turn it back, with
the `native-token-converter` package, version 0.3.0 or later.

Turning a public token into a private coin is called a wrap. Turning it back is a redeem. Read the
[README](../README.md) first: it says what the contract does and what it cannot decide for you. This page is about the
code you write.

**The converter is on preprod, a test network. It is not on mainnet and has not been audited.**

The code on this page is one small application. It is kept in `packages/library/test/guide-example.ts`, and this
repository's tests run it on a local chain with real proofs. The `./internal/` entries in the package's `exports` are for
those tests and this repository's tools: importing one from the installed package fails.

## What you need

You need Node 22 or later. For a web page, install:

```
npm install native-token-converter \
  @midnightntwrk/midnight-js-fetch-zk-config-provider \
  @midnightntwrk/midnight-js-indexer-public-data-provider \
  @midnightntwrk/midnight-js-dapp-connector-proof-provider
```

The converter's package uses your application's own copies of Midnight.js 6, the wallet SDK's address format and the
Compact runtime. npm adds any of these that are missing.

There must be one copy of each. Two copies do not recognise each other's objects, and the errors do not say why. This
command shows what you have:

```
npm ls @midnightntwrk/midnight-js-protocol @midnightntwrk/ledger-v9 @midnight-ntwrk/compact-runtime
```

Each package should show one version, with `deduped` beside every repeat.

Your application also makes Midnight.js's providers, which the examples below call `providers`:

| provider                             | what it is for                                                                        | in a web page                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `publicDataProvider`                 | your indexer                                                                          | `indexerPublicDataProvider`                                       |
| `zkConfigProvider`                   | the converter's keys                                                                  | `converterKeys`, in the next section                              |
| `proofProvider`                      | makes the proofs                                                                      | `dappConnectorProofProvider`, if the person's wallet makes proofs |
| `walletProvider`, `midnightProvider` | the person's wallet, which pays and sends                                             | `dappConnectorWalletProviders`                                    |
| `config`                             | the network's id, and `ttlSeconds`: how long a transaction may wait before it expires | you choose `ttlSeconds`; an hour is usual                         |

`dappConnectorNetwork` gives you the network's id and the addresses of the services the person's wallet uses. The
converter keeps no private state, so you need no private state provider.

The proof provider must only make proofs. One that also hands the payment to a wallet is not supported, because the
payment would reach the wallet before your application had saved it.

This version of the package works with ledger 9 and Midnight.js 6. When the network moves to a later ledger, you will need
a release of this package that supports it.

## The keys

Making a proof needs the converter's own proving keys. They are in the package, in the folder `converter/<address>`, about
45 MB on disk. A web page copies the package's `converter` folder into what it serves, and reads it like this:

```ts
import { submitTx } from '@midnightntwrk/midnight-js-contracts';
import { FetchZkConfigProvider } from '@midnightntwrk/midnight-js-fetch-zk-config-provider';

import {
  converterDeploy,
  ConverterError,
  converterOn,
  type ConverterProviders,
  type ConverterRequest,
  landed,
  type OpenRequests,
  poolBalance,
  readTokenList,
  redeemRequest,
  send,
  tokenBehind,
  wrapRequest,
} from 'native-token-converter';

/** The converter's keys, from the package's `converter/` folder served by the application at `origin`. */
export function converterKeys(origin: string, networkId: string) {
  const { address, manifestHash } = converterOn(networkId);
  return new FetchZkConfigProvider<'wrap' | 'redeem'>(`${origin}/converter/${address}/`, {
    expectedManifestHash: manifestHash,
    fetchFunc: (...args) => fetch(...args),
  });
}
```

One key is about 22 MB and is fetched for each attempt, so serve the folder with long cache times. That is safe: the
converter's address is in the path, and the files for one address never change.

A Node program can give the package's `converter/<address>` folder and the same `expectedManifestHash` to Midnight.js's
`NodeZkConfigProvider`.

`manifestHash` is written in the library's code. Midnight.js checks the compiler's list of files against it, and each key
against that list, so a changed key is refused before anything is paid. If a wrong key were ever used, the network would
refuse the proof and no money would move.

## One request is one payment

This is the rule everything else on this page follows from.

`wrapRequest` and `redeemRequest` make a request: plain data that says which token, how much and who is paid. `send` sends
it. You can send the same request again, and it is paid at most once. There is one exception we have not ruled out, a
network upgrade, which is covered below. **A new request is a new payment.**

So make the request once, when the person has decided what to pay. Keep it. The button only sends it.

### Where you keep requests

Your application keeps its open requests in a database on the device that sends them, not on a server. `send` saves to it
before it asks the wallet to pay, so a payment is never on its way without your application knowing.

Each change must be one database transaction, finished only when it would survive a crash. In a browser, use IndexedDB:

- Open each write with `{ durability: 'strict' }`, and wait for the transaction's `complete` event. Without that setting a
  browser can report a write as finished before it is safely on the disk.
- Ask the browser to keep the data, with `navigator.storage.persist()`.

If this data is lost, your application no longer knows what was sent. So wherever you offer a new payment to someone with
nothing saved, tell them to look at their wallet's history first if they have paid before.

The package's `OpenRequests` keeps your requests in that database, by the rules below. Make one with
`new OpenRequests(database)`, where `database` is a `RequestDatabase`: three functions of yours. An entry is
`{ request, txIds, closed }`, stored under its request's `nonce`.

| function                | what it does                                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get(nonce)`            | gives the entry as it is now, or `undefined`                                                                                                                 |
| `all()`                 | gives every entry                                                                                                                                            |
| `update(nonce, change)` | reads the entry, gives it to `change`, and writes what comes back, all in one transaction. If `change` throws, it writes nothing and rejects with that error |

If an entry is there and cannot be read, reject. Never answer that there is none.

These rules stop one payment from becoming two when your application is open in two tabs, or stops half way. If you keep
requests in a store of your own, it must follow them too:

- Remove a saved id only when it is the one in the error, `error.txId`, and no wallet can have finished that attempt: the
  error's `stage` is `not asked`, or its `walletCode` is `Rejected` or `InsufficientFunds`.
- Replace a request straight away only when it has no ids left. When it has some, follow the steps under
  [The person wants to change the payment](#the-person-wants-to-change-the-payment).
- Either way, close the old request first. Make the new one only if this call was the one that closed it.
- Refuse to save an attempt for a closed request, with the package's `ClosedRequest` error.
- Keep an entry for a request when it is made, and at no other time. A request with no entry later was lost, and its earlier
  attempts with it: refuse it, with the package's `LostRequest` error. Never treat it as one that was not tried.
- Close a request once it is known to be paid, and keep its ids.

### Sending

```ts
/** What the person settled on a form, made into a request once and kept. The button that pays only calls `pay`. */
export async function settle(
  store: OpenRequests,
  kind: 'wrap' | 'redeem',
  wanted: { networkId: string; token: string; amount: bigint; to: string },
): Promise<ConverterRequest> {
  const request = kind === 'wrap' ? wrapRequest(wanted) : redeemRequest(wanted);
  await store.open(request);
  return request;
}

/** Sends a kept request, and says how it went in words for a person. Pressing again sends the same one. */
export async function pay(
  providers: ConverterProviders,
  store: OpenRequests,
  request: ConverterRequest,
): Promise<{ readonly said: string; readonly error?: ConverterError }> {
  try {
    const { txHash } = await send(providers, request, store);
    await store.closePaid(request);
    return { said: `Paid in the transaction ${txHash}` };
  } catch (error) {
    if (!(error instanceof ConverterError)) {
      throw error;
    }
    return { said: error.message, error };
  }
}

/** Whether a request kept from before has landed, asked when the application starts and before it offers a new one. */
export async function isPaid(
  providers: ConverterProviders,
  store: OpenRequests,
  request: ConverterRequest,
): Promise<'paid' | 'not known'> {
  if ((await landed(providers, request, store)) === undefined) {
    return 'not known';
  }
  await store.closePaid(request);
  return 'paid';
}
```

`to` is one address, copied whole as a wallet gives it. A wrap pays a shielded address, which starts `mn_shield-addr`. A
redeem pays an unshielded address, which starts `mn_addr`. To wrap to the person's own wallet, use the `shieldedAddress` it
gives you. Never build one from two separate keys. `token` is the public token's id: 64 hex characters, as a wallet or an
indexer gives it. `amount` is in the token's smallest unit.

`settle` throws an ordinary `Error` when the token, the amount or the address cannot be used. Nothing was sent, and its
message can be shown.

If the person changes a payment they have not sent yet, close the first one with `store.close(request, [])`. Settle a new
one only if it answers true.

For a redeem, the person can ask for any amount they hold. Their wallet chooses the coins and keeps the change.

**`send` can take a long time.** It usually takes under a minute, and it says nothing until the payment is final, so show
that it is working. But it waits for as long as the wallet has not answered. It also watches a payment that does not
arrive until that payment expires, and it looks for a minute more before it reports some errors. Do not treat a long wait
as a failure. If you stop waiting, or the person closes the page, the payment may still be made: keep the request, and send
that same one again.

When your application starts, look at `stillOpen` before you offer a new payment. Ask `isPaid` about each request whose
`networkId` is the network you are on, each on its own: it throws a `ConverterError` for one it cannot look up, and that
one is still open. Offer to send again any that is not known to be paid.

## When something goes wrong

**While you do not know that a payment was made, send that same request again. Do not make a new one for it.**

If your indexer shows that it was already paid, `send` gives you the transaction it was paid in and sends nothing. If your
indexer has not caught up, the person's wallet may ask them to approve it again. That is safe: the network refuses the
second one.

When `send` cannot tell you that the payment was made, it throws a `ConverterError`. Its `message` is written for the
person paying, so show it as it is. The other fields are for your code:

| field        | what it tells you                                                                                                                                                                                                                                                                              |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stage`      | `not asked`: the wallet was not asked to pay in this attempt. `asked`: the wallet was asked and gave no finished payment back. `finished`: the wallet finished the payment, and what became of it is not known                                                                                 |
| `sentBefore` | whether there may be an earlier attempt at the same request                                                                                                                                                                                                                                    |
| `txId`       | the id this attempt saved                                                                                                                                                                                                                                                                      |
| `walletCode` | the wallet's own code, such as `Rejected`, when it gave one                                                                                                                                                                                                                                    |
| `again`      | `same`: offer to send this same request again. `no`: your application, as it is now, would refuse it again, because the request is closed or lost, was made for another network or cannot be used. When the message says it may have been paid, look for the payment before you make a new one |
| `request`    | the request, to send again                                                                                                                                                                                                                                                                     |
| `cause`      | the error underneath, for you and not for the person. A missing or changed key file shows here                                                                                                                                                                                                 |

`stage` is about this attempt only. An earlier one may still be paid, so never decide from `stage` alone to start again.

The library never says that a payment can no longer be made, because nothing on the person's device can prove it. An
indexer that is down looks the same as one that has not seen the payment yet.

### The person wants to change the payment

If they pressed Cancel in their wallet to correct an amount, or no attempt ever reached the wallet, there is a quick way.
Call `closeIfUnpaid` with the error. If the same request failed more than once, keep every error and call it with each: one
true answer is enough.

- **It answers true.** That request is closed and can never be sent. Make a new one straight away.
- **It answers false, and the entry in your database is closed.** Another window has already dealt with this payment. Show
  the person their payments, and make no new one from here.
- **It answers false, and the entry is not closed.** The first payment might still be made. Use the steps below.
- **It throws.** Your database failed, or it has lost this request. The first payment might still be made. Use the steps
  below, from the moment it threw.

The quick way is only for a wallet provider that asks the person's own wallet and nobody else. If yours also asks someone
else to pay the fee, use the steps below.

In every other case the first payment might still be made. To change the amount or the person paid:

1. Read the request's saved ids with `store.attempts(request)` and keep the answer. From that moment, wait for the time in
   your `config.ttlSeconds`, or an hour if that is longer. If your application restarts meanwhile, begin this step again.
2. Ask `isPaid`. Then look at the history in the person's wallet, once the wallet is up to date. For a redeem, look at the
   balance of the address it pays as well. If the payment is there, it was made: close the request and make no other.
3. If nothing shows it, let the person decide. Tell them that a small chance remains that the first payment is made, and
   that they would then pay twice.
4. If they want a new payment, first call `store.close(request, ids)` with the ids from step 1. Make the new request only
   if it answers true. If it answers false, another attempt was made or another window has dealt with it: look at the
   request again before you do anything.

If your database has lost the request, or fails, there are no ids to keep in step 1: wait all the same, and look in step 2 at
the wallet alone. Before a new request, ask `store.attempts(request)` once more:

- It answers with no ids: call `store.close(request, [])`, and make the new one only if that answers true.
- It answers with ids: begin again at step 1 with them.
- It rejects with `LostRequest`: there is nothing to close, and the new request can be made.
- It rejects with anything else: your database is still failing, so make no new one yet.

### What your application must not do

- **Do not take a request from a server or a link, and do not edit one.** Whoever makes a request chooses who is paid, and
  a wallet may not show it. Make each request on the device that sends it.
- **Do not send one request from two devices.** The network refuses the second, so nothing is paid twice. But the second
  device cannot learn that the first one paid, and keeps saying that the payment may have been made.
- **Do not send a request again after a network upgrade if it was made before it.** We have not shown that a request paid
  before an upgrade is still refused a second time after it. For one that is still open, use the steps above.

### Two things the library cannot check

- **A proof server that is not the person's own** sees the details of the payment. For a wrap, it learns who gets the
  private coin, which the public chain does not show. For a redeem, it sees the secret number that makes the coin unique,
  and could use it to block that one redeem. No money is lost, but that request will then never go through: follow the steps
  above and make a new one. It is better to make proofs on the person's own machine or in their wallet.
- **A wallet that sends the payment by itself,** instead of handing it back to be sent, is outside what the library can
  see. Your application still has the saved id, so sending the same request again is still safe. Do not use
  `closeIfUnpaid` with such a wallet. Use the steps above.

## Showing a coin and a pool

A private coin does not carry a name. It carries only an id, which Midnight calls its colour. To name it, compare it with
the tokens your application knows. You give that list as
`{ version: 1, networkId, tokens: [{ token, name, symbol, decimals }] }`:

```ts
/** What a private coin of type `colour` is called, and how much the converter holds of the token behind it. */
export async function describeCoin(
  { publicDataProvider, config }: Pick<ConverterProviders, 'publicDataProvider' | 'config'>,
  colour: string,
  list: unknown,
): Promise<string> {
  const { tokens } = readTokenList(list, config.networkId);
  const behind = tokenBehind(colour, tokens);
  if (behind === undefined) {
    return 'an unknown coin';
  }
  const { symbol, token } = behind.entry;
  const held = await poolBalance(publicDataProvider, config.networkId, token);
  return `wrapped ${symbol} (${token}); the converter holds ${String(held)}`;
}
```

`tokenBehind` never guesses. A coin that matches nothing on your list is unknown, and you should show it as unknown.

A name is only as true as the list it came from. Anyone can make a token called USDC, so show the token's id beside its
name.

The converter holds the public tokens that were wrapped. This is called the pool, and there is one for each token. Its
balance is public. It does not say who holds the private coins.

If you only need the coin's id, `wrappedColour` works it out without asking a chain. It takes the token's id as 32 bytes,
not as text, and the converter's address.

## The most one wrap can take

One wrap takes at most 18,446,744,073,709,551,615 of a token's smallest unit. `MOST_IN_ONE_WRAP` holds the number. What it
means depends on the token's decimals:

| decimals | the most in one wrap, in whole tokens |
| -------- | ------------------------------------- |
| 6        | 18,446,744,073,709                    |
| 8        | 184,467,440,737                       |
| 18       | 18.4                                  |

With 18 decimals people will reach it. `wrapRequest` refuses a larger amount before anything is sent, and says what the
most is. Split the amount into several requests. Each is a payment of its own.

A redeem is not held to this limit.

## Fees

Every wrap and redeem costs a fee in DUST, which comes from holding NIGHT that is registered to produce it. A private coin
produces none.

- **Someone who holds only private coins cannot redeem them.** They need some NIGHT of their own, or your application's
  wallet provider has to add DUST from someone who pays the fee for them. This package does not do that for you. When a
  wrap pays somebody else, tell the person paying before it is sent.
- **Wrapping all of your NIGHT stops the DUST you need to redeem it.** Tell people to keep some back. The library does not
  refuse it.

## Privacy

Both ends are public. For a wrap, anyone can see the token, the amount and the address that paid. It does not show who gets
the private coin. For a redeem, anyone can see the token, the amount and the address that was paid. What happens to the
coin in between is private.

- Wrapping an amount and redeeming the same amount soon after lets someone guess that the two belong together. Redeeming
  to the address that paid for the wrap links them as well.
- **Never log a stored request or send it anywhere.** It names the person a wrap is for, and the wrap itself is public. A
  `ConverterError` does not print its request, but `error.request` gives it to you, so do not log that.

## What you are trusting

- **Your indexer,** for whether a payment was made, what a pool holds and whether the converter is there. One that lies can
  make the library say a payment was made when it was not. One that hides a payment, or is far behind, makes the library
  say that it does not know. That is why you never start a new payment on the library's answer alone.
- **The page your application is served from.** It makes the request, so it chooses who is paid.
- **Whoever gave you the address.** The library checks that an address is well formed. It cannot check that it is the right
  one, and a payment to a wrong address cannot be undone. A shielded address holds two keys. The library cannot tell
  whether someone has them, or whether they belong together. If not, the person never gets the coin, and you should treat
  the money as lost.

## Calling the converter from your own contract

A contract can wrap and redeem too. `contracts/test-contracts/src/CallingContract.compact` shows how the two calls are
written, and the local chain tests run it. **Do not deploy it or copy it as it is.** It is a test: anyone can call it, take
the coin it holds, and name any contract as the converter. This package builds no such call: `wrapRequest` and
`redeemRequest` pay addresses, never contracts.

- **Fix the converter's address in your contract, and decide who may call.** Never take the converter's address from the
  caller. Check who is asking before your contract pays anyone.
- **Take the coin in the same transaction.** A contract that wraps to itself must receive the coin the converter gives
  back, or the ledger refuses the whole transaction.
- **Be able to spend it.** A contract that takes a coin and has no circuit that spends it has lost it.
- **Do not let anyone work out the nonce of a coin you will redeem.** The nonce is the number that makes a coin unique.
  `sendShielded` makes the nonce of the coin it sends from the nonce of the coin your contract holds, in a way anyone can
  repeat. If the held coin's nonce is in your contract's public state, as it is in the test contract, anyone with enough of
  the same wrapped token can redeem an identical coin first. The ledger then refuses yours, every time. Keep that nonce out
  of public state. Also let the caller redeem a part of the coin: if one amount is blocked, another still goes through.
- **Do not wrap and pay into a contract that keeps its payments private in one transaction.** The wrap is public, so it
  would show the amount, the token and who paid, right beside your contract's address. Wrap first, to a wallet, and pay in
  later.

## A local chain

A local chain starts without the converter. The package carries the released converter's own deploy, so you can put the
same contract at the same address there:

```ts
/** Puts the converter on a local chain, which starts without it. `file` is the package's `deploy` file. */
export async function standUp(providers: ConverterProviders, file: Uint8Array): Promise<string> {
  const { txHash } = await submitTx(providers, {
    unprovenTx: converterDeploy(file, providers.config),
  });
  return txHash;
}
```

`file` is `converter/<address>/deploy` in the package. The library names the converter on the network `undeployed`, which is
Midnight's id for a local chain.

## If a fault is found in the converter

Nobody can change, pause or stop the converter, and that includes us. We keep no list of who uses it, so we cannot write to
them.

If a fault is found, we can say so in this repository and in a new release of the package, and publish a new converter
beside the old one. We cannot fix or stop the old one. Depending on the fault, people who hold its coins may not be able to
get their tokens back. If they can, they redeem in the old one and wrap in the new one.

So watch this repository's releases, and give yourself a way to tell the people who use your application. If you find a
fault, please report it privately: see [SECURITY.md](../SECURITY.md).
