// Mission 100 Agent — API proxy (Cloudflare Worker)
//
// Why this exists: the website on github.io is public and static. API keys must
// never be placed in it. This Worker keeps every key as an encrypted secret,
// signs the requests that need HMAC (Coupang WING, Naver Search Ad), and adds
// CORS headers so the browser app can call services that block browsers.
//
// Every request from the app must carry the header  X-Team-Token: <TEAM_TOKEN>.
// Secrets are set with `npx wrangler secret put NAME` (see README.md).

import Anthropic from '@anthropic-ai/sdk';

const CLAUDE_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'];
const CLAUDE_FIELDS = ['model', 'max_tokens', 'system', 'messages', 'tools', 'tool_choice', 'thinking', 'metadata', 'stop_sequences'];
const COUPANG_HOST = 'https://api-gateway.coupang.com';
// POST endpoints that only read (no change to the account), allowed without the approval flag
const COUPANG_READ_POSTS = ['/v2/providers/openapi/apis/api/v1/categorization/predict'];
const COUPANG_PREFIXES = ['/v2/providers/seller_api/', '/v2/providers/openapi/', '/v2/providers/fms/', '/v2/providers/marketplace_openapi/'];

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    try {
      // Public product images (Coupang downloads them from here when a product is registered).
      if (request.method === 'GET' && url.pathname.startsWith('/img/')) {
        const id = url.pathname.slice(5).replace(/\.(jpe?g|png)$/i, '');
        const hit = /^[a-z0-9]{8,40}$/.test(id) && env.IMAGES ? await env.IMAGES.getWithMetadata(id, { type: 'arrayBuffer' }) : null;
        if (!hit?.value) return new Response('Not found', { status: 404 });
        return new Response(hit.value, { headers: { 'Content-Type': hit.metadata?.mime || 'image/jpeg', 'Cache-Control': 'public, max-age=31536000, immutable', 'Access-Control-Allow-Origin': '*' } });
      }
      if (!env.TEAM_TOKEN) return json({ error: 'TEAM_TOKEN secret is not set on the Worker' }, 500, cors);
      // PC Worker only (LOCAL_CONFIG=1 in .dev.vars): hands the team token to our own site so this PC connects without typing it.
      if (url.pathname === '/local-config' && request.method === 'GET') {
        const origin = request.headers.get('Origin') || '';
        const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((x) => x.trim()).filter(Boolean);
        if (env.LOCAL_CONFIG !== '1' || !(allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) return json({ error: 'Not available' }, 404, cors);
        return json({ teamToken: env.TEAM_TOKEN, workerUrl: env.PUBLIC_WORKER_URL || '' }, 200, cors);
      }
      // Team login (shared ID / password from Worker secrets) hands out the team token, so nobody types the token.
      if (url.pathname === '/login' && request.method === 'POST') {
        const b = await request.json().catch(() => ({}));
        if (!env.TEAM_LOGIN_ID || !env.TEAM_LOGIN_PW) return json({ error: 'Login is not set up on the Worker (TEAM_LOGIN_ID / TEAM_LOGIN_PW)' }, 500, cors);
        const ok = (await sha256Hex(String(b.id || ''))) === (await sha256Hex(env.TEAM_LOGIN_ID)) && (await sha256Hex(String(b.pw || ''))) === (await sha256Hex(env.TEAM_LOGIN_PW));
        if (!ok) { await sleep(1200); return json({ error: 'Wrong ID or password' }, 401, cors); }
        return json({ teamToken: env.TEAM_TOKEN, workerUrl: env.PUBLIC_WORKER_URL || url.origin }, 200, cors);
      }
      if (request.headers.get('X-Team-Token') !== env.TEAM_TOKEN) return json({ error: 'Invalid team token' }, 401, cors);
      const body = request.method === 'GET' ? null : await request.json().catch(() => ({}));
      const route = ROUTES[`${request.method} ${url.pathname}`];
      if (!route) return json({ error: `No route ${request.method} ${url.pathname}` }, 404, cors);
      const out = await route({ env, url, body, request });
      return json(out, 200, cors);
    } catch (e) {
      return json({ error: e.message || String(e), status: e.status || 500, detail: e.detail }, e.status || 500, cors);
    }
  },
};

const ROUTES = {
  // Which services have keys configured (booleans only, never the keys).
  'GET /health': async ({ env }) => ({
    ok: true,
    time: new Date().toISOString(),
    services: {
      claude: !!(postechKeys(env).length || env.ANTHROPIC_API_KEY),
      gemini: !!env.GEMINI_API_KEY,
      coupang: !!(env.COUPANG_ACCESS_KEY && env.COUPANG_SECRET_KEY && env.COUPANG_VENDOR_ID),
      naverAds: !!(env.NAVER_AD_API_KEY && env.NAVER_AD_SECRET && env.NAVER_AD_CUSTOMER_ID),
      naverOpen: !!(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET),
      domeggook: !!env.DOMEGGOOK_API_KEY,
      domeggookOrders: !!(env.DOMEGGOOK_API_KEY && env.DOMEGGOOK_ID && env.DOMEGGOOK_PW),
      instagram: !!(env.IG_USER_ID && env.META_ACCESS_TOKEN),
      threads: !!(env.THREADS_USER_ID && env.THREADS_ACCESS_TOKEN),
    },
    ai: postechKeys(env).length ? { provider: 'postech', keys: postechKeys(env).length, credits: creditState.slice(0, postechKeys(env).length) } : { provider: env.ANTHROPIC_API_KEY ? 'anthropic' : 'none' },
  }),

  // ---- Claude ----
  // The app always sends Anthropic Messages format and gets Anthropic format back.
  // If POSTECH_API_KEYS is set, the request goes to POSTECH GenAI (OpenAI-compatible)
  // and is translated both ways; otherwise it goes to Anthropic with ANTHROPIC_API_KEY.
  'POST /claude': async ({ env, body }) => {
    if (!CLAUDE_MODELS.includes(body.model)) throw err(400, `Model not allowed: ${body.model}`);
    const params = {};
    for (const k of CLAUDE_FIELDS) if (body[k] !== undefined) params[k] = body[k];
    params.max_tokens = Math.min(Number(params.max_tokens) || 4000, Number(env.CLAUDE_MAX_TOKENS || 16000));
    if (postechKeys(env).length) return postechClaude(env, params);
    need(env.ANTHROPIC_API_KEY, 'POSTECH_API_KEYS or ANTHROPIC_API_KEY');
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    try {
      return await client.messages.create(params);
    } catch (e) {
      throw err(e.status || 502, `Claude API: ${e.message}`);
    }
  },

  // ---- Gemini image generation / editing ----
  // body: { prompt, images: [{ mime, data(base64) }], model? }
  'POST /gemini/image': async ({ env, body }) => {
    need(env.GEMINI_API_KEY, 'GEMINI_API_KEY');
    const model = body.model || env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
    const parts = [{ text: body.prompt }];
    for (const im of body.images || []) parts.push({ inline_data: { mime_type: im.mime, data: im.data } });
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseModalities: ['TEXT', 'IMAGE'] } }),
    });
    const j = await r.json();
    if (!r.ok) throw err(r.status, `Gemini: ${j.error?.message || r.statusText}`);
    const out = { model, images: [], text: '' };
    for (const p of j.candidates?.[0]?.content?.parts || []) {
      const d = p.inlineData || p.inline_data;
      if (d) out.images.push({ mime: d.mimeType || d.mime_type, data: d.data });
      if (p.text) out.text += p.text;
    }
    return out;
  },

  // ---- Product image upload (JPEG/PNG ≤ 5 MB) → public URL on this Worker ----
  'POST /image': async ({ env, body, url }) => {
    need(env.IMAGES, 'IMAGES KV namespace (see wrangler.toml)');
    const mime = String(body.mime || '');
    if (!/^image\/(jpeg|png)$/.test(mime)) throw err(400, 'Only JPEG or PNG');
    const bytes = Uint8Array.from(atob(String(body.data || '')), (c) => c.charCodeAt(0));
    if (bytes.length < 1000 || bytes.length > 5 * 1024 * 1024) throw err(400, 'Image must be between 1 KB and 5 MB');
    const id = (await sha256Hex(bytes)).slice(0, 24);
    if ((await env.IMAGES.get(id, { type: 'stream' })) === null) await env.IMAGES.put(id, bytes, { metadata: { mime, name: String(body.name || '').slice(0, 80), at: new Date().toISOString() } });
    const origin = env.PUBLIC_WORKER_URL || url.origin;
    return { id, url: `${origin}/img/${id}.${mime === 'image/png' ? 'png' : 'jpg'}`, bytes: bytes.length };
  },

  // ---- Coupang WING Open API (HMAC signed) ----
  // body: { method, path, query?, body?, write? }   path may contain {vendorId}
  'POST /coupang': async ({ env, body }) => {
    need(env.COUPANG_ACCESS_KEY && env.COUPANG_SECRET_KEY && env.COUPANG_VENDOR_ID, 'COUPANG_ACCESS_KEY / COUPANG_SECRET_KEY / COUPANG_VENDOR_ID');
    const method = (body.method || 'GET').toUpperCase();
    const path = String(body.path || '').replaceAll('{vendorId}', env.COUPANG_VENDOR_ID);
    if (!COUPANG_PREFIXES.some((p) => path.startsWith(p))) throw err(400, 'Path not allowed');
    if (method !== 'GET' && body.write !== true && !COUPANG_READ_POSTS.includes(path)) throw err(403, 'Write requests must be sent from the approval queue (write:true)');
    const q = { ...(body.query || {}) };
    for (const k of Object.keys(q)) if (q[k] === '{vendorId}') q[k] = env.COUPANG_VENDOR_ID;
    const query = new URLSearchParams(q).toString();
    const signedDate = new Date().toISOString().replace(/[-:]/g, '').slice(2, 15) + 'Z'; // yyMMddTHHmmssZ (UTC)
    const signature = await hmacHex(env.COUPANG_SECRET_KEY, signedDate + method + path + query);
    const payload = body.body ? JSON.stringify(replaceVendor(body.body, env.COUPANG_VENDOR_ID)) : undefined;
    const r = await fetch(COUPANG_HOST + path + (query ? '?' + query : ''), {
      method,
      headers: {
        'Content-Type': 'application/json;charset=UTF-8',
        Authorization: `CEA algorithm=HmacSHA256, access-key=${env.COUPANG_ACCESS_KEY}, signed-date=${signedDate}, signature=${signature}`,
        'X-Requested-By': env.COUPANG_VENDOR_ID,
      },
      body: payload,
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = { raw: text }; }
    if (!r.ok) throw err(r.status, `Coupang ${r.status}: ${j.message || j.raw || r.statusText}`, j);
    return j;
  },

  // ---- Naver Search Ad: keyword tool (search volume, competition) ----
  // GET /naver/keywords?hint=kw1,kw2   (max 5 hints)
  'GET /naver/keywords': async ({ env, url }) => {
    need(env.NAVER_AD_API_KEY && env.NAVER_AD_SECRET && env.NAVER_AD_CUSTOMER_ID, 'NAVER_AD_API_KEY / NAVER_AD_SECRET / NAVER_AD_CUSTOMER_ID');
    const hints = (url.searchParams.get('hint') || '').split(',').map((s) => s.replace(/\s+/g, '')).filter(Boolean).slice(0, 5);
    if (!hints.length) throw err(400, 'hint is required');
    const uri = '/keywordstool';
    const ts = String(Date.now());
    const sig = await hmacB64(env.NAVER_AD_SECRET, `${ts}.GET.${uri}`);
    const qs = new URLSearchParams({ hintKeywords: hints.join(','), showDetail: '1' });
    const r = await fetch(`https://api.searchad.naver.com${uri}?${qs}`, {
      headers: { 'X-Timestamp': ts, 'X-API-KEY': env.NAVER_AD_API_KEY, 'X-Customer': env.NAVER_AD_CUSTOMER_ID, 'X-Signature': sig },
    });
    const j = await r.json();
    if (!r.ok) throw err(r.status, `Naver Search Ad: ${j.title || j.message || r.statusText}`);
    return j; // { keywordList: [{ relKeyword, monthlyPcQcCnt, monthlyMobileQcCnt, compIdx, plAvgDepth, ... }] }
  },

  // ---- Naver Open API: shopping search (competitor prices) ----
  'GET /naver/shop': async ({ env, url }) => {
    need(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET, 'NAVER_CLIENT_ID / NAVER_CLIENT_SECRET');
    const qs = new URLSearchParams({ query: url.searchParams.get('query') || '', display: url.searchParams.get('display') || '40', sort: url.searchParams.get('sort') || 'sim' });
    const r = await fetch(`https://openapi.naver.com/v1/search/shop.json?${qs}`, { headers: naverOpenHeaders(env) });
    const j = await r.json();
    if (!r.ok) throw err(r.status, `Naver Shopping: ${j.errorMessage || r.statusText}`);
    return j;
  },

  // ---- Naver DataLab: search trend ----
  // body: { startDate, endDate, timeUnit, keywordGroups: [{ groupName, keywords: [] }] }
  'POST /naver/datalab': async ({ env, body }) => {
    need(env.NAVER_CLIENT_ID && env.NAVER_CLIENT_SECRET, 'NAVER_CLIENT_ID / NAVER_CLIENT_SECRET');
    const r = await fetch('https://openapi.naver.com/v1/datalab/search', {
      method: 'POST', headers: { ...naverOpenHeaders(env), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const j = await r.json();
    if (!r.ok) throw err(r.status, `Naver DataLab: ${j.errorMessage || r.statusText}`);
    return j;
  },

  // ---- 도매꾹 / 도매매 OpenAPI ----
  // GET /supplier?mode=getItemList&market=dome|supply&kw=...&ca=...&pg=1&sz=50
  // GET /supplier?mode=getItemView&no=12345
  'GET /supplier': async ({ env, url }) => {
    need(env.DOMEGGOOK_API_KEY, 'DOMEGGOOK_API_KEY');
    const mode = url.searchParams.get('mode') || 'getItemList';
    if (!['getItemList', 'getItemView', 'getCategoryList'].includes(mode)) throw err(400, 'mode not allowed');
    const qs = new URLSearchParams(url.searchParams);
    qs.set('aid', env.DOMEGGOOK_API_KEY);
    qs.set('om', 'json');
    if (!qs.get('ver')) qs.set('ver', mode === 'getItemView' ? (env.DOMEGGOOK_VIEW_VER || '4.5') : (env.DOMEGGOOK_LIST_VER || '4.1'));
    const r = await fetch(`https://domeggook.com/ssl/api/?${qs}`);
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { throw err(502, 'Supplier API did not return JSON', text.slice(0, 300)); }
    if (j.errors) throw err(400, `도매꾹: ${JSON.stringify(j.errors).slice(0, 200)}`);
    return j;
  },

  // ---- 도매꾹 Private API (approved account): login session + purchase orders ----
  // POST /supplier/private { mode, params }  read-only modes for now; setOrder (pays with e-money) comes later behind the approval queue.
  'POST /supplier/private': async ({ env, body, request }) => {
    need(env.DOMEGGOOK_API_KEY && env.DOMEGGOOK_ID && env.DOMEGGOOK_PW, 'DOMEGGOOK_API_KEY / DOMEGGOOK_ID / DOMEGGOOK_PW');
    // getOrderList / getOrderView: read. setOrder: places a paid purchase order (e-money) — the site only sends it after a person approves it.
    const modes = { getOrderList: '4.0', getOrderView: '4.1', setOrder: '4.3' };
    const mode = body?.mode;
    if (!modes[mode]) throw err(400, 'mode not allowed');
    if (mode === 'setOrder' && body.confirm !== true) throw err(400, 'setOrder needs confirm:true (approved in the site)');
    const call = async (sId) => {
      const base = { ver: modes[mode], mode, aid: env.DOMEGGOOK_API_KEY, id: env.DOMEGGOOK_ID, sId, om: 'json', ie: 'utf-8', oe: 'utf-8' };
      if (mode !== 'setOrder') return domeggookJson(await fetch(`https://www.domeggook.com/ssl/api/?${new URLSearchParams({ ...(body.params || {}), ...base })}`));
      // setOrder (guide v4.3): item[<no>] = "market||P||<optCode>|<qty>[|<optCode>|<qty>]||seller memo||delivery request"; deliinfo = 9 fields joined by "|".
      const p = body.params || {};
      const f = new URLSearchParams({ ...base, receipt: String(p.receipt ?? '0'), notify: String(p.notify ?? 'false'), alliance: 'Mission100' });
      for (const [no, v] of Object.entries(p.item || {})) { if (!/^\d+$/.test(no)) throw err(400, 'bad item no'); f.set(`item[${no}]`, String(v)); }
      if (!p.deliinfo || String(p.deliinfo).split('|').length < 8) throw err(400, 'deliinfo needs 8 fields');
      f.set('deliinfo', String(p.deliinfo));
      return domeggookJson(await fetch('https://www.domeggook.com/ssl/api/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: f }));
    };
    let sId = await domeggookSession(env, request);
    let j = await call(sId);
    if (j.errors && /INCORRECT_CERTIFICATE|sId/i.test(JSON.stringify(j.errors))) { domeggookSid = null; sId = await domeggookSession(env, request); j = await call(sId); }
    if (j.errors) throw err(400, `도매꾹: ${JSON.stringify(j.errors).slice(0, 300)}`);
    return j;
  },

  // ---- Instagram Graph API: publish one image post ----
  // body: { image_url (public URL), caption }
  'POST /meta/instagram': async ({ env, body }) => {
    need(env.IG_USER_ID && env.META_ACCESS_TOKEN, 'IG_USER_ID / META_ACCESS_TOKEN');
    const v = env.META_GRAPH_VERSION || 'v21.0';
    const base = `https://graph.facebook.com/${v}/${env.IG_USER_ID}`;
    const c = await form(`${base}/media`, { image_url: body.image_url, caption: body.caption || '', access_token: env.META_ACCESS_TOKEN });
    for (let i = 0; i < 10; i++) { // wait until the container is ready
      const s = await (await fetch(`https://graph.facebook.com/${v}/${c.id}?fields=status_code&access_token=${env.META_ACCESS_TOKEN}`)).json();
      if (s.status_code === 'FINISHED') break;
      if (s.status_code === 'ERROR') throw err(400, 'Instagram could not process the image');
      await sleep(2000);
    }
    const p = await form(`${base}/media_publish`, { creation_id: c.id, access_token: env.META_ACCESS_TOKEN });
    return { id: p.id };
  },

  // ---- Threads API: publish text (optionally with image) ----
  // body: { text, image_url? }
  'POST /meta/threads': async ({ env, body }) => {
    need(env.THREADS_USER_ID && env.THREADS_ACCESS_TOKEN, 'THREADS_USER_ID / THREADS_ACCESS_TOKEN');
    const base = `https://graph.threads.net/v1.0/${env.THREADS_USER_ID}`;
    const params = { media_type: body.image_url ? 'IMAGE' : 'TEXT', text: body.text || '', access_token: env.THREADS_ACCESS_TOKEN };
    if (body.image_url) params.image_url = body.image_url;
    const c = await form(`${base}/threads`, params);
    if (body.image_url) await sleep(10000); // Meta recommends waiting before publishing media
    const p = await form(`${base}/threads_publish`, { creation_id: c.id, access_token: env.THREADS_ACCESS_TOKEN });
    return { id: p.id };
  },
};

// ---------- POSTECH GenAI (OpenAI-compatible) ----------
// POSTECH_API_KEYS = "key1,key2"  (one or more members' keys, used in order).
// When a key runs out of weekly credits (HTTP 429/402, or usage ≥ POSTECH_SWITCH_AT of
// the limit), the next key is used. State lives in the Worker instance (best effort).
const POSTECH_URL = 'https://genai.postech.ac.kr/agent/openai_compatible/a1/v1/chat/completions';
const creditState = []; // per key index: { usage, limit, interval, exhausted, at }
let preferred = 0;
function postechKeys(env) { return String(env.POSTECH_API_KEYS || env.POSTECH_API_KEY || '').split(',').map((s) => s.trim()).filter(Boolean); }

async function postechClaude(env, params) {
  const keys = postechKeys(env);
  const switchAt = Number(env.POSTECH_SWITCH_AT || 0.95);
  const payload = toOpenAI(params);
  let lastErr;
  const start = preferred % keys.length;
  for (let n = 0; n < keys.length; n++) {
    const i = (start + n) % keys.length;
    const st = creditState[i];
    if (st?.exhausted && Date.now() - st.at < 3600e3 && n < keys.length - 1) continue; // skip for an hour, unless it is the last option
    const r = await fetch(env.POSTECH_BASE_URL || POSTECH_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': keys[i] }, body: JSON.stringify(payload),
    });
    const c = { usage: num(r.headers.get('x-role-ratelimit-credit-usage')), limit: num(r.headers.get('x-role-ratelimit-credit-limit')), interval: r.headers.get('x-role-ratelimit-credit-limit-interval') || r.headers.get('x-role-ratelimit-credit-interval'), at: Date.now() };
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch { j = { raw: text.slice(0, 300) }; }
    if (r.status === 429 || r.status === 402) {
      creditState[i] = { ...c, exhausted: true };
      lastErr = err(429, `All ${keys.length} POSTECH key(s) are out of weekly credits. AI features resume when the credits reset; calculations and the daily check still work.`);
      continue;
    }
    if (!r.ok) throw err(r.status, `POSTECH GenAI ${r.status}: ${j.error?.message || j.message || j.detail || j.raw || r.statusText}`);
    creditState[i] = { ...c, exhausted: false };
    preferred = c.limit && c.usage >= c.limit * switchAt ? (i + 1) % keys.length : i;
    const out = fromOpenAI(j, params.model);
    out._credits = { key: i + 1, of: keys.length, usage: c.usage, limit: c.limit, interval: c.interval };
    return out;
  }
  throw lastErr || err(429, 'All POSTECH keys are out of credits this week');
}
const num = (x) => (x == null || x === '' ? null : Number(x));

/** Anthropic Messages request → OpenAI chat.completions request. */
function toOpenAI(p) {
  const msgs = [];
  const sys = typeof p.system === 'string' ? p.system : (p.system || []).map((b) => b.text).join('\n\n');
  if (sys) msgs.push({ role: 'system', content: sys });
  for (const m of p.messages || []) {
    if (typeof m.content === 'string') { msgs.push({ role: m.role, content: m.content }); continue; }
    if (m.role === 'assistant') {
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const calls = m.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) } }));
      msgs.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of m.content.filter((x) => x.type === 'tool_result')) {
        const c = typeof b.content === 'string' ? b.content : (b.content || []).map((x) => x.text || '').join('\n');
        msgs.push({ role: 'tool', tool_call_id: b.tool_use_id, content: (b.is_error ? 'ERROR: ' : '') + c });
      }
      const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) msgs.push({ role: 'user', content: text });
    }
  }
  const out = { model: p.model, messages: msgs, max_tokens: p.max_tokens };
  if (p.tools?.length) out.tools = p.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema } }));
  if (p.stop_sequences) out.stop = p.stop_sequences;
  // thinking, cache_control, metadata and forced tool_choice are not supported there and are dropped.
  return out;
}

/** OpenAI chat.completions response → Anthropic Messages response. */
function fromOpenAI(j, model) {
  const ch = j.choices?.[0] || {}, msg = ch.message || {};
  const content = [];
  if (msg.content) content.push({ type: 'text', text: typeof msg.content === 'string' ? msg.content : msg.content.map((x) => x.text || '').join('') });
  for (const tc of msg.tool_calls || []) {
    let input = {}; try { input = JSON.parse(tc.function?.arguments || '{}'); } catch { input = { _raw: tc.function?.arguments }; }
    content.push({ type: 'tool_use', id: tc.id || 'call_' + Math.random().toString(36).slice(2), name: tc.function?.name, input });
  }
  const fr = ch.finish_reason;
  const stop_reason = (msg.tool_calls || []).length ? 'tool_use' : fr === 'length' ? 'max_tokens' : 'end_turn';
  return { id: j.id, type: 'message', role: 'assistant', model: j.model || model, content, stop_reason, usage: { input_tokens: j.usage?.prompt_tokens ?? null, output_tokens: j.usage?.completion_tokens ?? null } };
}

// ---------- helpers ----------
function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    'Access-Control-Allow-Origin': ok ? origin : allowed[0] || 'null',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Team-Token',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Allow-Private-Network': 'true', // lets the public site reach the PC Worker on 127.0.0.1 (Chrome private network access)
    'Access-Control-Allow-Private-Network': 'true', // lets the github.io page call the PC Worker on localhost
    Vary: 'Origin',
  };
}
function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}
function err(status, message, detail) { const e = new Error(message); e.status = status; e.detail = detail; return e; }
function need(ok, names) { if (!ok) throw err(503, `Not configured on the Worker: ${names}`); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function naverOpenHeaders(env) { return { 'X-Naver-Client-Id': env.NAVER_CLIENT_ID, 'X-Naver-Client-Secret': env.NAVER_CLIENT_SECRET }; }
function replaceVendor(obj, vendorId) { return JSON.parse(JSON.stringify(obj).replaceAll('{vendorId}', vendorId)); }
// 도매꾹 login session, kept per Worker instance (sId lasts 24 h with loginKeep=off). Never returned to the browser.
let domeggookSid = null;
async function domeggookJson(r) {
  const text = await r.text();
  try { return JSON.parse(text); } catch { throw err(502, 'Supplier API did not return JSON', text.slice(0, 300)); }
}
async function domeggookSession(env, request) {
  if (domeggookSid && domeggookSid.until > Date.now()) return domeggookSid.id;
  const ip = request?.headers.get('CF-Connecting-IP') || '127.0.0.1';
  const r = await fetch('https://www.domeggook.com/ssl/api/', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ver: '4.1', mode: 'setLogin', aid: env.DOMEGGOOK_API_KEY, id: env.DOMEGGOOK_ID, pw: env.DOMEGGOOK_PW, om: 'json', loginKeep: 'off', ip, device: 'Third Party' }) });
  const j = await domeggookJson(r);
  const d = j.domeggook || j;
  if (j.errors || !d.sId) throw err(401, `도매꾹 login failed: ${JSON.stringify(j.errors || d).replace(/"sId":"[^"]*"/, '"sId":"…"').slice(0, 300)}`);
  domeggookSid = { id: d.sId, until: Date.now() + 20 * 3600 * 1000 };
  return d.sId;
}

async function sha256Hex(data) {
  const buf = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function hmacRaw(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}
async function hmacHex(secret, msg) { return [...(await hmacRaw(secret, msg))].map((b) => b.toString(16).padStart(2, '0')).join(''); }
async function hmacB64(secret, msg) { return btoa(String.fromCharCode(...(await hmacRaw(secret, msg)))); }
async function form(url, params) {
  const r = await fetch(url, { method: 'POST', body: new URLSearchParams(params) });
  const j = await r.json();
  if (!r.ok || j.error) throw err(r.status || 400, `Meta: ${j.error?.message || r.statusText}`);
  return j;
}
