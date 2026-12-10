## Fix blank billing details, blank seat counts and webhook 400 emails

### What Support should know (plain language)

**1. Blank name and address when no phone number was entered**
When a customer subscribed, we copied their name, phone and address from the
payment form to their billing record only if *all three* were filled in. If the
phone was empty, we skipped the whole copy, so name and address stayed blank.
Now each field is copied on its own and only the missing ones are skipped. A
missing phone no longer affects the name or address. A blank field never
overwrites something already saved.

**2. Blank seat counts on team plans**
We read the seat count from a spot on the subscription that Stripe doesn't fill
in for multi-seat plans. It now comes from the first subscription item, which is
where Stripe keeps it, and falls back to the old spot if needed.

**3. Stripe emails about 400 errors**
Stripe sends us many event types we don't use. We answered those with an error
(400), so Stripe treated them as failures, retried them and emailed us. We now
answer "received" (HTTP 200) for any genuine Stripe event we don't track.

### Webhook responses after this change
- Signed event we don't track: **200** `{ "received": true }`
- Missing or invalid signature: **400** (unchanged)
- Failure saving to our database: **500**, so Stripe retries later
  (previously 400, which could cause Stripe to give up on a real update)

### Notes
- Existing customers already affected are not fixed retroactively. Their
  details are filled in the next time billing details are copied (a new
  subscription) and seat counts the next time the subscription event arrives.
- If none of name/phone/address exist, no Stripe update is made.
- Tests: `npm test` (Node's built-in runner; needs Node 22.6+/24 for `.ts`
  imports).
