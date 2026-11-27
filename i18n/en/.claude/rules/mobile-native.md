---
description: Rules specific to native apps (iOS / Android, Expo / React Native); if the mobile app is a PWA, delete this file and use mobile.md
paths:
  - "ios/**"
  - "android/**"
  - "app.json"
  - "app.config.*"
  - "eas.json"
  - "metro.config.*"
---

# Mobile Native Core Rules

> Only rules that exist **because the app is native**; shared screen and component rules are in [frontend.md](frontend.md).
> These `paths` cover only native config files; for Expo / React Native projects, add the code directories too (e.g. `app/**`, `src/**`).
> Releasing (OTA, store, builds): see [native-release.md](../docs/mobile/native-release.md).

## Native config

- ❌ Don't hand-edit the generated `ios/` and `android/` (the next prebuild overwrites them); native config goes in the app config and config plugins
- Keep exactly one app config at the root (`app.json` or `app.config.*`, not both)
- Read the official docs for the **major version you are actually on** before writing code; mobile SDKs change fast. ❌ Don't rely on memory
- Install native packages with the framework's installer (e.g. `npx expo install`), which picks compatible versions; run the framework's doctor / compatibility check **before every build**, not only when packages change

## Permissions

- For every native package you add, read its plugin options first and **turn off the permissions you don't use**
- Check permissions against an allowlist in the merged manifest of the release build (the debug build has more permissions, so problems don't show)
- Only "granted" counts as on; undetermined, denied, and blocked by the system all count as off. Keep that decision in one adapter
- Translate native strings (home-screen name, permission descriptions) for every supported locale, or the store may reject the app

## Problems that only show on a real device

- With minification / shrinking on (R8, ProGuard), "build passed" doesn't mean it works: classes used through strings, reflection, JNI, or persisted names may be removed → done only when the **release build has been tested on a real device**
- Verify gestures, scrolling, and native component interactions on a real device; mocked events can't catch these problems
- For a bug that only happens on a device, first ask the user "what did you do right before this" before naming a cause
- The JS engine's `Intl` differs from Node's (the test environment): load plural / locale data for every supported locale, and test after the polyfill loads

## Startup and lifecycle

- The splash screen must close on **every path**, including when initialization fails; add a safety timer as well
- Register background / headless task entry points in the **root entry module**, not in a screen or route module; they must set up what they need themselves (notification channels, locale)
- Lifecycle checks such as a privacy mask or app lock must ignore background / inactive states caused by system screens the app opened itself (biometrics, permission prompts)
- An app that stays open must handle "past midnight": recompute "today" and run the day-change jobs

## Deep links and navigation

- Every parameter the sender adds must be read by the receiver, **including when the screen is already open**
- Keep the route table and the native intent mapping in sync
- Open a tab's path through one helper, so you don't stack a second set of tabs
- Regenerate the route type declarations after moving routes, or local tsc and CI give different results

## Widgets and store text

- Widgets don't show upsells, prices, or lock icons
- Review notes may describe only behavior that is in the **submitted build**, not features that arrive later through OTA

## Verification

- Changed native config or a native package: rebuild and open the app on a real device (or simulator) to confirm; tsc / unit tests alone are not enough
- For a platform you can't build (e.g. iOS on Windows), say "iOS not verified" in the report
