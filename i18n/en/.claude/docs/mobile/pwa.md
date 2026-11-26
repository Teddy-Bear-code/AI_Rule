# PWA and static assets

> Only the mobile app is a PWA; desktop is a regular web page and does not register a service worker. Delete this file if the project has no PWA.

## 1. Scope (suggested first version)

| Item | First version | Notes |
|---|---|---|
| Installable to the home screen | ✅ | manifest + icons + service worker |
| App shell opens offline | ✅ | precache the build output; show a notice when offline |
| Read data offline | ❌ | The server is the source of truth for business data; avoid showing stale data |
| Create offline (sync queue) | ❌ | Conflict handling is complex; build it only when the requirement is clear |
| Push notifications | ❌ | iOS supports it only when installed as a PWA |

## 2. Tech choices

- `vite-plugin-pwa` (Workbox), `registerType: 'prompt'`
- **API responses do not go into the service worker cache** (`/api/**` is always `NetworkOnly`)
- Precache only the frontend build output

## 3. New version update flow (CRITICAL)

Users leave the PWA open without closing it, so they often keep running an old version.

- New service worker detected → show "New version available" + an "Update now" button
- The user taps it → `updateServiceWorker(true)` → reload
- **Do not** auto-reload while the user is filling in a form (input will be lost)
- Show the build version somewhere on screen (e.g. "More → About"), so it is easy to confirm the update

## 4. HTTPS is required

- PWA install and service workers only work on **HTTPS** or `localhost`
- Opening it via a LAN IP (`http://192.168.x.x`) **cannot install the PWA**
- [FILL IN: HTTPS setup for deployment]
- The service worker only works after a production build; test with `preview`

## 5. Where static assets go (CRITICAL)

```
Adding an image / icon / font?
├─ URL can change (nobody outside hard-codes a reference to it) → 99% of cases
│    put it in src/assets/, reference it via import → file name gets a hash, old cache is invalidated on each release
└─ URL must be fixed → PWA manifest icons, favicon.ico, apple-touch-icon, robots.txt
     put it in public/
```

- When a file in `public/` changes content its URL stays the same, so the browser / CDN / service worker keeps using the old one; **when in doubt, put it in `src/assets/`**
- Be wary of hard-coded paths starting with a slash, like `<img src="/xxx.png">`

## 6. iOS notes

- Provide `apple-touch-icon` separately (180×180 PNG)
- `<meta name="apple-mobile-web-app-capable" content="yes">` and the status bar style
- iOS may clear PWA storage → do not keep important data only on the frontend
- Bottom home indicator: add `padding-bottom: env(safe-area-inset-bottom)` to the bottom tab bar

## 7. Verification checklist

- [ ] DevTools → Application → Manifest shows no errors and the app is installable
- [ ] Open offline: shows the App shell + offline notice, not a white screen
- [ ] After deploying a new version: old tabs show the update prompt; after tapping it, the new version runs
- [ ] After "Add to Home Screen" in iPhone Safari, the icon, splash screen, and safe area look right
