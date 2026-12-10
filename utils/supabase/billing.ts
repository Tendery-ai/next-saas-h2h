import type Stripe from 'stripe';

/**
 * Builds the Stripe customer update from a payment method's billing details.
 * Each field is copied independently; missing (empty) fields are left out so
 * they never overwrite existing customer data with blanks.
 */
export const buildBillingUpdate = (
  billing_details: Pick<
    Stripe.PaymentMethod.BillingDetails,
    'name' | 'phone' | 'address'
  >
) => {
  const { name, phone, address } = billing_details;
  const update: Stripe.CustomerUpdateParams = {};
  if (name) update.name = name;
  if (phone) update.phone = phone;
  if (address) update.address = address as Stripe.AddressParam;
  return update;
};

/**
 * Seat quantity of a subscription: first item's quantity, falling back to the
 * legacy top-level quantity, then null. `??` keeps a legitimate 0.
 */
export const getSubscriptionQuantity = (subscription: {
  items?: { data?: Array<{ quantity?: number | null }> };
  quantity?: number | null;
}): number | null =>
  subscription.items?.data?.[0]?.quantity ?? subscription.quantity ?? null;
