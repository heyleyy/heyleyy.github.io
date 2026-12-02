// Agent Copilot: Claude tool-use loop + rule-based daily check.
// Read tools run freely. The only "write" tools add items to the local approval queue
// or memory; nothing reaches Coupang, Meta or a supplier until a person clicks Approve.
import { settings, rules, products, orders, adKeywords, experiments, learnings, kpis, propose, saveIn, audit, product, adCostPerOrder, weeklyOrders, db, isLive, approvals } from './state.js';
import { unitProfit, breakEvenRoas, maxBid, optimizePrice, keywordVerdict, chanceToReach, priceFloor } from './calc.js';
import { claude, supplierSearch, normalizeSupplierItems, naverKeywords, naverMissing, aiKeywordPlan } from './api.js';
import { today, addDays } from './ui.js';
import { autoRun } from './actions.js';
import { saveProduct } from './state.js';
import { loadSupplier, defaultItems, prepareRegistration, buildPayload, form, shippingTemplate, writeImagePrompts } from './coupang-product.js';
import { search as discoverSearch } from './screens/discovery.js';

const r0 = (x) => Math.round(x);

export const TOOLS = [
  { name: 'get_overview', description: 'Mission progress: orders vs goal, required daily pace, last-7-day revenue, profit after ads, ad spend, ROAS, ad wallet, days left, and the business rules.', input_schema: { type: 'object', properties: {} } },
  { name: 'list_products', description: 'All products with price, unit profit, margin, break-even ROAS, max CPC bid, supplier stock, Item Winner status, weekly orders and ad cost per order.', input_schema: { type: 'object', properties: {} } },
  { name: 'get_orders', description: 'Order pipeline counts and orders at risk of missing the ship-by date.', input_schema: { type: 'object', properties: { days: { type: 'integer', description: 'Look-back window in days (default 14)' } } } },
  { name: 'get_ad_keywords', description: 'Imported Coupang Ads keyword results with the rule-based verdict (keep, raise, lower bid, pause, exclude).', input_schema: { type: 'object', properties: { productId: { type: 'string' } } } },
  { name: 'optimize_price', description: 'Run the price model for one product: profit-maximising price, price floor, current price, recommended next step (within the max step rule).', input_schema: { type: 'object', properties: { productId: { type: 'string' }, competitorMin: { type: 'number', description: 'Cheapest identical competitor price, if known (Item Winner threshold)' } }, required: ['productId'] } },
  { name: 'keyword_research', description: 'Keyword ideas for up to 5 hint keywords. Uses the Naver keyword tool (real monthly searches) when connected; otherwise returns an AI keyword plan with title/tag/ad-only roles and a rough demand level (no real volumes).', input_schema: { type: 'object', properties: { hints: { type: 'array', items: { type: 'string' }, maxItems: 5 } }, required: ['hints'] } },
  { name: 'search_suppliers', description: 'Search 도매꾹 (market=dome) or 도매매 (market=supply) for dropshipping products. Returns supply price, shipping, stock.', input_schema: { type: 'object', properties: { keyword: { type: 'string' }, market: { type: 'string', enum: ['dome', 'supply'] } }, required: ['keyword'] } },
  { name: 'discover_products', description: 'Product Discovery: search 도매꾹/도매매 for up to 3 keywords, apply the hard filters (margin, stock, MOQ, shipping, KC/brand risk) and rank by score. Returns the top candidates that passed, with supplier no., cost, suggested price, margin and score.', input_schema: { type: 'object', properties: { keywords: { type: 'array', items: { type: 'string' }, maxItems: 3 }, minMargin: { type: 'number', description: 'default from rules, e.g. 0.25' } }, required: ['keywords'] } },
  { name: 'get_supplier_item', description: 'Full 도매꾹/도매매 item page facts: title, price, options with price differences and stock, size, origin, manufacturer, image licence, resale ban, keywords. Use before writing copy (only state facts from here).', input_schema: { type: 'object', properties: { no: { type: 'string' }, market: { type: 'string', enum: ['dome', 'supply'] } }, required: ['no'] } },
  { name: 'add_product_draft', description: 'Add a supplier item to Products & Costs as a draft (local only, nothing goes to Coupang). Returns the productId used by the next steps.', input_schema: { type: 'object', properties: { no: { type: 'string' }, market: { type: 'string', enum: ['dome', 'supply'] }, keyword: { type: 'string', description: 'main search keyword' } }, required: ['no'] } },
  { name: 'save_listing', description: 'Save the Coupang display name and the detail page copy you wrote (Korean) for a draft product. Use only facts from get_supplier_item; no rankings, superlatives (1위, 최고, 최저가) or medical/efficacy claims.', input_schema: { type: 'object', properties: {
    productId: { type: 'string' }, displayName: { type: 'string', description: 'Coupang 노출상품명, ≤ 50 chars: 핵심키워드 + 특징 + 규격/수량' },
    headline: { type: 'string' }, problem: { type: 'string' }, agitate: { type: 'string' }, solution: { type: 'string' }, bullets: { type: 'array', items: { type: 'string' } },
    specs: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, value: { type: 'string' } }, required: ['name', 'value'] } }, tags: { type: 'array', items: { type: 'string' }, description: 'up to 20 search tags' } }, required: ['productId', 'displayName', 'headline', 'bullets'] } },
  { name: 'write_image_prompts', description: 'Write 4 image-generation prompts (main white-background 1:1, lifestyle, detail, size) for a product and show them in Coupang Register → Images, where the user copies them into an image tool and uploads the final images. Call after save_listing.', input_schema: { type: 'object', properties: { productId: { type: 'string' } }, required: ['productId'] } },
  { name: 'prepare_coupang_registration', description: 'Fill the Coupang registration for a draft product (category, 상품고시정보, required attributes, option prices, shipping copied from an approved product) and run the checklist. If the checklist passes and queue is true, puts a "Register on Coupang" item in the approval queue. If something blocks, returns what to fill: call again with attributes/notices. Category: leave empty for Coupang\'s guess, or pass categoryCode (our existing products use the codes shown by list_products).', input_schema: { type: 'object', properties: {
    productId: { type: 'string' }, categoryCode: { type: 'string' }, attributes: { type: 'object', description: 'required attribute name → value, e.g. {"색상":"베이지"}' }, notices: { type: 'object', description: 'notice line → value' },
    prices: { type: 'object', description: 'option itemName → price (KRW)' }, skipOptions: { type: 'array', items: { type: 'string' } }, queue: { type: 'boolean', description: 'default true' } }, required: ['productId'] } },
  { name: 'list_experiments', description: 'Experiment log (hypothesis, action, before, after, effect, learning) and saved learnings.', input_schema: { type: 'object', properties: {} } },
  { name: 'simulate_strategy', description: 'Chance of reaching the order goal by the deadline if daily orders change by a factor (Monte-Carlo, 1000 runs).', input_schema: { type: 'object', properties: { label: { type: 'string' }, dailyOrderMultiplier: { type: 'number', description: 'e.g. 1.3 for +30% orders/day' }, extraDailyOrders: { type: 'number', description: 'Additional orders per day, e.g. from a new product' } }, required: ['label'] } },
  { name: 'propose_action', description: 'Put a change into the human approval queue. This does NOT execute anything. Use for every change you recommend.', input_schema: { type: 'object', properties: {
    kind: { type: 'string', enum: ['price_change', 'coupon', 'keyword_change', 'title_change', 'strategy', 'note'] },
    title: { type: 'string', description: 'Short imperative title' }, detail: { type: 'string', description: 'Evidence and expected effect' },
    productId: { type: 'string' }, expectedWeeklyProfit: { type: 'number' },
    newPrice: { type: 'number', description: 'price_change only' }, discount: { type: 'number', description: 'coupon only (KRW)' },
    keyword: { type: 'string', description: 'keyword_change only' }, verdict: { type: 'string', enum: ['pause', 'exclude', 'raise', 'lower bid'], description: 'keyword_change only' }, bid: { type: 'number' },
    newTitle: { type: 'string', description: 'title_change only' } }, required: ['kind', 'title', 'detail'] } },
  { name: 'save_learning', description: 'Save a lesson to experiment memory so future plans use it.', input_schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];

export async function runTool(name, input = {}) {
  const R = rules();
  switch (name) {
    case 'get_overview': {
      const k = kpis();
      return { today: today(), goal: R.goal, deadline: R.deadline, ordersSoFar: k.totalOrders, ordersNeeded: k.need, daysLeft: k.daysLeft, requiredPacePerDay: +k.requiredPace.toFixed(2), last7AvgPerDay: +k.pace7.toFixed(2), forecastAtDeadline: r0(k.forecast),
        revenueTotal: r0(k.revenue), profitAfterAdsTotal: r0(k.profit), last7: { orders: k.orders7, revenue: r0(k.revenue7), profitAfterAds: r0(k.profit7), adSpend: r0(k.spend7), roas: k.roas7 }, prev7: { orders: k.ordersPrev, revenue: r0(k.revenuePrev), profitAfterAds: r0(k.profitPrev) },
        adWallet: r0(k.wallet), rules: R, pendingApprovals: approvals().filter((a) => a.status === 'pending').map((a) => a.title) };
    }
    case 'list_products':
      return products().map((p) => ({ id: p.id, name: p.name, price: p.price, supply: p.supply, shipping: p.shipping, feeRate: p.feeRate, unitProfit: r0(unitProfit(p)), margin: +(unitProfit(p) / p.price).toFixed(3),
        breakEvenRoas: +breakEvenRoas(p).toFixed(2), maxCpcBid: r0(maxBid(p)), priceFloor: priceFloor(p), stock: p.stock, itemWinner: p.itemWinner, weeklyOrders: weeklyOrders(p.id), adCostPerOrder: r0(adCostPerOrder(p.id)), keywords: p.keywords, lastPriceChange: p.lastPriceChange || null, status: p.status, onCoupang: !!p.sellerProductId, categoryCode: p.categoryCode || null, supplier: p.supplier || null }));
    case 'get_orders': {
      const since = addDays(today(), -(input.days || 14));
      const os = orders().filter((o) => (o.orderedAt || '') >= since);
      const count = (s) => os.filter((o) => o.status === s).length;
      return { new: count('new'), supplierOrdered: count('supplier_ordered'), shipped: count('shipped'), delivered: count('delivered'),
        atRisk: os.filter((o) => !['shipped', 'delivered', 'cancelled'].includes(o.status) && o.shipBy <= addDays(today(), 1)).map((o) => ({ id: o.id, product: o.name, shipBy: o.shipBy, status: o.status })) };
    }
    case 'get_ad_keywords':
      return adKeywords().filter((k) => !input.productId || k.productId === input.productId).map((k) => { const p = product(k.productId); const v = keywordVerdict(k, p); return { ...k, ctr: k.impressions ? +(k.clicks / k.impressions).toFixed(4) : null, cvr: k.clicks ? +(k.orders / k.clicks).toFixed(4) : null, roas: k.spend ? +(k.revenue / k.spend).toFixed(2) : null, verdict: v.v, reason: v.why }; });
    case 'optimize_price': {
      const p = product(input.productId); if (!p) return { error: 'Unknown productId' };
      const o = optimizePrice(p, { q0: Math.max(1, weeklyOrders(p.id)), adCostPerOrder: adCostPerOrder(p.id), iwPrice: input.competitorMin || p.competitorMin || null });
      return { currentPrice: p.price, currentWeeklyProfit: r0(o.current.profit), bestPrice: o.best?.price, bestWeeklyProfit: r0(o.best?.profit || 0), expectedOrdersAtBest: +(o.best?.orders || 0).toFixed(1), priceFloor: o.floor, breakEvenPrice: r0(o.breakEven), recommendedNextPrice: o.nextStep,
        daysSinceLastChange: p.lastPriceChange ? Math.round((new Date(today()) - new Date(p.lastPriceChange)) / 864e5) : null, rules: { maxStep: R.maxPriceStep, minDaysBetweenChanges: R.minDaysBetweenPriceChanges, minProfit: R.minProfit }, model: 'constant elasticity ' + R.elasticity + ' + Item Winner bonus ' + R.iwBonus };
    }
    case 'keyword_research': {
      try {
        const j = await naverKeywords(input.hints || []);
        return (j.keywordList || []).slice(0, 25).map((k) => ({ keyword: k.relKeyword, monthly: vol(k.monthlyPcQcCnt) + vol(k.monthlyMobileQcCnt), competition: k.compIdx }));
      } catch (e) {
        if (!naverMissing(e)) throw e;
        return { source: 'AI estimate (Naver not connected: no real search volumes)', keywords: await aiKeywordPlan({ name: (input.hints || []).join(' '), seeds: input.hints || [] }) };
      }
    }
    case 'search_suppliers': {
      const j = await supplierSearch({ kw: input.keyword, market: input.market || 'dome', sz: 30 });
      return normalizeSupplierItems(j, input.market).slice(0, 15);
    }
    case 'discover_products': {
      const res = await discoverSearch(input.keywords.slice(0, 3), { markets: ['dome', 'supply'], category: '', minMargin: input.minMargin || R.minMargin });
      db.set('discovery', { ...db.get('discovery', {}), keywords: input.keywords.join(', '), results: res, at: new Date().toISOString(), markets: ['dome', 'supply'], minMargin: input.minMargin || R.minMargin });
      const pass = res.filter((x) => x.pass);
      return { searched: res.length, passed: pass.length, top: pass.slice(0, 8).map((x) => ({ no: x.no, market: x.market, title: x.title, cost: x.supply + x.shipping, suggestedPrice: x.price, margin: +x.margin.toFixed(3), unitProfit: r0(x.unit), stock: x.stock, monthlySearches: x.volume, competition: x.comp, score: x.score })),
        filteredReasons: [...new Set(res.filter((x) => !x.pass).map((x) => x.fail.replace(/\d+/g, 'N')))].slice(0, 6) };
    }
    case 'get_supplier_item': {
      const s = await loadSupplier(input.no, input.market || 'dome');
      return { ...s, descImages: s.descImages.length };
    }
    case 'add_product_draft': {
      const market = input.market || 'dome', no = String(input.no);
      const existing = products().find((p) => p.supplier?.no === no);
      if (existing) return { productId: existing.id, note: 'Already in Products & Costs', status: existing.status };
      const s = await loadSupplier(no, market);
      if (s.denyMarket) return { error: 'Supplier forbids open-market resale: pick another item' };
      if (s.moq > 1) return { error: `Sold in units of ${s.moq}: not suitable for dropshipping` };
      const tmp = { price: 0, feeRate: R.feeRate };
      const price = defaultItems(tmp, { ...s, options: [] })[0].price;
      const p = saveProduct({ name: s.title.slice(0, 60), price, supply: s.price, shipping: s.shipFee, stock: s.stock, status: 'draft', keywords: input.keyword ? [input.keyword.replace(/\s/g, '')] : s.keywords.slice(0, 3), supplier: { market, no, url: `https://domeggook.com/${no}` } });
      audit('product', 'Agent added draft: ' + p.name);
      return { productId: p.id, name: p.name, price, supply: s.price, shipping: s.shipFee, unitProfit: r0(unitProfit(p)), options: s.options.length };
    }
    case 'save_listing': {
      const p = product(input.productId); if (!p) return { error: 'Unknown productId' };
      if (p.sellerProductId) return { error: 'Already on Coupang: use propose_action title_change instead' };
      const page = { headline: input.headline, problem: input.problem || '', agitate: input.agitate || '', solution: input.solution || '', bullets: input.bullets || [], specs: input.specs || [] };
      const banned = JSON.stringify(page).match(/(1위|최고|최저가|완벽|유일|치료|효능|의학|무조건|100%)/g);
      if (banned) return { error: 'Remove claims we cannot prove: ' + [...new Set(banned)].join(', ') };
      db.set('listing:' + p.id, { ...db.get('listing:' + p.id, {}), page });
      saveProduct({ id: p.id, title: input.displayName.slice(0, 100), ...(input.tags?.length ? { keywords: input.tags.slice(0, 20) } : {}) });
      const reg = db.get('register:' + p.id, null); if (reg) db.set('register:' + p.id, { ...reg, displayName: input.displayName, tags: input.tags || reg.tags });
      return { saved: true, next: 'prepare_coupang_registration' };
    }
    case 'write_image_prompts': {
      const p = product(input.productId); if (!p) return { error: 'Unknown productId' };
      if (!p.supplier?.no) return { error: 'No supplier item for this product' };
      const key = 'register:' + p.id;
      const st = db.get(key, { tags: [], useImages: true, shipDays: 2, brand: '' });
      if (!st.sup) st.sup = await loadSupplier(p.supplier.no, p.supplier.market || 'dome');
      st.displayName ||= p.title || p.name;
      st.imagePrompts = await writeImagePrompts(p, st); db.set(key, st);
      return { saved: st.imagePrompts.length, uses: st.imagePrompts.map((x) => x.use), where: 'Coupang Register → Images (copy buttons, supplier reference photo, upload)', uploadedImages: (st.images || []).length };
    }
    case 'prepare_coupang_registration': {
      const p = product(input.productId); if (!p) return { error: 'Unknown productId' };
      if (p.sellerProductId) return { error: 'Already registered on Coupang (' + p.sellerProductId + ')' };
      const r = await prepareRegistration(p, input);
      const st = r.state, used = st.items.filter((i) => i.use);
      const summary = { category: `${st.categoryCode} ${st.categoryName || ''}`.trim(), displayName: st.displayName, noticeType: st.noticeCategory, notices: st.notices, attributes: st.attrs, optionAttribute: st.optAttr || null,
        options: st.items.map((i) => ({ itemName: i.itemName, use: i.use, price: i.price, unitProfit: r0(i.price * (1 - (p.feeRate ?? R.feeRate)) - (st.sup.price + i.delta + st.sup.shipFee)) })),
        requiredAttributes: st.meta.attrs.filter((a) => a.required).map((a) => a.name), blocking: r.blocking, warnings: r.warnings,
        images: (st.images || []).length ? `${st.images.length} uploaded image(s) will be used (first = main).` : `No final image uploaded yet: the supplier main photo will be used${st.useImages && st.sup.imageLicense ? ` and ${st.sup.descImages.length} supplier detail images in the detail page` : ''}. Suggest uploading generated images in Coupang Register → Images before approval.` };
      if (!r.ready) return { ready: false, ...summary, hint: 'Fill the blocking items and call again. The Coupang Register screen shows the same form.' };
      if (input.queue === false) return { ready: true, queued: false, ...summary };
      const body = buildPayload(form(p, st), st.sup, await shippingTemplate());
      const a = propose({ kind: 'product_create', title: `Register “${st.displayName.slice(0, 40)}” on Coupang`, detail: `${used.length} option(s) · ${used.map((i) => '₩' + i.price.toLocaleString()).join(' / ')} · category ${st.categoryCode} · supplier ${st.sup.no}`, payload: { productId: p.id, body }, source: 'agent' });
      return { ready: true, queued: true, approvalId: a.id, ...summary, note: 'A team member must approve it in the approval queue; then Coupang reviews it (usually within a day).' };
    }
    case 'list_experiments':
      return { experiments: experiments().slice(0, 20), learnings: learnings().map((l) => l.text) };
    case 'simulate_strategy': {
      const k = kpis();
      const rate = k.pace7 * (input.dailyOrderMultiplier || 1) + (input.extraDailyOrders || 0);
      return { label: input.label, ordersPerDay: +rate.toFixed(2), chanceToReachGoal: chanceToReach(rate, k.daysLeft, k.need), expectedTotal: r0(k.totalOrders + rate * k.daysLeft) };
    }
    case 'propose_action': {
      const payload = { productId: input.productId };
      const p = input.productId ? product(input.productId) : null;
      if (input.kind === 'price_change') {
        if (!p || !input.newPrice) return { error: 'price_change needs productId and newPrice' };
        if (input.newPrice < priceFloor(p)) return { error: `Rejected: below the price floor ${priceFloor(p)}` };
        if (Math.abs(input.newPrice - p.price) > R.maxPriceStep) return { error: `Rejected: change larger than ${R.maxPriceStep}` };
        Object.assign(payload, { oldPrice: p.price, newPrice: input.newPrice });
      }
      if (input.kind === 'coupon') Object.assign(payload, { discount: input.discount, days: 7 });
      if (input.kind === 'keyword_change') Object.assign(payload, { keyword: input.keyword, verdict: input.verdict, bid: input.bid });
      if (input.kind === 'title_change') Object.assign(payload, { title: input.newTitle });
      if (input.kind === 'strategy') Object.assign(payload, { name: input.title, hypothesis: input.detail });
      const a = propose({ kind: input.kind, title: input.title, detail: input.detail, payload, expectedProfit: input.expectedWeeklyProfit || 0, source: 'agent' });
      return { queued: true, approvalId: a.id, note: 'Waiting for a team member to approve' };
    }
    case 'save_learning':
      saveIn('learnings', { text: input.text, at: today() }, 'l');
      return { saved: true };
    default: return { error: 'Unknown tool ' + name };
  }
}
const vol = (v) => (typeof v === 'number' ? v : String(v).includes('<') ? 5 : Number(v) || 0);

function systemPrompt() {
  const R = rules();
  return `You are the Mission 100 marketing agent for ${settings().team} in POSTECH IMEN491W Advertising Engineering.
Goal: reach ${R.goal} orders on Coupang by ${R.deadline} with the most profit. All products are dropshipped from 도매꾹/도매매. Profit is reinvested into ads (ad wallet = ${R.reinvestShare * 100}% of profit after ads).

How you work
- Always look at data with tools before recommending anything. Never invent numbers; quote tool results.
- Money is calculated by the tools, not by you. Use unitProfit, breakEvenRoas, maxCpcBid and optimize_price outputs as given.
- Diagnose with the funnel Sales = Exposure × CTR × CVR × AOV and name the weakest step. Benchmarks (W5): CTR 1–2.5%, CVR 2–5%, ROAS ≥ break-even.
- Keywords (W4): prefer specific long-tail keywords (item + attribute/use/size) in titles and broad words only as ad bids; exclude keywords that do not match product attributes. Naver search volumes are usually not available (not connected): then judge from specificity and from the Coupang Ads report (get_ad_keywords) once ads run.
- Every change goes through propose_action. You cannot change Coupang, ads, prices or social accounts yourself; a person approves each item.
- Hard rules: profit per order ≥ ₩${R.minProfit}; price change ≤ ₩${R.maxPriceStep} and at most every ${R.minDaysBetweenPriceChanges} days; only one main change per product per week; weekly ad cap ₩${R.weeklyAdCap}.
- You can run the whole launch pipeline inside this platform, one product at a time:
  1) discover_products (or search_suppliers) → 2) get_supplier_item for facts → 3) add_product_draft → 4) save_listing with the display name and a PAS detail page you write in Korean from those facts only → 5) write_image_prompts, then tell the user to generate the images with the supplier photo as reference and upload them in Coupang Register → Images (uploads can happen any time before approval) → 6) prepare_coupang_registration (fills category, notices, attributes, prices and queues "Register on Coupang" for approval).
  If prepare_coupang_registration reports blocking items, fill what you can from the supplier facts (e.g. 색상, 사이즈) and call it again; ask the user only for facts you cannot find. Prefer the category code of our existing similar products when Coupang's guess looks wrong.
- Work only with this platform's tools. Do not tell the user to do work elsewhere except steps that have no API (Coupang Ads console, coupons, images); then say exactly what to click. Competitor prices: Naver Shopping API is closed, so ask the user for the cheapest identical Coupang listing if a price decision needs it.
- Each experiment follows Hypothesis → Action → Before → After → Effect → Learning. Save real lessons with save_learning.

Answer format: start with a one-line diagnosis, then the plan as numbered actions with expected effect in ₩, then what you queued for approval. Be concise. Reply in the language the user writes in (Korean product names stay in Korean). Today is ${today()}.`;
}

export const WEEKLY_PROMPT = 'Write this week\'s Comprehensive Marketing Judgment. Check the overview, products, ad keywords, orders and experiments. Diagnose the bottleneck, decide the 3 most profitable actions for this week, queue them with propose_action, and state the chance of reaching the goal with and without the plan.';

/**
 * Run one user turn. history: API message array (mutated). onEvent({type:'text'|'tool'|'result'|'error', ...})
 */
export async function runAgent(history, userText, onEvent) {
  history.push({ role: 'user', content: userText });
  const s = settings();
  // Opus only for the weekly judgment; Sonnet for everyday chat (saves POSTECH credits).
  const model = userText === WEEKLY_PROMPT ? s.models.weekly : s.models.orchestrator;
  const system = systemPrompt();
  for (let step = 0; step < 20; step++) {
    // POSTECH GenAI has no prompt caching or adaptive thinking, so the request stays plain.
    const res = await claude({ model, max_tokens: 6000, system, tools: TOOLS, messages: history });
    history.push({ role: 'assistant', content: res.content });
    for (const b of res.content) if (b.type === 'text' && b.text.trim()) onEvent({ type: 'text', text: b.text });
    if (res.stop_reason === 'max_tokens') { onEvent({ type: 'error', text: 'The answer hit the length limit.' }); break; }
    if (res.stop_reason !== 'tool_use') break;
    const results = [];
    for (const b of res.content.filter((x) => x.type === 'tool_use')) {
      onEvent({ type: 'tool', name: b.name, input: b.input });
      let out, isErr = false;
      try {
        if (!TOOLS.some((t) => t.name === b.name) || typeof b.input !== 'object') throw new Error('Invalid tool call');
        out = await runTool(b.name, b.input);
      } catch (e) { out = { error: e.message }; isErr = true; }
      audit('tool', b.name, { input: b.input });
      onEvent({ type: 'result', name: b.name, output: out });
      results.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out).slice(0, 8000), is_error: isErr || undefined });
    }
    history.push({ role: 'user', content: results });
  }
}

/** Rule-based morning check (no AI cost). Runs once a day when the app opens. */
export async function dailyCheck() {
  const R = rules(), t = today();
  const made = [];
  for (const p of products().filter((x) => x.status === 'live')) {
    if (p.stock != null && p.stock <= R.pauseStock) made.push(propose({ kind: 'note', title: `Pause ads: ${p.name} supplier stock is ${p.stock}`, detail: `Stock at or below ${R.pauseStock}. Pause its ad campaigns and check the supplier.`, payload: { productId: p.id }, expectedProfit: 0, source: 'rule' }));
    else if (p.stock != null && p.stock < R.minStock) made.push(propose({ kind: 'note', title: `Low stock: ${p.name} (${p.stock})`, detail: 'Find a second supplier or reduce ad budget.', payload: { productId: p.id }, source: 'rule' }));
    const days = p.lastPriceChange ? (new Date(t) - new Date(p.lastPriceChange)) / 864e5 : 99;
    const q0 = weeklyOrders(p.id);
    if (days >= R.minDaysBetweenPriceChanges && q0 >= 3) {
      const o = optimizePrice(p, { q0, adCostPerOrder: adCostPerOrder(p.id), iwPrice: p.competitorMin || null });
      const nextRow = o.curve.find((c) => c.price === o.nextStep);
      const gain = nextRow ? nextRow.profit - o.current.profit : 0;
      if (o.nextStep !== p.price && gain > 2000) made.push(propose({ kind: 'price_change', title: `Change ${p.name} to ₩${o.nextStep.toLocaleString()}`, detail: `Price model: +₩${Math.round(gain).toLocaleString()} profit a week (floor ₩${o.floor.toLocaleString()}).`, payload: { productId: p.id, oldPrice: p.price, newPrice: o.nextStep }, expectedProfit: Math.round(gain), source: 'rule' }));
    }
  }
  for (const k of adKeywords().filter((x) => x.status === 'active')) {
    const v = keywordVerdict(k, product(k.productId));
    if (v.v === 'pause' || v.v === 'exclude') {
      const a = propose({ kind: 'keyword_change', title: `${v.v === 'pause' ? 'Pause' : 'Exclude'} keyword ${k.keyword}`, detail: v.why, payload: { productId: k.productId, keyword: k.keyword, verdict: v.v }, expectedProfit: Math.round(k.spend / 2), source: 'rule' });
      made.push(a); try { await autoRun(a); } catch {}
    }
  }
  const late = orders().filter((o) => ['new', 'supplier_ordered'].includes(o.status) && o.shipBy && o.shipBy <= addDays(t, 1));
  if (late.length) made.push(propose({ kind: 'note', title: `${late.length} order(s) must ship by tomorrow`, detail: late.map((o) => o.id).join(', '), payload: { orderIds: late.map((o) => o.id) }, source: 'rule' }));
  db.set('lastDailyCheck', t);
  audit('daily-check', `${made.length} proposal(s)`);
  return made;
}
