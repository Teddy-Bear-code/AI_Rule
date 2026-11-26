---
description: Frontend gotchas: Radix Select clears form values on init, {n && <X/>} renders 0, mutate onSuccess does not run after unmount, i18n punctuation outside t(), comments that disagree with the code
---

# Frontend Gotchas (React / Radix / React Hook Form / TanStack Query / i18n)

> Entry format: see [README.md](README.md). File limit: 150 lines.

### Radix Select clears the `reset()` value on init

- **Symptom**: after the edit page loads, the dropdown is blank, and saving clears that field
- **Cause**: Radix Select may fire `onValueChange('')` on init
- **Fix**: `value={v || undefined}`, and ignore empty values in `onValueChange`; wrap it as a shared `FormSelect` (see [forms-and-input.md](../frontend/forms-and-input.md))

### `{n && <X/>}` renders `0` when n = 0

- **Symptom**: a stray `0` appears on the screen
- **Fix**: use an explicit boolean: `{n > 0 && <X/>}`

### `mutate(vars, { onSuccess })` does not run after the component unmounts

- **Symptom**: no toast after a successful login / first-time setup
- **Cause**: the app navigates away right after success, the component unmounts, and the callback is dropped
- **Fix**: use `mutateAsync` + `await`, then show the toast

### i18n punctuation written outside `t()`

- **Symptom**: full-width parentheses show up on the English screen
- **Cause**: `{t('key')}（{email}）` hard-codes Chinese punctuation in the component
- **Fix**: `t('key', { email })` with the locale string `"Email your list ({{email}})"`

### Comment values that disagree with the code

- **Symptom**: conclusions drawn from the comment are wrong (e.g. the comment says `accept="image/*"`, but the code actually allows only jpeg / png / webp)
- **Fix**: when you change code, also check the comments that describe it

### Async results + cancellable operations

- **Symptom**: after clicking "Cancel", the cancelled data is added back and submitted
- **Cause**: the async work (e.g. image compression) finishes after the cancel
- **Fix**: on cancel / clear, increment a generation counter; when the async result comes back and the generation has changed, discard it
