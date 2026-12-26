// SPDX-License-Identifier: Apache-2.0

/** Which converters this release of the library names, and the newest on a network. The address is the library's, never
 * a file's or a server's. */

/** One version of the converter, as a release of the library names it. */
export interface ReleasedConverter {
  /** Its address, as 64 lowercase hex characters: the hash of its whole deploy, so the same on every network and no
   * other contract's. What a later ledger did to the contract deployed there is not checked. */
  readonly address: string;
  /** The id of every network this release names it on. */
  readonly networks: readonly string[];
  /** The SHA-256 of the compiler's manifest of its build, for a Midnight.js key provider's `expectedManifestHash`. */
  readonly manifestHash: string;
}

/** Every version of the converter this release names, oldest first. */
export const RELEASED_CONVERTERS: readonly ReleasedConverter[] = Object.freeze([
  Object.freeze({
    address: '709628ee6239582e127cbf0a96469a1d066ff2e57f4d18de15dd3c7468519fa8',
    networks: Object.freeze(['preprod', 'undeployed']),
    manifestHash: 'c93e8ebbf834b5916a27ff428f888f7af764a16abb356e5deed63261ab0b9656',
  }),
]);

/** `converterOn` among `converters` rather than this release's, so the choice itself can be tested. */
export function newestOn(
  networkId: string,
  converters: readonly ReleasedConverter[],
): ReleasedConverter {
  const converter = [...converters].reverse().find((each) => each.networks.includes(networkId));
  if (converter === undefined) {
    throw new Error(
      `this release of the library names no converter on the network ${JSON.stringify(networkId)}`,
    );
  }
  return converter;
}

/**
 * The newest converter this release names on a network. It asks no chain whether the converter is there.
 *
 * @param networkId The network's id: `preprod`, or `undeployed` for a local chain.
 * @returns The converter's address, its networks and the hash that pins its keys.
 * @throws When this release names no converter on that network.
 */
export function converterOn(networkId: string): ReleasedConverter {
  return newestOn(networkId, RELEASED_CONVERTERS);
}
