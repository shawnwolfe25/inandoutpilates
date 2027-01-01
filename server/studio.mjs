/* ============================================================
   IN & OUT PILATES: payment and email server for the studio app
   Used by the small files in /api. Secrets come only from the
   Vercel environment variables listed in APP-SETUP.txt.
   ============================================================ */
import { createHmac, timingSafeEqual } from 'node:crypto';

const env = (k) => (process.env[k] || '').trim();
const SQUARE_VERSION = '2026-11-18';
const squareBase = () => (env('SQUARE_ENV') === 'production' ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com');
const reply = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

class Problem extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code; }
}
function need(...keys) {
  const missing = keys.filter((k) => !env(k));
  if (missing.length) { console.error('Missing settings:', missing.join(', ')); throw new Problem(503, 'not_set_up'); }
}

/* ---- Supabase ---- */
async function db(path, body, userToken) {
  const key = userToken ? env('SUPABASE_ANON_KEY') : env('SUPABASE_SECRET_KEY');
  const headers = { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=representation' };
  // New-style secret keys (sb_secret_...) are sent in apikey only; older ones are also the bearer token.
  if (userToken) headers.Authorization = 'Bearer ' + userToken;
  else if (key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + key;
  const res = await fetch(env('SUPABASE_URL') + '/rest/v1/' + path, {
    method: body === undefined ? 'GET' : path.startsWith('rpc/') ? 'POST' : 'PATCH',
    headers, body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (res.status === 401) throw new Problem(401, 'sign_in');
    if (data && data.code === 'P0001') throw new Problem(400, data.message);
    console.error('Database error', res.status, data && data.message);
    throw new Problem(500, 'server_error');
  }
  return data;
}
const tokenOf = (request) => {
  const m = /^Bearer (.+)$/.exec(request.headers.get('authorization') || '');
  if (!m) throw new Problem(401, 'sign_in');
  return m[1];
};

/* ---- Square ---- */
async function square(path, body) {
  const res = await fetch(squareBase() + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + env('SQUARE_ACCESS_TOKEN'), 'Square-Version': SQUARE_VERSION, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error('Square error', res.status, JSON.stringify(data.errors || [])); const p = new Problem(502, 'square_error'); p.from = res.status; throw p; }
  return data;
}

async function checkout(request) {
  need('SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SECRET_KEY', 'SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID');
  const token = tokenOf(request);
  const { product, session } = await request.json().catch(() => ({}));
  if (typeof product !== 'string') throw new Problem(400, 'product_not_found');
  // Runs as the signed-in client, so the database decides who they are and what it costs.
  const p = await db('rpc/start_purchase', { p_product: product, p_session: session || null }, token);
  const made = await square('/v2/online-checkout/payment-links', {
    idempotency_key: p.id,
    order: {
      location_id: env('SQUARE_LOCATION_ID'), reference_id: p.id,
      line_items: [{ name: p.name, quantity: '1', base_price_money: { amount: p.amount, currency: 'USD' } }]
    },
    checkout_options: { redirect_url: new URL(request.url).origin + '/app?paid=' + p.id, ask_for_shipping_address: false, enable_coupon: false },
    pre_populated_data: p.email ? { buyer_email: p.email } : undefined,
    payment_note: 'Studio app: ' + p.name
  });
  await db('purchases?id=eq.' + p.id, { square_order_id: made.payment_link.order_id });
  return reply(200, { url: made.payment_link.url });
}

/* Pays with a Square gift card. Only a card that covers the whole price: Square cannot split it here. */
async function gift(request) {
  need('SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SECRET_KEY', 'SQUARE_ACCESS_TOKEN', 'SQUARE_LOCATION_ID');
  const token = tokenOf(request);
  const { product, session, number } = await request.json().catch(() => ({}));
  const gan = String(number || '').replace(/[\s-]/g, '');
  if (typeof product !== 'string') throw new Problem(400, 'product_not_found');
  if (!/^\d{16}$/.test(gan)) throw new Problem(400, 'gift_not_found');
  if (!(await db('rpc/gift_card_try', {}, token))) throw new Problem(429, 'too_many_tries'); // stops number guessing
  const card = await square('/v2/gift-cards/from-gan', { gan }).then((d) => d.gift_card, (e) => { if (e.from === 400 || e.from === 404) return null; throw e; });
  if (!card || card.state !== 'ACTIVE') throw new Problem(400, 'gift_not_found');
  const p = await db('rpc/start_purchase', { p_product: product, p_session: session || null }, token);
  const money = { amount: p.amount, currency: 'USD' };
  if (card.balance_money.currency !== 'USD' || card.balance_money.amount < p.amount) return reply(400, { error: 'gift_low', balance: card.balance_money.amount });
  const { order } = await square('/v2/orders', { idempotency_key: p.id + '-o', order: {
    location_id: env('SQUARE_LOCATION_ID'), reference_id: p.id, line_items: [{ name: p.name, quantity: '1', base_price_money: money }]
  } });
  await db('purchases?id=eq.' + p.id, { square_order_id: order.id }); // saved before paying, so the webhook can finish the job
  try {
    await square('/v2/payments', { idempotency_key: p.id, source_id: card.id, amount_money: money, order_id: order.id, location_id: env('SQUARE_LOCATION_ID'), reference_id: p.id, note: 'Studio app: ' + p.name });
  } catch (e) {
    if (e.from >= 400 && e.from < 500) throw new Problem(400, 'gift_declined');
    console.error('Gift card payment unclear', p.id); // it may have gone through: the next screen asks Square
  }
  return reply(200, { purchase: p.id });
}

/* Asks Square itself whether the order was paid, in full, before giving the pass. Safe to call twice. */
async function settle(purchase) {
  if (purchase.status === 'paid') return 'paid';
  if (!purchase.square_order_id) return 'pending';
  const { order } = await square('/v2/orders/' + encodeURIComponent(purchase.square_order_id));
  let paid = 0;
  for (const tender of (order && order.tenders) || []) {
    const id = tender.payment_id || tender.id;
    const { payment } = await square('/v2/payments/' + encodeURIComponent(id));
    const money = (payment && payment.amount_money) || {};
    if (payment.status === 'COMPLETED' && payment.order_id === purchase.square_order_id && money.currency === 'USD') {
      paid += money.amount; // adds up, in case Square let them use two cards
      if (paid < purchase.amount_cents) continue;
      await db('rpc/fulfil_purchase', { p_purchase: purchase.id, p_payment: payment.id });
      return 'paid';
    }
  }
  return 'pending';
}

const isId = (s) => typeof s === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s);

async function paymentStatus(request) {
  need('SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SECRET_KEY', 'SQUARE_ACCESS_TOKEN');
  const token = tokenOf(request);
  const { purchase } = await request.json().catch(() => ({}));
  if (!isId(purchase)) throw new Problem(400, 'purchase_not_found');
  const cols = '&select=id,status,amount_cents,square_order_id,session_id';
  const [row] = await db('purchases?id=eq.' + purchase + cols, undefined, token); // only returns the client's own
  if (!row) throw new Problem(404, 'purchase_not_found');
  const status = await settle(row);
  if (status === 'paid') await sendMessages();
  return reply(200, { status, session: row.session_id });
}

async function webhook(request) {
  need('SUPABASE_URL', 'SUPABASE_SECRET_KEY', 'SQUARE_ACCESS_TOKEN', 'SQUARE_WEBHOOK_KEY', 'SQUARE_WEBHOOK_URL');
  const raw = await request.text();
  const want = createHmac('sha256', env('SQUARE_WEBHOOK_KEY')).update(env('SQUARE_WEBHOOK_URL') + raw).digest();
  const got = Buffer.from(request.headers.get('x-square-hmacsha256-signature') || '', 'base64');
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new Problem(403, 'bad_signature');
  const event = JSON.parse(raw);
  const payment = event.data && event.data.object && event.data.object.payment;
  if (payment && payment.status === 'COMPLETED' && payment.order_id) {
    const [row] = await db('purchases?square_order_id=eq.' + encodeURIComponent(payment.order_id) + '&select=id,status,amount_cents,square_order_id');
    if (row) { await settle(row); await sendMessages(); } // other payments, such as in-studio sales, are ignored
  }
  return reply(200, { ok: true });
}

/* ---- Email ---- */
async function sendMessages() {
  if (!env('RESEND_API_KEY') || !env('EMAIL_FROM')) return 0;
  let sent = 0;
  try {
    for (const m of (await db('rpc/claim_messages', {})) || []) {
      if (!m.email) continue;
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env('RESEND_API_KEY'), 'Content-Type': 'application/json', 'Idempotency-Key': 'studio-app-' + m.id },
        body: JSON.stringify({ from: env('EMAIL_FROM'), reply_to: env('EMAIL_REPLY_TO') || undefined, to: [m.email], subject: m.subject, text: m.body })
      });
      if (res.ok) { await db('messages?id=eq.' + m.id, { sent_at: new Date().toISOString() }); sent++; }
      else console.error('Email error', res.status);
    }
  } catch (e) { console.error('Could not send emails', e.code || e.name); } // a booking must never fail because of email
  return sent;
}

async function notify(request) {
  need('SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SECRET_KEY');
  const res = await fetch(env('SUPABASE_URL') + '/auth/v1/user', { headers: { apikey: env('SUPABASE_ANON_KEY'), Authorization: 'Bearer ' + tokenOf(request) } });
  if (!res.ok) throw new Problem(401, 'sign_in');
  await sendMessages();
  return reply(200, { ok: true });
}

async function daily(request) {
  need('CRON_SECRET', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY');
  if (request.headers.get('authorization') !== 'Bearer ' + env('CRON_SECRET')) throw new Problem(401, 'sign_in');
  const reminders = await db('rpc/queue_reminders', {});
  return reply(200, { reminders, sent: await sendMessages() });
}

const guard = (fn) => async (request) => {
  try { return await fn(request); } catch (e) {
    if (e instanceof Problem) return reply(e.status, { error: e.code });
    console.error(e);
    return reply(500, { error: 'server_error' });
  }
};
const actions = { checkout, gift, status: paymentStatus, notify };
export const studioApi = guard((request) => {
  const action = new URL(request.url).searchParams.get('action');
  if (!Object.hasOwn(actions, action)) throw new Problem(404, 'not_found');
  return actions[action](request);
});
export const squareWebhook = guard(webhook);
export const dailyJob = guard(daily);
