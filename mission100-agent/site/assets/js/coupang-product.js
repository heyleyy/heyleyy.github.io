// Turns a draft product + its 도매꾹 page into a Coupang "create seller product" request.
// Nothing here writes to Coupang: the request goes to the approval queue (actions.js → product_create).
import { coupang, supplierItem, claudeJSON } from './api.js';
import { db, rules, isLive, settings } from './state.js';
import { to900 } from './calc.js';
import { esc } from './ui.js';

// Shipping / return fields copied from a product that Coupang already approved.
const TEMPLATE_KEYS = ['deliveryMethod', 'deliveryCompanyCode', 'deliveryChargeType', 'deliveryCharge', 'freeShipOverAmount', 'deliveryChargeOnReturn', 'deliverySurcharge',
  'remoteAreaDeliverable', 'unionDeliveryType', 'bundlePackingDelivery', 'returnCenterCode', 'returnChargeName', 'companyContactNumber', 'returnZipCode', 'returnAddress',
  'returnAddressDetail', 'returnCharge', 'outboundShippingPlaceCode', 'vendorUserId'];

export function pickTemplate(d) {
  const t = { from: String(d.sellerProductId || '') };
  for (const k of TEMPLATE_KEYS) if (d[k] != null && d[k] !== '') t[k] = d[k];
  return t;
}

/** Shipping settings: from an imported product if there is one, otherwise from the WING outbound place and return center. */
export async function shippingTemplate() {
  let t = db.get('coupangTemplate', null);
  if (t?.returnCenterCode && t?.outboundShippingPlaceCode && t?.vendorUserId) return t;
  // Best source: a product Coupang already approved (also gives vendorUserId, the WING user the product belongs to).
  try {
    const first = (await coupang.products()).data?.[0];
    if (first) { const d = (await coupang.product(first.sellerProductId)).data; if (d) { t = pickTemplate(d); db.set('coupangTemplate', t); if (t.returnCenterCode && t.outboundShippingPlaceCode) return t; } }
  } catch { /* fall back to the WING centers below */ }
  const [o, r] = await Promise.all([coupang.outboundPlaces(), coupang.returnCenters()]);
  const op = (o.content || o.data?.content || []).find((x) => x.usable !== false);
  const rc = (r.data?.content || r.content || []).find((x) => x.usable !== false);
  if (!op || !rc) throw new Error('Register an outbound place (출고지) and a return center (반품지) in WING first');
  const a = rc.placeAddresses?.[0] || {};
  const fresh = { from: 'wing', deliveryMethod: 'SEQUENCIAL', deliveryCompanyCode: 'CJGLS', deliveryChargeType: 'FREE', deliveryCharge: 0, freeShipOverAmount: 0, deliveryChargeOnReturn: 0,
    deliverySurcharge: 0, remoteAreaDeliverable: 'N', unionDeliveryType: 'UNION_DELIVERY', returnCenterCode: rc.returnCenterCode, returnChargeName: rc.shippingPlaceName,
    companyContactNumber: a.companyContactNumber, returnZipCode: a.returnZipCode, returnAddress: a.returnAddress, returnAddressDetail: a.returnAddressDetail, returnCharge: 3000,
    outboundShippingPlaceCode: op.outboundShippingPlaceCode };
  db.set('coupangTemplate', { ...(t || {}), ...fresh });
  return { ...(t || {}), ...fresh };
}

/** Everything the registration needs from the 도매꾹 / 도매매 item page. */
/** Supplier price may be tiered ("1+3900|100+3800" = qty 1+ costs 3900); use the single-unit tier. */
const tierPrice = (v) => { const m = String(v ?? '').match(/^\s*\d+\+(\d+)/); return m ? Number(m[1]) : Number(v) || 0; };
export async function loadSupplier(no, market = 'dome') {
  const j = await supplierItem(no, market);
  const d = j.domeggook || j;
  let options = [], optionName = '';
  try {
    const so = typeof d.selectOpt === 'string' ? JSON.parse(d.selectOpt) : d.selectOpt;
    optionName = so?.set?.[0]?.name || '';
    const k = market === 'supply' ? 'sup' : 'dom';
    // code = the selectOpt data key ("00", "01" …): the 주문옵션코드 that 도매꾹 setOrder expects.
    options = Object.entries(so?.data || {}).filter(([, o]) => o.hid !== '1' && o[k] !== '0')
      .map(([code, o]) => ({ code, name: String(o.name), delta: Number(market === 'supply' ? o.supPrice : o.domPrice) || 0, stock: Number(o.qty) || 0 }));
  } catch { /* item without options */ }
  const descHtml = String(d.desc?.contents?.item || '');
  return {
    no: String(no), market, title: d.basis?.title || '', status: d.basis?.status || '', tax: d.basis?.tax || '과세상품',
    price: tierPrice(market === 'supply' ? d.price?.supply : d.price?.dome), stock: Number(d.qty?.inventory) || 0, moq: Number(market === 'supply' ? d.qty?.supplyUnit || 1 : d.qty?.domeMoq || 1) || 1, // 도매매 (supply) sells one at a time; domeMoq is the 도매꾹 wholesale minimum
    shipFee: Number(d.deli?.[market]?.fee ?? d.deli?.dome?.fee ?? 3000) || 0, sendDays: Number(d.deli?.sendAvg) || null,
    thumb: d.thumb?.original || d.thumb?.large || '', descImages: [...descHtml.matchAll(/<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1]).slice(0, 30),
    imageLicense: d.desc?.license?.usable === 'true', denyMarket: d.etc?.denyMarket === 'true',
    country: d.detail?.country ? String(d.detail.country).split('_').pop() : '', manufacturer: d.detail?.manufacturer || '', model: d.detail?.model || '',
    size: d.detail?.size || '', weight: d.detail?.weight || '', noticeType: d.detail?.infoDuty?.type || '',
    options, optionName, keywords: [].concat(d.basis?.keywords?.kw || []).map(String), category: d.category?.current?.name || '', at: new Date().toISOString(),
  };
}

/** Keeps only what the form needs from the category meta response. */
export function trimMeta(j) {
  const d = j.data || j;
  return {
    notices: (d.noticeCategories || []).map((n) => ({ name: n.noticeCategoryName, details: (n.noticeCategoryDetailNames || []).map((x) => ({ name: x.noticeCategoryDetailName, required: x.required === 'MANDATORY' })) })),
    attrs: (d.attributes || []).map((a) => ({ name: a.attributeTypeName, required: a.required === 'MANDATORY', type: a.dataType, unit: a.basicUnit && a.basicUnit !== '없음' ? a.basicUnit : '', exposed: a.exposed === 'EXPOSED', values: a.inputType === 'SELECT' ? a.inputValues || [] : [] })),
    conditions: d.allowedOfferConditions || ['NEW'],
  };
}

const SEE = '상품 상세페이지 참조';
/** Sensible default for a 상품고시정보 line. */
export function noticeDefault(name, s, t) {
  const bad = (v) => !v || /별도|해당없음|상세/.test(v);
  if (/제조국|원산지/.test(name)) return s.country || SEE;
  if (/제조자|제조사|수입자/.test(name)) return bad(s.manufacturer) ? SEE : s.manufacturer;
  if (/A\/S|소비자상담|전화번호/.test(name)) return [t?.returnChargeName, t?.companyContactNumber].filter(Boolean).join(' ') || SEE;
  if (/인증|허가|KC/.test(name)) return '해당사항 없음';
  if (/크기|치수|사이즈/.test(name)) return s.size || SEE;
  if (/품명|모델/.test(name)) return bad(s.model) ? SEE : s.model;
  if (/품질보증/.test(name)) return '관련 법 및 소비자분쟁해결기준에 따름';
  return SEE;
}
/** Default for a category attribute (구매옵션 / 검색옵션). */
export function attrDefault(a, s) {
  if (/수량/.test(a.name)) return '1' + (a.unit || '개');
  if (/사이즈|크기/.test(a.name)) return s.size || '';
  return '';
}

/** Detail page HTML: the Listing Builder text (if written) + the supplier's detail images (only when the supplier allows reuse). */
export function detailHtml(page, s, useImages) {
  const p = (x) => (x ? `<p>${esc(x)}</p>` : '');
  const text = page ? `<h3>${esc(page.headline)}</h3>${p(page.problem)}${p(page.agitate)}${p(page.solution)}
    ${(page.bullets || []).length ? `<ul>${page.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : ''}
    ${(page.specs || []).length ? `<table border="1" cellpadding="6" style="border-collapse:collapse">${page.specs.map((x) => `<tr><td>${esc(x.name)}</td><td>${esc(x.value)}</td></tr>`).join('')}</table>` : ''}` : '';
  const imgs = useImages && s.imageLicense ? s.descImages.map((u) => `<img src="${esc(u)}">`).join('<br>') : '';
  return `<div style="text-align:center">${text}${imgs}</div>`;
}

/** Detail page made of our own uploaded images (top to bottom). */
export const ownDetailHtml = (urls) => `<div style="text-align:center">${urls.map((u) => `<img src="${esc(u)}" style="max-width:100%;display:block;margin:0 auto">`).join('')}</div>`;

const taxType = (t) => (/면세/.test(t) ? 'FREE' : 'TAX');
const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19);

/**
 * f: { categoryCode, name, displayName, brand, shipDays, tags[], images[], noticeCategory, notices{}, html, sku,
 *      items: [{ itemName, price, stock, attrs{} }] }
 */
export function buildPayload(f, s, t) {
  const { from, ...ship } = t;
  return {
    displayCategoryCode: Number(f.categoryCode), sellerProductName: f.name, vendorId: '{vendorId}', saleStartedAt: kstNow(), saleEndedAt: '2099-01-01T23:59:59',
    displayProductName: f.displayName, brand: f.brand || '', generalProductName: f.displayName, productGroup: '',
    ...ship, requested: true,
    items: f.items.map((it) => ({
      itemName: it.itemName, originalPrice: it.price, salePrice: it.price, maximumBuyCount: Math.max(1, Math.min(9999, it.stock || 100)),
      maximumBuyForPerson: 0, maximumBuyForPersonPeriod: 1, outboundShippingTimeDay: f.shipDays, unitCount: 1, adultOnly: 'EVERYONE', taxType: taxType(s.tax),
      parallelImported: 'NOT_PARALLEL_IMPORTED', overseasPurchased: 'NOT_OVERSEAS_PURCHASED', pccNeeded: false, externalVendorSku: f.sku || '', barcode: '', emptyBarcode: true,
      emptyBarcodeReason: '위탁 판매 상품으로 바코드 없음', modelNo: '', offerCondition: 'NEW',
      certifications: [{ certificationType: 'NOT_REQUIRED', certificationCode: '' }], searchTags: (f.tags || []).slice(0, 20),
      images: (it.image ? [it.image, ...f.images.filter((u) => u !== it.image)] : f.images).slice(0, 10).map((u, i) => ({ imageOrder: i, imageType: i ? 'DETAIL' : 'REPRESENTATION', vendorPath: u })),
      notices: Object.entries(f.notices).map(([k, v]) => ({ noticeCategoryName: f.noticeCategory, noticeCategoryDetailName: k, content: v })),
      attributes: Object.entries(it.attrs).filter(([, v]) => String(v).trim()).map(([k, v]) => ({ attributeTypeName: k, attributeValueName: String(v).trim() })),
      contents: [{ contentsType: 'HTML', contentDetails: [{ content: f.html, detailType: 'TEXT' }] }],
    })),
    requiredDocuments: [], extraInfoMessage: '', manufacture: s.manufacturer && !/별도|해당없음/.test(s.manufacturer) ? s.manufacturer : '',
  };
}

// ---------- shared by the Coupang Register screen and the AI agent ----------
const ceil100 = (x) => Math.ceil(x / 100) * 100;
const feeOf = (p) => p.feeRate ?? rules().feeRate;

/** One Coupang item per supplier option; prices keep at least the minimum profit. */
export function defaultItems(p, s) {
  const R = rules(), fee = feeOf(p);
  const floorFor = (cost) => to900((R.minProfit + cost) / (1 - fee), true);
  const base = p.price || to900(((s.price + s.shipFee) / (1 - fee)) / (1 - R.minMargin), true);
  // The supplier sells in units of s.moq: we sell the same quantity as one set, so one Coupang order = one supplier order.
  const n = Math.max(1, s.moq || 1), set = n > 1 ? ` ${n}개 세트` : '';
  const setBase = n > 1 ? to900((((s.price * n) + s.shipFee) / (1 - fee)) / (1 - R.minMargin), true) : base;
  return s.options.length
    ? s.options.map((o) => ({ use: true, itemName: o.name.replace(/^\d+\.\s*/, '') + set, delta: o.delta, units: n, price: Math.max(ceil100(setBase + (o.delta * n) / (1 - fee)), floorFor((s.price + o.delta) * n + s.shipFee)), stock: Math.floor(o.stock / n) }))
    : [{ use: true, itemName: n > 1 ? `${n}개 세트` : '1개', delta: 0, units: n, price: Math.max(setBase, floorFor(s.price * n + s.shipFee)), stock: Math.floor(s.stock / n) }];
}

/** Picks the notice type and pre-fills notices and required attributes (keeps values already typed). */
export function fillDefaults(st, t) {
  if (!st.sup || !st.meta) return st;
  const ns = st.meta.notices;
  if (!ns.some((n) => n.name === st.noticeCategory)) st.noticeCategory = (ns.find((n) => n.name === st.sup.noticeType) || ns.find((n) => n.name === '기타 재화') || ns[0])?.name;
  const det = ns.find((n) => n.name === st.noticeCategory)?.details || [];
  st.notices = Object.fromEntries(det.map((d) => [d.name, st.notices?.[d.name] || noticeDefault(d.name, st.sup, t)]));
  if (st.sup.options.length && st.optAttr == null) st.optAttr = (st.meta.attrs.find((a) => a.exposed && (a.name === st.sup.optionName || st.sup.optionName.includes(a.name))) || st.meta.attrs.find((a) => a.exposed && a.required && a.type === 'STRING'))?.name || '';
  st.attrs = Object.fromEntries(st.meta.attrs.filter((a) => a.required).map((a) => [a.name, st.attrs?.[a.name] || attrDefault(a, st.sup)]));
  return st;
}

export function form(p, st) {
  const s = st.sup, used = st.items.filter((i) => i.use);
  return {
    categoryCode: st.categoryCode, name: (st.displayName || p.name).slice(0, 100), displayName: st.displayName || p.title || p.name, brand: st.brand, shipDays: st.shipDays,
    tags: st.tags?.length ? st.tags : [...(p.keywords || []), ...s.keywords].slice(0, 10), images: registrationImages(st), noticeCategory: st.noticeCategory, notices: Object.fromEntries(Object.entries(st.notices || {}).filter(([k]) => { const nc = st.meta?.notices?.find((n) => n.name === st.noticeCategory); return !nc || nc.details.some((d) => d.name === k); })),
    html: (st.detailImages || []).length ? ownDetailHtml(st.detailImages) : detailHtml(db.get('listing:' + p.id, {}).page, s, st.useImages), sku: `${s.market}-${s.no}`,
    items: used.map((it) => ({ itemName: it.itemName, price: it.price, stock: it.stock, image: st.itemImages?.[it.itemName] || '', attrs: { ...(st.attrs || {}), ...(it.units > 1 && st.attrs && '수량' in st.attrs ? { 수량: `${it.units}개` } : {}), ...(st.optAttr ? { [st.optAttr]: it.itemName } : {}) } })),
  };
}

/** Checklist; items with block:true stop the registration. */
export function validate(p, st) {
  const s = st.sup, m = st.meta, R = rules(), fee = feeOf(p);
  const used = (st.items || []).filter((i) => i.use);
  const c = (ok, text, block = true) => ({ ok: !!ok, text, block });
  if (!isLive()) return [c(false, 'Connect the Worker in Settings & APIs')];
  if (!s) return [c(false, 'Load the supplier item (step 1)')];
  const out = [
    c(!s.denyMarket, s.denyMarket ? 'The supplier forbids selling on open markets' : 'Supplier allows open-market resale'),
    c(s.status === '판매중', `Supplier status: ${s.status || 'unknown'}`),
    c(true, s.moq > 1 ? `Supplier sells in units of ${s.moq}: listed as ${s.moq}-piece sets (order ${s.moq} from the supplier per Coupang order)` : 'Sold one at a time'),
    c(s.stock >= R.minStock, `Supplier stock ${s.stock} (minimum ${R.minStock})`, false),
    c((st.images || []).length || s.thumb, (st.images || []).length ? `${st.images.length} uploaded image(s); main ${st.images[0].w}×${st.images[0].h}` : 'Main image: the supplier photo (upload your own in Images for a better thumbnail)'),
    c(!(st.images || []).length || Math.abs(st.images[0].w / st.images[0].h - 1) <= 0.05, 'Main image is square (1:1)', false),
    c(s.imageLicense || !st.useImages, s.imageLicense ? 'Supplier allows reusing its images' : 'Supplier does not allow image reuse: untick “Use the supplier’s detail images” and use your own main photo in WING'),
    c(m, m ? `Category ${st.categoryCode} requirements loaded` : 'Load the category requirements (step 2)'),
  ];
  if (!m) return out;
  const det = m.notices.find((n) => n.name === st.noticeCategory)?.details || [];
  const missN = det.filter((d) => d.required && !String(st.notices?.[d.name] || '').trim()).map((d) => d.name);
  const missA = m.attrs.filter((a) => a.required && a.name !== st.optAttr && !String(st.attrs?.[a.name] || '').trim()).map((a) => a.name);
  const low = used.filter((i) => i.price * (1 - fee) - (i.cost ?? (s.price + i.delta) * (i.units || 1) + s.shipFee) < R.minProfit);
  out.push(
    c((st.displayName || '').trim().length >= 5, 'Display name filled in'),
    c(used.length, `${used.length} option(s) selected`),
    c(used.every((i) => i.itemName && i.price >= 1000 && i.price % 10 === 0), 'Every option has a name and a price (₩10 steps)'),
    c(!low.length, low.length ? `${low.length} option(s) under the minimum profit ${'₩' + R.minProfit.toLocaleString()}` : `All options keep at least ₩${R.minProfit.toLocaleString()} profit`, false),
    c(!missN.length, missN.length ? `Fill the notice line(s): ${missN.join(', ')}` : 'All required notice lines filled'),
    c(!missA.length, missA.length ? `Fill the attribute(s): ${missA.join(', ')}` : 'All required attributes filled'),
    // SELECT attributes (e.g. 주얼리 소재) only accept Coupang's listed values ("유효하지 않은 구매 옵션 값").
    ...(() => { const badSel = (m.attrs || []).filter((a) => a.values?.length && st.attrs?.[a.name] && !a.values.includes(String(st.attrs[a.name]))).map((a) => `${a.name} (choose: ${a.values.slice(0, 8).join(', ')}${a.values.length > 8 ? '…' : ''})`); return [c(!badSel.length, badSel.length ? `Attribute value not allowed by Coupang: ${badSel.join('; ')}` : 'Select-type attributes use allowed values')]; })(),
    // Coupang rejects option values like "상세페이지 참조" ("허용되지 않는 구매옵션 값"): use a real value such as 30x20cm or FREE.
    ...(() => { const ref = Object.entries(st.attrs || {}).filter(([, v]) => /상세|참조|참고/.test(String(v))).map(([k]) => k); return [c(!ref.length, ref.length ? `Attribute(s) ${ref.join(', ')} say “see detail page”: Coupang rejects that, enter a real value (e.g. 30x20cm, FREE)` : 'Attribute values are real values (no “see detail page”)')]; })(),
    c(!s.options.length || st.optAttr, 'Options are mapped to a category attribute', false),
  );
  return out;
}

/**
 * Agent path: does steps 1–4 of the Coupang Register screen in one go and saves the result there.
 * opts: { categoryCode?, displayName?, attributes?{}, notices?{}, prices?{itemName: price}, skipOptions?[] }
 * Returns { ready, blocking[], warnings[], state } — nothing is sent to Coupang here.
 */
export async function prepareRegistration(p, opts = {}) {
  const key = 'register:' + p.id;
  const st = db.get(key, { tags: [], useImages: true, shipDays: 2, brand: '' });
  if (!p.supplier?.no) throw new Error('This product has no supplier item number');
  if (!st.sup || st.sup.no !== String(p.supplier.no)) { st.sup = await loadSupplier(p.supplier.no, p.supplier.market || 'dome'); st.items = null; }
  st.displayName = opts.displayName || st.displayName || p.title || p.name;
  st.useImages = st.sup.imageLicense;
  let code = opts.categoryCode ? String(opts.categoryCode) : st.categoryCode;
  if (!code) { const r = await coupang.predictCategory(st.displayName); code = String(r.data?.predictedCategoryId || ''); st.predicted = { code, name: r.data?.predictedCategoryName || '' }; }
  if (!code) throw new Error('No category: pass categoryCode');
  if (code !== st.categoryCode || !st.meta) { st.categoryCode = code; st.meta = trimMeta(await coupang.categoryMeta(code)); st.noticeCategory = null; st.optAttr = null; st.categoryName = st.predicted?.code === code ? st.predicted.name : ''; }
  if (!st.items) st.items = defaultItems(p, st.sup);
  if (opts.attributes) st.attrs = { ...(st.attrs || {}), ...opts.attributes };
  if (opts.notices) st.notices = { ...(st.notices || {}), ...opts.notices };
  fillDefaults(st, await shippingTemplate());
  for (const it of st.items) {
    if (opts.prices?.[it.itemName]) it.price = Math.round(Number(opts.prices[it.itemName]) / 10) * 10;
    if ((opts.skipOptions || []).includes(it.itemName)) it.use = false;
  }
  db.set(key, st);
  const checks = validate(p, st);
  return { ready: checks.every((c) => c.ok || !c.block), blocking: checks.filter((c) => !c.ok && c.block).map((c) => c.text), warnings: checks.filter((c) => !c.ok && !c.block).map((c) => c.text), state: st };
}

/** Uploaded final images (first = main) or, if none, the supplier main photo. */
export function registrationImages(st) {
  const up = (st.images || []).map((i) => i.url).filter(Boolean);
  return (up.length ? up : [st.sup?.thumb]).filter(Boolean).slice(0, 10);
}

/** Image-generation prompts to paste into ChatGPT / Gemini / Midjourney together with the supplier photo. */
export async function writeImagePrompts(p, st) {
  const s = st.sup;
  const out = await claudeJSON({ model: settings().models.skill, max_tokens: 3000,
    prompt: `Write image-generation prompts in English for a Coupang product listing.
Product: ${st.displayName || p.title || p.name}
Supplier title: ${s.title}
Facts: size ${s.size || 'see options'}, options ${s.options.map((o) => o.name).join(' / ') || 'none'}, origin ${s.country || '?'}.
The user will attach the supplier's real product photo as a reference image, so every prompt must say to keep the product exactly as in the reference (shape, colour, material, proportions, details) and never add features the product does not have.
Make 4 prompts:
1) main: Coupang main image — pure white background (#FFFFFF), product only, centred, filling about 85% of a 1:1 square, soft studio light, sharp focus, no text, no logos, no watermark, no props, no people.
2) lifestyle: the product in use in a realistic Korean home (bright, natural light), 1:1, no text.
3) detail: close-up of the material, frame and key features, 1:1, no text.
4) size: the product on a plain background with neutral objects that show scale (no text; we add dimensions ourselves), 1:1.
Each prompt is one paragraph a person can paste as-is. Add a short Korean note (ko) on what to check before using the result.`,
    schema: { type: 'object', properties: { prompts: { type: 'array', items: { type: 'object', properties: { use: { type: 'string', enum: ['main', 'lifestyle', 'detail', 'size'] }, prompt: { type: 'string' }, ko: { type: 'string' } }, required: ['use', 'prompt', 'ko'] } } }, required: ['prompts'] } });
  return out.prompts.slice(0, 6);
}
