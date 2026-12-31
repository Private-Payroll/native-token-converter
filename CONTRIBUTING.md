# Contributing

## What gets checked

The Node version is the one in `.nvmrc`. After `npm ci`, `npm run verify` checks
the formatting, compiles the contract, builds the client library, checks that
every path this repository cites is in it, typechecks, lints, and runs the
tests. `npm run format` fixes the formatting.

A pull request runs each of those as a check of its own, so the page shows which
one failed, and three more: `keys` compiles every contract with its proving and
verifier keys, checks the local chain tests against those builds, and packs the library and installs the file in an
empty folder, `local-chain`
deploys and calls the contracts on a chain started on the runner, and `analyse`
is static analysis. `local-chain` is skipped on a pull request that changes
nothing the chain tests run, which `chain paths` reads from the changed files. A pull request that changes a dependency is also reviewed for
what that dependency brings with it.

`npm run test:local-chain` runs the local chain tests on your own machine, with
Docker running. They start their own node, indexer and proof server unless
`LOCAL_CHAIN_NODE`, `LOCAL_CHAIN_INDEXER` and `LOCAL_CHAIN_PROOF_SERVER` name
running ones, each as an http or https address with no path; the node and the
indexer are named together or not at all. `LOCAL_CHAIN_LOG_LEVEL` sets how much
the test wallet logs, `warn` unless it is set.

## Naming a change

This repository squashes a pull request with its title and description as the
commit message, so the title becomes the commit subject and is held to what a
subject line has to be when it is merged:

```
kind: what changed
```

- **kind** is one of `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`,
  `refactor`, `test`. An optional scope goes in brackets: `fix(redeem): ...`.
- What changed starts with a verb in the imperative and does not end with a
  full stop.
- The whole subject is at most 72 characters, counting the ` (#N)` the merge
  adds after it.

The branch name follows from the title: `feat: wrap a native token` belongs on
`feat/wrap-a-native-token`. A `build`, `ci` or `perf` change goes on a `chore`
branch.

A commit message here says what changed, not who changed it: no attribution
trailers, and no address belonging to a person.

## Importing the library here

Code outside `packages/library` imports the library by its name. A script that
does so runs as `tsx --conditions=native-token-converter-source`, which leads
that name to the source instead of the last build.

## Releasing the library

In one pull request, set the new version in `packages/library/package.json`, in
each workspace that depends on it and in `package-lock.json`, and move the
entries under `[Unreleased]` in `CHANGELOG.md` to a heading with that version and
the date. Merging it releases the library: the publishing workflow checks it
again, publishes it to npm with a provenance statement, and tags the commit with
`v` and the version.

A merge that leaves the version as it was publishes nothing. A published version
cannot be replaced, so a mistake is fixed by releasing the next one. If the
workflow fails, run its failed jobs again from the Actions page.

## Releasing a new version of the converter

A converter's address is the hash of its whole deploy, so the deploy is made once and kept, and every network gets that
same one. After `npm run compile:keys`, which stops at its last step because the converter differs from the released
one, `npm run make:released-deploy` keeps the new version's deploy in `contracts/converter/released`, with the
compiler's manifest that names its proving keys, and prints its address, which goes into `RELEASED_CONVERTERS` as a new entry with the `manifestHash` it also prints. A released deploy is never
edited or made again.

The library carries each released converter's build with keys, which its holders need for as long as it holds a pool. Once
the source or the compiler has moved on, this repository cannot make that build again: it is then taken from the
`converter` folder of the last published version of the library, and held to the same `manifestHash`.

## Reporting something that could lose money

Report it privately rather than in an issue, and read SECURITY.md first: this
contract is to be deployed with no maintenance authority, which makes it
immutable, so a defect found after a deployment cannot be fixed in that
deployment.
