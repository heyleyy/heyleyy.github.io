# Mission 100 Agent (Team 2)

A marketing agent for our Coupang dropshipping project. It is built from `Team_2_AI_Agent_Architecture_Design.pdf`. The interface follows Purity UI.

```
mission100-agent/
├─ site/      → the website (HTML, CSS, JS). Copy this to your github.io repository.
└─ worker/    → the API proxy (Cloudflare Worker). Holds every API key. Deploy from your PC.
```

**Live demo:** https://heyleyy.github.io/mission100/ · **Walkthrough video (3 min):** [OneDrive](https://postechackr-my.sharepoint.com/:v:/r/personal/seungjoo612_postech_ac_kr/_layouts/15/stream.aspx?id=%2Fpersonal%2Fseungjoo612%5Fpostech%5Fac%5Fkr%2FDocuments%2FTeam2%5FMission100%5FWalkthrough%20%281%29%2Emp4&share=cQq9WTveqMLTRZTPEOCKco96EgUDxeJMvsZZ016CU9%5FDCIllfg) · **Operator guide:** [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md)

## Quick start with Docker (reproducible setup)

```bash
cp .env.example .env          # fill in your own API keys; .env is git-ignored
docker compose up --build     # web app http://localhost:8080 · backend http://localhost:8787
```

Open `http://localhost:8080/?demo=1` to try it with sample data (or Settings → Import JSON → `data/sample_export.json`).
Daily operation, the Approval Queue, ad guardrails and restarts are described in [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md); the data model is in [data/README.md](data/README.md).
Coupang WING only accepts registered IP addresses, so run the stack on a machine whose IP is registered in WING.

## Why there are two parts

GitHub Pages only serves static files, and anyone can read a public github.io page.
**API keys must never be put in `site/` or committed to GitHub.**

Most of our APIs also refuse calls made directly from a browser:
- Coupang WING and Naver Search Ad need HMAC-signed requests.
- Naver, 도매꾹 and Meta block browser calls (CORS).

The Worker is a small free server on Cloudflare that does three things:
1. keeps the keys as encrypted secrets
2. signs the requests
3. passes the results back to the website

```
github.io website ──(team token)──▶ Cloudflare Worker ──(real API keys)──▶ Claude, Gemini, Coupang, Naver, 도매꾹, Meta
```

The website stores its data (products, orders, experiments, approval queue) in the browser.
Use **Settings → Export JSON** to share data with teammates or keep a backup.

---

## Where to put the API keys

All keys go into the **Worker as secrets**. The website only needs the Worker URL and a team token.

| Secret name | Where to get it | Used for |
|---|---|---|
| `TEAM_TOKEN` | Make one up: a long random string | Password between the website and the Worker (**required**) |
| `POSTECH_API_KEYS` | genai.postech.ac.kr → API key. Several members' keys can be joined with commas: `key1,key2` | Copilot, weekly judgment, titles, detail pages, captions (Claude models on POSTECH credits). When a key's weekly credits run out, the next key is used |
| `ANTHROPIC_API_KEY` (optional) | console.anthropic.com → API Keys | Used only if `POSTECH_API_KEYS` is empty |
| `GEMINI_API_KEY` | aistudio.google.com → Get API key | Ad images made from the product photo |
| `COUPANG_ACCESS_KEY`, `COUPANG_SECRET_KEY`, `COUPANG_VENDOR_ID` | WING → 판매자정보 → 추가판매정보 → OPEN API 키 발급 | Products, prices, orders, order confirmation, tracking upload |
| `NAVER_AD_API_KEY`, `NAVER_AD_SECRET`, `NAVER_AD_CUSTOMER_ID` | searchad.naver.com → 도구 → API 사용 관리 | Keyword search volume and competition |
| ~~`NAVER_CLIENT_ID`, `NAVER_CLIENT_SECRET`~~ | Not needed | Naver closed the Shopping search API on 2026-07-31 and moved DataLab to the paid NAVER API HUB. Competitor prices are entered by hand in Price Optimizer |
| `DOMEGGOOK_API_KEY` | domeggook.com → 오픈API 신청 | Supplier products, prices and stock (도매꾹 and 도매매) |
| `IG_USER_ID`, `META_ACCESS_TOKEN` | Meta for Developers (Instagram Business/Creator account linked to a Facebook Page) | Publishing approved Instagram posts |
| `THREADS_USER_ID`, `THREADS_ACCESS_TOKEN` | Meta for Developers → Threads API | Publishing approved Threads posts |

You do not need every key on day one. A screen whose key is missing shows a clear error, and **Settings & APIs → Test connection** lists which keys are set.

Non-secret settings are in `worker/wrangler.toml` (`[vars]`):
- `ALLOWED_ORIGINS`: your github.io address, for example `https://your-id.github.io`. Requests from other websites are refused.
- `GEMINI_IMAGE_MODEL`: the Gemini image model name. Check AI Studio for the current one.
- `META_GRAPH_VERSION`: the Graph API version for Instagram.

---

## Setup (about 20 minutes)

### 1. Deploy the Worker (once)

You need Node.js 20+ (nodejs.org) and a free Cloudflare account.

```bash
cd worker
npm install
npx wrangler login                     # opens the browser
# edit wrangler.toml: ALLOWED_ORIGINS = "https://<your-id>.github.io"
npx wrangler secret put TEAM_TOKEN     # paste the value when asked
npx wrangler secret put POSTECH_API_KEYS   # key1,key2
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put COUPANG_ACCESS_KEY
npx wrangler secret put COUPANG_SECRET_KEY
npx wrangler secret put COUPANG_VENDOR_ID
# ...repeat for the other keys in the table above
npx wrangler deploy
```

`deploy` prints the Worker URL, for example `https://mission100-proxy.<you>.workers.dev`.

To add or change a key later, either:
- run `npx wrangler secret put NAME` again, or
- use Cloudflare dashboard → Workers → mission100-proxy → Settings → Variables and Secrets.

There is no need to redeploy the site.

For local testing, copy `.dev.vars.example` to `.dev.vars`, fill it in and run `npx wrangler dev`. Never commit `.dev.vars`.

### 2. Publish the website on github.io

1. In your `<your-id>.github.io` repository, create a folder such as `mission100/`.
2. Copy **everything inside `site/`** into it: `index.html`, `assets/` and `.nojekyll`.
3. Commit and push. The app is now at `https://<your-id>.github.io/mission100/`.

Only `site/` goes into the github.io repository. Keep `worker/` out of it, or at least keep `.dev.vars` out.

### 3. Connect them

1. Open the website and go to **Settings & APIs**.
2. Enter the **Worker URL** and the **team token**, then press **Save**.
3. Press **Test connection**. Every service with a key turns green.

Each team member does this once in their own browser. The token is saved only in that browser.

### 4. Try it without keys

To present the app or try it before the keys are ready, open `https://<your-id>.github.io/mission100/?demo=1`, or press **Settings → Load demo data**. The top bar then shows `DEMO DATA`. Remove the sample data with **Settings → Clear all data**.

To run it on your PC: `cd site && python -m http.server 8000`, then open http://localhost:8000. Pages opened as files (double-click) do not work, because the app uses JavaScript modules.

---

## Team PC: connect without typing anything

- `worker/.dev.vars` has `LOCAL_CONFIG=1`, so the PC Worker answers `GET /local-config` with the team token — only to our own site (ALLOWED_ORIGINS / localhost). The Cloudflare Worker never has this flag.
- When the site opens without a token, it asks the PC Worker and saves the token in that browser. Chrome may ask once to allow access to devices on the local network: click **Allow**.
- `install-autostart.cmd` (run once) starts the PC Worker hidden at every Windows login (`start-coupang-hidden.vbs`, log in `worker/pc-worker.log`). To undo, delete the shortcut in `shell:startup`.

## Agent Copilot: the full launch pipeline

Ask e.g. “도매꾹에서 ○○ 상품 하나 골라서 쿠팡 등록 승인 요청까지 준비해줘”. The agent runs `discover_products` → `get_supplier_item` → `add_product_draft` → `save_listing` (writes the display name and detail page itself) → `prepare_coupang_registration`, fills missing attributes from the supplier facts and queues **Register on Coupang**. Nothing reaches Coupang until a person approves it.

## Product images for Coupang (manual generation)

Coupang Register → **Images**: **Write image prompts** makes 4 prompts (main white-background 1:1, lifestyle, detail, size) with copy buttons. Save the supplier photo (click it), attach it as the reference in ChatGPT/Gemini/any image tool, paste a prompt, check the result matches the real product, then **Upload final images**. The app checks ≥ 500×500, shrinks to ≤ 1500 px, saves a JPEG and stores it in the Worker's `IMAGES` KV namespace, served publicly at `/img/<id>.jpg` so Coupang can download it. The first image is the main image (대표이미지); images uploaded after queuing are still used when the registration is approved. The agent tool `write_image_prompts` fills the same card.

## Running without Naver (default)

Naver Search Ad keys are optional. Without them: Listing Builder and the agent's `keyword_research` build an AI keyword plan (title / tag / ad-only roles, rough demand level, no real volumes); Product Discovery scores demand, competition and trend as neutral, so margin and shipping speed decide the ranking; real keyword performance comes from the Coupang Ads report in Ads & Coupons. If someone signs up later, set `NAVER_AD_*` on the Worker and the real volumes are used automatically.

## What each screen does

| Screen | What it does | APIs |
|---|---|---|
| Dashboard | Revenue, profit after ads, orders against the goal of 100, ROAS, the pace needed, the ad wallet, today's top action and the funnel bottleneck | – (local data) |
| Product Discovery | Searches 도매꾹/도매매, scores products (30% demand, 30% margin, 15% competition, 15% trend, 10% shipping) and applies hard filters | 도매꾹, Naver Search Ad, DataLab, Shopping, Claude |
| Products & Costs | Profit per unit, break-even ROAS, max bid, price floor, cost breakdown and stock or Item Winner alerts | Coupang (import), 도매꾹 (stock) |
| Price Optimizer | Profit curve over price in ₩100 steps (demand model with an Item Winner bonus), scenarios and competitor prices. Proposes price changes | Naver Shopping → Coupang (after approval) |
| Listing Builder | Keyword plan (W4), three title suggestions with scores, and a PAS detail page with a mobile preview and HTML download | Naver Search Ad, Claude |
| Content Studio | Image prompt, Gemini images that keep the real product photo, an A/B pick, a Reels storyboard and a slideshow video made in the browser | Claude, Gemini |
| Coupang Register | Loads the 도매꾹/도매매 item (options, origin, image licence, resale ban), picks the category (Coupang guess or one of ours) and fills the required notices and attributes. Option prices default to at least the minimum profit. After the checklist passes it goes to the approval queue; approving it calls Coupang's create-product API with review requested. Shipping and returns are copied from an approved product | Coupang WING (PC Worker), 도매꾹 |
| Ads & Coupons | Imports the Coupang Ads CSV report and gives a verdict for each keyword (pause, exclude, lower, raise), coupon maths and safety limits | – (Coupang Ads has no public API) |
| Social Posts | Instagram and Threads drafts, a weekly calendar, and posts by performance. Publishing happens only after approval | Claude, Instagram Graph API, Threads API |
| Orders | Syncs orders every 30 minutes, shows the four-step checklist, confirms orders (상품준비중) and uploads tracking after approval. Buyer details are kept in memory only | Coupang WING |
| Strategy Lab | Strategy options with the chance of reaching 100 (1,000 Monte-Carlo runs), the path-to-100 chart and the experiment log | Claude |
| Agent Copilot | Chat with a visible tool trace, the weekly Comprehensive Marketing Judgment, the approval queue and learnings | Claude (tool use) |
| Settings & APIs | Worker connection, service status, autonomy switches, business rules, models, export/import and the audit log | Worker `/health` |

### Safety rules built in
- **Reading is free; writing needs approval.** Every change to Coupang, prices, coupons or social media goes to the approval queue. The AI's only "write" tool is `propose_action`.
- The Worker refuses Coupang write requests unless they come from the approval queue (`write:true`), and it allows only Coupang seller API paths.
- **Code calculates and the AI explains.** All money formulas are in `site/assets/js/calc.js`.
- The rules (minimum profit per order, maximum price step, days between price changes, ad caps) are checked before a proposal is queued. Edit them in Settings.
- The rule-based daily check (stock, price, losing keywords, ship-by dates) runs when the app is first opened each day and costs nothing.

---

## Things to verify when connecting real accounts

These follow each provider's published documentation, but check them against your own account:

1. **Coupang WING**
   - Some endpoint versions or fields may differ for your contract. They are listed in `site/assets/js/api.js` (`coupang` object).
   - WING accepts calls only from registered IPs, and Cloudflare's IPs change. So Coupang calls go to the **PC Worker**:
     1. Register the PC's public IP in WING (판매자정보 → 추가판매정보 → OPEN API → 허용 IP).
     2. Put `TEAM_TOKEN` and the three `COUPANG_*` values in `worker/.dev.vars`.
     3. Double-click `start-coupang.cmd` and keep the window open.
     4. In Settings, `Coupang PC Worker URL` = `http://localhost:8787` (the default). Coupang features work only in the browser on that PC.
   - If the PC moves to another network, its IP changes and must be registered again.
2. **도매꾹 OpenAPI**
   - The JSON shape differs between API versions. `normalizeSupplierItems()` in `api.js` finds the item list automatically.
   - If fields come out empty, check `DOMEGGOOK_LIST_VER` and `DOMEGGOOK_VIEW_VER` (Worker vars).
3. **Gemini model name**
   - Image models are renamed often. Set `GEMINI_IMAGE_MODEL` to the current image model in AI Studio.
4. **Instagram**
   - It needs a **public image URL**. Download the image from Content Studio, put it in your github.io repository under `media/` and use that URL.
5. **Coupang Ads**
   - There is no public API, so export the keyword report as CSV each day: 광고 관리 → 보고서 → 키워드 보고서 → CSV.
   - Bid changes become a checklist that someone applies in the ads console.
6. **POSTECH GenAI**
   - The Worker translates the app's Claude requests to POSTECH's OpenAI-compatible endpoint and back. Check the model names in the POSTECH console match `claude-opus-5-5`, `claude-sonnet-5-5` and `claude-haiku-5-5`.
   - Prompt caching, adaptive thinking and forced tool calls are not available there, so structured answers are requested as JSON in the prompt (retried once if invalid).
   - Copilot chat uses Sonnet; Opus is used only for the weekly judgment. **Settings → AI models** shows the weekly credits of each key.
7. **Costs**
   - Gemini (images) still uses a personal Google AI Studio key; set a spend limit there.

## Coupang Register: own images, option images, sets
- **Detail page images (상세페이지):** upload long images in Images → *Upload detail images* (sorted by file name). When set, they replace the supplier's detail images and the Listing Builder text in the Coupang detail page.
- **Option images:** with 2+ uploaded images, each option row has an *Option image* menu; that image becomes the option's main image (대표이미지) and the shared images follow.
- **Minimum order > 1:** items the supplier sells in units of N are listed as `N개 세트` (price and profit use N × unit price + one shipping fee). Order N pieces from the supplier for each Coupang order. Set options also fill the 수량 attribute with `N개`.
- **Discovery** no longer drops MOQ > 1 items or KC-related words (team decision); brand names are still filtered.
