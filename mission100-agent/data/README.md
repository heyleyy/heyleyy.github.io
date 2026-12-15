# Data: storage and sample data

The app has **no database server**. Each "table" is a JSON array (or object) in the browser's
`localStorage` under the key `m100:<name>`. Teammates move data with **Settings → Export JSON / Import JSON**.
Buyer names, phone numbers and addresses are never stored: they are held in memory only while an order is processed.

| Key | Contents |
|---|---|
| `products` | Our listings: price, supplier cost and shipping, stock, Coupang IDs, 도매꾹 item number |
| `orders` | Coupang orders (no buyer data): status, ship-by date, supplier order no., courier, tracking, 4 fulfilment steps |
| `adDaily` | Ad results per day (impressions, clicks, spend, orders, revenue) |
| `adKeywords` | Keyword rows imported from the Coupang Ads report CSV, with the agent's verdict |
| `approvals` | Approval Queue: every proposed write action (kind, payload, status, result) |
| `experiments`, `learnings` | Strategy Lab optimisation log and lessons |
| `posts` | Instagram / Threads drafts and results |
| `rules` | Business rules for the calculation module (fee, minimum profit and margin, ad caps, pause rules) |
| `settings` | Worker URL and team token (never exported) |

## Sample data (avoids empty screens)

- **Option 1:** open the app with `?demo=1` (for example `http://localhost:8080/?demo=1`). It loads simulated data, clearly flagged as DEMO.
- **Option 2:** Settings → Import JSON → `data/sample_export.json` (the same demo data as a file).

Settings → Clear all data removes it again.
