import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./support/hooks.mjs', import.meta.url, {
  data: { stub: ['@/utils/stripe/config', '@/utils/supabase/admin'] }
});

process.env.STRIPE_WEBHOOK_SECRET = 'whsec_test';
const { POST } = await import('../app/api/webhooks/route.ts');

const noop = async () => {};
const setup = (event, overrides = {}) => {
  globalThis.__stripe = {
    constructEvent: (body, sig) => {
      if (sig !== 'good') throw new Error('bad signature');
      return event;
    }
  };
  globalThis.__admin = {
    upsertProductRecord: noop,
    upsertPriceRecord: noop,
    deleteProductRecord: noop,
    deletePriceRecord: noop,
    manageSubscriptionStatusChange: noop,
    ...overrides
  };
};
const request = (sig) =>
  new Request('http://localhost/api/webhooks', {
    method: 'POST',
    body: '{}',
    headers: sig ? { 'stripe-signature': sig } : {}
  });

test('valid signed event we do not track returns 200 { received: true }', async () => {
  setup({ type: 'invoice.paid', data: { object: {} } });
  const res = await POST(request('good'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
});

test('missing signature returns 400', async () => {
  setup({ type: 'invoice.paid', data: { object: {} } });
  assert.equal((await POST(request(null))).status, 400);
});

test('invalid signature returns 400, even for untracked events', async () => {
  setup({ type: 'invoice.paid', data: { object: {} } });
  assert.equal((await POST(request('forged'))).status, 400);
});

test('handled event returns 200 { received: true }', async () => {
  setup({ type: 'product.created', data: { object: { id: 'prod_1' } } });
  const res = await POST(request('good'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { received: true });
});

test('database failure returns retryable 500 without leaking details', async () => {
  setup(
    { type: 'customer.subscription.updated', data: { object: { id: 's', customer: 'c' } } },
    {
      manageSubscriptionStatusChange: async () => {
        throw new Error('secret db detail');
      }
    }
  );
  const res = await POST(request('good'));
  assert.equal(res.status, 500);
  assert.ok(!(await res.text()).includes('secret db detail'));
});
