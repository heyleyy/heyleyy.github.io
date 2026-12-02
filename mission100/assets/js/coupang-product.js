// Turns a draft product + its 도매꾹 page into a Coupang "create seller product" request.
// Nothing here writes to Coupang: the request goes to the approval queue (actions.js → product_create).
import { coupang, supplierItem } from './api.js';
import { db } from './state.js';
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
export async function loadSupplier(no, market = 'dome') {
  const j = await supplierItem(no, market);
  const d = j.domeggook || j;
  let options = [], optionName = '';
  try {
    const so = typeof d.selectOpt === 'string' ? JSON.parse(d.selectOpt) : d.selectOpt;
    optionName = so?.set?.[0]?.name || '';
    const k = market === 'supply' ? 'sup' : 'dom';
    options = Object.values(so?.data || {}).filter((o) => o.hid !== '1' && o[k] !== '0')
      .map((o) => ({ name: String(o.name), delta: Number(market === 'supply' ? o.supPrice : o.domPrice) || 0, stock: Number(o.qty) || 0 }));
  } catch { /* item without options */ }
  const descHtml = String(d.desc?.contents?.item || '');
  return {
    no: String(no), market, title: d.basis?.title || '', status: d.basis?.status || '', tax: d.basis?.tax || '과세상품',
    price: Number(market === 'supply' ? d.price?.supply : d.price?.dome) || 0, stock: Number(d.qty?.inventory) || 0, moq: Number(d.qty?.domeMoq || 1) || 1,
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
    attrs: (d.attributes || []).map((a) => ({ name: a.attributeTypeName, required: a.required === 'MANDATORY', type: a.dataType, unit: a.basicUnit && a.basicUnit !== '없음' ? a.basicUnit : '', exposed: a.exposed === 'EXPOSED' })),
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
      images: f.images.map((u, i) => ({ imageOrder: i, imageType: i ? 'DETAIL' : 'REPRESENTATION', vendorPath: u })),
      notices: Object.entries(f.notices).map(([k, v]) => ({ noticeCategoryName: f.noticeCategory, noticeCategoryDetailName: k, content: v })),
      attributes: Object.entries(it.attrs).filter(([, v]) => String(v).trim()).map(([k, v]) => ({ attributeTypeName: k, attributeValueName: String(v).trim() })),
      contents: [{ contentsType: 'HTML', contentDetails: [{ content: f.html, detailType: 'TEXT' }] }],
    })),
    requiredDocuments: [], extraInfoMessage: '', manufacture: s.manufacturer && !/별도|해당없음/.test(s.manufacturer) ? s.manufacturer : '',
  };
}
