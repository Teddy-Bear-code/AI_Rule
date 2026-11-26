# Forms, Select, search box, Dialog

## 1. Search box: IME (e.g. Chinese/Japanese) composition (CRITICAL)

**Problem**:
1. Writing `onChange` straight into the URL / triggering a query breaks IME composition (e.g. Zhuyin, Pinyin)
2. Debounce alone is not enough: if the user pauses over 300ms while picking a character, the unfinished composition text (e.g. "ㄘㄢ") gets sent as a query

**Fix**: local state + 300ms debounce, **paused during composition**; the timer starts only after composition ends.
Make it a shared hook (e.g. `useDebouncedCommit()`) + a shared `<SearchInput>`; **pages always use `<SearchInput>`; do not implement it yourself.**

```tsx
const search = useDebouncedCommit(value, onCommit);
<Input
  value={search.value}
  onChange={(e) => search.setValue(e.target.value)}
  {...search.compositionProps}   // onCompositionStart / End: do not commit during composition
/>
```

- ❌ `<Input onChange={(e) => setSearchParams({ q: e.target.value })} />`
- ❌ Writing your own debounce without handling composition

## 2. React Hook Form basics

- Every form has a zod schema (`zodResolver`) that matches the backend DTO rules (required, length, money amount format)
- Always give complete `defaultValues` (use `''` or `null` for optional fields), never `undefined`
- Edit pages: after the data loads, set it once with `reset(data)`; **do not** `setValue` field by field
- Use `useWatch`; do not subscribe through the return value of `watch()`
- Before submitting, convert form values to the API payload (`toPayload()`):
  - Optional fields with an empty string → omit or send `null` (per the API definition); **do not send `undefined` or `''`**
  - Do not mix display-only fields (e.g. category name) into the request body
  - Remove fields that are only compared on the frontend (e.g. confirm password)
- `disabled` while submitting, to prevent duplicate submits

## 3. Accidental submit on Enter

Pressing Enter in a single-line `<input>` inside a `<form>` submits it; submitting a half-filled form easily creates wrong data.

- Forms are submitted only by clicking the button
- Make it a global guard (e.g. `useGlobalEnterGuard()`, mounted in `App.tsx`): only block Enter on `<input>` inside `<form>`; let it through during IME composition; textarea, buttons, checkboxes are not affected
- Once it is mounted, pages **do not** add their own `onKeyDown` to block Enter

## 4. Radix Select (shadcn Select) + React Hook Form (CRITICAL)

Radix Select may fire `onValueChange('')` on init, clearing the value that `reset()` set.

```tsx
// ✅
const categoryId = useWatch({ control, name: 'categoryId' });   // put at the component top level, not inside conditional rendering
<Select
  value={categoryId || undefined}                                // pass undefined for an empty value, not ''
  onValueChange={(v) => { if (v) setValue('categoryId', v, { shouldDirty: true }); }}
>

// ❌
<Select value={watch('categoryId')} onValueChange={(v) => setValue('categoryId', v)}>
```

- Ideally wrap it in a shared `<FormSelect>` that handles this in one place
- The caller makes sure the value is in the options; if it is not, pass `null` / `undefined`

## 5. Baseline for "has it changed" (CRITICAL)

- Let RHF own the "saved baseline": call `reset(values)` when loading finishes and when saving succeeds; check with `formState.isDirty` / `dirtyFields`
- ❌ Do not keep your own baseline state, and do not write `if (!isDirty) setBaseline(currentValue)`: the watched value and isDirty are two separate subscriptions that are one render apart, so **one-shot writes** (paste, browser autofill, programmatic `setValue`) get mistaken for the baseline
- When testing, test "paste" and "autofill", not just typing by hand

## 6. Dialog / Modal

- Always wire `onOpenChange={(open) => !open && onClose()}`; otherwise the X in the top-right corner and Esc do not close it
- Form Dialogs: clicking outside **does not close** it (avoids losing input by accident); Esc and X close it; if there is unsaved input, confirm first
- Submitting inside a form Dialog: `<form onSubmit={handleSubmit(onSubmit)}>`
- Leave focus-on-open to Radix's default; do not hand-write `autoFocus`
- On mobile, use a full-screen page or a bottom sheet for longer forms; do not cram them into a Dialog
- Confirm Dialogs (cancel, delete): the title names the action, the body states the consequence, the confirm button uses the destructive style and names the action ("Cancel this order")

## 7. Number and money amount input

- Use the shared `<MoneyInput>` for money amounts: `inputMode="decimal"`, stored as a string, limited decimal places, no minus sign
- Do not use `<input type="number">` for money amounts (the mouse wheel changes the value, it accepts `e`, the value is a number)
- Use the shared `<DateInput>` for dates; the value is a `YYYY-MM-DD` string, defaulting to today (business time zone)
