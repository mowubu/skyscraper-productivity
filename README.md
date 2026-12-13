# Skyscraper

A calm, browser-based space for focus sessions, daily habits, mood check-ins, PDF summaries, and progress.

## Run locally

Open `index.html` in a modern web browser. The core app has no build step. PDF reading loads the pinned Mozilla PDF.js module from cdnjs and requires an HTTPS or localhost origin; browsers may block that module when the page is opened directly as a `file://` URL.

## Privacy and saved data

Skyscraper stores habits, check-ins, settings, and study sessions in the current browser's local storage. It does not send this information to a server, and it does not sync between browsers or devices. Use **Statistics → Export** to make a backup.

The PDF summary feature is separate: the PDF is parsed in your browser, and Skyscraper does not save the file, extracted text, or summary. Only after you select **Summarize PDF**, extracted text is sent to your configured Cloudflare Worker and forwarded to Google Gemini. Do not use confidential or sensitive documents. The AI provider's own data and usage terms apply.

## Set up the private PDF summary service

The GitHub Pages app is static, so it cannot safely store an AI API key. The optional Worker keeps the Gemini key server-side and requires a separate private access code. It enforces a global limit of 10 summary requests per UTC day, an approximate Cloudflare per-IP limit of 5 requests per minute, a 40,000-character input cap, and a 1,000-token output cap. The daily counter is enforced globally with a Durable Object. Failed provider requests also consume a daily request slot.

This is a shared passcode, not individual user accounts. Anyone with the Worker URL and access code can use the same daily allowance. Do not publish or share the access code. The public website alone cannot authenticate a person; use an identity provider if you later want multiple invited users with separate accounts. Rate limits and request caps reduce exposure but do not guarantee zero cost. Google AI Studio free-tier availability and quotas can change; check the current terms and keep any provider quota/billing settings conservative.

1. Create a Google Gemini API key in Google AI Studio and use its free tier to prioritize no-cost requests. The Worker uses Gemini 3.5 Flash-Lite, which is currently listed as available on the free tier. Free-tier limits and data-use terms can change; read Google's current terms before sending documents. Do not use sensitive PDFs.
2. Install Node.js 22.19 or newer/npm and create a Cloudflare account. In PowerShell, from the project folder:

   ```powershell
   Set-Location .\pdf-worker
   npm install
   npx wrangler login
   npx wrangler deploy
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put SKYSCRAPER_ACCESS_CODE
   npx wrangler deploy
   ```

   The first deploy creates the Worker. For `SKYSCRAPER_ACCESS_CODE`, generate a private value locally (for example, with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`), save it in a password manager, and paste it only into Wrangler's secure prompt and Skyscraper's access-code field. Never share it publicly.
3. In Skyscraper, open **PDF summaries**, enter the deployed Worker base URL (ending in `.workers.dev`) and the private access code, then choose **Connect**. The access code is held in the current browser tab's session storage; **Disconnect** removes it from that tab. The Worker URL is saved locally. To revoke a code everywhere, replace the `SKYSCRAPER_ACCESS_CODE` secret and reconnect with the new code.
4. Choose a text-based PDF and select **Summarize PDF**. Scanned PDFs, password-protected PDFs, files over 15 MB, documents over 200 pages, and extracted text over 40,000 characters are not supported.

The Worker permits the published `https://mowubu.github.io` origin and local development at `http://localhost:8000`. If you change the app's origin, update the `ALLOWED_ORIGINS` list in `pdf-worker/index.mjs` and redeploy. The Worker uses Google's `gemini-3.5-flash-lite` model; provider model access, quota, data-use terms, and pricing are controlled by Google and can change.

PDF.js is loaded from cdnjs at a pinned version and is distributed under the Apache 2.0 license.

## GitHub Pages

To publish this static app, open the repository's **Settings → Pages**, choose **Deploy from a branch**, select `main` and the `/ (root)` folder, then save. The site will be available at:

`https://mowubu.github.io/skyscraper-productivity/`
