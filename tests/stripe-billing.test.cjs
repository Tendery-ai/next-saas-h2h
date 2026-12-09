const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
const { after, beforeEach, test } = require('node:test');
const ts = require('typescript');
const Stripe = require('stripe');

// Exercise production TypeScript with node --test, without adding a runner.
// Only external I/O is replaced; Stripe's signature verification is real.
function loadTypeScript(relativePath, dependencies = {}) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true
    },
    fileName: filename
  });
  const module = { exports: {} };
  const fileRequire = createRequire(filename);
  const requireDependency = (name) =>
    Object.hasOwn(dependencies, name) ? dependencies[name] : fileRequire(name);
  new Function('require', 'module', 'exports', outputText)(
    requireDependency,
    module,
    module.exports
  );
  return module.exports;
}

const signingSecret = 'test-only-webhook-signing-secret';
const originalSecret = process.env.STRIPE_WEBHOOK_SECRET;
beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = signingSecret;
});
after(() => {
  if (originalSecret === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
  else process.env.STRIPE_WEBHOOK_SECRET = originalSecret;
});

function fixture({
  quantity = 7,
  phone = null,
  failTable,
  throwWrite = false
} = {}) {
  const writes = [];
  const customerUpdates = [];
  const retrievals = [];
  const address = {
    city: 'Berlin',
    country: 'DE',
    line1: 'Test Street 1',
    line2: null,
    postal_code: '10115',
    state: null
  };
  const paymentMethod = {
    id: 'pm_test',
    customer: 'cus_test',
    type: 'card',
    card: { brand: 'visa', last4: '4242' },
    billing_details: { name: 'Test Customer', address, phone }
  };
  const subscription = {
    id: 'sub_test',
    customer: 'cus_test',
    status: 'active',
    metadata: {},
    items: { data: [{ price: { id: 'price_test' }, quantity }] },
    default_payment_method: paymentMethod,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    current_period_start: 1700000000,
    current_period_end: 1702592000,
    created: 1700000000,
    ended_at: null,
    trial_start: null,
    trial_end: null
  };
  async function result(table) {
    if (table !== failTable) return { error: null };
    if (throwWrite) throw new Error('Database connection interrupted');
    return { error: { message: 'Database write unavailable' } };
  }
  const supabase = {
    from(table) {
      return {
        select() {
          return this;
        },
        eq() {
          return this;
        },
        async single() {
          return { data: { id: 'user_test' }, error: null };
        },
        async upsert(values) {
          writes.push({ table, values });
          return result(table);
        },
        update(values) {
          return {
            async eq(column, value) {
              writes.push({ table, values, column, value });
              return result(table);
            }
          };
        },
        delete() {
          return {
            async eq(column, value) {
              writes.push({ table, column, value, deleted: true });
              return result(table);
            }
          };
        }
      };
    }
  };
  const stripe = new Stripe('test-only-api-placeholder');
  stripe.subscriptions.retrieve = async (...args) => {
    retrievals.push(args);
    return subscription;
  };
  stripe.customers.update = async (...args) => {
    customerUpdates.push(args);
    return {};
  };
  const admin = loadTypeScript('utils/supabase/admin.ts', {
    '@/utils/helpers': loadTypeScript('utils/helpers.ts'),
    '@/utils/stripe/config': { stripe },
    '@supabase/supabase-js': { createClient: () => supabase }
  });
  const { POST } = loadTypeScript('app/api/webhooks/route.ts', {
    '@/utils/stripe/config': { stripe },
    '@/utils/supabase/admin': admin
  });
  async function send(
    type = 'customer.subscription.updated',
    object = {
      id: 'sub_test',
      customer: 'cus_test'
    },
    options = {}
  ) {
    const payload = JSON.stringify({
      id: 'evt_test',
      object: 'event',
      type,
      data: { object }
    });
    const header = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: options.secret ?? signingSecret,
      timestamp: options.timestamp
    });
    return POST(
      new Request('http://localhost/api/webhooks', {
        method: 'POST',
        headers: options.missingSignature ? {} : { 'stripe-signature': header },
        body: options.body ?? payload
      })
    );
  }
  return {
    admin,
    stripe,
    send,
    writes,
    customerUpdates,
    retrievals,
    subscription,
    paymentMethod,
    address
  };
}

test('signed untracked events receive exactly 200 { received: true }, without writes', async () => {
  const f = fixture();
  const response = await f.send('invoice.payment_succeeded', {});
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { received: true });
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.retrievals, []);
});

for (const type of ['invoice.payment_succeeded', 'product.created']) {
  test(`missing signature on ${type} is rejected without writes`, async () => {
    const f = fixture();
    assert.equal(
      (await f.send(type, {}, { missingSignature: true })).status,
      400
    );
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.retrievals, []);
  });
  test(`incorrect signature on ${type} is rejected without writes`, async () => {
    const f = fixture();
    assert.equal(
      (await f.send(type, {}, { secret: 'wrong-test-secret' })).status,
      400
    );
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.retrievals, []);
  });
}

test('a tampered signed payload is rejected without writes', async () => {
  const f = fixture();
  assert.equal(
    (await f.send('product.created', {}, { body: '{}' })).status,
    400
  );
  assert.deepEqual(f.writes, []);
});

test('a stale signature is rejected without writes', async () => {
  const f = fixture();
  assert.equal(
    (await f.send('product.created', {}, { timestamp: 1 })).status,
    400
  );
  assert.deepEqual(f.writes, []);
});

test('missing webhook secret remains a 400 without writes', async () => {
  const f = fixture();
  delete process.env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await f.send()).status, 400);
  assert.deepEqual(f.writes, []);
});

const eventWrites = [
  ['product.created', { id: 'prod_test', images: [] }, 'products'],
  ['product.updated', { id: 'prod_test', images: [] }, 'products'],
  ['product.deleted', { id: 'prod_test' }, 'products'],
  ['price.created', { id: 'price_test', product: 'prod_test' }, 'prices'],
  ['price.updated', { id: 'price_test', product: 'prod_test' }, 'prices'],
  ['price.deleted', { id: 'price_test' }, 'prices'],
  [
    'customer.subscription.created',
    { id: 'sub_test', customer: 'cus_test' },
    'subscriptions'
  ],
  [
    'customer.subscription.updated',
    { id: 'sub_test', customer: 'cus_test' },
    'subscriptions'
  ],
  [
    'customer.subscription.deleted',
    { id: 'sub_test', customer: 'cus_test' },
    'subscriptions'
  ],
  [
    'checkout.session.completed',
    {
      id: 'cs_test',
      mode: 'subscription',
      subscription: 'sub_test',
      customer: 'cus_test'
    },
    'subscriptions'
  ]
];
for (const [type, object, table] of eventWrites) {
  test(`database errors during ${type} return a retryable 500`, async () => {
    const f = fixture({ failTable: table });
    assert.equal((await f.send(type, object)).status, 500);
    assert.equal(f.writes[0].table, table);
  });
}

test('a rejected database write returns 500 rather than acknowledging success', async () => {
  const f = fixture({ failTable: 'subscriptions', throwWrite: true });
  assert.equal((await f.send()).status, 500);
});

for (const quantity of [7, 0]) {
  test(`subscription sync stores item quantity ${quantity}, not the top-level field`, async () => {
    const f = fixture({ quantity });
    // A misleading legacy field must not win over the subscription item.
    f.subscription.quantity = 999;
    assert.equal((await f.send()).status, 200);
    const row = f.writes.find((write) => write.table === 'subscriptions')
      .values[0];
    assert.equal(row.quantity, quantity);
    assert.equal(row.price_id, 'price_test');
    assert.equal(row.user_id, 'user_test');
    assert.equal(row.status, 'active');
    assert.deepEqual(f.retrievals[0], [
      'sub_test',
      { expand: ['default_payment_method'] }
    ]);
  });
}

test('absent optional item quantity is explicitly stored as null, not fabricated', async () => {
  const f = fixture();
  delete f.subscription.items.data[0].quantity;
  await f.admin.manageSubscriptionStatusChange('sub_test', 'cus_test');
  assert.equal(f.writes[0].values[0].quantity, null);
});

for (const phone of [null, '', '+49301234567']) {
  test(`checkout saves name and address when phone is ${JSON.stringify(phone)}`, async () => {
    const f = fixture({ phone });
    const response = await f.send('checkout.session.completed', {
      id: 'cs_test',
      mode: 'subscription',
      subscription: 'sub_test',
      customer: 'cus_test'
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true });
    assert.equal(f.customerUpdates.length, 1);
    assert.deepEqual(f.customerUpdates[0], [
      'cus_test',
      {
        name: 'Test Customer',
        address: f.address,
        ...(phone ? { phone } : {})
      }
    ]);
    const userWrite = f.writes.find((write) => write.table === 'users');
    assert.deepEqual(userWrite.values.billing_address, f.address);
    assert.deepEqual(userWrite.values.payment_method, f.paymentMethod.card);
    assert.equal(userWrite.column, 'id');
    assert.equal(userWrite.value, 'user_test');
  });
}

test('phone-less billing write failures return 500 after subscription upsert', async () => {
  const f = fixture({ failTable: 'users', phone: null });
  assert.equal((await f.send('customer.subscription.created')).status, 500);
  assert.deepEqual(
    f.writes.map((write) => write.table),
    ['subscriptions', 'users']
  );
});

test('subscription updates do not overwrite the customer billing profile', async () => {
  const f = fixture();
  assert.equal((await f.send()).status, 200);
  assert.deepEqual(f.customerUpdates, []);
  assert.deepEqual(
    f.writes.map((write) => write.table),
    ['subscriptions']
  );
});

test('a one-time checkout is acknowledged without creating a subscription', async () => {
  const f = fixture();
  assert.equal(
    (await f.send('checkout.session.completed', { mode: 'payment' })).status,
    200
  );
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.retrievals, []);
});

test('sync persists Stripe status rather than unconditionally activating the subscription', async () => {
  const f = fixture();
  f.subscription.status = 'canceled';
  await f.send('customer.subscription.deleted');
  assert.equal(f.writes[0].values[0].status, 'canceled');
});
