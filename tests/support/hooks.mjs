// Node module-resolution hook for tests: maps the `@/` alias to the repo root
// and swaps selected modules for in-memory stubs (see tests/support/stubs).
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const stubs = {
  '@/utils/stripe/config': 'stripe-config.mjs',
  '@supabase/supabase-js': 'supabase-js.mjs',
  '@/utils/supabase/admin': 'admin.mjs'
};

let stubbed = new Set();
export async function initialize(data) {
  stubbed = new Set(data.stub);
}

export async function resolve(specifier, context, nextResolve) {
  if (stubbed.has(specifier) && stubs[specifier]) {
    return {
      url: pathToFileURL(path.join(root, 'tests/support/stubs', stubs[specifier]))
        .href,
      shortCircuit: true
    };
  }
  if (specifier.startsWith('@/')) {
    return nextResolve(
      pathToFileURL(path.join(root, specifier.slice(2) + '.ts')).href,
      context
    );
  }
  return nextResolve(specifier, context);
}
