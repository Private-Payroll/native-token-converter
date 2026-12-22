# Changelog

The format is [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the client library
follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html) from its first release.

There has not been a release yet. The library in `packages/library` is marked private and nothing has
been published, so this file starts here rather than with a history of releases that did not happen.
The changes before it are the pull requests on `main`.

## [Unreleased]

### Added

- `deployState` builds the state a contract is deployed with, from its compiled contract, the verifier key of each circuit
  deployed and the authority given; a threshold below one signature is refused.
- `checkConverter` tells a client whether the contract at the converter's address on a network is the converter this
  release names, held so that no key can change it; `OWNERLESS` and `RELEASED_CONVERTERS` are what it checks against.

### Changed

- The converter is compiled with Compact 0.37.0 and the library runs on `@midnight-ntwrk/compact-runtime` 0.22.0, the
  versions Midnight supports on preprod and mainnet. The converter's logic is the same; its keys, and so the digest in
  `RELEASED_CONVERTERS`, are new, because this compiler makes the circuit itself refuse to claim one coin twice. No
  converter had been deployed, so no wrapped note is affected.
- `wrappedColour` and `isWrappedNoteOf` refuse a converter address written with a `0x` prefix, as Midnight does everywhere
  else; an address is 64 hex characters.

### Removed

- `normaliseAddress` and `ADDRESS_HEX_LENGTH`: the Compact runtime now checks a contract address itself.

### Security

- The converter is deployed with no maintenance authority anyone can use: an empty committee needing one signature, set in
  the deploy itself, so no key holds it at any moment, and the ledger accepts no change to it. Its address on each network
  and the digest of its deploy state are in the library's code, never in a file read at run time.

## How an entry is written

One line per change, in the words of somebody using the contract or the library: what is different
for them, not the commit subject. Each goes under `Added`, `Changed`, `Deprecated`, `Removed`, `Fixed`
or `Security`, and anything that changes what a wrap or a redemption does, or what it discloses, goes
under `Security` as well, so somebody deciding whether to upgrade does not have to infer it. An entry
names its pull request, never a person.

A new contract is a new deployment, not an upgrade: deployed with no maintenance authority, as it is
meant to be, the deployed one cannot change. An entry for a change to the contract says so, and says
what happens to notes wrapped by the one before.
