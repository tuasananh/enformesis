# Chrome Web Store Publishing Kit — Enformesis

Everything needed to publish `@enformesis/extension` on the Chrome Web Store Developer Dashboard (<https://chrome.google.com/webstore/devconsole>).

---

## 1. Prerequisites (Developer Account)

1. **Google Account with 2-Step Verification enabled** (required by Chrome Web Store before publishing).
2. **One-time \$5.00 USD developer registration fee** paid through Google Payments (international Visa/Mastercard debit or credit card works from Vietnam; make sure your Google Payments billing profile matches your card).
3. **Developer Account tab completed**:
   - **Publisher display name** (publicly shown as _"Offered by ..."_)
   - **Verified contact email** (click the verification link Google emails you)
   - **Privacy Policy URL**: `https://enformesis-api.iamkilkuwu.workers.dev/privacy`
     - _Note:_ If you prefer a different public contact email than `tuasananh@gmail.com`, update it in `apps/pwa/public/privacy/index.html` before deploying.

---

## 2. Exact Upload & Deployment Order (Do Not Skip Step 4!)

> **Critical:** The Chrome Web Store assigns a **new permanent 32-character Extension ID** when you upload your draft `.zip`. Your Cloudflare Worker API restricts extension CORS via `ALLOWED_EXTENSION_IDS` in `apps/api/wrangler.toml`. Add the new CWS Item ID and redeploy **before** clicking _Submit for Review_ so reviewers and live users are never blocked by CORS.

1. **Deploy the Privacy Policy page first** so Google's verifier gets HTTP `200`:
   ```bash
   pnpm deploy
   ```
   Verify `https://enformesis-api.iamkilkuwu.workers.dev/privacy` loads in an incognito tab.
2. **Build the production `.zip` package**:
   ```bash
   pnpm --filter @enformesis/extension zip
   ```
   Upload the generated archive from `apps/extension/.output/enformesisextension-0.1.0-chrome.zip` via **Dashboard → + New Item**.
3. **Copy your new Chrome Web Store Item ID** from the top of the item page (the 32-character lowercase string in the URL `.../item/<ITEM_ID>/...`).
4. **Allowlist the CWS Item ID in your API & redeploy**:
   Edit `apps/api/wrangler.toml`:
   ```toml
   ALLOWED_EXTENSION_IDS = 'mfndklibaaeiganigeocfjgpmpjogcjh,<PASTE_CWS_ITEM_ID_HERE>'
   ```
   Then run:
   ```bash
   pnpm deploy
   ```
5. **Fill out the Store Listing & Privacy Practices tabs** using the exact copy and assets below.
6. **Review & Submit for Review** (avoid editing the listing while review is in progress, as edits can reset review state).

---

## 3. Store Listing Tab (Copy-Paste Ready)

- **Name** _(taken from manifest)_:
  `Enformesis — Smart Vocabulary Companion`
- **Summary** _(taken from manifest, 127 / 132 chars)_:
  `Double-click any word on any webpage or YouTube caption for instant definitions, audio, and one-click spaced-repetition saving.`
- **Category**: `Education`
- **Language**: `English`
- **Official Homepage URL**: `https://enformesis-api.iamkilkuwu.workers.dev`
- **Support URL**: `https://enformesis-api.iamkilkuwu.workers.dev/privacy` _(or your GitHub repository issues page if public)_

### Detailed Description

```text
Enformesis turns everyday reading and YouTube watching into effortless spaced-repetition vocabulary practice. Double-click any English word to see clear definitions, UK/US pronunciation audio, Vietnamese meanings, and save it in one click—with its real context sentence—for smart daily review.

KEY FEATURES

• Double-Click Instant Lookup on Any Webpage
  Double-click any word while reading articles, documentation, or study passages to open a clean floating lookup card with English definitions, IPA phonetics, UK/US audio pronunciation, Vietnamese meanings, collocations, and synonyms.

• YouTube Caption & Transcript Capture
  Double-click any word inside YouTube captions or the transcript panel. Enformesis gently pauses the video, captures the caption sentence, and attaches the exact ?t= timestamp link so you can jump back to the exact moment during review.

• Spotlight Popup Search (English & Vietnamese)
  Click the Enformesis toolbar icon to search by English word or Vietnamese meaning (with or without Vietnamese diacritics), browse recent lookups, and drill down into unfamiliar words inside definitions with full breadcrumb history.

• Right-Click Lookup on Webpages & PDFs
  Highlight any word or multi-word phrase on any webpage or in Chrome's built-in PDF viewer and choose "Look up '...'" from the right-click context menu to read definitions first, then save if you want it.

• Optional AI Contextual Explanations
  Click "AI" inside the lookup card when you want a contextual explanation tailored to the exact sentence you are reading.

• Focus Mode for Distraction-Free Study & Mock Tests
  Need popups out of the way during timed reading or exam practice? Turn on Focus Mode for the current tab or all tabs—for a timed duration or until switched off—with a live countdown badge on the toolbar icon.

• Offline Queue & Cross-Device Sync
  Look up words immediately without signing in, or pair with the free Enformesis web app (PWA) using an 8-character connect code to sync your saved words and FSRS spaced-repetition review cards across desktop and mobile. Offline saves queue locally and sync automatically once you reconnect.

PRIVACY FIRST
No ads, no analytics trackers, and no background browsing-history collection. Enformesis only reads the word and surrounding context sentence when you explicitly double-click a word, search in the popup, or click Save.
```

### Graphic Assets (All in `apps/extension/store-assets/`)

| CWS Dashboard Slot                  | File                                   | Spec Verified                                     |
| ----------------------------------- | -------------------------------------- | ------------------------------------------------- |
| **Store icon**                      | `store-icon-128.png`                   | `128×128` PNG (RGBA, 96×96 artwork + 16px margin) |
| **Screenshot 1**                    | `screenshot-1-double-click-lookup.png` | `1280×800` 24-bit RGB PNG (no alpha)              |
| **Screenshot 2**                    | `screenshot-2-youtube-captions.png`    | `1280×800` 24-bit RGB PNG (no alpha)              |
| **Screenshot 3**                    | `screenshot-3-spotlight-popup.png`     | `1280×800` 24-bit RGB PNG (no alpha)              |
| **Screenshot 4**                    | `screenshot-4-focus-mode-and-sync.png` | `1280×800` 24-bit RGB PNG (no alpha)              |
| **Small promo tile**                | `promo-small-440x280.png`              | `440×280` 24-bit RGB PNG (no alpha)               |
| **Marquee promo tile** _(optional)_ | `promo-marquee-1400x560.png`           | `1400×560` 24-bit RGB PNG (no alpha)              |

---

## 4. Privacy Practices Tab (Copy-Paste Ready)

### Single Purpose Description

```text
Enformesis helps users look up English vocabulary in context on webpages, YouTube captions, and PDFs, and save words with their context sentences to their personal Enformesis spaced-repetition study bank.
```

### Permission Justifications

- **`storage`**:

  ```text
  Stores user preferences (accent, Vietnamese toggle, double-click toggle), recent lookups, Focus Mode timer state, offline unsynced vocabulary captures, and authentication tokens (when the user pairs an account) locally via chrome.storage.local.
  ```

- **`activeTab`**:

  ```text
  Reads the active tab's title and URL only when the user explicitly clicks the "Look up '...'" right-click context menu item (such as in Chrome's PDF viewer) or opens the extension popup to start tab-scoped Focus Mode.
  ```

- **`contextMenus`**:

  ```text
  Adds a single "Look up '%s'" item to the text-selection right-click menu so users can look up selected words or phrases on webpages and in Chrome's built-in PDF viewer before deciding to save them.
  ```

- **`alarms`**:

  ```text
  Drives two MV3 background timers: (1) retrying queued offline vocabulary saves when connectivity returns, and (2) updating and automatically ending timed Focus Mode sessions.
  ```

- **Host permissions (`https://enformesis-api.iamkilkuwu.workers.dev/*`)**:

  ```text
  Connects to the Enformesis backend API to fetch dictionary definitions, autocomplete suggestions, UK/US pronunciation audio, optional user-triggered AI contextual explanations, account pairing, and vocabulary sync.
  ```

- **Content script on `<all_urls>` & `https://*.youtube.com/watch*`** _(if prompted for broad host access)_:
  ```text
  Enables the core feature: double-clicking any word on any webpage (or YouTube caption/transcript) opens the isolated Shadow DOM lookup popover right beside the word, captures the surrounding sentence when the user chooses to save, and pauses YouTube captions with the current ?t= timestamp. No page data is read or transmitted in the background.
  ```

### Remote Code

- **Are you using remote code?** → Select **`No, I am not using Remote code`**
- _Why:_ All executable JavaScript and CSS are statically bundled inside the extension package by WXT/Vite. The extension only exchanges JSON data and audio bytes with `enformesis-api.iamkilkuwu.workers.dev` (never `eval`, `new Function`, or remote `<script>` tags).

### Data Usage Disclosures

Check **ONLY** the data types Enformesis actually handles:

- [x] **Personally identifiable information** — _Email address and display name, collected only when a user optionally signs in with Google in the Enformesis web app and pairs the extension._
- [x] **Authentication information** — _Access and refresh tokens stored locally in `chrome.storage.local` when the user pairs their account._
- [x] **Website content** — _Only the specific word, surrounding context sentence, page title, and page URL (plus YouTube timestamp) explicitly selected and saved by the user._
- [ ] Health information _(unchecked)_
- [ ] Financial and payment information _(unchecked)_
- [ ] Personal communications _(unchecked)_
- [ ] Location _(unchecked)_
- [ ] Web history _(unchecked — Enformesis does not passively track or record browsing history)_
- [ ] User activity _(unchecked — Enformesis does not monitor clicks, scrolling, or keystrokes)_

### Limited Use Policy Certifications

Check all 3 required certification boxes:

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

### Privacy Policy URL

`https://enformesis-api.iamkilkuwu.workers.dev/privacy`

---

## 5. Reviewer Testing Instructions (Optional Field in Dashboard)

Paste this into the _Testing instructions_ / _Notes for reviewer_ box to speed up review:

```text
No login is required to test the core features:
1. Open any English article (e.g., Wikipedia) and double-click any English word. The Enformesis lookup popover appears with English/Vietnamese definitions, UK/US pronunciation audio, and a Save button (which saves locally when unpaired).
2. Click the Enformesis toolbar icon to open the Spotlight popup, type an English word (e.g., "mitigate") or Vietnamese term (e.g., "pho bien"), and press Enter.
3. Highlight any word or phrase on a webpage or in a PDF, right-click, and select "Look up '...'" to open the lookup card (or Spotlight popup on PDFs) and optionally save it.
4. Open the toolbar popup -> click "Focus" in the bottom dock -> start a timed Focus Mode session to confirm double-click popups pause and the toolbar badge updates.
5. Open any YouTube video with captions enabled and double-click a word in the caption overlay or transcript panel to confirm the video pauses and captures the ?t= timestamp.
Optional account sync can be tested by opening https://enformesis-api.iamkilkuwu.workers.dev/pair, signing in with Google, generating an 8-character code, and pasting it into the popup's Account drawer.
```
