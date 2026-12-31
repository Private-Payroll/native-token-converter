// SPDX-License-Identifier: Apache-2.0

/** The tests on a local chain, which the default configuration leaves out. They prove real transactions on one shared
 * node, indexer and proof server, so one file runs at a time and each step is given minutes rather than seconds. */

import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Leads the library's name to its source, as in vitest.config.ts.
  ssr: { resolve: { conditions: ['native-token-converter-source'] } },
  test: {
    include: ['contracts/*/test/local-chain/**/*.chain.test.ts'],
    fileParallelism: false,
    testTimeout: 20 * 60_000,
    hookTimeout: 20 * 60_000,
  },
});
