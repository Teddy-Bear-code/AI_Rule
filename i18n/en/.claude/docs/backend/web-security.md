# Web Security: Login, Rate Limiting, Webhooks, Fetching External URLs, Cookies, Production Settings

> Read this when working on login / tokens, rate limiting, webhooks, fetching data from a URL the user gives, cookie-based login, publicly exposed settings, or preparing a release.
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

## 8. The server fetches a URL for the user (SSRF)

When the backend fetches data from a URL the user gives (link previews, importing an image from a URL, custom webhook targets), an attacker can make the server call your internal network:

- Avoid accepting full URLs: let the user pick a source or enter an ID, and have the server build the URL; when you must accept one, check the host against an **allowlist**
- ❌ Don't block internal addresses by string matching: `http://2130706433/`, `http://0x7f000001/`, `http://127.1/` all parse to `127.0.0.1`, and `http://0251.0376.0251.0376/` is the cloud metadata address `169.254.169.254` (tested URL parsing results)
- When only a deny-list is possible: resolve the IP first, block private, loopback, and link-local addresses (including `169.254.169.254`), and **connect directly to the IP you checked**; a second DNS lookup can be swapped for an internal address by DNS rebinding
- Turn off automatic redirects: `fetch` follows redirects by default, so a checked external URL can 302 to an internal service and return its data (tested); in Node use `redirect: 'manual'`
- Set a timeout and a response size limit

## 9. Cookie-based login and CSRF

Browsers attach cookies automatically, so another site can make a logged-in user send requests:

- State-changing requests (POST / PUT / PATCH / DELETE) need CSRF protection: the framework's built-in CSRF protection, or a signed double-submit cookie
- ❌ GET must not change state (OWASP advice): a `SameSite=Lax` cookie is still sent when another site links to yours (a GET navigation)
- Set `SameSite`, `HttpOnly`, and `Secure` on cookies explicitly; don't rely on browser defaults (not every browser defaults to Lax); SameSite is a second line of defense and doesn't replace CSRF protection
- XSS defeats every CSRF defense, so block XSS first (see shared.md "Security" and the next section)

## 10. Security headers

- Set them in one place with the framework's built-in security headers or a package like helmet, not per endpoint (installing a package needs approval first, per FORBIDDEN #5)
- At minimum: `Content-Security-Policy` (a second line of defense against XSS), `X-Content-Type-Options: nosniff`, and no embedding in other sites' iframes (CSP `frame-ancestors` or `X-Frame-Options`)
- Before going live, confirm in the browser dev tools that responses really carry these headers

## 11. Checklist

- [ ] State sent by the client is recomputed by the backend; JSON fields have an allowlist
- [ ] Routes used before login have IP rate limiting and lockout
- [ ] Refresh token rotation is atomic; reuse revokes the whole family
- [ ] Rate limits for payments / granting rewards block when the external service is down
- [ ] Webhooks verify the HMAC of the raw body; event IDs give idempotency
- [ ] Production refuses to start with a default secret, CORS open to all, or mock mode
- [ ] Server-side URL fetches use an allowlist (or block the resolved internal IPs) and have automatic redirects turned off
- [ ] With cookie-based login, write requests have CSRF protection, GET never changes state, and `SameSite` / `HttpOnly` / `Secure` are all set
- [ ] Responses carry CSP, `nosniff`, and no iframe embedding
