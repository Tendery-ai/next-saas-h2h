import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./support/hooks.mjs', import.meta.url, {
  data: { stub: ['@/utils/stripe/config', '@supabase/supabase-js'] }
});

const { buildBillingUpdate, getSubscriptionQuantity } = await import(
  '../utils/supabase/billing.ts'
);
const { manageSubscriptionStatusChange } = await import(
  '../utils/supabase/admin.ts'
);

const address = { line1: '1 Main St', city: 'Paris', country: 'FR' };

test('buildBillingUpdate copies name and address without a phone', () => {
  const update = buildBillingUpdate({ name: 'Ada', phone: null, address });
  assert.deepEqual(update, { name: 'Ada', address });
  assert.ok(!('phone' in update));
});

test('buildBillingUpdate copies each field independently', () => {
  assert.deepEqual(
    buildBillingUpdate({ name: null, phone: '+33123', address: null }),
    { phone: '+33123' }
  );
  assert.deepEqual(
    buildBillingUpdate({ name: '', phone: '', address: null }),
    {}
  );
});

test('getSubscriptionQuantity prefers items.data[0].quantity', () => {
  assert.equal(
    getSubscriptionQuantity({ items: { data: [{ quantity: 5 }] } }),
    5
  );
  assert.equal(
    getSubscriptionQuantity({ items: { data: [{ quantity: 1 }] }, quantity: 9 }),
    1
  );
});

test('getSubscriptionQuantity falls back to top-level, then null', () => {
  assert.equal(
    getSubscriptionQuantity({ items: { data: [{}] }, quantity: 4 }),
    4
  );
  assert.equal(getSubscriptionQuantity({ items: { data: [{}] } }), null);
  assert.equal(getSubscriptionQuantity({ items: { data: [] } }), null);
});

const makeSubscription = (billing_details) => ({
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
  default_payment_method: {
    customer: 'cus_1',
    type: 'card',
    card: { brand: 'visa', last4: '4242' },
    billing_details
  }
});

const setup = (subscription) => {
  const stripeUpdates = [];
  globalThis.__db = { calls: [] };
  globalThis.__stripe = {
    retrieveSubscription: async () => subscription,
    updateCustomer: async (id, update) => {
      stripeUpdates.push({ id, update });
    }
  };
  return stripeUpdates;
};

test('subscription sync stores seat quantity from items.data[0]', async () => {
  setup(makeSubscription({ name: null, phone: null, address: null }));
  await manageSubscriptionStatusChange('sub_1', 'cus_1', false);
  const upsert = globalThis.__db.calls.find((c) => c.op === 'upsert');
  assert.equal(upsert.rows[0].quantity, 3);
});

test('new subscription without phone still saves name and address', async () => {
  const stripeUpdates = setup(
    makeSubscription({ name: 'Ada', phone: null, address })
  );
  await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
  assert.deepEqual(stripeUpdates, [
    { id: 'cus_1', update: { name: 'Ada', address } }
  ]);
  const users = globalThis.__db.calls.find((c) => c.table === 'users');
  assert.equal(users.values.full_name, 'Ada');
  assert.deepEqual(users.values.billing_address, address);
});

test('no billing details: no Stripe update, users row not blanked', async () => {
  const stripeUpdates = setup(
    makeSubscription({ name: null, phone: null, address: null })
  );
  await manageSubscriptionStatusChange('sub_1', 'cus_1', true);
  assert.equal(stripeUpdates.length, 0);
  const users = globalThis.__db.calls.find((c) => c.table === 'users');
  assert.ok(!('full_name' in users.values));
  assert.ok(!('billing_address' in users.values));
  assert.ok('payment_method' in users.values);
});

test('database failure on subscription save throws (so webhook can 500)', async () => {
  setup(makeSubscription({ name: 'Ada', phone: null, address }));
  globalThis.__db.upsertError = { message: 'boom' };
  await assert.rejects(manageSubscriptionStatusChange('sub_1', 'cus_1', true));
});
