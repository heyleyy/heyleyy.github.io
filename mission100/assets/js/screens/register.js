// Coupang Register: draft product + 도매꾹 page → Coupang "create product" request → approval queue.
import { products, product, db, rules, propose, audit, isLive, saveProduct } from '../state.js';
import { card, table, won, badge, icon, field, inp, sel, toast, busy, $, $$, esc, download } from '../ui.js';
import { coupang } from '../api.js';
import { to900 } from '../calc.js';
import { productPicker, needProducts } from '../widgets.js';
import { loadSupplier, trimMeta, noticeDefault, attrDefault, detailHtml, buildPayload, shippingTemplate } from '../coupang-product.js';

let pid = null;
const KEY = (id) => 'register:' + id;
const ceil100 = (x) => Math.ceil(x / 100) * 100;

export default {
  async render(root) {
    const ps = products();
    if (!pid || !product(pid)) pid = (ps.find((p) => p.status === 'draft' && !p.sellerProductId) || ps[0])?.id;
    const p = product(pid);
    if (!p) { root.innerHTML = needProducts(); return; }
    const st = db.get(KEY(p.id), { tags: [], useImages: true, shipDays: 2, brand: '' });
    st.displayName ??= p.title || p.name;
    const s = st.sup, m = st.meta, R = rules();
    const fee = p.feeRate ?? R.feeRate;
    const tpl = db.get('coupangTemplate', null);
    const cats = [...new Map(ps.filter((x) => x.categoryCode).map((x) => [x.categoryCode, x.name])).entries()];
    const items = st.items || [];
    const checks = validate(p, st);
    const ready = checks.every((c) => c.ok || !c.block);

    root.innerHTML = `
    <div class="row mb"><div style="width:320px">${productPicker('pp', pid)}</div>
      <span class="sub">${p.sellerProductId ? badge('on Coupang · ' + (p.coupangStatus || p.sellerProductId), 'green') : badge(p.status || 'draft', 'gray')} Fills a Coupang registration from the 도매꾹 page. Sending only puts it in the approval queue.</span></div>
    <div class="grid g2">
      ${card('1. Supplier item', s ? `${s.market === 'supply' ? '도매매' : '도매꾹'} ${esc(s.no)} · read ${new Date(s.at).toLocaleString('ko-KR')}` : 'Load the product page from 도매꾹 / 도매매', `<div class="stack">
        <div class="row">${field('Supplier', sel('mk', [['dome', '도매꾹'], ['supply', '도매매']], p.supplier?.market || 'dome'))}${field('Item no.', inp('no', p.supplier?.no || '', 'style="width:140px"'))}
          <button class="btn" id="ld" style="align-self:flex-end">${icon('refresh', 12)} Load</button></div>
        ${s ? `<div class="row" style="flex-wrap:nowrap;align-items:flex-start">${s.thumb ? `<img src="${esc(s.thumb)}" style="width:96px;height:96px;object-fit:cover;border-radius:10px">` : ''}
          <div class="kv" style="flex:1"><dt>Title</dt><dd>${esc(s.title)}</dd><dt>Supply</dt><dd>${won(s.price)} + ship ${won(s.shipFee)}</dd><dt>Stock</dt><dd>${s.stock}</dd>
          <dt>Origin</dt><dd>${esc(s.country || '–')}</dd><dt>Options</dt><dd>${s.options.length ? `${s.options.length} (${esc(s.optionName)})` : 'none'}</dd>
          <dt>Image reuse</dt><dd>${s.imageLicense ? badge('allowed', 'green') : badge('not allowed', 'red')}</dd></div></div>` : '<div class="empty">Not loaded yet</div>'}
      </div>`)}
      ${card('2. Coupang category', st.categoryCode ? `${esc(st.categoryCode)} ${esc(st.categoryName || '')}${m ? ` · ${m.notices.length} notice types, ${m.attrs.filter((a) => a.required).length} required attributes` : ''}` : 'Pick the category; Coupang’s own guess is often wrong', `<div class="stack">
        ${cats.length ? field('Same as one of our products', sel('catp', [['', '— choose —'], ...cats.map(([c, n]) => [c, `${c} · ${n.slice(0, 28)}`])], cats.some(([c]) => c === st.categoryCode) ? st.categoryCode : '')) : ''}
        <div class="row">${field('Category code', inp('cat', st.categoryCode || '', 'style="width:140px" placeholder="e.g. 64562"'))}
          <button class="btn ghost" id="pred" style="align-self:flex-end">${icon('bot', 12)} Ask Coupang</button><button class="btn" id="meta" style="align-self:flex-end">${icon('search', 12)} Load requirements</button></div>
        ${st.predicted ? `<p class="note">Coupang suggests <b>${esc(st.predicted.code)} ${esc(st.predicted.name)}</b>. Check it in WING → 상품등록 → 카테고리 검색 before using it.</p>` : ''}
        <p class="note">Category decides the fee and the required fields. If unsure, search the item in WING’s category finder and type the code here.</p>
      </div>`)}
    </div>
    ${s && m ? `<div class="grid g2">
      ${card('3. Listing', 'Coupang shows the display name; the seller name is internal', `<div class="stack">
        ${field('Display name (노출상품명)', inp('dn', st.displayName, 'maxlength="100"'), 'Write it in Listing Builder for keyword-optimised options')}
        <div class="row">${field('Brand', inp('br', st.brand, 'placeholder="empty = no brand"'))}${field('Ships within (days)', inp('sd', st.shipDays, 'type="number" min="1" max="7" style="width:90px"'), s.sendDays != null ? `supplier average ${s.sendDays} day(s)` : '')}</div>
        ${field('Search tags (comma separated, up to 20)', inp('tg', (st.tags.length ? st.tags : [...(p.keywords || []), ...s.keywords].slice(0, 10)).join(', ')))}
        <label class="row"><input type="checkbox" id="ui" ${st.useImages ? 'checked' : ''} ${s.imageLicense ? '' : 'disabled'}> Use the supplier’s detail images (${s.descImages.length})${s.imageLicense ? '' : ' — not allowed by this supplier'}</label>
        <p class="note">Detail text comes from <a href="#/listing">Listing Builder</a>${db.get('listing:' + p.id, {}).page ? ' ' + badge('written', 'green') : ' ' + badge('not written', 'orange')}. Main image: the supplier’s main photo.</p>
        <b class="mt">Options to sell</b>
        ${table([
          { label: '', fmt: (it, i) => `<input type="checkbox" data-use="${i}" ${it.use ? 'checked' : ''}>` },
          { label: 'Option (itemName)', fmt: (it, i) => `<input class="in" data-iname="${i}" value="${esc(it.itemName)}">` },
          { label: 'Cost', align: 'r', fmt: (it) => won(s.price + it.delta + s.shipFee) },
          { label: 'Price ₩', align: 'r', fmt: (it, i) => `<input class="in" data-price="${i}" type="number" step="100" value="${it.price}" style="width:100px">` },
          { label: 'Profit', align: 'r', fmt: (it) => { const u = it.price * (1 - fee) - (s.price + it.delta + s.shipFee); return `<b class="${u >= R.minProfit ? 'up' : 'down'}">${won(u)}</b>`; } },
          { label: 'Stock', align: 'r', k: 'stock' }], items)}
      </div>`)}
      ${card('4. Required information', 'Pre-filled from the supplier page; check every line', `<div class="stack">
        ${field('Notice type (상품고시정보)', sel('nc', m.notices.map((n) => n.name), st.noticeCategory))}
        ${(m.notices.find((n) => n.name === st.noticeCategory)?.details || []).map((d, i) => field(`${esc(d.name)}${d.required ? ' *' : ''}`, `<input class="in" data-notice="${esc(d.name)}" value="${esc(st.notices?.[d.name] ?? '')}">`)).join('')}
        <b class="mt">Required attributes</b>
        ${s.options.length ? field('Which attribute do the options fill?', sel('oa', [['', '— none —'], ...m.attrs.filter((a) => a.exposed).map((a) => a.name)], st.optAttr || '')) : ''}
        ${m.attrs.filter((a) => a.required && a.name !== st.optAttr).map((a) => field(`${esc(a.name)} *${a.unit ? ` (${esc(a.unit)})` : ''}`, `<input class="in" data-attr="${esc(a.name)}" value="${esc(st.attrs?.[a.name] ?? '')}">`)).join('') || '<p class="note">None</p>'}
      </div>`)}
    </div>` : ''}
    ${card('5. Check and send', tpl ? `Shipping and returns copied from ${tpl.from === 'wing' ? 'your WING settings' : 'product ' + esc(tpl.from)}: ${esc(tpl.deliveryChargeType)} delivery, return fee ${won(tpl.returnCharge)}` : 'Shipping and returns are read from WING when you send', `
      <div class="checks">${checks.map((c) => `<div class="row" style="padding:3px 0">${c.ok ? badge('OK', 'green') : badge(c.block ? 'fix' : 'check', c.block ? 'red' : 'orange')} ${esc(c.text)}</div>`).join('')}</div>
      <div class="row mt"><button class="btn ghost" id="json" ${s && m ? '' : 'disabled'}>${icon('download', 12)} Preview request (JSON)</button>
        <button class="btn" id="send" ${ready && !p.sellerProductId ? '' : 'disabled'}>${icon('send', 12)} Send to approval queue</button></div>
      <p class="note mt">After approval the product is sent with “request review” on. Coupang reviews it (usually within a day). Then press <b>Import from Coupang</b> in Products & Costs to link the vendorItemId for price changes and orders.</p>`, { cls: 'mt' })}`;

    const save = () => db.set(KEY(p.id), st);
    const collect = () => {
      if ($('#dn')) {
        st.displayName = $('#dn').value.trim(); st.brand = $('#br').value.trim(); st.shipDays = Math.max(1, Math.min(7, +$('#sd').value || 2));
        st.tags = $('#tg').value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20); st.useImages = $('#ui').checked;
        $$('[data-use]', root).forEach((b) => (items[+b.dataset.use].use = b.checked));
        $$('[data-iname]', root).forEach((b) => (items[+b.dataset.iname].itemName = b.value.trim()));
        $$('[data-price]', root).forEach((b) => (items[+b.dataset.price].price = +b.value || 0));
        st.notices = Object.fromEntries($$('[data-notice]', root).map((b) => [b.dataset.notice, b.value.trim()]));
        st.attrs = { ...(st.attrs || {}), ...Object.fromEntries($$('[data-attr]', root).map((b) => [b.dataset.attr, b.value.trim()])) };
        if ($('#oa')) st.optAttr = $('#oa').value;
      }
      if ($('#cat')) st.categoryCode = $('#cat').value.trim();
      save();
    };
    const fillDefaults = (t) => {
      if (!st.sup || !st.meta) return;
      const ns = st.meta.notices;
      if (!ns.some((n) => n.name === st.noticeCategory)) st.noticeCategory = (ns.find((n) => n.name === st.sup.noticeType) || ns.find((n) => n.name === '기타 재화') || ns[0])?.name;
      const det = ns.find((n) => n.name === st.noticeCategory)?.details || [];
      st.notices = Object.fromEntries(det.map((d) => [d.name, st.notices?.[d.name] || noticeDefault(d.name, st.sup, t)]));
      if (st.sup.options.length && st.optAttr == null) st.optAttr = (st.meta.attrs.find((a) => a.exposed && (a.name === st.sup.optionName || st.sup.optionName.includes(a.name))) || st.meta.attrs.find((a) => a.exposed && a.required && a.type === 'STRING'))?.name || '';
      st.attrs = Object.fromEntries(st.meta.attrs.filter((a) => a.required).map((a) => [a.name, st.attrs?.[a.name] || attrDefault(a, st.sup)]));
    };

    $('#pp').onchange = (e) => { pid = e.target.value; this.render(root); };
    $('#ld').onclick = (e) => busy(e.currentTarget, async () => {
      const no = $('#no').value.trim(), market = $('#mk').value;
      if (!no) throw new Error('Enter the supplier item number');
      collect();
      st.sup = await loadSupplier(no, market);
      saveProduct({ id: p.id, supplier: { ...(p.supplier || {}), market, no }, supply: p.supply || st.sup.price, shipping: p.shipping ?? st.sup.shipFee, stock: st.sup.stock });
      const floorFor = (cost) => to900((R.minProfit + cost) / (1 - fee), true); // lowest ₩…900 price that keeps the minimum profit
      const base = p.price || to900(((st.sup.price + st.sup.shipFee) / (1 - fee)) / (1 - R.minMargin), true);
      st.items = st.sup.options.length
        ? st.sup.options.map((o) => ({ use: true, itemName: o.name.replace(/^\d+\.\s*/, ''), delta: o.delta, price: Math.max(ceil100(base + o.delta / (1 - fee)), floorFor(st.sup.price + o.delta + st.sup.shipFee)), stock: o.stock }))
        : [{ use: true, itemName: '1개', delta: 0, price: Math.max(base, floorFor(st.sup.price + st.sup.shipFee)), stock: st.sup.stock }];
      fillDefaults(db.get('coupangTemplate', null)); save();
      audit('product', `Loaded supplier ${no} for registration of ${p.name}`); this.render(root);
    });
    if ($('#catp')) $('#catp').onchange = (e) => { if (e.target.value) { $('#cat').value = e.target.value; st.categoryName = ''; } };
    $('#pred').onclick = (e) => busy(e.currentTarget, async () => {
      collect();
      const r = await coupang.predictCategory(st.displayName || st.sup?.title || p.title || p.name);
      const d = r.data || {};
      if (!d.predictedCategoryId) throw new Error('Coupang could not suggest a category');
      st.predicted = { code: String(d.predictedCategoryId), name: d.predictedCategoryName || '' };
      if (!st.categoryCode) st.categoryCode = st.predicted.code;
      save(); await this.render(root);
    });
    $('#meta').onclick = (e) => busy(e.currentTarget, async () => {
      collect();
      if (!/^\d+$/.test(st.categoryCode || '')) throw new Error('Enter a numeric category code');
      st.meta = trimMeta(await coupang.categoryMeta(st.categoryCode));
      st.categoryName = st.predicted?.code === st.categoryCode ? st.predicted.name : cats.find(([c]) => c === st.categoryCode)?.[1] ? 'same as ' + cats.find(([c]) => c === st.categoryCode)[1].slice(0, 20) : '';
      st.noticeCategory = null; st.optAttr = null;
      fillDefaults(await shippingTemplate().catch(() => db.get('coupangTemplate', null))); save(); this.render(root);
    });
    if ($('#nc')) $('#nc').onchange = (e) => { collect(); st.noticeCategory = e.target.value; st.notices = {}; fillDefaults(db.get('coupangTemplate', null)); save(); this.render(root); };
    if ($('#oa')) $('#oa').onchange = () => { collect(); this.render(root); };
    $$('[data-price],[data-use]', root).forEach((b) => b.addEventListener('change', () => { collect(); this.render(root); }));
    $$('#dn,#br,#sd,#tg,#ui,[data-iname],[data-notice],[data-attr]', root).forEach((b) => b.addEventListener('change', () => { collect(); const ok = validate(p, st).every((c) => c.ok || !c.block); if ($('#send')) $('#send').disabled = !ok || !!p.sellerProductId; }));

    $('#json').onclick = (e) => busy(e.currentTarget, async () => {
      collect();
      download(`coupang-${p.id}.json`, JSON.stringify(buildPayload(form(p, st), st.sup, await shippingTemplate()), null, 2));
    });
    $('#send').onclick = (e) => busy(e.currentTarget, async () => {
      collect();
      const bad = validate(p, st).filter((c) => !c.ok && c.block);
      if (bad.length) throw new Error(bad[0].text);
      const body = buildPayload(form(p, st), st.sup, await shippingTemplate());
      const used = st.items.filter((i) => i.use);
      propose({ kind: 'product_create', title: `Register “${st.displayName.slice(0, 40)}” on Coupang`,
        detail: `${used.length} option(s) · ${used.map((i) => won(i.price)).join(' / ')} · category ${st.categoryCode} · supplier ${st.sup.no}`,
        payload: { productId: p.id, body } });
      audit('product', 'Registration sent to approval: ' + p.name);
      toast('Added to the approval queue. Approve it there to register on Coupang.', 'ok'); this.render(root);
    });
  },
};

function form(p, st) {
  const s = st.sup, used = st.items.filter((i) => i.use);
  return {
    categoryCode: st.categoryCode, name: (st.displayName || p.name).slice(0, 100), displayName: st.displayName || p.title || p.name, brand: st.brand, shipDays: st.shipDays,
    tags: st.tags.length ? st.tags : [...(p.keywords || []), ...s.keywords].slice(0, 10), images: [s.thumb].filter(Boolean), noticeCategory: st.noticeCategory, notices: st.notices || {},
    html: detailHtml(db.get('listing:' + p.id, {}).page, s, st.useImages), sku: `${s.market}-${s.no}`,
    items: used.map((it) => ({ itemName: it.itemName, price: it.price, stock: it.stock, attrs: { ...(st.attrs || {}), ...(st.optAttr ? { [st.optAttr]: it.itemName } : {}) } })),
  };
}

function validate(p, st) {
  const s = st.sup, m = st.meta, R = rules(), fee = p.feeRate ?? R.feeRate;
  const used = (st.items || []).filter((i) => i.use);
  const c = (ok, text, block = true) => ({ ok: !!ok, text, block });
  if (!isLive()) return [c(false, 'Connect the Worker in Settings & APIs')];
  if (!s) return [c(false, 'Load the supplier item (step 1)')];
  const out = [
    c(!s.denyMarket, s.denyMarket ? 'The supplier forbids selling on open markets' : 'Supplier allows open-market resale'),
    c(s.status === '판매중', `Supplier status: ${s.status || 'unknown'}`),
    c(s.moq <= 1, s.moq > 1 ? `Supplier sells in units of ${s.moq}` : 'Sold one at a time'),
    c(s.stock >= R.minStock, `Supplier stock ${s.stock} (minimum ${R.minStock})`, false),
    c(s.thumb, 'Main image found'),
    c(s.imageLicense || !st.useImages, s.imageLicense ? 'Supplier allows reusing its images' : 'Supplier does not allow image reuse: untick “Use the supplier’s detail images” and use your own main photo in WING'),
    c(m, m ? `Category ${st.categoryCode} requirements loaded` : 'Load the category requirements (step 2)'),
  ];
  if (!m) return out;
  const det = m.notices.find((n) => n.name === st.noticeCategory)?.details || [];
  const missN = det.filter((d) => d.required && !String(st.notices?.[d.name] || '').trim()).map((d) => d.name);
  const missA = m.attrs.filter((a) => a.required && a.name !== st.optAttr && !String(st.attrs?.[a.name] || '').trim()).map((a) => a.name);
  const low = used.filter((i) => i.price * (1 - fee) - (s.price + i.delta + s.shipFee) < R.minProfit);
  out.push(
    c((st.displayName || '').trim().length >= 5, 'Display name filled in'),
    c(used.length, `${used.length} option(s) selected`),
    c(used.every((i) => i.itemName && i.price >= 1000 && i.price % 10 === 0), 'Every option has a name and a price (₩10 steps)'),
    c(!low.length, low.length ? `${low.length} option(s) under the minimum profit ${won(R.minProfit)}` : `All options keep at least ${won(R.minProfit)} profit`, false),
    c(!missN.length, missN.length ? `Fill the notice line(s): ${missN.join(', ')}` : 'All required notice lines filled'),
    c(!missA.length, missA.length ? `Fill the attribute(s): ${missA.join(', ')}` : 'All required attributes filled'),
    c(!s.options.length || st.optAttr, 'Options are mapped to a category attribute', false),
  );
  return out;
}
