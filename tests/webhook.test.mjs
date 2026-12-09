// Run with `pnpm test` (node --test). Needs Node >= 22.15 for module.registerHooks
// and TypeScript type stripping; external services are replaced by in-memory fakes.
import { registerHooks } from 'node:module';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dataModule = (source) =>
  `data:text/javascript,${encodeURIComponent(source)}`;

const STUBS = {
  '@/utils/stripe/config': dataModule(
    'export const stripe = globalThis.__fake.stripe;'
  ),
  '@supabase/supabase-js': dataModule(
    'export const createClient = () => globalThis.__fake.supabase;'
  )
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier])
      return { url: STUBS[specifier], format: 'module', shortCircuit: true };
    if (specifier.startsWith('@/'))
      return {
        url: pathToFileURL(`${root}${specifier.slice(2)}.ts`).href,
        shortCircuit: true
      };
    return nextResolve(specifier, context);
  }
});

// In-memory fakes, reset before every test.
let fake;
function resetFake() {
  fake = {
    constructEvent: () => {
      throw new Error('unexpected constructEvent');
    },
    subscription: null,
    errors: {}, // "table.op" -> error message returned by supabase
    ops: [], // { table, op, args, filters }
    customerUpdates: []
  };
  fake.stripe = {
    webhooks: { constructEvent: (...a) => fake.constructEvent(...a) },
    subscriptions: { retrieve: async () => fake.subscription },
    customers: {
      update: async (id, params) => fake.customerUpdates.push({ id, params })
    }
  };
  fake.supabase = {
    from(table) {
      const entry = { table, op: 'select', args: null, filters: [] };
      fake.ops.push(entry);
      const builder = {
        select: () => builder,
        single: () => builder,
        eq: (...f) => (entry.filters.push(f), builder),
        upsert: (a) => ((entry.op = 'upsert'), (entry.args = a), builder),
        update: (a) => ((entry.op = 'update'), (entry.args = a), builder),
        delete: () => ((entry.op = 'delete'), builder),
        then: (resolve, reject) => {
          const message = fake.errors[`${table}.${entry.op}`];
          const result = message
            ? { data: null, error: { message } }
            : { data: table === 'customers' ? { id: 'user-1' } : null, error: null };
          return Promise.resolve(result).then(resolve, reject);
        }
      };
      return builder;
    }
  };
  globalThis.__fake = fake;
}
resetFake();

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
const { POST } = await import(
  pathToFileURL(`${root}app/api/webhooks/route.ts`).href
);

const request = (headers = { 'stripe-signature': 'sig' }) =>
  new Request('http://localhost/api/webhooks', {
    method: 'POST',
    headers,
    body: '{}'
  });

const verified = (event) => {
  fake.constructEvent = () => event;
};

const subscriptionFixture = (overrides = {}) => ({
  id: 'sub_1',
  metadata: {},
  status: 'active',
  items: { data: [{ price: { id: 'price_1' }, quantity: 3 }] },
  cancel_at_period_end: false,
  cancel_at: null,
  canceled_at: null,
  current_period_start: 1700000000,
  current_period_end: 1702592000,
  created: 1700000000,
  ended_at: null,
  trial_start: null,
  trial_end: null,
  default_payment_method: null,
  ...overrides
});

const subscriptionEvent = (type = 'customer.subscription.updated') => ({
  type,
  data: { object: { id: 'sub_1', customer: 'cus_1' } }
});

beforeEach(resetFake);
const origLog = console.log;
console.log = () => {};
process.on('exit', () => (console.log = origLog));

test('verified event outside the tracked list is acknowledged with 200', async () => {
  verified({ type: 'invoice.paid', data: { object: {} } });
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(fake.ops.length, 0);
});

test('tracked event is handled and acknowledged with 200', async () => {
  verified({
    type: 'product.created',
    data: { object: { id: 'prod_1', active: true, name: 'P', images: [], metadata: {} } }
  });
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
  assert.equal(fake.ops[0].table, 'products');
});

test('database error in a handler returns 500 so Stripe retries', async () => {
  verified({
    type: 'product.created',
    data: { object: { id: 'prod_1', active: true, name: 'P', images: [], metadata: {} } }
  });
  fake.errors['products.upsert'] = 'boom';
  const res = await POST(request());
  assert.equal(res.status, 500);
});

test('missing signature returns 400', async () => {
  const res = await POST(request({}));
  assert.equal(res.status, 400);
});

test('failed signature verification returns 400', async () => {
  fake.constructEvent = () => {
    throw new Error('bad signature');
  };
  const res = await POST(request());
  assert.equal(res.status, 400);
});

test('subscription quantity is read from the first subscription item', async () => {
  verified(subscriptionEvent());
  fake.subscription = subscriptionFixture();
  const res = await POST(request());
  assert.equal(res.status, 200);
  const upsert = fake.ops.find((o) => o.table === 'subscriptions');
  assert.equal(upsert.args[0].quantity, 3);
});

const paymentMethod = (billing_details) => ({
  type: 'card',
  customer: 'cus_1',
  card: { brand: 'visa', last4: '4242' },
  billing_details
});
const address = {
  city: 'Paris',
  country: 'FR',
  line1: '1 Rue',
  line2: null,
  postal_code: '75001',
  state: null
};

test('billing details without a phone are still copied', async () => {
  verified(subscriptionEvent('customer.subscription.created'));
  fake.subscription = subscriptionFixture({
    default_payment_method: paymentMethod({ name: 'Ada', phone: null, address })
  });
  const res = await POST(request());
  assert.equal(res.status, 200);

  assert.equal(fake.customerUpdates.length, 1);
  const { id, params } = fake.customerUpdates[0];
  assert.equal(id, 'cus_1');
  assert.equal(params.name, 'Ada');
  assert.equal('phone' in params, false);
  assert.deepEqual(params.address, {
    city: 'Paris',
    country: 'FR',
    line1: '1 Rue',
    postal_code: '75001'
  });

  const usersUpdate = fake.ops.find((o) => o.table === 'users' && o.op === 'update');
  assert.deepEqual(usersUpdate.args.billing_address, address);
  assert.deepEqual(usersUpdate.args.payment_method, {
    brand: 'visa',
    last4: '4242'
  });
});

test('billing details without an address write nothing', async () => {
  verified(subscriptionEvent('customer.subscription.created'));
  fake.subscription = subscriptionFixture({
    default_payment_method: paymentMethod({ name: 'Ada', phone: '1', address: null })
  });
  const res = await POST(request());
  assert.equal(res.status, 200);
  assert.equal(fake.customerUpdates.length, 0);
  assert.equal(fake.ops.some((o) => o.table === 'users'), false);
});
