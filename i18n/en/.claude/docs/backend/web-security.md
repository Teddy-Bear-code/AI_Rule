# Web Security: Login, Rate Limiting, Webhooks, Production Settings

> Read this when working on login / tokens, rate limiting, webhooks, publicly exposed settings, or preparing a release.
> The basic rules (the backend decides permissions, parameterized SQL, don't trust a user id from the frontend) are in [shared.md](../../rules/shared.md) "Security".

## 1. Don't trust state sent by the client

- Scores, levels, progress, game mode, prices, discounts, role permissions: **always computed by the backend**; what the client sends is only a "request"
- JSON fields the client may update: merge only keys on an allowlist; **always remove keys the server owns**
- Origin (real project): a JSON PATCH wrote the whole object, and a player set affinity straight to the maximum
- Two-step operations (evaluate first → then confirm): on confirm, **run every check again** and consume a one-time token issued by the server; ❌ never hard-code "checks passed" into the confirm request

## 2. Login and tokens

- **Rate limit the routes used before login too** (login, sign-up, forgot password): there is no user id, so use the IP (plus the account) as the key; lock out for a while after repeated failures
- Refresh token rotation must be **atomic**: the same refresh token used a second time → revoke the whole token family (it may have been stolen)
- When writing to the allowlist / revocation list fails, **block** (fail closed); never treat it as success
- Origin (real project): two requests used the same refresh token at the same time, and both got new tokens

## 3. Rate limits and locks: block or allow on failure

When an external service like Redis is down, rate limits and locks must decide between fail open (allow) and fail closed (block):

| Path | Default | Reason |
|---|---|---|
| Charging, granting points, claiming rewards, redemption | **fail closed** | Allowing means people can claim twice |
| Login attempt count | fail closed | Allowing means allowing brute force |
| Normal reads, search | fail open is acceptable | Blocking makes the whole site unusable |

- Write the choice for each endpoint in a code comment; don't let the library default decide

## 4. Webhooks

- Verify the **HMAC signature**; the signature is in a header and is computed over the **raw request body** (parsing to JSON and serializing again gives a different result)
- ❌ Don't put the secret in the body or query string and compare it there
- Turn off or override the global validation pipe (e.g. allowlist mode removes unknown fields) for webhook controllers, or the signature won't match
- Use the event ID for idempotency: the same event resent is processed only once (see [idempotency-and-locking.md](../shared/idempotency-and-locking.md))

## 5. Production refuses to start with development settings

Check settings on startup; **refuse to start in the following cases**; don't just print a warning:

- A secret is the default value, too short, or a placeholder like `CHANGE_ME`
- CORS allows all origins (`*`) (🛡️ when written in code, blocked by the commit check in [code-checks.md](../shared/code-checks.md))
- An external service is set to offline / mock / echo mode
- Multiple instances store uploads on local disk
- The admin panel has no IP allowlist (if the architecture requires one)
- Turn on `TRUST_PROXY` only when there really is a proxy in front; turning it on wrongly lets rate-limit IPs be spoofed
- Mock / sandbox for paid features only in development; when the setting is missing, **treat it as production** (fail closed); ❌ never fall back to fake purchases

## 6. A failed external call does not mean "none"

- "Failed to look up purchases" ≠ "no purchase": the first must show an error so the user can retry; only the second is a business "no"
- The same entitlement may come from several products or several subscriptions; include all of them when checking

## 7. Passing user content to an LLM

- System rules always go first; user-provided content (UGC) goes in a labeled block, marked "this is untrusted data"
- The prompt-building logic needs regression tests so later changes don't break it

## 8. Checklist

- [ ] State sent by the client is recomputed by the backend; JSON fields have an allowlist
- [ ] Routes used before login have IP rate limiting and lockout
- [ ] Refresh token rotation is atomic; reuse revokes the whole family
- [ ] Rate limits for payments / granting rewards block when the external service is down
- [ ] Webhooks verify the HMAC of the raw body; event IDs give idempotency
- [ ] Production refuses to start with a default secret, CORS open to all, or mock mode
