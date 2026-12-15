import { products, saveProduct, deleteProduct, rules, weeklyOrders, audit, isLive, db, propose } from '../state.js';
import { approve } from '../actions.js';
import { card, table, won, pct, badge, icon, field, inp, sel, modal, toast, busy, $, $$, esc, ago, stat, num } from '../ui.js';
import { unitProfit, breakEvenRoas, maxBid, priceFloor, margin } from '../calc.js';
import { coupang, supplierItem, normalizeSupplierItems, coupangLink, supplierLink } from '../api.js';
import { rerender } from '../app.js';
import { pickTemplate, loadSupplier } from '../coupang-product.js';

let selected = null, q = '';

export default {
  async render(root) {
    const all = products(), R = rules();
    const ps = q ? all.filter((x) => `${x.name} ${x.title || ''} ${x.supplier?.no || ''} ${x.sellerProductId || ''}`.toLowerCase().includes(q.toLowerCase())) : all;
    if (!selected || !ps.find((p) => p.id === selected)) selected = ps[0]?.id;
    const p = ps.find((x) => x.id === selected);
    const alerts = [];
    for (const x of ps) {
      if (x.stock != null && x.stock <= R.pauseStock) alerts.push(['red', 'alert', `${x.name}: supplier stock ${x.stock}`, 'Ads should be paused until restocked']);
      else if (x.stock != null && x.stock < R.minStock) alerts.push(['orange', 'alert', `${x.name}: low stock (${x.stock})`, 'Find a second supplier']);
      if (unitProfit(x) < R.minProfit) alerts.push(['red', 'wallet', `${x.name}: profit ${won(unitProfit(x))} below minimum`, `Minimum is ${won(R.minProfit)} per order`]);
      if (x.itemWinner === false) alerts.push(['orange', 'tag', `${x.name}: not the Item Winner`, 'Check the Price Optimizer']);
      if (x.supplyChanged) alerts.push(['orange', 'refresh', `${x.name}: supplier price changed to ${won(x.supplyChanged)}`, 'Update the cost and re-check the price']);
    }
    const avgMargin = ps.length ? ps.reduce((s, x) => s + margin(x), 0) / ps.length : null;

    root.innerHTML = `
    <div class="grid g4">
      ${stat('Live products', num(ps.filter((x) => x.status === 'live').length), '', true, 'box')}
      ${stat('Average margin', pct(avgMargin), '', true, 'chart')}
      ${stat('Orders this week', num(ps.reduce((s, x) => s + weeklyOrders(x.id), 0)), '', true, 'cart')}
      ${stat('Cost alerts', num(alerts.length), alerts.length ? 'check below' : '', !alerts.length, 'alert')}
    </div>
    ${card('Registered products', 'Profit per unit = price × (1 − fee) − supply − shipping. Break-even ROAS = price ÷ profit per unit.', table([
      { label: 'Product', fmt: (x) => `<a href="#" data-sel="${x.id}"><b>${esc(x.name)}</b></a><div class="sub">${x.supplier?.no ? `${x.supplier.market === 'supply' ? '도매매' : '도매꾹'} ${esc(x.supplier.no)}` : '<span class="down">supplier not linked</span>'} · ${(x.items || []).length || 1} option(s)</div>` },
      { label: 'Links', fmt: (x) => `<div class="row" style="gap:4px;flex-wrap:nowrap">${coupangLink(x) ? `<a class="lk cp" href="${esc(coupangLink(x))}" target="_blank" rel="noopener">쿠팡</a>` : ''}${supplierLink(x.supplier) ? `<a class="lk dg" href="${esc(supplierLink(x.supplier))}" target="_blank" rel="noopener">${x.supplier.market === 'supply' ? '도매매' : '도매꾹'}</a>` : ''}</div>` },
      { label: 'Status', fmt: (x) => (x.status === 'paused' ? badge('Stopped', 'red') : x.coupangStatus ? badge(x.coupangStatus, /승인완료/.test(x.coupangStatus) ? 'green' : /반려/.test(x.coupangStatus) ? 'red' : 'orange') : badge(x.status || '–', 'gray')) },
      { label: 'Price', align: 'r', fmt: (x) => won(x.price) },
      { label: 'Profit / unit', align: 'r', fmt: (x) => `<b class="${unitProfit(x) >= R.minProfit ? 'up' : 'down'}">${won(unitProfit(x))}</b><div class="sub">${pct(margin(x))}</div>` },
      { label: 'Break-even ROAS', align: 'r', fmt: (x) => pct(breakEvenRoas(x), 0) },
      { label: 'Max bid', align: 'r', fmt: (x) => won(maxBid(x)) },
      { label: 'Floor', align: 'r', fmt: (x) => won(priceFloor(x)) },
      { label: 'Stock', align: 'r', fmt: (x) => (x.stock == null ? '–' : x.stock <= R.pauseStock ? badge(x.stock, 'red') : x.stock < R.minStock ? badge(x.stock, 'orange') : num(x.stock)) },
      { label: 'Item Winner', align: 'c', fmt: (x) => (x.itemWinner == null ? badge('?', 'gray') : x.itemWinner ? badge('Winner', 'green') : badge('Lost', 'red')) },
      { label: '', align: 'r', fmt: (x) => `<div class="row" style="gap:4px;flex-wrap:nowrap;justify-content:flex-end">${(x.items || []).length || x.vendorItemId ? `<button class="btn sm ghost" data-sales="${x.id}">Sales</button>` : ''}<button class="btn sm ghost" data-edit="${x.id}" aria-label="Edit">${icon('edit', 12)}</button></div>` },
    ], ps, { hl: (x) => x.id === selected, emptyText: 'No products yet. Add your first product or import from Coupang.' }),
      { actions: `<div class="row"><input class="in" id="pq" placeholder="Search name, supplier no." value="${esc(q)}" style="width:200px;padding:5px 10px"><button class="btn ghost sm" id="imp">${icon('download', 12)} Import all from Coupang</button><button class="btn ghost sm" id="stock">${icon('refresh', 12)} Refresh supplier stock</button><button class="btn sm" id="add">${icon('plus', 12, 3)} Add product</button></div>`, cls: 'mb' })}
    <div class="grid g2 mt">
      ${p ? card('Where the price goes', esc(p.name), breakdown(p)) : card('Where the price goes', '', '<div class="empty">Select a product</div>')}
      ${card('Cost alerts', 'Checked every morning and whenever data is refreshed', alerts.length ? alerts.map(([c, ic, t, s]) => `<div class="row" style="padding:9px 0;border-bottom:1px solid var(--line2)"><span class="ibox sm" style="background:var(--${c})">${icon(ic, 14)}</span><div><b style="font-size:13.5px">${esc(t)}</b><div class="sub">${s}</div></div></div>`).join('') : '<div class="empty"><b>All clear</b>No stock, cost or Item Winner problems.</div>')}
    </div>`;

    $$('[data-sel]', root).forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); selected = a.dataset.sel; this.render(root); }));
    $$('[data-edit]', root).forEach((b) => b.addEventListener('click', () => editProduct(ps.find((x) => x.id === b.dataset.edit))));
    $('#add').onclick = () => editProduct({});
    $$('[data-sales]', root).forEach((b) => b.addEventListener('click', () => salesPanel(ps.find((x) => x.id === b.dataset.sales))));
    $('#pq').addEventListener('change', (e) => { q = e.target.value.trim(); this.render(root); });
    $('#imp').onclick = (e) => busy(e.currentTarget, importFromCoupang);
    $('#stock').onclick = (e) => busy(e.currentTarget, refreshStock);
  },
};

function breakdown(p) {
  const fee = p.price * p.feeRate, u = unitProfit(p);
  const parts = [['Supply price', p.supply, '#5b6475'], ['Supplier shipping', p.shipping, '#718096'], [`Coupang fee ${(p.feeRate * 100).toFixed(1)}%`, fee, '#A0AEC0'], ['Profit', u, u >= 0 ? '#34c38f' : '#f06272']];
  return `<div style="display:flex;height:34px;border-radius:10px;overflow:hidden;margin-bottom:16px">${parts.map(([l, v, c]) => `<div title="${l}" style="width:${Math.max(0, (v / p.price) * 100)}%;background:${c}"></div>`).join('')}</div>
  ${parts.map(([l, v, c]) => `<div class="row between" style="padding:7px 0;border-bottom:1px solid var(--line2)"><span class="row"><i style="width:12px;height:12px;border-radius:4px;background:${c};display:inline-block"></i>${l}</span><b>${won(v)} <span class="sub">${pct(v / p.price)}</span></b></div>`).join('')}
  <div class="row between mt"><span class="label">Selling price</span><b style="font-size:18px">${won(p.price)}</b></div>`;
}

async function editProduct(p) {
  const R = rules();
  const v = await modal(p.id ? 'Edit product' : 'Add product', `<div class="fgrid">
    ${field('Name (internal)', inp('f_name', p.name || ''))}${field('Selling price ₩', inp('f_price', p.price || '', 'type="number"'))}
    ${field('Supply price ₩', inp('f_supply', p.supply || '', 'type="number"'))}${field('Supplier shipping ₩', inp('f_ship', p.shipping ?? 3000, 'type="number"'))}
    ${field('Coupang fee rate', inp('f_fee', p.feeRate ?? R.feeRate, 'type="number" step="0.001"'), 'Check your category in WING')}
    ${field('Expected CVR', inp('f_cvr', p.cvr ?? R.defaultCvr, 'type="number" step="0.001"'))}
    ${field('Supplier stock', inp('f_stock', p.stock ?? '', 'type="number"'))}
    ${field('Item Winner', sel('f_iw', [['', 'Unknown'], ['true', 'Winner'], ['false', 'Lost']], p.itemWinner == null ? '' : String(p.itemWinner)))}
    ${field('Supplier', sel('f_market', [['dome', '도매꾹'], ['supply', '도매매'], ['other', 'Other']], p.supplier?.market || 'dome'))}
    ${field('Supplier item no.', inp('f_no', p.supplier?.no || ''), supplierLink(p.supplier) ? `<a href="${esc(supplierLink(p.supplier))}" target="_blank" rel="noopener">Open supplier page</a>` : 'Used for 도매꾹 orders')}
    ${field('Coupang productId', inp('f_pid', p.productId || ''), coupangLink(p) ? `<a href="${esc(coupangLink(p))}" target="_blank" rel="noopener">Open on Coupang</a>` : 'Filled by Import')}
    ${field('Coupang sellerProductId', inp('f_spid', p.sellerProductId || ''))}${field('Coupang vendorItemId', inp('f_vid', p.vendorItemId || ''), 'Needed for price changes')}
    ${field('Cheapest identical competitor ₩', inp('f_cmin', p.competitorMin || '', 'type="number"'), 'Item Winner threshold')}
    ${field('Status', sel('f_status', ['live', 'draft', 'paused'], p.status || 'live'))}
    </div>${field('Main keywords (comma separated)', inp('f_kw', (p.keywords || []).join(', ')))}`,
  [...(p.id ? [{ label: 'Delete', value: 'del', cls: 'red' }] : []), { label: 'Cancel', value: null, cls: 'ghost' }, { label: 'Save', value: (bg) => {
    const g = (id) => bg.querySelector('#' + id).value;
    return { id: p.id, name: g('f_name'), price: +g('f_price'), supply: +g('f_supply'), shipping: +g('f_ship'), feeRate: +g('f_fee'), cvr: +g('f_cvr'), stock: g('f_stock') === '' ? null : +g('f_stock'),
      itemWinner: g('f_iw') === '' ? null : g('f_iw') === 'true', supplier: { ...(p.supplier || {}), market: g('f_market'), no: g('f_no').trim() }, productId: g('f_pid').trim(), sellerProductId: g('f_spid'), vendorItemId: g('f_vid'),
      competitorMin: +g('f_cmin') || null, status: g('f_status'), keywords: g('f_kw').split(',').map((s) => s.trim()).filter(Boolean) };
  } }]);
  if (v === 'del') { deleteProduct(p.id); audit('product', 'Deleted ' + p.name); return rerender(); }
  if (!v) return;
  if (!v.name || !v.price) return toast('Name and price are required', 'err');
  if (!v.id) delete v.id;
  saveProduct(v); audit('product', 'Saved ' + v.name); rerender();
}

/** Imports every product on the Coupang account (all pages, all options) and links the supplier from the SKU (supply-123 / dome-123). */
async function importFromCoupang() {
  if (!isLive()) throw new Error('Connect the Worker first (Settings & APIs)');
  const ids = []; let token = '';
  for (let page = 0; page < 40; page++) {
    const j = await coupang.products(token);
    (j.data || []).forEach((x) => ids.push(x.sellerProductId));
    token = j.nextToken || ''; if (!token) break;
  }
  let n = 0, linked = 0;
  for (const spid of ids) {
    const d = (await coupang.product(spid)).data; if (!d) continue;
    const items = (d.items || []).map((it) => ({ vendorItemId: String(it.vendorItemId || ''), itemName: it.itemName, price: it.salePrice, sku: it.externalVendorSku || '', stock: it.maximumBuyCount }));
    const existing = products().find((x) => String(x.sellerProductId) === String(spid));
    const m = items.map((i) => /^(supply|dome)-(\d+)$/.exec(i.sku || '')).find(Boolean);
    const supplier = existing?.supplier?.no ? existing.supplier : m ? { market: m[1], no: m[2] } : existing?.supplier || null;
    if (supplier?.no) linked++;
    saveProduct({ ...(existing ? { id: existing.id } : { supply: 0, shipping: 3000 }), name: existing?.name || d.sellerProductName, title: d.displayProductName || '', sellerProductId: String(spid),
      productId: d.productId ? String(d.productId) : existing?.productId || '', vendorItemId: items[0]?.vendorItemId || '', items, price: items[0]?.price || existing?.price || 0, lastRead: new Date().toISOString(),
      categoryCode: d.displayCategoryCode ? String(d.displayCategoryCode) : existing?.categoryCode, coupangStatus: d.statusName || existing?.coupangStatus, ...(supplier ? { supplier } : {}),
      ...(items[0]?.vendorItemId && existing?.status === 'draft' ? { status: 'live' } : {}) });
    if (n === 0) db.set('coupangTemplate', pickTemplate(d)); // shipping / return settings reused when registering new products
    n++;
  }
  audit('coupang', `Imported ${n} product(s)`);
  const filled = await refreshStock({ onlyMissingCost: true, quiet: true });
  toast(`Imported ${n} product(s), ${linked} linked to a supplier${filled ? `, cost filled for ${filled}` : ''}. Enter the supplier no. for the rest (edit).`, 'ok'); rerender();
}

/** Sales management for one product: options, stop / resume sale, Coupang stock. Runs right away after a confirmation (logged as an approval). */
async function salesPanel(p) {
  const items = (p.items || []).length ? p.items : [{ vendorItemId: p.vendorItemId, itemName: p.name, price: p.price }];
  const vids = items.map((i) => i.vendorItemId).filter(Boolean);
  const run = async (a) => { const x = propose({ ...a, productId: p.id }); try { toast(await approve(x.id) || 'Done', 'ok'); } catch (e) { toast(e.message, 'err'); } rerender(); };
  const v = await modal(esc(p.name), `<div class="row mb" style="gap:6px">${coupangLink(p) ? `<a class="lk cp" href="${esc(coupangLink(p))}" target="_blank" rel="noopener">쿠팡 상품 페이지</a>` : ''}${supplierLink(p.supplier) ? `<a class="lk dg" href="${esc(supplierLink(p.supplier))}" target="_blank" rel="noopener">공급처 ${esc(p.supplier.no)}</a>` : ''}<span class="badge ${p.status === 'paused' ? 'red' : 'green'}">${p.status === 'paused' ? 'Sale stopped' : 'On sale'}</span></div>
    ${table([{ label: 'Option', fmt: (i) => esc(i.itemName || '') }, { label: 'Price', align: 'r', fmt: (i) => won(i.price) }, { label: 'vendorItemId', fmt: (i) => `<span class="sub">${esc(i.vendorItemId || '')}</span>` }], items)}
    <div class="fgrid mt">${field('Set Coupang stock (all options)', inp('sp_q', '', 'type="number" min="0" placeholder="e.g. 999"'))}</div>
    <p class="note mt">Price changes go through the Price Optimizer so the minimum profit is checked.</p>`,
  [{ label: 'Close', value: null, cls: 'ghost' }, { label: p.status === 'paused' ? 'Resume sale' : 'Stop sale', value: p.status === 'paused' ? 'resume' : 'stop', cls: p.status === 'paused' ? 'green' : 'red' }, { label: 'Apply stock', value: (bg) => ({ qty: bg.querySelector('#sp_q').value }) }]);
  if (!v) return;
  if (!vids.length) return toast('No Coupang option ids: run Import all from Coupang first', 'err');
  if (v === 'stop' || v === 'resume') return run({ kind: 'sale_toggle', title: `${v === 'stop' ? 'Stop' : 'Resume'} sale: ${p.name}`, detail: `${vids.length} option(s)`, payload: { vendorItemIds: vids, stop: v === 'stop', productId: p.id } });
  const qty = Number(v.qty);
  if (!(qty >= 0) || v.qty === '') return toast('Enter a stock number', 'err');
  return run({ kind: 'stock_change', title: `Coupang stock ${qty}: ${p.name}`, detail: `${vids.length} option(s)`, payload: { vendorItemIds: vids, qty } });
}

/** Reads stock (and, when the product has no cost yet, the supply price and shipping) from the linked supplier. */
async function refreshStock({ onlyMissingCost = false, quiet = false } = {}) {
  if (!isLive()) throw new Error('Connect the Worker first (Settings & APIs)');
  let n = 0;
  for (const p of products().filter((x) => x.supplier?.no && x.supplier.market !== 'other' && (!onlyMissingCost || !x.supply))) {
    try {
      const sup = await loadSupplier(p.supplier.no, p.supplier.market);
      const stock = Number(sup.stock), supply = Number(sup.price), ship = Number(sup.shipFee);
      const fill = !p.supply && supply > 0;
      saveProduct({ id: p.id, stock: isNaN(stock) ? p.stock : stock, ...(fill ? { supply, shipping: isNaN(ship) ? p.shipping : ship, supplyChanged: null } : { supplyChanged: supply && supply !== p.supply ? supply : null }), lastRead: new Date().toISOString() });
      n++;
    } catch (e) { console.warn('Supplier read failed', p.supplier.no, e.message); }
  }
  db.set('lastStockRefresh', new Date().toISOString());
  if (!quiet) { toast(`Refreshed ${n} product(s)`, 'ok'); rerender(); }
  return n;
}
