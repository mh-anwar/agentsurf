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
    if (e.kind === 'write') console.log(e.step ?? 'unknown step', e.outcome, e.status);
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
  delivery failure and `unclear` an uncertain result. Opt in on each call where you
  need to see changes.

A write has a `step` only when AgentSurf can link the request to an action in this call.
Wire can identify a form it submits directly. In Chrome, AgentSurf can observe a request
during a trusted click handler. A timer that sends a request after the click, a late reply
from a previous call, or a browser event without a clear link has no `step`. Keep these
receipts even if you only expected one action to send a request.

Evidence considers up to 200 ledger entries per call, including up to 20 carried over
from earlier calls. Above that limit it keeps the first 180 and the last 20. Only
changed receipts are reported. After the call, the session keeps the last 20 entries
for late replies and retry checks.

A run can return `ok: true` after an HTTP 500. Even a 201 only describes the response.
Check the application state before retrying an uncertain write. A missing receipt
gives no information about delivery.

Evidence excludes URLs, arguments, page text and request data. The usual `text` and
`images` fields can still contain private content.
