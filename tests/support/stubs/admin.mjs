// Stub of utils/supabase/admin for route tests; behaviour in globalThis.__admin.
const call = (name) => (...a) => globalThis.__admin[name](...a);
export const upsertProductRecord = call('upsertProductRecord');
export const upsertPriceRecord = call('upsertPriceRecord');
export const deleteProductRecord = call('deleteProductRecord');
export const deletePriceRecord = call('deletePriceRecord');
export const manageSubscriptionStatusChange = call(
  'manageSubscriptionStatusChange'
);
export const createOrRetrieveCustomer = call('createOrRetrieveCustomer');
