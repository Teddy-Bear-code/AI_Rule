---
description: Rules only for the mobile PWA (mobile/); delete this file if the project has no mobile version; for a native app use mobile-native.md instead
paths:
  - "mobile/**"
---

# Mobile (PWA) Core Rules

> Read [frontend.md](frontend.md) first. This file only holds **mobile-only** rules.
> The mobile version is **not** a shrunk desktop version: same features, redesigned screens and flows.

## ⚠️ Must read

| Feature | Must read | What breaks if you skip it |
|---|---|---|
| PWA, updates, offline, static assets | [pwa.md](../docs/mobile/pwa.md) | Users stuck on an old version, white screen |

## Boundary with desktop

- ❌ Do not import anything from `frontend/`; do not bring desktop components (DataTable, Sidebar, etc.) over
- Logic both apps need that is not tied to screens (API, query hooks, schema, money amount / date utilities) goes in a shared package [FILL IN: package name, delete if none]

## Layout

- Design width 360–430px; minimum supported 320px; **no full-page horizontal scroll**
- One main purpose per screen; put the main action in a fixed bottom button bar (within thumb reach)
- Use cards for lists, **not tables**; use infinite scroll for long lists, not page numbers
- Use bottom sheets for filters, pickers, short forms; use full-screen views or tall sheets for long forms (submit button fixed at the bottom)
- Detail views are single-column, top to bottom: key numbers → info → line items

## Touch and input

- Touch targets ≥ 44×44px; spacing between adjacent buttons ≥ 8px
- Use `inputMode="decimal"` for money amount input, so the full keyboard does not pop up
- Do not make hover, right-click, or long press the only way to do something
- ❌ No swipe-to-delete (easy to trigger by accident); put delete / cancel on the detail screen with a confirmation
- When an input is focused, the virtual keyboard must not cover the input or the save button

## Safe area

- Add `viewport-fit=cover` to the viewport in `index.html`
- Add `padding-bottom: env(safe-area-inset-bottom)` to the bottom tab bar / button bar; add `env(safe-area-inset-top)` at the top

## Performance

- Split each screen with `React.lazy`; the first screen must load fast
- When verifying, throttle to "Fast 4G" in DevTools + test on at least one real device

## Connection status

- Offline: show an offline notice; disable write buttons and explain "You are offline. Changes cannot be saved."
- Cannot reach the server: the error screen states the cause and the next step ([FILL IN: e.g. "Check that the VPN is connected"]) + retry
