# Check native session results in TypeScript

Pass `{ evidence: true }` to `session.run()` with a DSL string or a [typed batch](STEPS.md).
The result can include observations even when `ok` is false. The field is absent by default
and when there are no observations. `session.surf()` and `batch.run(session)` still return text.

This example assumes a synthetic notebook with a Draft field, a Save button and a
confirmation message.

```ts
import { steps, type SurfSession, type SurfStepEvidence } from 'agentsurf';

async function saveDraft(session: SurfSession, url: string, draft: string) {
  const batch = steps().open(url).find('Notebook')
    .fill('Draft', draft).click('Save').expectText('Draft saved');
  const result = await session.run(batch, { evidence: true });
  const observations: SurfStepEvidence[] = result.evidence ?? [];
  for (const e of observations) {
    if (e.kind === 'find' && e.step === 2) console.log(e.source, e.match);
    if (e.kind === 'write' && e.step === 4) console.log(e.outcome, e.status);
    if (e.kind === 'expect' && e.step === 5) console.log(e.passed, e.code);
  }
  const confirmed = observations.some(e => e.kind === 'expect' && e.step === 5 && e.passed);
  return { ok: result.ok, confirmed };
}
```

Use `kind` to narrow the union and `step` to identify a **one-based** program step.
Several observations can share a step. Receipts can appear after later assertions.
Skipped steps have no entry. A saved program uses its calling step's number.

- **find** reports `match` as `all` for all terms on a selected line, `some` for a partial
  match, `title` for an exact title fallback or `none` for a miss. Check `source` for
  `page` or `site-search`. A capped document sets `truncated: true`. A miss describes
  only the content searched.
- **expect** reports `passed` and, on failure, a `code` such as `bad_request` or `timeout`.
  A missing assertion gives no confirmation.
- **write** reports the transport `outcome` and an HTTP `status` when available.
  `ok` means a successful response or redirect, `refused` a refusal, `unsent` a known
  delivery failure and `unclear` an uncertain result. A late reply to an earlier call
  has no `step`. Opt in on each call where you need to see changes.

A run can return `ok: true` after an HTTP 500. Even a 201 only describes the response.
Check the application state before retrying an uncertain write. A missing receipt
gives no information about delivery.

Evidence excludes URLs, arguments, page text and request data. The usual `text` and
`images` fields can still contain private content.
