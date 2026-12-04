// Client for the Mission 100 proxy Worker. The browser never holds API keys:
// it sends the team token, and the Worker adds the real keys.
import { settings, db, isLive } from './state.js';

export class ApiError extends Error {}

async function call(path, { method = 'GET', body, query, base } = {}) {
  const s = settings();
  if (!isLive()) throw new ApiError('Not connected. Open Settings & APIs and enter the Worker URL and team token.');
  const qs = query ? '?' + new URLSearchParams(Object.entries(query).filter(([, v]) => v !== '' && v != null)) : '';
  const url = (base || s.workerUrl).replace(/\/$/, '');
  let r;
  try {
    r = await fetch(url + path + qs, {
      method, headers: { 'Content-Type': 'application/json', 'X-Team-Token': s.teamToken }, body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (base) throw new ApiError(`Cannot reach the Coupang PC Worker at ${url}. On the PC whose IP is registered in WING, run start-coupang.cmd and keep the window open.${location.protocol === 'https:' ? ' If it is running, the browser is blocking this site from reaching your PC: click the lock icon left of the address → Site settings → Local network access → Allow, then reload (or open http://127.0.0.1:5500 on this PC).' : ''}`);
    throw new ApiError(`Cannot reach the Worker (${e.message}). Check the URL and ALLOWED_ORIGINS.`);
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new ApiError(j.error || `HTTP ${r.status}`); e.status = r.status; e.detail = j.detail; throw e; }
  return j;
}
const demo = () => !isLive() && db.get('demo', false);

export const health = () => call('/health');

// ---------- Claude ----------
/** Calls the model through the Worker (POSTECH GenAI or Anthropic) and records POSTECH credit usage. */
export async function claude(params) {
  const res = await call('/claude', { method: 'POST', body: params });
  if (res._credits) db.set('credits', { ...res._credits, at: new Date().toISOString() });
  return res;
}
/**
 * Ask for structured JSON. POSTECH GenAI does not support forced tool calls on Opus/Sonnet,
 * so the schema goes into the prompt, the reply is parsed, and a bad reply is retried once.
 */
export async function claudeJSON({ model, system, prompt, schema, max_tokens = 4000 }) {
  const sys = `${system ? system + '\n\n' : ''}Reply with ONE JSON object only (no markdown, no text before or after) that matches this JSON Schema:\n${JSON.stringify(schema)}`;
  const messages = [{ role: 'user', content: prompt }];
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await claude({ model: model || settings().models.skill, max_tokens, system: sys, messages });
    if (res.stop_reason === 'max_tokens') throw new ApiError('The answer was cut off (max_tokens). Try a shorter request.');
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const obj = parseJSON(text);
    const missing = obj && (schema.required || []).filter((k) => !(k in obj));
    if (obj && !missing.length) return obj;
    messages.push({ role: 'assistant', content: text || '(empty)' }, { role: 'user', content: obj ? `Missing keys: ${missing.join(', ')}. Reply again with the full JSON object only.` : 'That was not valid JSON. Reply again with the JSON object only.' });
  }
  throw new ApiError('The model did not return valid JSON. Try again.');
}
function parseJSON(t) {
  const s = String(t).replace(/```(?:json)?/gi, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch { return null; }
}

// ---------- product images (hosted on the Worker so Coupang can fetch them) ----------
/**
 * Checks and uploads a final product image. Coupang needs at least 500×500; we shrink to ≤ 1500 px
 * and save as JPEG on a white background (transparent PNGs would turn black otherwise).
 * Returns { url, w, h, name, bytes }.
 */
export async function uploadProductImage(file, { detail = false } = {}) {
  const bmp = await createImageBitmap(file);
  // Detail-page images are long strips: keep the width (≤ 1000 px) instead of the long side.
  if (!detail && (bmp.width < 500 || bmp.height < 500)) throw new ApiError(`${file.name}: ${bmp.width}×${bmp.height} is too small (Coupang needs at least 500×500)`);
  const k = detail ? Math.min(1, 1000 / bmp.width) : Math.min(1, 1500 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
  const j = await call('/image', { method: 'POST', body: { mime: 'image/jpeg', data: b64, name: file.name } });
  return { url: j.url, w, h, name: file.name, bytes: j.bytes };
}

// ---------- Gemini images ----------
export const geminiImage = ({ prompt, images = [], model }) => call('/gemini/image', { method: 'POST', body: { prompt, images, model } });

// ---------- Coupang WING ----------
// Coupang only accepts calls from IPs registered in WING, and Cloudflare's IPs change,
// so Coupang calls go to the Worker running on the registered PC (settings.coupangUrl).
const cp = (method, path, { query, body, write = false } = {}) => call('/coupang', { method: 'POST', body: { method, path, query, body, write }, base: settings().coupangUrl || undefined });
export const coupangHealth = () => call('/health', { base: settings().coupangUrl || undefined });
export const coupang = {
  /** Registered products (paged by nextToken). */
  products: (nextToken = '') => cp('GET', '/v2/providers/seller_api/apis/api/v1/marketplace/seller-products', { query: { vendorId: '{vendorId}', maxPerPage: 50, nextToken } }),
  product: (sellerProductId) => cp('GET', `/v2/providers/seller_api/apis/api/v1/marketplace/seller-products/${sellerProductId}`),
  /** Order sheets by status: ACCEPT, INSTRUCT, DEPARTURE, DELIVERING, FINAL_DELIVERY */
  orders: (from, to, status) => cp('GET', '/v2/providers/openapi/apis/api/v4/vendors/{vendorId}/ordersheets', { query: { createdAtFrom: from, createdAtTo: to, status, maxPerPage: 50 } }),
  // ----- product registration helpers (read only) -----
  /** Coupang's category guess from a product name (often wrong: always let a person confirm). */
  predictCategory: (productName) => cp('POST', '/v2/providers/openapi/apis/api/v1/categorization/predict', { body: { productName } }),
  /** Required notices (상품고시정보), attributes and certifications for a display category. */
  categoryMeta: (code) => cp('GET', `/v2/providers/seller_api/apis/api/v1/marketplace/meta/category-related-metas/display-category-codes/${code}`),
  outboundPlaces: () => cp('GET', '/v2/providers/marketplace_openapi/apis/api/v1/vendor/shipping-place/outbound', { query: { pageSize: 50, pageNum: 1 } }),
  returnCenters: () => cp('GET', '/v2/providers/openapi/apis/api/v4/vendors/{vendorId}/returnShippingCenters', { query: { pageNum: 1, pageSize: 50 } }),
  // ----- write calls: only used from the approval queue -----
  /** Registers a new product; with requested:true Coupang starts its review (승인 요청) right away. */
  /** Sales management (per option = vendorItemId). Only called from the approval queue. */
  stopSale: (vid) => cp('PUT', `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vid}/sales/stop`, { write: true }),
  resumeSale: (vid) => cp('PUT', `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vid}/sales/resume`, { write: true }),
  changeStock: (vid, qty) => cp('PUT', `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vid}/quantities/${qty}`, { write: true }),
  createProduct: (body) => cp('POST', '/v2/providers/seller_api/apis/api/v1/marketplace/seller-products', { body, write: true }),
  changePrice: (vendorItemId, price) => cp('PUT', `/v2/providers/seller_api/apis/api/v1/marketplace/vendor-items/${vendorItemId}/prices/${price}`, { write: true }),
  acknowledge: (shipmentBoxIds) => cp('PUT', '/v2/providers/openapi/apis/api/v4/vendors/{vendorId}/ordersheets/acknowledgement', { body: { vendorId: '{vendorId}', shipmentBoxIds }, write: true }),
  uploadInvoice: (items) => cp('POST', '/v2/providers/openapi/apis/api/v4/vendors/{vendorId}/orders/invoices', { body: { vendorId: '{vendorId}', orderSheetInvoiceApplyDtos: items }, write: true }),
};

/** Public product page on Coupang (needs the productId Coupang assigns after approval). */
export const coupangLink = (p) => (p?.productId ? `https://www.coupang.com/vp/products/${p.productId}${p.vendorItemId ? `?vendorItemId=${p.vendorItemId}` : ''}` : '');
/** Supplier page on 도매꾹 (dome) or 도매매 (supply). */
export const supplierLink = (s) => (!s?.no ? '' : s.market === 'supply' ? `https://domemedb.domeggook.com/index/item/supplyView.php?sId=${s.no}` : `https://domeggook.com/${s.no}`);

// ---------- 도매꾹 Private API (login + purchase orders, via the cloud Worker) ----------
export const domeggook = {
  /** Purchase orders (구매). */
  orders: (params = {}) => call('/supplier/private', { method: 'POST', body: { mode: 'getOrderList', params: { for: 'buy', ...params } } }),
  /** One purchase order incl. courier and tracking number (delivery.companyName / delivery.code). */
  order: (no) => call('/supplier/private', { method: 'POST', body: { mode: 'getOrderView', params: { for: 'buy', no } } }),
  /** Places a paid order with e-money. Only called from the approval queue. item: { [itemNo]: 'market||P||code|qty||memo||request' } */
  place: (item, deliinfo) => call('/supplier/private', { method: 'POST', body: { mode: 'setOrder', confirm: true, params: { item, deliinfo, receipt: '0', notify: 'false' } } }),
};
/** 도매꾹 courier name → Coupang deliveryCompanyCode. */
export const courierCode = (name = '') => (/CJ|대한통운/.test(name) ? 'CJGLS' : /한진/.test(name) ? 'HANJIN' : /롯데|현대/.test(name) ? 'HYUNDAI' : /우체국|우편/.test(name) ? 'EPOST' : /로젠/.test(name) ? 'LOGEN' : /경동/.test(name) ? 'KDEXP' : /CU|편의점/.test(name) ? 'CUPARCEL' : '');

// ---------- Naver ----------
/** True when the Worker answers that Naver Search Ad keys are not set (we run without Naver by default). */
export const naverMissing = (e) => e?.status === 503 || /Not configured/.test(e?.message || '');

/**
 * Keyword plan without Naver: the AI picks Korean shopping keywords from the product facts and sorts them into
 * title / tag / ad (W4 logic, judged from specificity because there are no search volumes). Real performance
 * comes later from the Coupang Ads report (Ads & Coupons).
 */
export async function aiKeywordPlan({ name, facts = '', seeds = [] }) {
  const out = await claudeJSON({ max_tokens: 2500,
    prompt: `Build a Coupang keyword plan in Korean for this product.
Product: ${name}
Facts: ${facts || '-'}
Seed keywords: ${seeds.join(', ') || '-'}
Give 15–20 keywords Korean shoppers would type on Coupang. No brand names we do not sell, no keywords that do not match the product's attributes (W4).
use = "title" for specific long-tail phrases (2–3 words: item + attribute/use/size) — 5 to 6 of them;
use = "ad bid only" for broad, very competitive single words (e.g. 리빙박스);
use = "tag" for the rest (synonyms, uses, situations).
level = your rough guess of demand: "high" | "medium" | "low".`,
    schema: { type: 'object', properties: { keywords: { type: 'array', items: { type: 'object', properties: { keyword: { type: 'string' }, use: { type: 'string', enum: ['title', 'tag', 'ad bid only'] }, level: { type: 'string', enum: ['high', 'medium', 'low'] } }, required: ['keyword', 'use', 'level'] } } }, required: ['keywords'] } });
  return out.keywords.map((k) => ({ keyword: k.keyword.replace(/\s+/g, ' ').trim(), volume: null, comp: '', level: k.level, use: k.use, source: 'AI' }));
}

export async function naverKeywords(hints) {
  if (demo()) return demoKeywords(hints);
  return call('/naver/keywords', { query: { hint: hints.slice(0, 5).join(',') } });
}
// Naver closed the Shopping search API on 2026-07-31 (no replacement), and DataLab moved to
// NAVER API HUB (paid, separate account). Competitor prices are therefore entered by hand.
export const NAVER_SHOP_CLOSED = 'Naver Shopping search API was closed on 2026-07-31. Check the cheapest identical listing on Coupang and enter it by hand (Price Optimizer → Cheapest identical listing).';
export async function naverShop(query) {
  if (demo()) return demoShop(query);
  throw new ApiError(NAVER_SHOP_CLOSED);
}
export async function naverTrend(keywords, weeks = 26) {
  if (demo()) return { results: keywords.map((k, i) => ({ title: k, data: Array.from({ length: weeks }, (_, w) => ({ period: '', ratio: 40 + w * (i % 2 ? 1.6 : 0.6) + Math.sin(w) * 5 })) })) };
  return { results: [] }; // not used live: trend counts as neutral (0.5) in the product score
}

// ---------- 도매꾹 / 도매매 ----------
export async function supplierSearch({ kw, ca, market = 'dome', pg = 1, sz = 50 }) {
  if (demo()) return demoSupplier(kw);
  return call('/supplier', { query: { mode: 'getItemList', market, kw, ca, pg, sz } });
}
export const supplierItem = (no, market = 'dome') => call('/supplier', { query: { mode: 'getItemView', no, market } });

/** The 도매꾹 JSON shape differs by version, so find the item array wherever it is. */
export function normalizeSupplierItems(j, market = 'dome') {
  const found = [];
  (function walk(x) {
    if (Array.isArray(x)) { if (x.length && typeof x[0] === 'object' && ('no' in x[0] || 'title' in x[0])) { found.push(...x); return; } x.forEach(walk); }
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  })(j);
  return found.map((it) => ({
    no: String(it.no ?? it.itemNo ?? ''), title: String(it.title ?? it.name ?? ''),
    supply: Number(it.price ?? it.priceDome ?? it.amt ?? 0), shipping: Number(it.deli?.fee ?? it.deliFee ?? it.dlvFee ?? 3000) || 3000,
    stock: Number(it.qty?.inventory ?? it.inventory ?? it.qty ?? it.stock ?? 999), thumb: it.thumb || it.image || it.img || '',
    url: it.url || (it.no ? `https://${market === 'supply' ? 'domemedb.domeggook.com/index/item/supplyView.php?sId=' : 'domeggook.com/'}${it.no}` : ''),
    ship: Number(it.deli?.days ?? it.dlvDays ?? 2), market,
    moq: Number(it.unitQty ?? it.qty?.domeMoq ?? 1) || 1, // minimum order quantity (must be 1 for dropshipping)
  })).filter((x) => x.title);
}

// ---------- Meta ----------
export const publishInstagram = (image_url, caption) => call('/meta/instagram', { method: 'POST', body: { image_url, caption } });
export const publishThreads = (text, image_url) => call('/meta/threads', { method: 'POST', body: { text, image_url } });

// ---------- demo responses (only when demo data is loaded and no Worker is connected) ----------
function demoKeywords(hints) {
  const base = ['침대밑수납함', '침대밑수납', '리빙박스', '침대밑정리함', '바퀴달린수납함', '이불수납함', '수납박스', '옷정리함', '대용량리빙박스', '틈새수납장', '서랍정리함', '칸막이정리함'];
  const set = [...new Set([...hints.map((h) => h.replace(/\s/g, '')), ...base])].slice(0, 14);
  return { keywordList: set.map((k, i) => ({ relKeyword: k, monthlyPcQcCnt: 300 + ((i * 937) % 4000), monthlyMobileQcCnt: 900 + ((i * 2731) % 9000) + (k === '리빙박스' ? 60000 : 0), compIdx: k === '리빙박스' || k === '수납박스' ? '높음' : i % 3 ? '중간' : '낮음', plAvgDepth: 8 })) };
}
function demoShop(q) {
  const prices = [14900, 15400, 15900, 16200, 16500, 16900, 17500, 18900, 13900, 15200, 19800, 16000, 14500, 21000, 15800, 17200, 16400, 18000, 15600, 16800, 14800, 22900, 17900];
  return { items: prices.map((p, i) => ({ title: `${q} 판매자${i + 1}`, lprice: String(p), mallName: i % 3 ? '스마트스토어' : '쿠팡', productId: String(1000 + i) })) };
}
function demoSupplier(kw) {
  const t = kw || '수납';
  const rows = [['침대밑 수납함 바퀴형 2P', 7400, 3000, 340], [`${t} 접이식 정리함 3단`, 5200, 3000, 1200], ['서랍 칸막이 정리함 6P', 3100, 2500, 2100], ['이불 압축 수납백 대형', 4300, 3000, 80], ['틈새 수납장 4단 슬림', 14800, 4000, 45], ['옷 정리함 투명 리빙박스', 6900, 3000, 520], ['차량용 트렁크 정리함', 8800, 3000, 15], ['신발 정리 랙 10단', 9900, 3500, 230]];
  return { list: { item: rows.map(([title, price, fee, qty], i) => ({ no: String(48210 + i * 37), title, price, deli: { fee, days: i % 4 ? 1 : 3 }, qty: { inventory: qty }, thumb: '' })) } };
}
