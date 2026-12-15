# Operator Guide: Mission 100 Agent

A step-by-step daily guide for the merchandiser or marketer who runs the store.
Walkthrough video (3 min 21 s): [OneDrive](https://postechackr-my.sharepoint.com/:v:/r/personal/seungjoo612_postech_ac_kr/_layouts/15/stream.aspx?id=%2Fpersonal%2Fseungjoo612%5Fpostech%5Fac%5Fkr%2FDocuments%2FTeam2%5FMission100%5FWalkthrough%20%281%29%2Emp4&share=cQq9WTveqMLTRZTPEOCKco96EgUDxeJMvsZZ016CU9%5FDCIllfg) · Live demo: https://heyleyy.github.io/mission100/

---

## 0. Start the services

### Option A: Docker (one command)

```bash
cp .env.example .env          # then fill in your own keys (never commit .env)
docker compose up --build     # web app http://localhost:8080 · backend http://localhost:8787
```

- `worker`: the backend (Cloudflare Worker code run with `wrangler dev`). It keeps every API key, signs Coupang requests and proxies the LLM, 도매꾹, Naver and Meta calls.
- `site`: the web app (static files served by nginx).
- `scheduler`: a read-only check for new Coupang orders every 30 minutes. It never writes; writes go through the Approval Queue.

**Coupang WING accepts calls only from IP addresses registered in WING.** Run the stack on a machine whose public IP is registered (WING → 판매자정보 → 추가판매정보 → OPEN API).

Opening `http://localhost:8080` on the same machine connects automatically: the backend hands the team token to the local site, so no login is needed.

### Option B: hosted web app + team PC

1. Open https://heyleyy.github.io/mission100/ and sign in with the team account.
2. On the PC whose IP is registered in WING, run `start-coupang.cmd`. `install-autostart.cmd` starts it hidden at every Windows login.

### Restarting services

| Situation | Action |
|---|---|
| Docker stack stopped or keys changed | `docker compose restart worker` (after editing `.env`: `docker compose up -d --build`) |
| Orders screen says "Cannot reach the Coupang PC Worker" | Start `start-coupang.cmd` on the team PC, or check that `docker compose ps` shows `worker` running |
| Logs | `docker compose logs -f worker` · on the team PC: `worker/pc-worker.log` |
| Try the app without keys | Open `http://localhost:8080/?demo=1`, or Settings → Import JSON → `data/sample_export.json` |

---

## 1. Morning check (10 minutes)

![Dashboard](docs/img/01_dashboard.png)

1. **Dashboard:** look at orders against the goal of 100, profit after ads, and "Today's top action".
2. **Orders → Sync from Coupang:** pulls new orders through the WING Open API. Orders that must ship by tomorrow are flagged in red. Buyer details stay in memory only.

![Orders after sync](docs/img/02_orders_sync.png)

---

## 2. Fulfil each new order (the 4 steps)

1. **Check the supplier.** Open the product in Coupang Register (it loads the supplier's options and stock) and confirm the ordered option is in stock. Do not continue if it is sold out. Instead, cancel the order on Coupang with the reason "품절" and set that option's stock to 0.
2. **Approve the supplier order.** The order appears in the Approval Queue with its cost and profit. Approving it places the 도매꾹 order. This is a paid action, so the team must have enough 도매꾹 e-money.
3. **Confirm on Coupang** (Confirm selected → 상품준비중).
4. **Tracking:** press **Get 도매꾹 tracking → Coupang**. It uploads the tracking number once the supplier has shipped (in December this took 3–20 hours), so press it again later the same day if nothing is found yet.

![Execution log](docs/img/07_execution_log.png)

---

## 3. Review the Approval Queue

![Agent diagnosis](docs/img/05_agent_diagnosis.png)

The agent only **proposes**; nothing changes on Coupang, in the ads console or on social media until a person approves.

| Proposal kind | What approving does | Check before approving |
|---|---|---|
| `supplier_order` | Places the paid 도매꾹 order | Option and quantity match the Coupang order; stock OK; cost |
| `order_ack` / `invoice_upload` | Confirms the order / uploads tracking on Coupang | Correct order and courier |
| `price_change`, `coupon` | Changes price or coupon on Coupang | New price ≥ price floor (≥ ₩2,500 profit and ≥ 25% margin) |
| `stock_change`, `sale_toggle` | Sets stock / stops sale | Matches the supplier's real stock |
| `keyword_change` | Creates a checklist item for the Coupang Ads console (no public ads API) | Keyword really has ≥ 20 clicks and 0 orders, or ROAS below break-even |
| `product_create`, `title_change` | Creates / edits a listing | Images show the real product; no brand words; attributes complete |
| `instagram_post`, `threads_post` | Publishes a post | Caption has no health or medical claims |

Press **Approve** or **Reject**. The result appears under **History**.

![Approval queue](docs/img/06_approval_queue.png)

---

## 4. Ads: weekly report and guardrails

![Ads report](docs/img/04_ads_report.png)

1. Coupang Ads has no public API. Download the campaign report (Excel → save as CSV) and use **Ads & Coupons → Import report CSV**. Check the column mapping: impressions = 노출수, spend = 광고비, orders = 총 주문수(14일), revenue = 총 전환매출액(14일).
2. The app gives a verdict for each keyword (keep / lower bid / pause / exclude) using:
   - **Break-even ROAS** = selling price ÷ unit profit (about 270–330% for our items)
   - **Max CPC** = unit profit × conversion rate (about ₩50 at our real 1.4% CVR)
   - **Stop-loss:** pause after 20 clicks with 0 orders
3. **Adjust the guardrails** in Settings → Business rules: weekly ad cap (₩70,000), daily ad cap (₩10,000), pause clicks (20), minimum profit (₩2,500), minimum margin (25%), minimum stock (20).
4. Keep campaigns on **search keywords**. Non-search placements gave 0.29% CTR and 89% ROAS in December.

---

## 5. Finding and listing new products

![Product discovery](docs/img/03_discovery.png)

1. **Product Discovery:** enter keywords (or press Suggest), then Search & score. Hard filters remove items below the margin, low stock, slow shipping, KC-certification items and brand-risk words.
2. **Coupang Register:** loads the supplier's options, notices and images, builds a white-background main image and the detail page, and runs a validation checklist.
3. **Approve the listing** in the Approval Queue. Coupang approval usually takes a few hours; rejected items show Coupang's reason so they can be fixed.

---

## 6. Rules that protect the store

- Never list brand, character or logo products, children's items, electrical items that need KC certification, cosmetics, or items with random colours.
- Main images: pure white background, product ≥ 85% of the width or height, no text or props (Coupang ad image rule).
- Re-sync stock with the supplier before running ads; a sold-out option leads to a cancelled order.
- Never paste API keys or the team token into chats, screenshots or GitHub.
