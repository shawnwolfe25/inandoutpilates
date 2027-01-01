/* ============================================================
   IN & OUT PILATES: studio app
   One small page for clients and staff. The database decides what
   each person may see and do (supabase/app-schema.sql); this file
   only draws screens and calls it. Card payments go through
   /api/studio to Square's own checkout page.
   ============================================================ */
(function () {
  'use strict';
  var TZ = 'America/Chicago', PHONE = '(618) 409-4966', TEL = 'sms:+16184094966';
  var screen = document.getElementById('screen'), tabs = document.getElementById('tabs'), toastEl = document.getElementById('toast');
  var sb = null, me = null, staff = false, types = {}, products = [], rules = {};
  var ui = { day: null, week: 0, type: 'all', section: 'Group', query: '', email: '', login: 'email', add: null, clientId: null };
  var drawing = 0, busy = false, toastTimer;

  /* ---------- helpers ---------- */
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function fmt(date, opts) { return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: TZ }, opts)).format(new Date(date)); }
  function dayKey(date) { return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(date)); }
  function addDays(key, n) { var d = new Date(key + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function keyFmt(key, opts) { return new Intl.DateTimeFormat('en-US', Object.assign({ timeZone: 'UTC' }, opts)).format(new Date(key + 'T12:00:00Z')); }
  function time(d) { return fmt(d, { hour: 'numeric', minute: '2-digit' }).replace(':00', ''); }
  function when(d) { return fmt(d, { weekday: 'long', month: 'long', day: 'numeric' }) + ' at ' + time(d); }
  function shortDate(d) { return fmt(d, { month: 'short', day: 'numeric' }); }
  function money(cents) { return '$' + (cents % 100 ? (cents / 100).toFixed(2) : cents / 100); }
  function first(name) { return String(name || '').split(' ')[0]; }
  function toast(msg) { clearTimeout(toastTimer); toastEl.textContent = msg; toastTimer = setTimeout(function () { toastEl.textContent = ''; }, 5000); }
  function go(path) { if (location.hash === '#/' + path) draw(); else location.hash = '#/' + path; }
  function act(name, label, cls, data) {
    return '<button type="button" class="' + (cls || 'btn') + '" data-act="' + name + '"' + Object.keys(data || {}).map(function (k) { return ' data-' + k + '="' + esc(data[k]) + '"'; }).join('') + '>' + label + '</button>';
  }
  function chips(name, list, current) {
    return '<div class="chips">' + list.map(function (o) { return '<button type="button" data-act="' + name + '" data-v="' + esc(o[0]) + '" aria-pressed="' + (o[0] === current) + '">' + esc(o[1]) + '</button>'; }).join('') + '</div>';
  }
  var back = '<button type="button" class="back" data-act="back">&lsaquo; Back</button>';

  var ERRORS = {
    booking_closed: 'Booking has closed for this class. Text Euna at ' + PHONE + '.', class_full: 'That class just filled up. You can join the waitlist.',
    class_not_found: 'That class is no longer on the schedule.', class_started: 'This class has already started.', booking_not_found: 'That booking was already changed.',
    no_classes_left: 'There are no classes left on that pass.', more_people_booked: 'More people than that are already booked.', email_in_use: 'A client with that email already exists.',
    missing_fields: 'Please fill in every required box.', product_not_found: 'That pass is not available right now.', not_set_up: 'Card payment is not set up yet. Please text Euna at ' + PHONE + '.',
    square_error: 'Square could not open the checkout. Please try again in a minute.', sign_in: 'Please sign in again.',
    gift_not_found: 'We could not find that gift card. Please check the 16 digits.', too_many_tries: 'Too many tries. Please wait an hour, or text Euna at ' + PHONE + '.', gift_declined: 'Square did not accept that gift card. Nothing was taken from it.', confirm_email: 'Please sign in with the code from your email.'
  };
  function explain(e) { return ERRORS[(e && e.message) || ''] || 'Something went wrong. Please try again, or text Euna at ' + PHONE + '.'; }
  async function ask(promise) { var r = await promise; if (r.error) throw r.error; return r.data; }
  function rpc(name, args) { return ask(sb.rpc(name, args || {})); }
  async function server(action, body) {
    var s = (await sb.auth.getSession()).data.session;
    var r = await fetch('/api/studio?action=' + action, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (s ? s.access_token : '') }, body: JSON.stringify(body || {}) });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) { var err = new Error(d.error || 'server_error'); err.data = d; throw err; }
    return d;
  }
  function sendEmails() { server('notify').catch(function () {}); } // emails are saved already; this only sends them sooner

  /* ---------- data ---------- */
  async function loadBasics() {
    var user = (await sb.auth.getSession()).data.session.user;
    var all = await Promise.all([
      ask(sb.from('clients').select('*').eq('user_id', user.id).maybeSingle()), ask(sb.from('staff').select('user_id')),
      ask(sb.from('class_types').select('*').order('sort')), ask(sb.from('products').select('*').order('sort')), ask(sb.from('studio_rules').select('*').single())
    ]);
    me = all[0]; staff = all[1].length > 0; types = {};
    all[2].forEach(function (t) { types[t.id] = t; });
    products = all[3]; rules = all[4];
  }
  function sessions(fromKey, days) { // one day wider on each side, then trimmed, so time zones never drop a class
    var from = addDays(fromKey, -1), to = addDays(fromKey, days + 1), last = addDays(fromKey, days);
    return rpc('list_sessions', { p_from: from + 'T00:00:00Z', p_to: to + 'T23:59:59Z' }).then(function (l) { return l.filter(function (s) { var k = dayKey(s.starts_at); return k >= fromKey && k < last; }); });
  }
  async function session(id) {
    var l = await sessions(addDays(dayKey(Date.now()), -30), 400), s = l.find(function (x) { return x.id === id; });
    if (!s) throw new Error('class_not_found');
    return s;
  }
  function myPasses(clientId) { return ask(sb.from('passes').select('*').eq('client_id', clientId).eq('active', true).order('created_at')); }
  function usable(p) { return (p.credits_left === null || p.credits_left > 0) && (!p.expires_at || new Date(p.expires_at) > new Date()); }
  function passLeft(p) { return p.credits_left === null ? 'Unlimited' : p.credits_left + ' left'; }
  function passEnd(p) { return p.expires_at ? (new Date(p.expires_at) > new Date() ? 'Use by ' : 'Ended ') + shortDate(p.expires_at) : p.class_types[0] === 'private' ? 'Text Euna to choose your time' : 'No end date'; }
  function passFor(list, s) {
    return list.filter(function (p) { return p.class_types.includes(s.type_id) && (p.credits_left === null || p.credits_left > 0) && (!p.expires_at || new Date(p.expires_at) > new Date(s.starts_at)); })
      .sort(function (a, b) { return (a.credits_left !== null) - (b.credits_left !== null); })[0];
  }
  function isClosed(s) { return Date.now() > new Date(s.starts_at) - rules.booking_cutoff_hours * 3600000; }
  function singleFor(type) { return products.find(function (p) { return p.active && p.credits === 1 && p.class_types.includes(type) && p.needs_rate && me.rates.includes(p.needs_rate); }) || products.find(function (p) { return p.active && p.credits === 1 && p.class_types.includes(type) && !p.needs_rate; }); }

  /* ---------- shared pieces ---------- */
  function classRow(s, forStaff, showDay) {
    var t = types[s.type_id], left = s.capacity - s.booked, status, on = false;
    if (forStaff) { status = s.booked + ' of ' + s.capacity; on = left <= 0; }
    else if (s.my_status === 'booked') { status = 'Booked'; on = true; }
    else if (s.my_status === 'waitlist') status = 'Waitlisted';
    else status = isClosed(s) ? 'Closed' : left <= 0 ? 'Full' : left + (left === 1 ? ' spot' : ' spots');
    return act('open', '<span><span class="time">' + (showDay ? esc(fmt(s.starts_at, { weekday: 'short', month: 'short', day: 'numeric' })) + ', ' : '') + esc(time(s.starts_at)) + '</span><b>' + esc(t.name) + '</b><small>' +
      (forStaff ? (s.waiting ? s.waiting + ' on the waitlist' : esc(s.instructor)) : t.minutes + ' minutes with ' + esc(s.instructor)) + '</small></span><span class="tag' + (on ? ' on' : '') + '">' + status + '</span>', 'row', { to: (forStaff ? 'staff/roster/' : 'class/') + s.id });
  }
  function weekStart() { var today = dayKey(Date.now()), dow = new Date(today + 'T12:00:00Z').getUTCDay(); return addDays(today, -dow + 7 * ui.week); }
  function dayStrip() {
    var start = weekStart(), today = dayKey(Date.now()), out = '';
    if (!ui.day || ui.day < start || ui.day > addDays(start, 6)) ui.day = today >= start && today <= addDays(start, 6) ? today : start;
    for (var i = 0; i < 7; i++) { var k = addDays(start, i); out += '<button type="button" data-act="day" data-v="' + k + '" aria-pressed="' + (k === ui.day) + '" aria-label="' + keyFmt(k, { weekday: 'long', month: 'long', day: 'numeric' }) + '">' + keyFmt(k, { weekday: 'short' }) + '<b>' + Number(k.slice(8)) + '</b></button>'; }
    return '<div class="between"><button type="button" class="round" data-act="week" data-v="-1" aria-label="Earlier week">&lsaquo;</button><span class="strong">' + keyFmt(start, { month: 'short', day: 'numeric' }) + ' to ' + keyFmt(addDays(start, 6), { month: 'short', day: 'numeric' }) + '</span><button type="button" class="round" data-act="week" data-v="1" aria-label="Later week">&rsaquo;</button></div><div class="days">' + out + '</div>';
  }
  function info(label, value) { return '<div class="between"><span class="sub">' + label + '</span><span>' + value + '</span></div>'; }
  function passCard(list) {
    return '<section class="card stack"><p class="label">Your passes</p>' + (list.length ? list.map(function (p) { return '<div class="between"><span class="strong">' + esc(p.name) + '<small class="sub" style="display:block;font-weight:400">' + esc(passEnd(p)) + '</small></span><span class="time">' + esc(passLeft(p)) + '</span></div>'; }).join('<hr>') : '<p>No passes yet. You can pay for one class at a time, or choose a pass.</p>') + '</section>';
  }

  /* ---------- sign in ---------- */
  function signIn() {
    var codeStep = ui.login === 'code';
    return '<div class="feature stack center" style="margin-top:24px"><img src="/app/logo.png" alt="In &amp; Out Pilates logo" class="logo big"><h1>' + (codeStep ? 'Check your email' : 'Welcome!') + '</h1>' +
      (codeStep ? '<p>We sent a code to <b>' + esc(ui.email) + '</b>. It can take a minute, and may be in your junk folder.</p>' : '<p>Book classes and see your passes. Enter your email and we will send you a code. No password needed.</p>') + '</div>' +
      (codeStep
        ? '<form data-form="code"><div><label for="code">Code from your email</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" required></div><button class="btn">Sign in</button></form>' + act('otherEmail', 'Use a different email', 'btn quiet')
        : '<form data-form="email"><div><label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" value="' + esc(ui.email) + '" required></div><button class="btn">Email me a code</button></form>') +
      '<p class="sub">Need help? <a href="' + TEL + '">Text Euna at ' + PHONE + '</a></p>';
  }
  function welcome() {
    return '<h1>Nice to meet you!</h1><p>Tell us a little about yourself.</p><form data-form="profile"><div><label for="name">Full name</label><input id="name" name="name" autocomplete="name" maxlength="120" required></div><div><label for="phone">Phone</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="40" required></div>' +
      '<div><label for="care">Injuries or things Euna should know (optional)</label><textarea id="care" name="care" rows="3" maxlength="2000"></textarea></div><button class="btn">Continue</button></form>';
  }

  /* ---------- client screens ---------- */
  var routes = {};
  routes.home = async function () {
    var r = await Promise.all([sessions(dayKey(Date.now()), 120), myPasses(me.id)]);
    var next = r[0].find(function (s) { return s.my_status === 'booked' && new Date(s.starts_at) > new Date(); }), good = r[1].filter(usable);
    return '<div class="between"><div><p class="label">In&amp;Out Pilates</p><h1>Hi ' + esc(first(me.name)) + '!</h1></div><img src="/app/logo.png" alt="" class="logo"></div>' +
      '<section class="feature stack"><p class="label">Your next class</p>' + (next ? '<h2>' + esc(when(next.starts_at)) + '</h2><p>' + esc(types[next.type_id].name) + ' with ' + esc(next.instructor) + '</p>' + act('open', 'View or cancel', 'btn quiet', { to: 'class/' + next.id }) : '<p>Nothing booked yet. Pick a class that feels good this week.</p>') + '</section>' +
      act('open', 'Book a class', 'btn', { to: 'schedule' }) +
      (me.waiver_signed_at ? '' : act('open', '<span><b>Sign your waiver</b><small>One quick form before your next visit</small></span><span aria-hidden="true">&rsaquo;</span>', 'row', { to: 'waiver' })) +
      passCard(good) + '<p class="sign">See you on the mat!</p>';
  };
  routes.schedule = async function () {
    var strip = dayStrip(), all = await sessions(weekStart(), 7);
    var list = all.filter(function (s) { return dayKey(s.starts_at) === ui.day && (ui.type === 'all' || s.type_id === ui.type); });
    var used = Object.keys(types).filter(function (id) { return id !== 'teen' || all.some(function (s) { return s.type_id === 'teen'; }); });
    return '<h1>Classes</h1>' + strip + chips('type', [['all', 'All']].concat(used.map(function (id) { return [id, types[id].short_name]; })), ui.type) +
      '<div class="stack">' + (list.map(function (s) { return classRow(s); }).join('') || '<p>No group classes on ' + keyFmt(ui.day, { weekday: 'long' }) + '. Try another day.</p>') + '</div>' +
      '<p class="sub">Please book at least ' + rules.booking_cutoff_hours + ' hours ahead. For a private session, or something sooner, <a href="' + TEL + '">text Euna</a>.</p>';
  };
  routes['class'] = async function (id) {
    var r = await Promise.all([session(id), myPasses(me.id)]), s = r[0], t = types[s.type_id], pass = passFor(r[1], s), single = singleFor(s.type_id);
    var left = s.capacity - s.booked, started = new Date(s.starts_at) <= new Date(), closed = isClosed(s), late = Date.now() > new Date(s.starts_at) - rules.free_cancel_hours * 3600000, action;
    if (s.my_status === 'booked') {
      action = '<p class="strong">You are booked. See you on the mat!</p>' + (started ? '' : act('cancel', 'Cancel my spot', 'btn quiet', { id: s.my_booking, late: late && rules.late_cancel_uses_class ? 1 : 0 }) +
        '<p class="sub">' + (late && rules.late_cancel_uses_class ? 'It is now less than ' + rules.free_cancel_hours + ' hours before class, so cancelling uses this class.' : 'You can cancel for free until ' + rules.free_cancel_hours + ' hours before class.') + '</p>');
    } else if (s.my_status === 'waitlist' && !started) {
      action = '<p class="strong">You are on the waitlist.</p>' + (pass ? '<p class="sub">If a spot opens, we will book you and email you.</p>' : '<p class="sub">Spots go to people who have a pass ready. Buy one in Passes so you do not miss out.</p>') + act('cancel', 'Leave the waitlist', 'btn quiet', { id: s.my_booking, late: 0 });
    } else if (closed) action = '<p class="card">Online booking has closed for this class. <a href="' + TEL + '">Text Euna at ' + PHONE + '</a> to ask about a spot.</p>';
    else if (left <= 0) action = act('wait', 'Join the waitlist', 'btn', { id: s.id }) + '<p class="sub">This class is full. Nothing is taken from your pass while you wait.</p>';
    else if (pass) action = act('book', 'Book my spot', 'btn', { id: s.id });
    else if (single) action = act('buy', 'Pay ' + money(single.price_cents) + ' and book', 'btn', { id: single.id, session: s.id }) + act('open', 'Use a gift card', 'btn quiet', { to: 'redeem/' + single.id + '.' + s.id }) + act('open', 'See passes', 'btn quiet', { to: 'passes' }) + '<p class="sub">You will pay on Square&rsquo;s secure page. Your spot is saved once the payment goes through.</p>';
    else action = '<p class="card"><a href="' + TEL + '">Text Euna</a> to book this class.</p>';
    return back + '<div><h1>' + esc(t.name) + '</h1><p class="strong">' + esc(when(s.starts_at)) + '</p></div><section class="card stack"><p>' + esc(t.about) + '</p><hr>' + info('Instructor', esc(s.instructor)) + info('Length', t.minutes + ' minutes') + info('Spots', left > 0 ? left + ' of ' + s.capacity + ' open' : 'Full') +
      info('Your cost', s.my_status === 'booked' ? esc(s.my_pass || 'Pay at the studio') : pass ? (pass.credits_left === null ? 'Included in ' + esc(pass.name) : '1 class from your pass') : single ? money(single.price_cents) : 'Ask Euna') + '</section><div class="stack">' + action + '</div>';
  };
  routes.booked = async function (id) {
    var s = await session(id);
    return '<div class="feature stack center" style="margin-top:24px"><img src="/app/logo.png" alt="" class="logo big"><h1>You are booked, ' + esc(first(me.name)) + '!</h1><p class="strong">' + esc(types[s.type_id].name) + '<br>' + esc(when(s.starts_at)) + '</p>' + (s.my_pass ? '<p>Covered by your ' + esc(s.my_pass) + '.</p>' : '') + '<p class="sign">See you on the mat!</p></div>' + act('open', 'Done', 'btn', { to: 'home' });
  };
  routes.passes = async function () {
    var mine = (await myPasses(me.id)).filter(usable), open = products.filter(function (p) { return p.active && (!p.needs_rate || me.rates.includes(p.needs_rate)); });
    var sections = open.map(function (p) { return p.section; }).filter(function (x, i, a) { return a.indexOf(x) === i; });
    var g = await giftInfo();
    return '<h1>Passes</h1>' + passCard(mine) + '<h2>Buy a pass</h2>' + chips('section', sections.map(function (x) { return [x, x]; }), ui.section) + '<div class="stack">' +
      open.filter(function (p) { return p.section === ui.section; }).map(function (p) { return act('open', '<span><b>' + esc(p.name) + '</b><small>' + esc(p.note) + '</small></span><span class="price">' + money(p.price_cents) + '</span>', 'row', { to: 'checkout/' + p.id }); }).join('') + '</div>' +
      (g ? act('open', '<span><b>Give a gift card</b><small>' + esc(g.heading) + '</small></span><span aria-hidden="true">&rsaquo;</span>', 'row', { to: 'gift' }) : '') +
      '<p class="sub">SilverSneakers or similar insurance, ages 60+, military or student? <a href="' + TEL + '">Text Euna</a> and your lower prices will show here.</p>';
  };
  routes.checkout = async function (id) {
    var p = products.find(function (x) { return x.id === id; });
    if (!p) throw new Error('product_not_found');
    return back + '<h1>Review and pay</h1><section class="card stack"><div class="between"><span class="strong">' + esc(p.name) + '</span><span class="price">' + money(p.price_cents) + '</span></div><p class="sub">' + esc(p.note) + '</p></section>' +
      act('buy', 'Pay ' + money(p.price_cents) + ' with Square', 'btn', { id: p.id }) + act('open', 'Use a gift card', 'btn quiet', { to: 'redeem/' + p.id }) + '<p class="sub">You will pay on Square&rsquo;s secure page. Your card details never touch this app.' + (p.section === 'Private' ? ' After paying, text Euna to choose your time.' : '') + '</p>';
  };
  async function giftInfo() { // the same words and link Euna edits at /admin, Gift Pass
    var r = await ask(sb.from('settings').select('value').eq('key', 'giftPass').maybeSingle()), g = Object.assign({}, window.GIFTPASS_DEFAULT, r && r.value);
    return g.show !== false && /^https:\/\//i.test(g.link) ? g : null;
  }
  routes.gift = async function () {
    var g = await giftInfo();
    if (!g) return back + '<h1>Gift cards</h1><p>Gift cards are not on sale right now. <a href="' + TEL + '">Text Euna</a> to ask.</p>';
    return back + '<h1>' + esc(g.heading) + '</h1><section class="feature stack"><h2>' + esc(g.product) + '</h2><p class="price">' + esc(g.price) + '</p><ul>' + (g.details || []).map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></section>' +
      '<a class="btn" href="' + esc(g.link) + '" target="_blank" rel="noopener">' + esc(g.button) + '</a><p class="sub">' + esc(g.note) + ' You will pay on Square&rsquo;s page, and Square sends the gift card.</p>' +
      '<section class="card stack"><p class="label">Got a gift card?</p><p>Choose a class or a pass, then tap Use a gift card.</p>' + act('open', 'Choose a pass', 'btn quiet', { to: 'passes' }) + '</section>';
  };
  routes.redeem = async function (arg) {
    var ids = String(arg).split('.'), p = products.find(function (x) { return x.id === ids[0]; }), s = ids[1] ? await session(ids[1]) : null;
    if (!p) throw new Error('product_not_found');
    return back + '<h1>Use a gift card</h1><section class="card stack"><div class="between"><span class="strong">' + esc(p.name) + '</span><span class="price">' + money(p.price_cents) + '</span></div><p class="sub">' + (s ? esc(when(s.starts_at)) : esc(p.note)) + '</p></section>' +
      '<form data-form="redeem" data-id="' + esc(p.id) + '" data-session="' + esc(ids[1] || '') + '"><div><label for="gan">Gift card number</label><input id="gan" name="number" inputmode="numeric" autocomplete="off" maxlength="24" placeholder="16 digits" required></div><button class="btn">Pay ' + money(p.price_cents) + ' with gift card</button></form>' +
      '<p class="sub">The number is on your In &amp; Out Pilates gift card from Square. Money left over stays on the card.</p>';
  };
  routes.paid = async function (id) {
    var r;
    for (var i = 0; i < 4; i++) { r = await server('status', { purchase: id }); if (r.status === 'paid') break; await new Promise(function (ok) { setTimeout(ok, 2000); }); }
    if (r.status !== 'paid') return '<div class="feature stack center"><h1>Almost there</h1><p>Square has not confirmed the payment yet. If you paid, please do not pay again. This usually takes less than a minute.</p></div>' + act('open', 'Check again', 'btn', { to: 'paid/' + id }) + act('open', 'I did not pay', 'btn quiet', { to: 'home' });
    if (r.session && (await session(r.session)).my_status === 'booked') return routes.booked(r.session);
    return '<div class="feature stack center" style="margin-top:24px"><img src="/app/logo.png" alt="" class="logo big"><h1>Thank you, ' + esc(first(me.name)) + '!</h1><p>' + (r.session ? 'Your payment went through, but the class filled up or closed first. Your pass is saved, so you can use it for another class.' : 'Your pass is ready.') + '</p></div>' + act('open', 'See the schedule', 'btn', { to: 'schedule' });
  };
  routes.me = async function () {
    var up = (await sessions(dayKey(Date.now()), 120)).filter(function (s) { return s.my_status && new Date(s.starts_at) > new Date(); });
    return '<h1>' + esc(me.name) + '</h1><section class="stack"><p class="label">Upcoming</p>' + (up.map(function (s) { return classRow(s, false, true); }).join('') || '<p>No classes booked yet.</p>') + '</section>' +
      '<section class="stack"><p class="label">Your details</p>' + (me.waiver_signed_at ? '<div class="row"><b>Waiver</b><span class="sub">Signed ' + esc(shortDate(me.waiver_signed_at)) + '</span></div>' : act('open', '<b>Waiver</b><span class="sub">Needs signing</span>', 'row', { to: 'waiver' })) + '</section>' +
      '<form class="card" data-form="details"><div><label for="name">Full name</label><input id="name" name="name" autocomplete="name" maxlength="120" value="' + esc(me.name) + '" required></div><div><label for="phone">Phone</label><input id="phone" name="phone" type="tel" autocomplete="tel" maxlength="40" value="' + esc(me.phone) + '"></div>' +
      '<div><label for="care">Injuries or things Euna should know</label><textarea id="care" name="care" rows="3" maxlength="2000">' + esc(me.care_note) + '</textarea></div><label class="check"><input type="checkbox" name="reminders"' + (me.reminders ? ' checked' : '') + '><span>Email me a reminder the day before class</span></label><button class="btn">Save</button></form>' +
      (staff ? act('open', 'Open the staff side', 'btn quiet', { to: 'staff/today' }) : '') + act('signOut', 'Sign out', 'btn quiet');
  };
  routes.waiver = async function () {
    if (me.waiver_signed_at) return back + '<h1>Studio waiver</h1><p>Signed ' + esc(shortDate(me.waiver_signed_at)) + '. Thank you!</p>';
    return back + '<h1>Release of liability and assumption of risk</h1><section class="card stack"><p>In consideration of being allowed to participate in Pilates classes, sessions, and activities at IN &amp; OUT PILATES, I acknowledge and agree that:</p><p>Physical activity carries inherent risks of injury, and I am voluntarily participating with knowledge of those risks.</p><p>I confirm I am physically able to participate and have consulted a physician about any condition that could affect my participation.</p><p>I will inform my instructor of any injuries, conditions, or limitations before each session, and I will stop and seek medical attention if I experience pain, dizziness, or discomfort.</p><p>To the fullest extent permitted by law, I release and hold harmless IN &amp; OUT PILATES, its owner, and its instructors from any claims, liabilities, or damages arising from my participation.</p></section>' +
      '<form data-form="waiver"><div><label for="ename">Emergency contact name</label><input id="ename" name="ename" maxlength="120" required></div><div><label for="ephone">Emergency contact phone</label><input id="ephone" name="ephone" type="tel" maxlength="40" required></div><div><label for="dob">Date of birth (optional)</label><input id="dob" name="dob" type="date"></div>' +
      '<label class="check"><input type="checkbox" required><span>I have read and agree to the release of liability and assumption of risk above.</span></label><div><label for="sig">Type your full name to sign</label><input id="sig" name="sig" maxlength="120" required></div><button class="btn">Agree and sign</button></form>';
  };

  /* ---------- staff screens ---------- */
  routes['staff/today'] = async function () {
    var today = dayKey(Date.now()), r = await Promise.all([sessions(today, 7), ask(sb.from('passes').select('name,expires_at,clients(id,name)').eq('active', true).is('credits_left', null).gte('expires_at', new Date().toISOString()).lte('expires_at', new Date(Date.now() + 7 * 864e5).toISOString()).order('expires_at'))]);
    var list = r[0].filter(function (s) { return dayKey(s.starts_at) === today; }), notes = [];
    r[0].filter(function (s) { return s.waiting; }).forEach(function (s) { notes.push(act('open', '<span>' + esc(types[s.type_id].short_name) + ', ' + esc(when(s.starts_at)) + '<small>' + s.waiting + ' on the waitlist</small></span>', 'row', { to: 'staff/roster/' + s.id })); });
    r[1].forEach(function (p) { notes.push(act('open', '<span>' + esc(p.clients.name) + '<small>' + esc(p.name) + ' ends ' + esc(shortDate(p.expires_at)) + '</small></span>', 'row', { to: 'staff/client/' + p.clients.id })); });
    return '<div><p class="label">Staff</p><h1>Today</h1><p>' + esc(keyFmt(today, { weekday: 'long', month: 'long', day: 'numeric' })) + '</p></div><div class="stack">' + (list.map(function (s) { return classRow(s, true); }).join('') || '<p>No group classes today.</p>') + '</div>' +
      (notes.length ? '<section class="stack"><p class="label">This week</p>' + notes.join('') + '</section>' : '') + act('open', 'Go to the client side', 'btn quiet', { to: 'home' });
  };
  routes['staff/classes'] = async function () {
    var strip = dayStrip(), list = (await sessions(weekStart(), 7)).filter(function (s) { return dayKey(s.starts_at) === ui.day; });
    return '<h1>Class setup</h1>' + strip + '<div class="stack">' + (list.map(function (s) { return classRow(s, true); }).join('') || '<p>No group classes on this day.</p>') + '</div>' + act('open', 'Add a class', 'btn', { to: 'staff/add' });
  };
  routes['staff/add'] = async function () {
    var opts = Object.keys(types).map(function (id) { return '<option value="' + id + '">' + esc(types[id].name) + '</option>'; }).join('');
    return back + '<h1>Add a class</h1><form data-form="addClass"><div><label for="ct">Class</label><select id="ct" name="type" data-change="classType">' + opts + '</select></div><div><label for="cd">Date</label><input id="cd" name="date" type="date" value="' + esc(ui.day || dayKey(Date.now())) + '" required></div><div><label for="ch">Start time</label><input id="ch" name="time" type="time" value="11:00" required></div>' +
      '<div><label for="cc">Spots</label><input id="cc" name="capacity" type="number" min="1" max="100" value="' + types[Object.keys(types)[0]].capacity + '" required></div><div><label for="cw">How many weeks in a row</label><input id="cw" name="weeks" type="number" min="1" max="26" value="1" required></div><button class="btn">Add to the schedule</button></form>';
  };
  routes['staff/roster'] = async function (id) {
    var r = await Promise.all([session(id), ask(sb.from('bookings').select('id,status,attendance,pass_id,created_at,clients(id,name,care_note,waiver_signed_at),passes(name)').eq('session_id', id).neq('status', 'cancelled').order('created_at')), ask(sb.from('clients').select('id,name').order('name'))]);
    var s = r[0], on = r[1].filter(function (b) { return b.status === 'booked'; }), wait = r[1].filter(function (b) { return b.status === 'waitlist'; }), here = on.filter(function (b) { return b.attendance === 'here'; }).length;
    var ids = r[1].map(function (b) { return b.clients.id; }), others = r[2].filter(function (c) { return !ids.includes(c.id); });
    return back + '<div><h1>' + esc(types[s.type_id].name) + '</h1><p class="strong">' + esc(when(s.starts_at)) + '</p><p class="sub">' + on.length + ' booked, ' + here + ' checked in</p></div>' +
      '<section class="card">' + (on.map(function (b) {
        var flags = [b.passes ? b.passes.name : 'Not paid yet']; if (b.clients.care_note) flags.push('Care note'); if (!b.clients.waiver_signed_at) flags.push('No waiver');
        return '<div class="person"><button type="button" class="who" data-act="open" data-to="staff/client/' + b.clients.id + '">' + esc(b.clients.name) + '<small>' + esc(flags.join(', ')) + '</small></button>' + mark(b, 'here', 'Here') + mark(b, 'no_show', 'No-show') + '<button type="button" class="round" data-act="remove" data-id="' + b.id + '" data-name="' + esc(b.clients.name) + '" aria-label="Remove ' + esc(b.clients.name) + '">&times;</button></div>';
      }).join('') || '<p>No one has booked yet.</p>') + '</section>' +
      (wait.length ? '<section class="card"><p class="label">Waitlist</p>' + wait.map(function (b, i) { return '<div class="person"><button type="button" class="who" data-act="open" data-to="staff/client/' + b.clients.id + '">' + (i + 1) + '. ' + esc(b.clients.name) + '</button>' + act('staffBook', 'Give spot', 'btn quiet small', { client: b.clients.id, id: s.id }) + '</div>'; }).join('') + '</section>' : '') +
      '<form data-form="addPerson" data-id="' + s.id + '"><div><label for="ap">Add a client</label><select id="ap" name="client" required><option value="">Choose a client</option>' + others.map(function (c) { return '<option value="' + c.id + '">' + esc(c.name) + '</option>'; }).join('') + '</select></div><button class="btn quiet">Add to this class</button></form>' +
      '<section class="card between"><span class="strong">Spots</span><span class="between"><button type="button" class="round" data-act="cap" data-id="' + s.id + '" data-v="' + (s.capacity - 1) + '" aria-label="Fewer spots">&minus;</button><span class="price">' + s.capacity + '</span><button type="button" class="round" data-act="cap" data-id="' + s.id + '" data-v="' + (s.capacity + 1) + '" aria-label="More spots">+</button></span></section>' +
      act('cancelClass', 'Cancel this class', 'btn quiet', { id: s.id, n: r[1].length });
  };
  function mark(b, v, label) { return '<button type="button" class="btn quiet small" data-act="mark" data-id="' + b.id + '" data-v="' + (b.attendance === v ? '' : v) + '" aria-pressed="' + (b.attendance === v) + '">' + label + '</button>'; }
  routes['staff/clients'] = async function () {
    var r = await Promise.all([ask(sb.from('clients').select('id,name,phone,email').order('name')), ask(sb.from('passes').select('client_id,name,credits_left,expires_at').eq('active', true))]), q = ui.query.trim().toLowerCase();
    return '<h1>Clients</h1><div><label for="q">Find a client</label><input id="q" data-input="query" value="' + esc(ui.query) + '" autocomplete="off"></div><div class="stack" id="clientList">' + r[0].map(function (c) {
      var p = r[1].filter(function (x) { return x.client_id === c.id && usable(x); }), text = (c.name + ' ' + (c.phone || '') + ' ' + (c.email || '')).toLowerCase();
      return '<div data-text="' + esc(text) + '"' + (text.includes(q) ? '' : ' hidden') + '>' + act('open', '<span><b>' + esc(c.name) + '</b><small>' + esc(p.map(function (x) { return x.name + (x.credits_left === null ? '' : ', ' + x.credits_left + ' left'); }).join('; ') || 'No pass') + '</small></span><span aria-hidden="true">&rsaquo;</span>', 'row', { to: 'staff/client/' + c.id }) + '</div>';
    }).join('') + '</div>' + act('open', 'Add a client', 'btn', { to: 'staff/newclient' });
  };
  routes['staff/newclient'] = async function () {
    return back + '<h1>Add a client</h1><p>For people who book by phone or text. If you add their email, this profile becomes theirs when they sign in.</p><form data-form="newClient"><div><label for="nn">Full name</label><input id="nn" name="name" maxlength="120" required></div><div><label for="ne">Email (optional)</label><input id="ne" name="email" type="email"></div><div><label for="np">Phone (optional)</label><input id="np" name="phone" type="tel" maxlength="40"></div><button class="btn">Add client</button></form>';
  };
  routes['staff/client'] = async function (id) {
    var r = await Promise.all([ask(sb.from('clients').select('*').eq('id', id).single()), myPasses(id), ask(sb.from('client_notes').select('note').eq('client_id', id).maybeSingle()), ask(sb.from('bookings').select('id', { count: 'exact' }).eq('client_id', id).eq('attendance', 'here'))]);
    var c = r[0], note = r[2] ? r[2].note : '';
    return back + '<h1>' + esc(c.name) + '</h1><section class="card stack">' + info('Phone', c.phone ? '<a href="tel:' + esc(c.phone.replace(/[^+\d]/g, '')) + '">' + esc(c.phone) + '</a>' : 'None') + info('Email', esc(c.email || 'None')) + info('Visits in the app', r[3].length) + info('Waiver', c.waiver_signed_at ? 'Signed ' + esc(shortDate(c.waiver_signed_at)) : 'Not signed') +
      (c.waiver_signed_at ? '' : act('markWaiver', 'They signed one before', 'btn quiet', { id: id })) + '</section><section class="card stack"><p class="label">Passes</p>' +
      (r[1].map(function (p) { return '<div class="stack"><div class="between"><span class="strong">' + esc(p.name) + '<small class="sub" style="display:block;font-weight:400">' + esc(p.expires_at ? passEnd(p) : 'No end date') + '</small></span><span class="time">' + esc(passLeft(p)) + '</span></div><div class="chips">' + (p.credits_left === null ? '' : act('adjust', 'Use one', 'btn quiet small', { id: p.id, v: -1 }) + act('adjust', 'Give one back', 'btn quiet small', { id: p.id, v: 1 })) + act('endPass', 'Remove', 'btn quiet small', { id: p.id, name: p.name }) + '</div><div><label for="end' + p.id + '">Last day to use it</label><input id="end' + p.id + '" type="date" data-change="passEnd" data-id="' + p.id + '" value="' + (p.expires_at ? dayKey(p.expires_at) : '') + '"></div></div>'; }).join('<hr>') || '<p>No passes.</p>') + '</section>' +
      '<form class="card" data-form="addPass" data-id="' + id + '"><p class="label">Add a pass</p><p class="sub">For Venmo, Zelle, Cash App, cash or a check, or a pass bought before the app. This does not charge anyone. If they bought it earlier, set its last day after you add it.</p><div><label for="pp">Pass</label><select id="pp" name="product">' + products.map(function (p) { return '<option value="' + p.id + '">' + esc(p.name) + ', ' + money(p.price_cents) + '</option>'; }).join('') + '</select></div><div><label for="pm">How they paid</label><select id="pm" name="method">' + ['Venmo', 'Zelle', 'Cash App', 'Cash', 'Check', 'Square in studio', 'Gift card', 'Before the app', 'Free'].map(function (m) { return '<option>' + m + '</option>'; }).join('') + '</select></div><button class="btn">Add pass</button></form>' +
      '<section class="card stack"><p class="label">Lower prices</p>' + rate(c, 'insurance', 'SilverSneakers or similar insurance') + rate(c, 'discount', 'Ages 60+, military or student') + '</section>' +
      '<section class="card stack"><p class="label">Care note from the client</p><p class="pre">' + esc(c.care_note || 'None shared.') + '</p></section>' +
      '<form class="card" data-form="note" data-id="' + id + '"><div><label for="sn">Your private notes</label><textarea id="sn" name="note" rows="4">' + esc(note) + '</textarea></div><button class="btn quiet">Save notes</button></form>';
  };
  function rate(c, key, label) { return '<label class="check"><input type="checkbox" data-change="rate" data-id="' + c.id + '" data-v="' + key + '" data-rates="' + esc(c.rates.join(',')) + '"' + (c.rates.includes(key) ? ' checked' : '') + '><span>' + label + '</span></label>'; }
  routes['staff/rules'] = async function () {
    function step(label, key, help) { return '<section class="card stack"><div class="between"><span class="strong">' + label + '</span><span class="between"><button type="button" class="round" data-act="rule" data-k="' + key + '" data-v="' + Math.max(0, rules[key] - 1) + '" aria-label="Fewer hours">&minus;</button><span class="time">' + rules[key] + ' hr</span><button type="button" class="round" data-act="rule" data-k="' + key + '" data-v="' + (rules[key] + 1) + '" aria-label="More hours">+</button></span></div><p class="sub">' + help + '</p></section>'; }
    function yes(label, key) { return '<section class="card stack"><p class="strong">' + label + '</p><div class="chips">' + [[true, 'Uses the class'], [false, 'Gives it back']].map(function (o) { return '<button type="button" data-act="ruleYes" data-k="' + key + '" data-v="' + (o[0] ? 1 : 0) + '" aria-pressed="' + (rules[key] === o[0]) + '">' + o[1] + '</button>'; }).join('') + '</div></section>'; }
    return '<h1>Studio rules</h1>' + step('Booking closes', 'booking_cutoff_hours', 'How long before class online booking stops.') + step('Free cancel until', 'free_cancel_hours', 'How long before class clients can cancel for free.') + yes('After a late cancel', 'late_cancel_uses_class') + yes('After a no-show', 'no_show_uses_class') +
      '<h2>Prices</h2><section class="stack">' + products.map(function (p) { return act('open', '<span><b>' + esc(p.name) + '</b><small>' + (p.active ? esc(p.note) : 'Hidden from clients') + '</small></span><span class="price">' + money(p.price_cents) + '</span>', 'row', { to: 'staff/price/' + p.id }); }).join('') + '</section>';
  };
  routes['staff/price'] = async function (id) {
    var p = products.find(function (x) { return x.id === id; });
    if (!p) throw new Error('product_not_found');
    return back + '<h1>' + esc(p.name) + '</h1><p class="sub">This changes the app only. Square and the website keep their own prices.</p><form data-form="price" data-id="' + esc(id) + '"><div><label for="amt">Price in dollars</label><input id="amt" name="price" type="number" inputmode="decimal" min="1" max="5000" step="0.01" value="' + p.price_cents / 100 + '" required></div><label class="check"><input type="checkbox" name="active"' + (p.active ? ' checked' : '') + '><span>Show this pass to clients</span></label><button class="btn">Save</button></form>';
  };

  /* ---------- drawing ---------- */
  var ICON = { cal: 'M4 6h16v14H4zM4 11h16M8 3v4M16 3v4', ppl: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 3.5-6 8-6s8 2 8 6' };
  var CLIENT_TABS = [['home', 'Home', 'M3 11l9-8 9 8M5 10v10h14V10', ['booked', 'paid']], ['schedule', 'Classes', ICON.cal, ['class']], ['passes', 'Passes', 'M3 7h18v10H3zM15 7v10', ['checkout', 'gift', 'redeem']], ['me', 'Me', ICON.ppl, ['waiver']]];
  var STAFF_TABS = [['staff/today', 'Today', 'M5 12l5 5L20 7', ['staff/roster']], ['staff/classes', 'Classes', ICON.cal, ['staff/add']], ['staff/clients', 'Clients', ICON.ppl, ['staff/client', 'staff/newclient']], ['staff/rules', 'Rules', 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4', ['staff/price']]];
  function route() {
    var parts = location.hash.replace(/^#\/?/, '').split('/'), name = parts[0] === 'staff' ? 'staff/' + (parts[1] || 'today') : parts[0], arg = parts[0] === 'staff' ? parts[2] : parts[1];
    if (!Object.prototype.hasOwnProperty.call(routes, name) || (name.startsWith('staff/') && !staff)) { name = 'home'; arg = undefined; }
    return { name: name, arg: arg };
  }
  async function draw(keepScroll) {
    var mine = ++drawing, html, r = null, signedIn = !!(await sb.auth.getSession()).data.session;
    if (!signedIn) html = signIn();
    else {
      try {
        if (!Object.keys(types).length) await loadBasics();
        if (staff && !location.hash.replace(/^#\/?/, '')) { history.replaceState(null, '', location.pathname + '#/staff/today'); } // staff open on today's classes
        r = route();
        if (!me && !r.name.startsWith('staff/')) { html = welcome(); r = null; } else html = await routes[r.name](r.arg);
      } catch (e) { console.error(e); html = '<h1>Sorry about that</h1><p>' + esc(explain(e)) + '</p>' + act('retry', 'Try again') + act('open', 'Go home', 'btn quiet', { to: 'home' }); }
    }
    if (mine !== drawing) return; // a newer screen is already on its way
    screen.innerHTML = html;
    tabs.hidden = !r;
    if (r) tabs.innerHTML = (r.name.startsWith('staff/') ? STAFF_TABS : CLIENT_TABS).map(function (t) { return '<button type="button" data-act="open" data-to="' + t[0] + '"' + (t[0] === r.name || t[3].includes(r.name) ? ' aria-current="page"' : '') + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + t[2] + '"></path></svg>' + t[1] + '</button>'; }).join('');
    if (!keepScroll) { window.scrollTo(0, 0); screen.focus({ preventScroll: true }); }
  }

  /* ---------- what buttons do ---------- */
  var acts = {
    open: function (d) { go(d.to); }, back: function () { if (history.length > 1) history.back(); else go('home'); }, retry: function () { types = {}; return draw(); },
    otherEmail: function () { ui.login = 'email'; return draw(); },
    day: function (d) { ui.day = d.v; return draw(true); }, type: function (d) { ui.type = d.v; return draw(true); }, section: function (d) { ui.section = d.v; return draw(true); },
    week: function (d) { ui.week = Math.max(staff ? -52 : 0, Math.min(52, ui.week + Number(d.v))); ui.day = null; return draw(true); },
    signOut: async function () { await sb.auth.signOut(); me = null; staff = false; types = {}; ui.login = 'email'; location.hash = ''; return draw(); },
    book: async function (d) {
      var r = await rpc('book_session', { p_session: d.id });
      if (r === 'booked') { sendEmails(); return go('booked/' + d.id); }
      if (r === 'full') toast(ERRORS.class_full);
      return draw();
    },
    wait: async function (d) { var r = await rpc('book_session', { p_session: d.id, p_join_waitlist: true }); sendEmails(); if (r === 'booked') return go('booked/' + d.id); if (r === 'needs_pass') toast('A spot just opened. You can book it now.'); return draw(); },
    cancel: async function (d) {
      if (d.late === '1' && !confirm('It is less than ' + rules.free_cancel_hours + ' hours before class, so this class will still be used from your pass. Cancel anyway?')) return;
      var r = await rpc('cancel_booking', { p_booking: d.id }); sendEmails();
      toast(r === 'late' ? 'Cancelled. This class was used from your pass.' : 'Cancelled. Nothing was used from your pass.');
      return draw();
    },
    buy: async function (d) { var r = await server('checkout', { product: d.id, session: d.session }); location.href = r.url; return new Promise(function () {}); },
    mark: async function (d) { await rpc('staff_set_attendance', { p_booking: d.id, p_value: d.v || null }); return draw(true); },
    remove: async function (d) { if (!confirm('Take ' + d.name + ' out of this class? Their class goes back to their pass.')) return; await rpc('staff_cancel_booking', { p_booking: d.id }); sendEmails(); return draw(true); },
    staffBook: async function (d) { var r = await rpc('staff_book', { p_client: d.client, p_session: d.id }); if (r === 'waitlist') toast('The class is full. Add a spot first.'); sendEmails(); return draw(true); },
    cap: async function (d) { if (Number(d.v) < 1) return; await rpc('staff_set_capacity', { p_session: d.id, p_capacity: Number(d.v) }); sendEmails(); return draw(true); },
    cancelClass: async function (d) { if (!confirm('Cancel this class? ' + (Number(d.n) ? 'Everyone booked or waiting will be emailed, and classes go back to their passes.' : 'No one has booked yet.'))) return; await rpc('staff_cancel_session', { p_session: d.id }); sendEmails(); toast('Class cancelled.'); return go('staff/classes'); },
    adjust: async function (d) { await rpc('staff_adjust_pass', { p_pass: d.id, p_change: Number(d.v) }); return draw(true); },
    endPass: async function (d) { if (!confirm('Remove ' + d.name + '? This does not refund a payment.')) return; await rpc('staff_end_pass', { p_pass: d.id }); return draw(true); },
    markWaiver: async function (d) { await rpc('staff_mark_waiver', { p_client: d.id }); return draw(true); },
    rule: function (d) { return saveRule(d.k, Number(d.v)); }, ruleYes: function (d) { return saveRule(d.k, d.v === '1'); }
  };
  async function saveRule(key, value) { var patch = {}; patch[key] = value; rules = (await ask(sb.from('studio_rules').update(patch).eq('id', true).select()))[0] || rules; return draw(true); }

  var forms = {
    redeem: async function (f, d) {
      var r;
      try { r = await server('gift', { product: d.id, session: d.session || undefined, number: f.number }); } catch (e) {
        if (e.message !== 'gift_low') throw e;
        return toast('That gift card has ' + money(e.data.balance) + ' left, which is not enough. Text Euna at ' + PHONE + ' to use it with another payment.');
      }
      return location.replace('#/paid/' + r.purchase); // Back must not lead to a second payment
    },
    email: async function (f) { ui.email = f.email.trim().toLowerCase(); var r = await sb.auth.signInWithOtp({ email: ui.email, options: { shouldCreateUser: true } }); if (r.error) { toast(r.error.status === 429 ? 'Please wait a minute before asking for another code.' : 'We could not send a code to that email. Please check it, or text Euna.'); return; } ui.login = 'code'; return draw(); },
    code: async function (f) { var r = await sb.auth.verifyOtp({ email: ui.email, token: f.code.replace(/\s/g, ''), type: 'email' }); if (r.error) { toast('That code did not work. Check it, or ask for a new one.'); return; } types = {}; return draw(); },
    profile: async function (f) { await rpc('save_profile', { p_name: f.name, p_phone: f.phone, p_care_note: f.care || null, p_reminders: null }); await loadBasics(); return go('home'); },
    details: async function (f) { await rpc('save_profile', { p_name: f.name, p_phone: f.phone, p_care_note: f.care, p_reminders: !!f.reminders }); await loadBasics(); toast('Saved.'); return draw(true); },
    waiver: async function (f) { await rpc('sign_waiver', { p_signature: f.sig, p_dob: f.dob, p_emergency_name: f.ename, p_emergency_phone: f.ephone }); await loadBasics(); toast('Thank you! Your waiver is signed.'); return go('home'); },
    addClass: async function (f) { var n = await rpc('staff_add_sessions', { p_type: f.type, p_date: f.date, p_time: f.time, p_capacity: Number(f.capacity), p_weeks: Number(f.weeks) }); toast(n === 0 ? 'That class is already on the schedule.' : n === 1 ? 'Class added.' : n + ' classes added.'); return go('staff/classes'); },
    addPerson: async function (f, d) { var r = await rpc('staff_book', { p_client: f.client, p_session: d.id }); toast(r === 'booked' ? 'Added.' : 'The class is full, so they are on the waitlist.'); sendEmails(); return draw(true); },
    newClient: async function (f) { var id = await rpc('staff_add_client', { p_name: f.name, p_email: f.email, p_phone: f.phone }); return go('staff/client/' + id); },
    addPass: async function (f, d) { await rpc('staff_add_pass', { p_client: d.id, p_product: f.product, p_method: f.method }); toast('Pass added.'); return draw(true); },
    note: async function (f, d) { await ask(sb.from('client_notes').upsert({ client_id: d.id, note: f.note, updated_at: new Date().toISOString() })); toast('Notes saved.'); },
    price: async function (f, d) { await ask(sb.from('products').update({ price_cents: Math.round(Number(f.price) * 100), active: !!f.active }).eq('id', d.id)); await loadBasics(); toast('Saved.'); return go('staff/rules'); }
  };

  async function run(button, job) { // one thing at a time, so a double tap never books or pays twice
    if (busy) return; busy = true; clearTimeout(toastTimer); toastEl.textContent = ''; if (button) button.disabled = true;
    try { await job(); } catch (e) { console.error(e); toast(explain(e)); if (button && button.isConnected && /class|booking/.test(e.message)) draw(true); } finally { busy = false; if (button) button.disabled = false; }
  }
  document.addEventListener('click', function (e) { var b = e.target.closest('[data-act]'); if (b) run(b, function () { return acts[b.dataset.act](b.dataset); }); });
  document.addEventListener('submit', function (e) { var f = e.target.closest('[data-form]'); if (!f) return; e.preventDefault(); var v = Object.fromEntries(new FormData(f)); run(f.querySelector('button.btn'), function () { return forms[f.dataset.form](v, f.dataset); }); });
  document.addEventListener('input', function (e) { if (e.target.dataset.input !== 'query') return; ui.query = e.target.value; var q = ui.query.trim().toLowerCase(); document.querySelectorAll('#clientList > div').forEach(function (d) { d.hidden = !d.dataset.text.includes(q); }); });
  document.addEventListener('change', function (e) {
    var d = e.target.dataset;
    if (d.change === 'classType') document.getElementById('cc').value = types[e.target.value].capacity;
    if (d.change === 'passEnd' && /^20\d\d-/.test(e.target.value)) run(e.target, async function () { await rpc('staff_set_pass_end', { p_pass: d.id, p_last_day: e.target.value }); toast('Last day saved.'); return draw(true); });
    if (d.change === 'rate') run(e.target, async function () { var list = d.rates.split(',').filter(function (x) { return x && x !== d.v; }); if (e.target.checked) list.push(d.v); await ask(sb.from('clients').update({ rates: list }).eq('id', d.id)); return draw(true); });
  });
  window.addEventListener('hashchange', function () { draw(); });
  document.addEventListener('visibilitychange', function () { var busyTyping = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || ''); if (!document.hidden && sb && !busyTyping && /^#\/(home|schedule|class|staff\/(today|classes|roster))?/.test(location.hash || '#/home') && !document.querySelector('form')) draw(true); });

  /* ---------- start ---------- */
  if (!(window.SITE_CONFIGURED && window.SITE_CONFIGURED()) || !window.supabase) { screen.innerHTML = '<h1>We could not load the app</h1><p>Please check your connection and try again, or text Euna at ' + PHONE + '.</p>'; return; }
  sb = window.supabase.createClient(window.SITE_CONFIG.SUPABASE_URL, window.SITE_CONFIG.SUPABASE_ANON_KEY);
  var paid = new URLSearchParams(location.search).get('paid');
  if (paid) history.replaceState(null, '', location.pathname + '#/paid/' + encodeURIComponent(paid));
  draw();
})();
