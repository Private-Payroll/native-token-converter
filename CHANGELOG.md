# Changelog

The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the client library
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) from its first release.

The changes before the first release are the pull requests on `main`.

## [Unreleased]

## [0.3.0] - 2026-12-31

### Added

- `OpenRequests` keeps an application's open requests by the rules that stop one payment from becoming two, over a
  `RequestDatabase` the application gives it. It takes the place of the example code in the guide.
- `ConverterError` has `again`: `same` when the same request can be sent again, `no` when the application would only
  refuse it. A store of your own rejects with `ClosedRequest` for a request it has closed, and
  with `LostRequest` for one it no longer has.

### Changed

- When an application could not save an attempt, the person is told that they can try the same payment again.

### Security

- An application that copied the store in the guide of 0.2.0 should use `OpenRequests` in its place. Once its database had
  lost a request, the copied store took the next attempt for the first one, and could let the payment be made twice.
  `OpenRequests` refuses a request it has lost.

## [0.2.0] - 2026-12-26

### Added

- `wrapRequest` and `redeemRequest` make a request from a token, an amount and one encoded address, and `send` sends it
  through an application's own Midnight.js providers. One request is one payment, however often it is sent. `landed` asks
  the chain whether a request landed, and `ConverterError` carries a sentence that can be shown to a person.
- `poolBalance` reads what the converter holds of a token. `tokenBehind` says which known token a private coin stands for,
  and `readTokenList` reads a list of tokens.
- The package carries the released converter's compiled contract and proving keys, in `converter/`, so an application does
  not compile them. It is about 10 MB to download. `converterOn` gives the address on a network and the hash that pins
  the keys.
- `converterDeploy` puts the released converter on a local chain. The library names the converter on `undeployed`,
  Midnight's id for a local chain.
- `MOST_IN_ONE_WRAP` is the most one wrap can take. A wrap above it is refused before anything is sent.

### Changed

- The library asks the application for the Midnight packages it uses, as peer dependencies: Midnight.js 6, the wallet
  SDK's address format and `@midnight-ntwrk/compact-runtime` 0.22.

### Removed

- `checkConverter`. `converterOn` gives the address without asking a chain, and `send` says when no converter is there.

### Security

- A wrap goes only to a shielded address, whose encryption key goes with it, so the coin can be found by the wallet it is
  for. The nonce is drawn by the library and never chosen by a caller.

## [0.1.0] - 2026-12-24

The first release. It is for preprod, a test network: the converter is not on mainnet and has not been audited.

### Added

- `deployState` builds the state a contract is deployed with, from its compiled contract, the verifier key of each circuit
  deployed and the authority given; a threshold below one signature is refused.
- `RELEASED_CONVERTERS` names the converter's address, the same on every network because it is the hash of the
  converter's whole deploy, and the networks it is released for: preprod, where it was deployed on 24 December 2026. `checkConverter` gives a client that address for a
  network once the client's own indexer says a contract is there; it takes a function that answers that and nothing else.
- `OWNERLESS` is the authority nobody can use, for `deployState`.

### Changed

- The converter is compiled with Compact 0.37.0 and the library runs on `@midnight-ntwrk/compact-runtime` 0.22.0, the
  versions Midnight supports on preprod and mainnet. The converter's logic is the same; its keys
  are new, because this compiler makes the circuit itself refuse to claim one coin twice. No
  converter had been deployed, so no wrapped note is affected.
- `wrappedColour` and `isWrappedNoteOf` refuse a converter address written with a `0x` prefix, as Midnight does everywhere
  else; an address is 64 hex characters.

### Removed

- `normaliseAddress` and `ADDRESS_HEX_LENGTH`: the Compact runtime now checks a contract address itself.

### Security

- The converter is deployed with no maintenance authority anyone can use: an empty committee needing one signature, set in
  the deploy itself, so no key holds it at any moment, and the ledger accepts no change to it. Its address
  is in the library's code, never in a file read at run time, and commits to all of that: the deploy it is the hash of is
  in `contracts/converter/released`, where a test checks it.

## How an entry is written

One line per change, in the words of somebody using the contract or the library: what is different
for them, not the commit subject. Each goes under `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`
or `Security`, and anything that changes what a wrap or a redemption does, or what it discloses, goes
under `Security` as well, so somebody deciding whether to upgrade does not have to infer it. An entry
names its pull request, never a person.

A new contract is a new deployment, not an upgrade: deployed with no maintenance authority, as it is
meant to be, the deployed one cannot change. An entry for a change to the contract says so, and says
what happens to notes wrapped by the one before.
