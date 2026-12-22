// SPDX-License-Identifier: Apache-2.0

/** Which converters this release of the library names, and the one question a client asks of a chain:
 * whether the converter is there. The address is the library's, never a file's or a server's. */

/** One version of the converter, as a release of the library names it. */
export interface ReleasedConverter {
  /** Its address, as 64 lowercase hex characters: the hash of its whole deploy, so the same on every network and no
   * other contract's. What a later ledger did to the contract deployed there is not checked. */
  readonly address: string;
  /** The id of every network this release names it on. */
  readonly networks: readonly string[];
}

/** Every version of the converter this release names, oldest first. */
export const RELEASED_CONVERTERS: readonly ReleasedConverter[] = Object.freeze([
  Object.freeze({
    address: '709628ee6239582e127cbf0a96469a1d066ff2e57f4d18de15dd3c7468519fa8',
    networks: Object.freeze(['preprod']),
  }),
]);

/** `checkConverter` against `converters` rather than this release's, so the check itself can be tested. */
export async function checkAgainst(
  networkId: string,
  isThere: (address: string) => Promise<boolean>,
  converters: readonly ReleasedConverter[],
): Promise<string> {
  const converter = [...converters].reverse().find((each) => each.networks.includes(networkId));
  if (converter === undefined) {
    throw new Error(
      `this release of the library names no converter on the network ${JSON.stringify(networkId)}`,
    );
  }
  if (!(await isThere(converter.address))) {
    throw new Error(
      `there is no contract at the converter's address ${converter.address} on ${networkId}`,
    );
  }
  return converter.address;
}

/** The newest converter's address on `networkId`; throws when none is named or `isThere` finds nothing at it. Call it
 * before wrapping: the library is trusted for the address, your indexer only for whether a contract is there. */
export function checkConverter(
  networkId: string,
  isThere: (address: string) => Promise<boolean>,
): Promise<string> {
  return checkAgainst(networkId, isThere, RELEASED_CONVERTERS);
}
