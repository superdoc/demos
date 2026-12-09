# Build your own review queue

Reveal the customer’s proposed notice clause from your app’s review queue. Accept or reject it, then check the exported DOCX in Word.

## Run

Requires Node.js 22 or newer. `npm install` then `npm run dev`. Vite opens the demo in your browser. If it does not, add `/examples/review-custom/` to the local address Vite prints. To check and build the project, run `npm run check` and `npm run build`.

Browser editor: 2.39.0. Direct dependencies are pinned in package.json.

## Try it

The five-business-day notice clause appears in the exported agreement only if accepted. The original comment stays anchored in either copy.

The included DOCX is a public SuperDoc sample. It is not your uploaded document or the current edited demo state. Export a separate DOCX, then reopen it in Word or SuperDoc. Built-in and custom review examples use Suggesting mode. The application form fills text fields directly.

## Files

- package.json
- examples/review-custom/main.ts
- examples/review-custom/index.html
- examples/shared/browser.ts
- examples/shared/style.css
- vite.config.ts
- tsconfig.json
- public/testkit_docs/custom-review-service-agreement.docx

## Continue

[Current documentation](https://docs.superdoc.dev/editor/custom-ui/tracked-changes/)
[Try the homepage demo](https://www.superdoc.dev/?doc=ai#editor)
[SuperDoc licensing](https://docs.superdoc.dev/editor/license/)

The shared browser.ts file contains the export button, status messages and CSS imports. Document setup and task logic are in main.ts.
