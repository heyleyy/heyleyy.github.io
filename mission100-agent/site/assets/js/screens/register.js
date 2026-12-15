// Coupang Register: draft product + 도매꾹 page → Coupang "create product" request → approval queue.
import { products, product, db, rules, propose, audit, isLive, saveProduct } from '../state.js';
import { card, table, won, badge, icon, field, inp, sel, toast, busy, $, $$, esc, download } from '../ui.js';
import { coupang, uploadProductImage } from '../api.js';
import { productPicker, needProducts } from '../widgets.js';
import { loadSupplier, trimMeta, buildPayload, shippingTemplate, fillDefaults, defaultItems, validate, form, writeImagePrompts } from '../coupang-product.js';

let pid = null;
const KEY = (id) => 'register:' + id;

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
        <p class="note">Detail text comes from <a href="#/listing">Listing Builder</a>${db.get('listing:' + p.id, {}).page ? ' ' + badge('written', 'green') : ' ' + badge('not written', 'orange')}. Images: see the <b>Images</b> card below.</p>
        <b class="mt">Options to sell</b>
        ${table([
          { label: '', fmt: (it, i) => `<input type="checkbox" data-use="${i}" ${it.use ? 'checked' : ''}>` },
          { label: 'Option (itemName)', fmt: (it, i) => `<input class="in" data-iname="${i}" value="${esc(it.itemName)}">` },
          { label: 'Cost', align: 'r', fmt: (it) => won(it.cost ?? (s.price + it.delta) * (it.units || 1) + s.shipFee) },
          { label: 'Price ₩', align: 'r', fmt: (it, i) => `<input class="in" data-price="${i}" type="number" step="100" value="${it.price}" style="width:100px">` },
          { label: 'Profit', align: 'r', fmt: (it) => { const u = it.price * (1 - fee) - (it.cost ?? (s.price + it.delta) * (it.units || 1) + s.shipFee); return `<b class="${u >= R.minProfit ? 'up' : 'down'}">${won(u)}</b>`; } },
          { label: 'Stock', align: 'r', k: 'stock' },
          ...((st.images || []).length > 1 ? [{ label: 'Option image', fmt: (it, i) => `<select class="in" data-oimg="${i}"><option value="">main image</option>${st.images.map((im, j) => `<option value="${esc(im.url)}" ${st.itemImages?.[it.itemName] === im.url ? 'selected' : ''}>image ${j + 1}</option>`).join('')}</select>` }] : [])], items)}
      </div>`)}
      ${card('4. Required information', 'Pre-filled from the supplier page; check every line', `<div class="stack">
        ${field('Notice type (상품고시정보)', sel('nc', m.notices.map((n) => n.name), st.noticeCategory))}
        ${(m.notices.find((n) => n.name === st.noticeCategory)?.details || []).map((d, i) => field(`${esc(d.name)}${d.required ? ' *' : ''}`, `<input class="in" data-notice="${esc(d.name)}" value="${esc(st.notices?.[d.name] ?? '')}">`)).join('')}
        <b class="mt">Required attributes</b>
        ${s.options.length ? field('Which attribute do the options fill?', sel('oa', [['', '— none —'], ...m.attrs.filter((a) => a.exposed).map((a) => a.name)], st.optAttr || '')) : ''}
        ${m.attrs.filter((a) => a.required && a.name !== st.optAttr).map((a) => field(`${esc(a.name)} *${a.unit ? ` (${esc(a.unit)})` : ''}`, `<input class="in" data-attr="${esc(a.name)}" value="${esc(st.attrs?.[a.name] ?? '')}">`)).join('') || '<p class="note">None</p>'}
      </div>`)}
    </div>` : ''}
    ${s ? card('Images', (st.images || []).length ? `${st.images.length} uploaded · the first is the main image (대표이미지)` : 'No final image yet: the supplier’s main photo will be used', `<div class="grid g2" style="margin:0">
      <div class="stack">
        <div class="row" style="align-items:flex-start;flex-wrap:nowrap">${s.thumb ? `<a href="${esc(s.thumb)}" target="_blank" rel="noopener" title="Open, then save it to attach as the reference"><img src="${esc(s.thumb)}" style="width:84px;height:84px;object-fit:cover;border-radius:10px"></a>` : ''}
          <p class="note" style="margin:0"><b>How:</b> 1) Write prompts. 2) Save the supplier photo (click it) and attach it as the reference in ChatGPT, Gemini or another image tool, then paste a prompt. 3) Check that the product looks exactly like the real one. 4) Upload the final images here (JPEG/PNG, at least 500×500; the first one is the main image).</p></div>
        <button class="btn ghost" id="wip">${icon('bot', 12)} ${(st.imagePrompts || []).length ? 'Rewrite' : 'Write'} image prompts</button>
        ${(st.imagePrompts || []).map((x, i) => `<div class="callout"><div class="row between"><b>${esc({ main: 'Main image (대표이미지)', lifestyle: 'Lifestyle', detail: 'Detail close-up', size: 'Size / scale' }[x.use] || x.use)}</b><button class="btn sm ghost" data-copy="${i}">${icon('copy', 11)} Copy</button></div>
          <p style="margin:6px 0;font-size:12.5px;user-select:all">${esc(x.prompt)}</p>${x.ko ? `<p class="note" style="margin:0">${esc(x.ko)}</p>` : ''}</div>`).join('')}
      </div>
      <div class="stack">
        <label class="btn" style="align-self:flex-start">${icon('upload', 12)} Upload final images<input type="file" id="upimg" accept="image/jpeg,image/png" multiple hidden></label>
        ${(st.images || []).length ? `<div class="imgs">${st.images.map((im, i) => `<div class="im"><img src="${esc(im.url)}" loading="lazy"><div class="row" style="padding:6px 8px;justify-content:space-between">${i === 0 ? badge('main', 'teal') : `<button class="btn sm ghost" data-main="${i}">Make main</button>`}<span class="sub">${im.w}×${im.h}</span><button class="btn sm ghost" data-drop="${i}">${icon('trash', 11)}</button></div></div>`).join('')}</div>` : '<div class="empty"><b>No images uploaded</b>Upload the images you generated. They are stored on the team Worker at a public address so Coupang can fetch them.</div>'}
        <b class="mt">Detail page images (상세페이지)</b>
        <p class="note" style="margin:0">Long images shown top to bottom as the detail page. When set, they replace the supplier’s detail images and the Listing Builder text.</p>
        <label class="btn ghost" style="align-self:flex-start">${icon('upload', 12)} Upload detail images<input type="file" id="updet" accept="image/jpeg,image/png" multiple hidden></label>
        ${(st.detailImages || []).length ? `<div class="row" style="gap:6px;flex-wrap:wrap">${st.detailImages.map((u, i) => `<div style="position:relative"><img src="${esc(u)}" style="width:70px;height:110px;object-fit:cover;object-position:top;border-radius:8px"><button class="btn sm ghost" data-ddrop="${i}" style="position:absolute;top:2px;right:2px">${icon('trash', 10)}</button></div>`).join('')}</div>` : ''}
        ${p.sellerProductId ? '<p class="note">This product is already on Coupang: images uploaded here are used for new registrations only. Change live images in WING → 상품 수정.</p>' : ''}
      </div></div>`, { cls: 'mt' }) : ''}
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
        $$('[data-oimg]', root).forEach((b) => { st.itemImages ||= {}; const n = items[+b.dataset.oimg].itemName; if (b.value) st.itemImages[n] = b.value; else delete st.itemImages[n]; });
        st.notices = Object.fromEntries($$('[data-notice]', root).map((b) => [b.dataset.notice, b.value.trim()]));
        st.attrs = { ...(st.attrs || {}), ...Object.fromEntries($$('[data-attr]', root).map((b) => [b.dataset.attr, b.value.trim()])) };
        if ($('#oa')) st.optAttr = $('#oa').value;
      }
      if ($('#cat')) st.categoryCode = $('#cat').value.trim();
      save();
    };

    $('#pp').onchange = (e) => { pid = e.target.value; this.render(root); };
    $('#ld').onclick = (e) => busy(e.currentTarget, async () => {
      const no = $('#no').value.trim(), market = $('#mk').value;
      if (!no) throw new Error('Enter the supplier item number');
      collect();
      st.sup = await loadSupplier(no, market);
      saveProduct({ id: p.id, supplier: { ...(p.supplier || {}), market, no }, supply: p.supply || st.sup.price, shipping: p.shipping ?? st.sup.shipFee, stock: st.sup.stock });
      st.items = defaultItems(p, st.sup);
      fillDefaults(st, db.get('coupangTemplate', null)); save();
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
      fillDefaults(st, await shippingTemplate().catch(() => db.get('coupangTemplate', null))); save(); this.render(root);
    });
    if ($('#nc')) $('#nc').onchange = (e) => { collect(); st.noticeCategory = e.target.value; st.notices = {}; fillDefaults(st, db.get('coupangTemplate', null)); save(); this.render(root); };
    if ($('#oa')) $('#oa').onchange = () => { collect(); this.render(root); };
    $$('[data-price],[data-use]', root).forEach((b) => b.addEventListener('change', () => { collect(); this.render(root); }));
    $$('#dn,#br,#sd,#tg,#ui,[data-iname],[data-notice],[data-attr]', root).forEach((b) => b.addEventListener('change', () => { collect(); const ok = validate(p, st).every((c) => c.ok || !c.block); if ($('#send')) $('#send').disabled = !ok || !!p.sellerProductId; }));

    if ($('#wip')) $('#wip').onclick = (e) => busy(e.currentTarget, async () => { collect(); st.imagePrompts = await writeImagePrompts(p, st); save(); audit('draft', 'Image prompts for ' + p.name); this.render(root); });
    $$('[data-copy]', root).forEach((b) => b.addEventListener('click', async () => { try { await navigator.clipboard.writeText(st.imagePrompts[+b.dataset.copy].prompt); toast('Prompt copied', 'ok'); } catch { toast('Select the text and copy it by hand', 'err'); } }));
    if ($('#upimg')) $('#upimg').onchange = async (e) => {
      const files = [...e.target.files]; if (!files.length) return;
      collect(); st.images ||= [];
      for (const f of files) {
        try { toast('Uploading ' + f.name + '…'); st.images.push(await uploadProductImage(f)); save(); } catch (er) { toast(er.message, 'err'); }
      }
      const main = st.images[0]; if (main && Math.abs(main.w / main.h - 1) > 0.05) toast('The main image is not square: Coupang recommends 1:1 (e.g. 1000×1000)', 'err');
      audit('draft', `Uploaded ${files.length} image(s) for ${p.name}`); this.render(root);
    };
    if ($('#updet')) $('#updet').onchange = async (e) => {
      const files = [...e.target.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })); if (!files.length) return;
      collect(); st.detailImages ||= [];
      for (const f of files) { try { toast('Uploading ' + f.name + '…'); st.detailImages.push((await uploadProductImage(f, { detail: true })).url); save(); } catch (er) { toast(er.message, 'err'); } }
      audit('draft', `Uploaded ${files.length} detail image(s) for ${p.name}`); this.render(root);
    };
    $$('[data-ddrop]', root).forEach((b) => b.addEventListener('click', () => { st.detailImages.splice(+b.dataset.ddrop, 1); save(); this.render(root); }));
    $$('[data-oimg]', root).forEach((b) => b.addEventListener('change', () => collect()));
    $$('[data-main]', root).forEach((b) => b.addEventListener('click', () => { const i = +b.dataset.main; st.images.unshift(...st.images.splice(i, 1)); save(); this.render(root); }));
    $$('[data-drop]', root).forEach((b) => b.addEventListener('click', () => { st.images.splice(+b.dataset.drop, 1); save(); this.render(root); }));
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

