// SPDX-License-Identifier: Apache-2.0

/**
 * Which Compact toolchain this repository is written against, and where to get
 * it, and which node, indexer and proof server a local chain runs. Kept apart
 * from the scripts that run them so the choice can be read, and tested,
 * without compiling or starting anything.
 */

/**
 * The pinned compiler, and the only place its version is written. Each
 * compiler release emits code for one Compact runtime, so the exact runtime
 * dependency in package.json is the other half of this pin and the two move
 * together; the contract test reads both back out of the compiled output.
 *
 * A published release rather than a release candidate, because a stranger with
 * a clone has to be able to get the same compiler this was written against.
 */
export const COMPACTC_VERSION = '0.37.0';

/*
 * The three services a contract is deployed and called against on a local
 * chain, and the only place their images are written. They are the versions
 * Midnight's support matrix names for preprod and mainnet, so what passes
 * locally was checked by the ledger a real deployment meets. They move
 * together: a proof server proves for one ledger, and a node and an indexer of
 * another ledger refuse what it proves. Each is pinned by its tag and by the
 * digest its registry published for that tag, so a tag moved to other contents
 * later is refused by Docker rather than run.
 */

/** The node image, run with the development chain preset. */
export const NODE_IMAGE =
  'midnightntwrk/midnight-node:2.1.300@sha256:7d9c59e647034e7ccca254327d06275a0ec587ab6e74d27f9e4a0e8d56803aad';

/** The indexer image, run standalone against that node. */
export const INDEXER_IMAGE =
  'midnightntwrk/indexer-standalone:4.4.101@sha256:119f35db548ba1c390845f215bb1e928e73038bef7c315825aee0461bd54499d';

/** The proof server image. */
export const PROOF_SERVER_IMAGE =
  'midnightntwrk/proof-server:9.0.2@sha256:787ef99db4b4706eb14d94ad389ca45f1c09bcdf740afecb01899bfbda63dc64';

/**
 * The version a compiler reports, read from what `--version` prints. Releases
 * from 0.36 on print the commit and date they were built from after the
 * version, so the version is the first word and nothing else.
 */
export function reportedVersion(printed: string): string {
  return printed.trim().split(/\s+/)[0] ?? '';
}

/** The release asset for a machine, named the way Node names it. */
export function releaseAsset(nodePlatform: string, nodeArch: string): string {
  const cpu = nodeArch === 'arm64' ? 'aarch64' : 'x86_64';
  if (nodePlatform === 'darwin') {
    return `compactc_v${COMPACTC_VERSION}_${cpu}-darwin.zip`;
  }
  if (nodePlatform === 'linux') {
    return `compactc_v${COMPACTC_VERSION}_${cpu}-unknown-linux-musl.zip`;
  }
  throw new Error(
    `there is no pinned Compact compiler for ${nodePlatform}/${nodeArch}; ` +
      'set COMPACTC to a compiler of the pinned version instead',
  );
}

/**
 * The SHA-256 of every release asset of the pinned compiler, as the release
 * publishes them. A fetched archive is checked against its entry before it is
 * unpacked, so what runs is the release itself and not whatever answered the
 * download. Keyed by the asset's full name, which carries the version: moving
 * the pin without these moves nothing, because no asset of the new version has
 * an entry.
 */
export const COMPACTC_SHA256: Readonly<Record<string, string>> = {
  'compactc_v0.37.0_aarch64-darwin.zip':
    'dd2e0b217668badc66143f925d814bc0ab65d5860238da794c4a1e846567a6f9',
  'compactc_v0.37.0_aarch64-unknown-linux-musl.zip':
    '2bbf25b02256821893c7a027ae4af24ab6e48943c4bac9b3060b0b4dffa163d2',
  'compactc_v0.37.0_x86_64-darwin.zip':
    '4f906631367a5ecb1a69dbe37b36a08b35e9ea107ae3f631a2eab36f5dfe076d',
  'compactc_v0.37.0_x86_64-unknown-linux-musl.zip':
    '883166d4f9aff4eca22173728335d6697dc5ff00ca447892905b57d903391f27',
};

/**
 * Why a fetched archive must not be unpacked, or undefined when its digest is
 * the one the release published. An asset with no published digest here is
 * refused rather than trusted.
 */
export function digestProblem(asset: string, actual: string): string | undefined {
  const expected = COMPACTC_SHA256[asset];
  if (expected === undefined) {
    return `there is no published digest for ${asset}; add the release's digest beside the pinned version`;
  }
  if (actual !== expected) {
    return (
      `${asset} does not match the digest its release published (expected ${expected}, found ${actual}). ` +
      'It was not unpacked. Fetch it again; if it still differs, do not use it.'
    );
  }
  return undefined;
}

/** Where that asset is published. */
export function releaseUrl(asset: string): string {
  return `https://github.com/midnightntwrk/compact/releases/download/compactc-v${COMPACTC_VERSION}/${asset}`;
}

/**
 * The refusal a wrong compiler earns. A different compiler produces a contract
 * that a different runtime expects, and nothing says so until a deploy.
 */
export function wrongVersion(found: string): string {
  return (
    `this repository is written against Compact compiler ${COMPACTC_VERSION} and found ${found}. ` +
    'A contract built with another compiler expects another runtime, and nothing says so until it is deployed. ' +
    'Delete the fetched compiler and build again, or point COMPACTC at one of the pinned version.'
  );
}
