---
description: Shared frontend rules (apply to both desktop frontend and mobile)
paths:
  - "frontend/**"
  - "mobile/**"
  - "packages/*/src/**"
---

# Frontend Core Rules

> [FILL IN: tech stack, e.g. React + Vite + TypeScript + Tailwind + shadcn/ui + TanStack Query + Zustand + React Hook Form + zod]
> Mobile-only rules: see [mobile.md](mobile.md).

## Rule levels

| Label | Meaning |
|---|---|
| `CRITICAL` | The only working fix for a known pitfall. Follow it as written |
| `MUST USE` (shared components) | Use the existing component by default. To deviate, list the options and ask the user first; do not decide on your own that it "doesn't apply" |
| General advice | Judge by context |

## ⚠️ Must read for high-risk features

| Feature | Must read | What breaks if you skip it |
|---|---|---|
| New page / new feature / major redesign | [ui-mockups.md](../docs/frontend/ui-mockups.md) | Built without letting the user choose |
| Forms, Select, search box, Dialog | [forms-and-input.md](../docs/frontend/forms-and-input.md) | IME (e.g. Chinese/Japanese) composition breaks, values get cleared, accidental submit |
| Write operations | [idempotency-and-locking.md](../docs/shared/idempotency-and-locking.md) | Double clicks create duplicates |
| Money amount / date display | [money-and-time.md](../docs/shared/money-and-time.md) | Money amount errors, off by one day |

## UI/UX design flow (MANDATORY)

1. New page, new feature, major redesign: first make mockups of **at least 3** options for the user to pick from or mix; **do not write code for that screen until one is chosen**
2. After implementation, before deleting the mockups: confirm **fixing one thing did not break another** (list every consumer of the shared components you changed and test them) + **the chosen option is actually implemented** (check item by item ✅)
3. ❌ Mockups do not go into version control (put them in `tmp/mockups/`; `tmp/` is in `.gitignore`)

## UI libraries (CRITICAL)

- ✅ [FILL IN: e.g. Tailwind + shadcn/ui; icons only from lucide-react]
- ❌ Do not add other UI / icon libraries (Bootstrap, MUI, Ant Design, Font Awesome)
- Before writing a new component, check `components/common/` for one you can use. **Do not reinvent it**
- Use theme tokens for colors (`bg-background`, `text-foreground`, `bg-primary`); ❌ arbitrary color values `bg-[#...]`, inline style colors
- Combine className with `cn()`, not template-string concatenation

## API types (CRITICAL)

- API types always come from generated types (`pnpm gen:api`), or follow the actual curl response
- Response does not match the type → **report the problem first**; do not force it with `as`
- ❌ Guess API response keys from entity field names; ❌ hand-write backend DTO types or enum string unions
- ❌ Call APIs directly in render; pages do not use axios / fetch directly, always go through the shared API client
- Do not mix display-only fields into the request body; convert with `toXxxPayload()` before sending; do not send `undefined`

## State Management (CRITICAL)

| State type | Where it goes |
|---|---|
| Pagination, sorting, filters, search text | **URL search params** (shareable, back button works) |
| Server data | **TanStack Query** |
| Form input values and validation | **React Hook Form** + zod schema |
| Pure UI preferences (sidebar collapsed) | **Zustand** |

- queryKey includes every variable that queryFn uses; define keys in one place with a key factory / `queryOptions()`
- Go back to page 1 when filters change; use `placeholderData: keepPreviousData` when paging a list
- After a mutation succeeds, invalidate related queries (list, detail, summary); pages do not call `refetch()` on top of that
- Set global query defaults in one place only; individual queries do not override them
- ❌ Call APIs, navigate, or touch the DOM inside a Zustand store; ❌ copy server data into Zustand / useState

## Form submit

- Submit button: `disabled={form.formState.isSubmitting || mutation.isPending}`
- Operations where the screen unmounts after success: use `mutateAsync` + `await`, then toast (the `onSuccess` of `mutate` does not run after unmount)
- Map backend field errors back to form fields; errors with no matching field go above the form
- Use `useMutation` (`isPending`) for writes; do not build your own loading state

## Required page states

- **Loading**: skeleton or spinner (never a blank page)
- **Error**: a message the user can understand + a retry button; pass error messages through the shared `getErrorMessage()`, do not show `error.message` directly
- **Empty**: explain why it is empty + the next action
- **No permission**: hide or disable; **disabled buttons must show the reason** (tooltip)

## Write operations

- While submitting: button loading + disabled, to prevent duplicate submits
- Success: toast + refresh related data + navigate to a sensible screen
- Failure: show the backend `message`; for 409 `VERSION_CONFLICT` show "This data was changed elsewhere. Please reload."
- Irreversible operations like delete / cancel: the confirm dialog states the consequences clearly (use the shared ConfirmDialog, not `window.confirm()`)
- The idempotency key is injected by the API client interceptor in one place; pages do not generate it themselves

## Money amounts and dates

- Always format and normalize with shared utilities (e.g. `formatMoney()`, `formatDate()`, `today()`)
- Keep money amounts as strings; do not convert to `number` for math. Show positive / negative amounts (e.g. payment / refund) with color + sign or text **together**
- Use the shared `DateInput` for date input; do not write `type="date"` directly

## Navigation and copy

- Going from a list to a detail and back keeps the original filters and pagination (URL state)
- After saving a form, navigate to the detail with `navigate(path, { replace: true })`
- Button text names the action and the object: "Add order", "Confirm payment"; not just "Submit" or "OK"
- Show statuses as readable labels in the users' language, not raw codes; error messages explain the cause and the next step

## Accessibility and keyboard

- All interactive elements work with the keyboard; icon buttons have an `aria-label`
- Dialogs have a title (can be screen-reader only); Esc closes them
- Do not hide important information behind hover

## Static assets

- Put images in `src/assets/` and import them (file names get a hash); only fixed-URL files like favicon, PWA icons, `robots.txt` go in `public/`

## i18n (only needed if you support multiple languages; delete otherwise)

- All user-visible text goes through `t()`; keys are literal strings and identical across locales
- Put punctuation and interpolation in the locale string (`t('key', { email })`); do not write punctuation next to `t()` in the component

## File Size

- `.ts/.tsx` ≤350 lines, `.css` ≤300 lines, function ≤50 lines
- How to split: extract JSX blocks into small components in the same file, extract submit / state logic into hooks; only move code, do not change behavior
