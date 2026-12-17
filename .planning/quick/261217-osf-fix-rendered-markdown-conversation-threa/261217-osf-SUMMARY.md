# 261217-osf: Rendered Markdown conversation threads

**Verified locally** · SHI-112 · #3 · `b630a5b5`

Rendered Markdown now uses the same conversation thread as Source. A paragraph or table row can receive an agent reply and send a follow-up without leaving the preview. Moving the thread between views retains the draft and avoids duplicate reply controls.

## Verification

- `npm run typecheck:web` and `npm run build:web` passed.
- `node_modules/.bin/playwright test tests/e2e/conversation-reply.spec.ts tests/e2e/rendered-markdown-preview.spec.ts --workers=1 --reporter=list`: 6 passed in Chromium. The new real CLI test checks focus and selection on incoming replies, draft retention across view switches, and sending replies on a paragraph and a table row.
- Inspected the Chromium trace frame showing the agent answer and developer follow-up in the rendered table thread.

Earlier concurrent runs saw a preview toggle race and a 404 loading the review. The serial run passed without retries. No package published or installed.
