// SPDX-License-Identifier: Apache-2.0

import { configDefaults, defineConfig } from 'vitest/config';

/** Leads the library's name to its source, so that tests run it and not what `npm run build` last wrote. Vitest adds its
 * own conditions to these. */
const conditions = ['native-token-converter-source'];

export default defineConfig({
  ssr: { resolve: { conditions } },
  test: {
    include: [
      'test/**/*.test.ts',
      'contracts/*/test/**/*.test.ts',
      'packages/*/test/**/*.test.ts',
      'tools/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.ts',
    ],
    // The local chain tests start Docker containers and prove transactions,
    // which takes minutes; they run on their own, from vitest.local-chain.config.ts.
    exclude: [...configDefaults.exclude, '**/*.chain.test.ts'],
  },
});
