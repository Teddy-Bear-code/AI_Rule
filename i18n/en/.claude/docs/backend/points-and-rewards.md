# Points, Rewards and Game Economy

> Read this when working on points, virtual currency, rewards, achievements, leaderboards, daily check-ins, or game values.
> Basic rules for money amounts are in [money-and-time.md](../shared/money-and-time.md); preventing duplicates is in [idempotency-and-locking.md](../shared/idempotency-and-locking.md).

## 1. Granting rewards goes wrong more easily than charging

Charging is usually done carefully; **the places that grant points** (sign-up gifts, referral rewards, season settlement, onboarding tasks, daily rewards) are the ones that often get claimed twice:

- MUST: claiming is **atomic**: `UPDATE … SET claimed_at = now() WHERE id = ? AND claimed_at IS NULL`, grant only when affected rows = 1; or use a DB unique key (user + reward type + period)
- ❌ Checking "already claimed?" first and then writing: two requests arriving at the same time both see "not claimed"
- Rewards the client claims to have completed (finished watching an ad, finished sharing): need **server-side verification** and a unique transaction ID; until then, turn them off with a feature flag
- Origin (real project): the watch-an-ad reward API was called twice, and the reward was granted both times

## 2. Value changes need a cap

- Each action / each turn's value change (affinity, experience, score) needs a cap on the **backend**
- Rules that designers or creators can set (e.g. keyword-triggered bonus points) need limits too: a maximum number of rules, a minimum trigger length, a cap per change
- For a cap in a shared constant, confirm that **every path** applies it (both live increments and recalculation)
- Origin (real project): one sentence pushed a value from 0 to 100, and the player got stuck in an unrecoverable state; another time the cap constant was defined but never used anywhere

## 3. Achievements and settlement refer to the same match

- When an achievement or reward describes "one match / one round", check it with data from the **same match**
- Origin (real project): meet the first half of the condition in match A, quit, meet the second half in match B, and get an achievement that requires completing it in one match

## 4. Leaderboards and stats are caches

- A leaderboard total is a **cache that can be recomputed**; its source is append-only records (unlock log, transaction log)
- Batch updates write the "recomputed result"; don't apply increments (run it again and it adds twice)
- When the user opts out of being public, apply it to **every** public leaderboard

## 5. Balance and time

- When the backend changes points, the response **includes the latest balance** and the frontend uses it directly; ❌ the frontend adding and subtracting on its own drifts from the real value
- Daily resets (check-ins, streaks, daily quotas) must **decide the time zone explicitly** and show it on screen (basic rules in money-and-time.md "How to compute "today"")
- A refund returns the quota of **the day of the charge**, not the day of the refund
- Rapid repeated actions make fire-and-forget side effects overlap: lock read-then-write parts or use conditional updates; never swallow errors

## 6. Value settings and seeds

- Put prices, costs and caps in settings **that can be adjusted from the admin panel**; keep default values in code
- Seeds must match the real price list; when re-running a seed, **delete only the data it created**; ❌ don't delete content set in the admin panel

## 7. Checklist

- [ ] Every place that grants points uses an atomic claim or a unique key
- [ ] Rewards claimed by the client have server-side verification
- [ ] Every value change has a cap on the backend, applied on every path
- [ ] Achievement checks use data from the same match
- [ ] Leaderboards can be recomputed; batch writes use absolute values
- [ ] Responses include the latest balance; the time zone for daily resets is decided explicitly
