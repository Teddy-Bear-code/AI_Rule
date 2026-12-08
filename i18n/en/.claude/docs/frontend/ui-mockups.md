# UI/UX Mockup flow (new pages, new features)

> When building a new page or feature, first give the user at least 3 mockups to choose from; after implementation, confirm that "fixing one thing did not break another"
> and that the chosen option is actually implemented, and only then delete the mockups.

## 1. When to make them

| Make a mockup | Not needed |
|---|---|
| New page / new screen | Bug fixes, text changes, spacing tweaks, and other small changes that do not change layout or flow |
| New feature added to an existing page | Follow-up pages built from an already chosen option (covered by the same mockup) |
| Major redesign of an existing page (layout or main flow changes) | Backend-only changes |

Not sure whether it counts → ask the user first.

## 2. What a mockup should look like

**Location**: `tmp/mockups/<area>/<topic>/` (`tmp/` is in `.gitignore`; ❌ mockups do not go into version control; do not `git add -f`)

```
tmp/mockups/orders/order-list-redesign/
├── index.html        # comparison page: option overview + comparison table + links to each option
├── option-a.html
├── option-b.html
└── option-c.html     # at least 3
```

**Each option MUST**:
- Be a single **self-contained HTML file** that opens with a double-click (no server, no dependency on project code)
- When the feature exists on both, **draw both desktop and mobile** (switchable in the same file: desktop 1280px, mobile 375px)
- Use **realistic fake data**
- Make the main flow **clickable** (list → add → save → back to list), without connecting to APIs
- Show the required states: empty, loading, error, field validation error, submitting, disabled button with reason, no permission
- Options must be **truly different** (layout, flow, information density), not just different colors
- Use the style of the project's actual UI library (e.g. Tailwind CDN + lucide icons, close to shadcn/ui); do not use components the app cannot build

**The comparison page `index.html` MUST have**:

| Field | Content |
|---|---|
| Option highlights | One sentence describing the idea |
| Pros / cons | Impact on how the user works |
| Steps for the most common action | e.g. "Add one order: 6 clicks + 3 inputs" |
| Implementation cost | New components needed, whether shared components change, whether the API changes |
| My recommendation | Which one I recommend and why (the user can still mix and match) |

## 3. The user chooses

1. Give the user the mockup file paths and explain the comparison table
2. The user picks one option, or specifies a mix ("Use B, but with A's filters")
3. Write the decision into the plan document: how many were made, which one was chosen, on what date, what was mixed in, and why; **write it so you know what the screen looks like without the mockup** (mockups live in `tmp/` outside version control, so once deleted or on another machine they cannot be recovered; in a real project the screen was built and afterwards nobody could tell whether the user had been asked to choose)
4. **Do not write code for that screen until it is confirmed** (the backend can go first)

## 4. Checks after implementation (MUST all pass before deleting the mockups)

### 4.1 Fixing one thing must not break another (regression check)

- List the **shared** things changed this time: `components/common/*`, hooks, shared packages, backend endpoints / DTOs
- Use `grep` to find **all their consumers** and list them in the report
- check + build all pass
- For affected **existing pages**, actually run through the main flow once
- If anything is broken → fix it first; report what cannot be fixed to the user

### 4.2 The chosen option is actually implemented

- Build a checklist from the chosen option (including mixes): layout, fields, flow, copy, all states, desktop / mobile differences
- Compare the implemented screen item by item, marking each ✅ / ❌
- ❌ → fix until it matches; if it really must differ (technical limits) → explain why, get the user's approval, and record it in the plan document

### 4.3 Delete the mockups

- After 4.1 and 4.2 pass, delete the feature's mockup folder (including options not chosen); it is not in version control, so no commit is needed
- Record in the plan document: chosen option, checklist result, deletion date
