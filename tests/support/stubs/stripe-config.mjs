// Fake Stripe client; tests set globalThis.__stripe before importing code.
export const stripe = {
  webhooks: {
    constructEvent: (...a) => globalThis.__stripe.constructEvent(...a)
  },
  subscriptions: {
    retrieve: (...a) => globalThis.__stripe.retrieveSubscription(...a)
  },
  customers: { update: (...a) => globalThis.__stripe.updateCustomer(...a) }
};
