# Typed browser steps

Use `steps()` from `agentsurf` to build a program and pass it to a native session. Each method returns a new batch. Building one makes no network requests. The session runs the whole batch in order with one call and returns its usual text result. A failure rejects the call and skips the remaining steps. Earlier actions still took effect.

```ts
import { createSurf, steps } from 'agentsurf';

// A synthetic notebook with a labelled field and a Preview button.
async function preview(url: string, note: string) {
  const surf = await createSurf({ engine: 'chrome' });
  try {
    const session = surf.newSession();
    const draft = steps().open(url).fill({ label: 'Notes' }, note);
    const preview = draft
      .click({ role: 'button', name: 'Preview', exact: true })
      .expect({ role: 'heading', name: 'Ready' }, { timeoutMs: 2000 })
      .expectHidden({ css: '.error' })
      .view();
    return await session.surf(preview);
  } finally {
    await surf.close();
  }
}
```

`await preview.run(session)` also submits the batch. You can reuse `draft` to build another workflow. Each run executes all its steps, including the opening navigation. Split a workflow when you need to inspect a result, make a decision, or exceed the limit of 40 steps per call.

## Targets and assertions

- Use a visible control name, a number from a page view, or a locator such as `{ label: 'Notes' }`, `{ testId: 'draft' }`, `{ css: 'textarea' }` or `{ role: 'button', name: 'Preview' }`. Strings follow the DSL's target rules, including CSS detection. A role needs a name for actions. Assertions can match a role alone.
- Add `in: 'dialog:Settings'` to a locator or text assertion to narrow the search. Use `exact: true` for a whole name or label. Browser locators need a browser engine.
- `expect(locator)` waits for a visible match. Add a second argument such as `{ checked: false, disabled: true }` to require all conditions on one match. Use `expectCount(locator, 2)` to count visible matches or `expectHidden(locator)` to require none.
- `expectText`, `expectNoText`, `expectTitle` and `expectUrl` follow the page assertions in the [guide](GUIDE.md). Assertions accept `timeoutMs` in milliseconds. Use zero to check immediately.
- Other steps include `back`, `forward`, `reload`, `read`, `find`, `links`, `hover`, `select`, `check`, `uncheck`, `press` and `submit`. Pass a DSL string to `session.surf()` for additional verbs.

## Handling dynamic values

Pass values directly, as in `steps().fill({ label: 'Notes' }, note)`. The builder quotes strings for the AgentSurf parser, so quotes, backslashes, newlines and semicolons in a value stay inside that argument. It rejects secret handles such as `{{secret:demo}}` anywhere in a string before sending the batch. Selectors and supported regular expression matchers still use their DSL semantics. Use trusted locators and URLs. Normal approval rules apply.

`batch.toString()` returns the DSL source, including any data you supplied. Avoid logging it when it contains private values.
