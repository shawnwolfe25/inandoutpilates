-- ============================================================
--  IN & OUT PILATES: studio app database
--  Paste ALL of this into Supabase -> SQL Editor -> Run.
--  Safe to run again. See APP-SETUP.txt for the order of steps.
--
--  IMPORTANT: run this BEFORE turning on public sign-ups.
--  Until now every signed-in user was the studio owner, so the
--  website's rules let any signed-in user read registrations and
--  waivers. Section 1 limits that to staff.
-- ============================================================
begin;

-- ------------------------------------------------------------
-- 1. Staff, and tighter rules on the website's own tables
-- ------------------------------------------------------------
do $$
begin
  if to_regclass('public.staff') is null then
    create table public.staff (
      user_id uuid primary key references auth.users(id) on delete cascade,
      added_at timestamptz not null default now()
    );
    -- First run only: the logins that exist now were all created by hand for /admin.
    insert into public.staff (user_id) select id from auth.users;
  end if;
end $$;
alter table public.staff enable row level security;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public, pg_temp as
$$ select exists (select 1 from staff where user_id = auth.uid()) $$;

drop policy if exists "own staff row" on public.staff;
create policy "own staff row" on public.staff for select to authenticated using (user_id = auth.uid());

-- Remove every signed-in-user rule on the website's tables, whatever it was called, then add staff-only ones.
do $$
declare t text; p record;
begin
  foreach t in array array['settings','registrations','waivers','signups'] loop
    if to_regclass('public.' || t) is null then continue; end if;
    execute format('alter table public.%I enable row level security', t);
    for p in select policyname from pg_policies
             where schemaname = 'public' and tablename = t
               and not (cmd = 'INSERT' and t <> 'settings')
               and not (cmd = 'SELECT' and t = 'settings')
    loop execute format('drop policy %I on public.%I', p.policyname, t); end loop;
    if t = 'settings' then
      for p in select policyname from pg_policies where schemaname = 'public' and tablename = t and cmd = 'INSERT'
      loop execute format('drop policy %I on public.%I', p.policyname, t); end loop;
    end if;
    execute format('create policy "staff manage %s" on public.%I for all to authenticated using (public.is_staff()) with check (public.is_staff())', t, t);
  end loop;
end $$;

-- ------------------------------------------------------------
-- 2. Tables
-- ------------------------------------------------------------
create table if not exists public.clients (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users(id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 120),
  email text,
  phone text check (length(phone) <= 40),
  care_note text not null default '' check (length(care_note) <= 2000),
  reminders boolean not null default true,
  waiver_signed_at timestamptz,
  rates text[] not null default '{}',            -- 'insurance', 'discount': set by staff only
  created_at timestamptz not null default now()
);
create unique index if not exists clients_email on public.clients (lower(email)) where email is not null;

create table if not exists public.client_notes (  -- staff only, never shown to the client
  client_id uuid primary key references public.clients(id) on delete cascade,
  note text not null default '', updated_at timestamptz not null default now()
);

create table if not exists public.class_types (
  id text primary key, name text not null, short_name text not null, about text not null,
  minutes int not null, capacity int not null check (capacity between 1 and 100), sort int not null default 0
);

create table if not exists public.class_sessions (
  id uuid primary key default gen_random_uuid(),
  type_id text not null references public.class_types(id),
  starts_at timestamptz not null,
  capacity int not null check (capacity between 1 and 100),
  instructor text not null default 'Euna',
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (type_id, starts_at)
);
create index if not exists class_sessions_when on public.class_sessions (starts_at);

create table if not exists public.products (
  id text primary key, section text not null, name text not null, note text not null default '',
  price_cents int not null check (price_cents >= 100),
  class_types text[] not null,                    -- what the pass can be used for
  credits int,                                    -- null = unlimited
  lasts interval,                                 -- null = no end date
  needs_rate text,                                -- shown only to clients with this rate
  active boolean not null default true, sort int not null default 0
);

create table if not exists public.purchases (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id),
  product_id text not null references public.products(id),
  amount_cents int not null,
  status text not null default 'pending' check (status in ('pending','paid')),
  method text not null default 'square',
  session_id uuid references public.class_sessions(id),
  square_order_id text unique, square_payment_id text unique,
  created_at timestamptz not null default now(), paid_at timestamptz
);

create table if not exists public.passes (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients(id),
  purchase_id uuid unique references public.purchases(id),
  name text not null, class_types text[] not null,
  credits_total int, credits_left int check (credits_left >= 0),
  expires_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.passes add column if not exists warned_at timestamptz; -- when the "two weeks left" email was queued
create index if not exists passes_client on public.passes (client_id);

create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.class_sessions(id),
  client_id uuid not null references public.clients(id),
  status text not null check (status in ('booked','waitlist','cancelled')),
  pass_id uuid references public.passes(id),
  credit_held boolean not null default false,     -- true while this booking is using one class from pass_id
  attendance text check (attendance in ('here','no_show')),
  reminded_at timestamptz,
  created_at timestamptz not null default now(), cancelled_at timestamptz
);
create unique index if not exists bookings_one_live on public.bookings (session_id, client_id) where status <> 'cancelled';
create index if not exists bookings_client on public.bookings (client_id);

create table if not exists public.studio_rules (
  id boolean primary key default true check (id),
  booking_cutoff_hours int not null default 4 check (booking_cutoff_hours between 0 and 168),
  free_cancel_hours int not null default 4 check (free_cancel_hours between 0 and 168),
  late_cancel_uses_class boolean not null default true,
  no_show_uses_class boolean not null default true
);
insert into public.studio_rules (id) values (true) on conflict do nothing;

create table if not exists public.messages (      -- emails waiting to go out
  id bigint generated always as identity primary key,
  client_id uuid not null references public.clients(id) on delete cascade,
  subject text not null, body text not null,
  attempts int not null default 0, claimed_at timestamptz, sent_at timestamptz,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 3. Who can see and change what
-- ------------------------------------------------------------
create or replace function public.my_client_id() returns uuid
language sql stable security definer set search_path = public, pg_temp as
$$ select id from clients where user_id = auth.uid() $$;

do $$
declare t text;
begin
  foreach t in array array['clients','client_notes','class_types','class_sessions','products','purchases','passes','bookings','studio_rules','messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  foreach t in array array['class_types','products','studio_rules'] loop
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "signed in read" on public.%I', t);
    execute format('create policy "signed in read" on public.%I for select to authenticated using (true)', t);
  end loop;
  foreach t in array array['clients','client_notes','class_sessions','purchases','passes','bookings'] loop
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select to authenticated using (public.is_staff())', t);
  end loop;
  foreach t in array array['purchases','passes','bookings'] loop
    execute format('drop policy if exists "own rows" on public.%I', t);
    execute format('create policy "own rows" on public.%I for select to authenticated using (client_id = public.my_client_id())', t);
  end loop;
end $$;
revoke all on public.staff from anon, authenticated;
grant select on public.staff to authenticated;
grant all on public.staff to service_role;
drop policy if exists "own rows" on public.clients;
create policy "own rows" on public.clients for select to authenticated using (user_id = auth.uid());

-- Everything else changes only through the functions below, except these staff edits.
grant update (booking_cutoff_hours, free_cancel_hours, late_cancel_uses_class, no_show_uses_class) on public.studio_rules to authenticated;
grant update (price_cents, active) on public.products to authenticated;
grant update (rates) on public.clients to authenticated;
grant insert, update on public.client_notes to authenticated;
drop policy if exists "staff change" on public.studio_rules;
create policy "staff change" on public.studio_rules for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff change" on public.products;
create policy "staff change" on public.products for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff change" on public.clients;
create policy "staff change" on public.clients for update to authenticated using (public.is_staff()) with check (public.is_staff());
drop policy if exists "staff change" on public.client_notes;
create policy "staff change" on public.client_notes for all to authenticated using (public.is_staff()) with check (public.is_staff());

-- ------------------------------------------------------------
-- 4. Inner workings (not callable from the app)
-- ------------------------------------------------------------
create or replace function public._when(t timestamptz) returns text
language sql stable set search_path = public, pg_temp as
$$ select to_char(t at time zone 'America/Chicago', 'FMDay, FMMonth FMDD "at" FMHH12:MI AM') $$;

create or replace function public._require_staff() returns void
language plpgsql stable security definer set search_path = public, pg_temp as
$$ begin if not is_staff() then raise exception 'staff_only' using errcode = '42501'; end if; end $$;

create or replace function public._tell(p_client uuid, p_subject text, p_body text) returns void
language sql security definer set search_path = public, pg_temp as
$$ insert into messages (client_id, subject, body)
   select id, p_subject, 'Hi ' || split_part(name, ' ', 1) || E'!\n\n' || p_body || E'\n\nSee you on the mat!\nIn & Out Pilates\n(618) 409-4966'
   from clients where id = p_client and email is not null $$;

-- The best pass for this class: unlimited first, then the one that ends soonest.
create or replace function public._find_pass(p_client uuid, p_type text, p_when timestamptz) returns uuid
language sql security definer set search_path = public, pg_temp as
$$ select id from passes
   where client_id = p_client and active and p_type = any (class_types)
     and (expires_at is null or expires_at > p_when) and (credits_left is null or credits_left > 0)
   order by (credits_left is null) desc, expires_at nulls last, created_at limit 1 for update $$;

-- Makes a booking use (or give back) one class from its pass.
create or replace function public._hold_credit(p_booking uuid, p_hold boolean) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare b bookings;
begin
  select * into b from bookings where id = p_booking for update;
  if b.pass_id is null or b.credit_held = p_hold then return; end if;
  update passes set credits_left = credits_left + case when p_hold then -1 else 1 end
   where id = b.pass_id and credits_left is not null;
  update bookings set credit_held = p_hold where id = b.id;
exception when check_violation then raise exception 'no_classes_left';
end $$;

create or replace function public._seats(p_session uuid) returns int
language sql stable security definer set search_path = public, pg_temp as
$$ select s.capacity - (select count(*) from bookings b where b.session_id = s.id and b.status = 'booked')::int from class_sessions s where s.id = p_session $$;

-- Returns booked, waitlist, full or needs_pass. Locking the class row means two people can never take the last spot.
create or replace function public._book(p_client uuid, p_session uuid, p_wait boolean, p_staff boolean) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare s class_sessions; r studio_rules; v_pass uuid; v_booking uuid; v_live bookings; v_name text;
begin
  select * into s from class_sessions where id = p_session for update;
  if s.id is null or s.cancelled_at is not null then raise exception 'class_not_found'; end if;
  select * into r from studio_rules;
  if not p_staff and now() > s.starts_at - make_interval(hours => r.booking_cutoff_hours) then raise exception 'booking_closed'; end if;
  if not p_staff and now() >= s.starts_at then raise exception 'booking_closed'; end if;
  select * into v_live from bookings where session_id = s.id and client_id = p_client and status <> 'cancelled';
  if v_live.status = 'booked' then return 'booked'; end if;
  select name into v_name from class_types where id = s.type_id;

  if _seats(s.id) <= 0 then
    if v_live.status = 'waitlist' then return 'waitlist'; end if;
    if not p_wait then return 'full'; end if;
    insert into bookings (session_id, client_id, status) values (s.id, p_client, 'waitlist');
    perform _tell(p_client, 'You are on the waitlist', 'You are on the waitlist for ' || v_name || ' on ' || _when(s.starts_at) || '. We will email you if a spot opens. Keep a pass ready, because a spot can only be given to you if you have one.');
    return 'waitlist';
  end if;

  v_pass := _find_pass(p_client, s.type_id, s.starts_at);
  if v_pass is null and not p_staff then return 'needs_pass'; end if;
  if v_live.id is not null then
    update bookings set status = 'booked', pass_id = v_pass where id = v_live.id returning id into v_booking;
  else
    insert into bookings (session_id, client_id, status, pass_id) values (s.id, p_client, 'booked', v_pass) returning id into v_booking;
  end if;
  perform _hold_credit(v_booking, true);
  perform _tell(p_client, 'You are booked: ' || v_name, 'You are booked for ' || v_name || ' on ' || _when(s.starts_at) || '. If your plans change, please cancel in the app as early as you can.');
  return 'booked';
end $$;

-- Gives open spots to the waitlist, in order. People without a pass keep their place but are skipped.
create or replace function public._fill_from_waitlist(p_session uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare s class_sessions; w record; v_pass uuid; v_name text;
begin
  select * into s from class_sessions where id = p_session for update;
  if s.cancelled_at is not null or now() > s.starts_at - make_interval(hours => (select booking_cutoff_hours from studio_rules)) then return; end if;
  select name into v_name from class_types where id = s.type_id;
  for w in select * from bookings where session_id = s.id and status = 'waitlist' order by created_at, id loop
    exit when _seats(s.id) <= 0;
    v_pass := _find_pass(w.client_id, s.type_id, s.starts_at);
    continue when v_pass is null;
    update bookings set status = 'booked', pass_id = v_pass where id = w.id;
    perform _hold_credit(w.id, true);
    perform _tell(w.client_id, 'A spot opened: you are booked', 'Good news! A spot opened in ' || v_name || ' on ' || _when(s.starts_at) || ' and it is yours. If you can no longer come, please cancel in the app.');
  end loop;
end $$;

create or replace function public._cancel(p_booking uuid, p_staff boolean) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare b bookings; s class_sessions; r studio_rules; v_late boolean; v_sid uuid;
begin
  select session_id into v_sid from bookings where id = p_booking;
  select * into s from class_sessions where id = v_sid for update;
  select * into b from bookings where id = p_booking for update;
  if b.id is null or b.status = 'cancelled' then raise exception 'booking_not_found'; end if;
  if not p_staff and now() >= s.starts_at then raise exception 'class_started'; end if;
  select * into r from studio_rules;
  v_late := now() > s.starts_at - make_interval(hours => r.free_cancel_hours);
  update bookings set status = 'cancelled', cancelled_at = now() where id = b.id;
  if b.status = 'waitlist' then return 'cancelled'; end if;
  if p_staff or not v_late or not r.late_cancel_uses_class then perform _hold_credit(b.id, false); v_late := false; end if;
  perform _fill_from_waitlist(s.id);
  return case when v_late then 'late' else 'cancelled' end;
end $$;

create or replace function public._give_pass(p_purchase uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare p purchases; d products;
begin
  select * into p from purchases where id = p_purchase;
  select * into d from products where id = p.product_id;
  insert into passes (client_id, purchase_id, name, class_types, credits_total, credits_left, expires_at)
  values (p.client_id, p.id, d.name, d.class_types, d.credits, d.credits, now() + d.lasts);
end $$;

-- ------------------------------------------------------------
-- 5. What clients can do
-- ------------------------------------------------------------
-- Creates the client's profile, or links the one staff already made for the same confirmed email.
create or replace function public.save_profile(p_name text, p_phone text, p_care_note text, p_reminders boolean) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid := my_client_id(); v_email text;
begin
  if auth.uid() is null then raise exception 'sign_in'; end if;
  select lower(email) into v_email from auth.users where id = auth.uid() and email_confirmed_at is not null;
  if v_id is null then
    if v_email is null then raise exception 'confirm_email'; end if;
    update clients set user_id = auth.uid() where lower(email) = v_email and user_id is null returning id into v_id;
  end if;
  if v_id is null then
    insert into clients (user_id, name, email) values (auth.uid(), trim(p_name), v_email) returning id into v_id;
  end if;
  update clients set name = trim(p_name), phone = nullif(trim(p_phone), ''),
         care_note = coalesce(p_care_note, care_note), reminders = coalesce(p_reminders, reminders) where id = v_id;
  return v_id;
end $$;

create or replace function public.sign_waiver(p_signature text, p_dob text, p_emergency_name text, p_emergency_phone text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text;
begin
  select name into v_name from clients where id = my_client_id();
  if v_name is null then raise exception 'no_profile'; end if;
  if length(trim(coalesce(p_signature, ''))) = 0 or length(trim(coalesce(p_emergency_name, ''))) = 0 or length(trim(coalesce(p_emergency_phone, ''))) = 0 then raise exception 'missing_fields'; end if;
  -- Same table the website's waiver form uses, so it also shows on /admin.
  insert into waivers (name, dob, emergency_name, emergency_phone, signature, agreed)
  values (v_name, nullif(left(p_dob, 20), ''), left(trim(p_emergency_name), 120), left(trim(p_emergency_phone), 40), left(trim(p_signature), 120), true);
  update clients set waiver_signed_at = now() where id = my_client_id();
end $$;

-- The schedule. Shows how many people are coming, never who.
create or replace function public.list_sessions(p_from timestamptz, p_to timestamptz)
returns table (id uuid, type_id text, starts_at timestamptz, capacity int, instructor text, booked int, waiting int, my_booking uuid, my_status text, my_pass text)
language sql stable security definer set search_path = public, pg_temp as $$
  select s.id, s.type_id, s.starts_at, s.capacity, s.instructor,
    (select count(*) from bookings b where b.session_id = s.id and b.status = 'booked')::int,
    (select count(*) from bookings b where b.session_id = s.id and b.status = 'waitlist')::int,
    m.id, m.status, (select name from passes where passes.id = m.pass_id)
  from class_sessions s
  left join bookings m on m.session_id = s.id and m.client_id = my_client_id() and m.status <> 'cancelled'
  where auth.uid() is not null and s.cancelled_at is null and s.starts_at >= p_from and s.starts_at < p_to
  order by s.starts_at $$;

create or replace function public.book_session(p_session uuid, p_join_waitlist boolean default false) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if my_client_id() is null then raise exception 'no_profile'; end if;
  return _book(my_client_id(), p_session, p_join_waitlist, false);
end $$;

create or replace function public.cancel_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from bookings where id = p_booking and client_id = my_client_id()) then raise exception 'booking_not_found'; end if;
  return _cancel(p_booking, false);
end $$;

-- Called by the payment server, signed in as the client. The price always comes from the products table.
create or replace function public.start_purchase(p_product text, p_session uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c clients; d products; s class_sessions; v_id uuid;
begin
  select * into c from clients where id = my_client_id();
  if c.id is null then raise exception 'no_profile'; end if;
  select * into d from products where id = p_product and active;
  if d.id is null or (d.needs_rate is not null and not d.needs_rate = any (c.rates)) then raise exception 'product_not_found'; end if;
  if p_session is not null then
    select * into s from class_sessions where id = p_session and cancelled_at is null;
    if s.id is null or now() > s.starts_at - make_interval(hours => (select booking_cutoff_hours from studio_rules)) then raise exception 'booking_closed'; end if;
    if not s.type_id = any (d.class_types) then raise exception 'wrong_pass'; end if;
    if _seats(s.id) <= 0 then raise exception 'class_full'; end if;
  end if;
  insert into purchases (client_id, product_id, amount_cents, session_id) values (c.id, d.id, d.price_cents, p_session) returning id into v_id;
  return jsonb_build_object('id', v_id, 'name', d.name, 'amount', d.price_cents, 'email', c.email);
end $$;

-- Gift card numbers: at most 8 tries an hour for each client.
create table if not exists public.gift_tries (client_id uuid not null references public.clients(id) on delete cascade, tried_at timestamptz not null default now());
alter table public.gift_tries enable row level security;
revoke all on public.gift_tries from anon, authenticated;
create or replace function public.gift_card_try() returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_client uuid;
begin
  select id into v_client from clients where id = my_client_id() for update;
  if v_client is null then raise exception 'no_profile'; end if;
  delete from gift_tries where tried_at < now() - interval '1 hour';
  if (select count(*) from gift_tries where client_id = v_client) >= 8 then return false; end if;
  insert into gift_tries (client_id) values (v_client);
  return true;
end $$;

-- ------------------------------------------------------------
-- 6. What only the payment server can do
-- ------------------------------------------------------------
create or replace function public.fulfil_purchase(p_purchase uuid, p_payment text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare p purchases; d products; v_result text;
begin
  select * into p from purchases where id = p_purchase for update;
  if p.id is null then raise exception 'purchase_not_found'; end if;
  if p.status = 'paid' then return 'already_done'; end if;
  update purchases set status = 'paid', square_payment_id = p_payment, paid_at = now() where id = p.id;
  perform _give_pass(p.id);
  select * into d from products where id = p.product_id;
  if p.session_id is not null then
    begin v_result := _book(p.client_id, p.session_id, false, false);
    exception when raise_exception then v_result := 'not_booked'; end;
    if v_result <> 'booked' then
      perform _tell(p.client_id, 'Your pass is ready', 'Your payment went through, but the class filled up or closed first. Your ' || d.name || ' is saved in the app, so you can use it for another class.');
    end if;
  else
    perform _tell(p.client_id, 'Your pass is ready', 'Thank you! Your ' || d.name || ' is ready in the app.');
  end if;
  return coalesce(v_result, 'pass_ready');
end $$;

create or replace function public.queue_reminders() returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare b record; n int := 0;
begin
  for b in select k.id, k.client_id, s.starts_at, t.name from bookings k
           join class_sessions s on s.id = k.session_id join class_types t on t.id = s.type_id join clients c on c.id = k.client_id
           where k.status = 'booked' and k.reminded_at is null and c.reminders and s.cancelled_at is null
             and (s.starts_at at time zone 'America/Chicago')::date = (now() at time zone 'America/Chicago')::date + 1
           for update of k loop
    perform _tell(b.client_id, 'Tomorrow: ' || b.name, 'A friendly reminder that you have ' || b.name || ' on ' || _when(b.starts_at) || '.');
    update bookings set reminded_at = now() where id = b.id;
    n := n + 1;
  end loop;
  -- Class packs that end within two weeks and still have classes to use. Monthly unlimited passes are left out.
  for b in select p.id, p.client_id, p.name, p.credits_left, p.expires_at from passes p
           where p.active and p.warned_at is null and p.credits_left > 0 and p.credits_total > 1
             and p.expires_at > now() and p.expires_at <= now() + interval '14 days' for update loop
    perform _tell(b.client_id, 'Your ' || b.name || ' ends soon', 'You still have ' || b.credits_left || case when b.credits_left = 1 then ' class' else ' classes' end || ' on your ' || b.name
      || '. Please use ' || case when b.credits_left = 1 then 'it' else 'them' end || ' by ' || to_char(b.expires_at at time zone 'America/Chicago', 'FMDay, FMMonth FMDD') || '. You can book in the app.');
    update passes set warned_at = now() where id = b.id;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.claim_messages(p_limit int default 40)
returns table (id bigint, email text, subject text, body text)
language sql security definer set search_path = public, pg_temp as $$
  with picked as (
    select m.id from messages m where m.sent_at is null and m.attempts < 4 and m.created_at > now() - interval '2 days'
      and (m.claimed_at is null or m.claimed_at < now() - interval '5 minutes')
    order by m.id limit p_limit for update skip locked)
  update messages m set claimed_at = now(), attempts = attempts + 1
  from picked, clients c where m.id = picked.id and c.id = m.client_id
  returning m.id, c.email, m.subject, m.body $$;

-- ------------------------------------------------------------
-- 7. What only staff can do
-- ------------------------------------------------------------
create or replace function public.staff_add_sessions(p_type text, p_date date, p_time time, p_capacity int, p_weeks int default 1) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform _require_staff();
  insert into class_sessions (type_id, starts_at, capacity)
  select p_type, ((p_date + 7 * w) + p_time) at time zone 'America/Chicago', p_capacity from generate_series(0, least(greatest(p_weeks, 1), 26) - 1) w
  on conflict (type_id, starts_at) do update set cancelled_at = null, capacity = excluded.capacity where class_sessions.cancelled_at is not null;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.staff_set_capacity(p_session uuid, p_capacity int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_staff();
  perform 1 from class_sessions where id = p_session for update;
  if p_capacity < (select count(*) from bookings where session_id = p_session and status = 'booked') then raise exception 'more_people_booked'; end if;
  update class_sessions set capacity = p_capacity where id = p_session;
  perform _fill_from_waitlist(p_session);
end $$;

create or replace function public.staff_cancel_session(p_session uuid) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare s class_sessions; b record; v_name text; n int := 0;
begin
  perform _require_staff();
  select * into s from class_sessions where id = p_session for update;
  if s.id is null or s.cancelled_at is not null then raise exception 'class_not_found'; end if;
  update class_sessions set cancelled_at = now() where id = s.id;
  select name into v_name from class_types where id = s.type_id;
  for b in select * from bookings where session_id = s.id and status <> 'cancelled' loop
    update bookings set status = 'cancelled', cancelled_at = now() where id = b.id;
    perform _hold_credit(b.id, false);
    perform _tell(b.client_id, 'Class cancelled: ' || v_name, v_name || ' on ' || _when(s.starts_at) || ' has been cancelled. Nothing was taken from your pass. We are sorry for the change, and we hope you can join another class.');
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function public.staff_set_attendance(p_booking uuid, p_value text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_staff();
  update bookings set attendance = p_value where id = p_booking and status = 'booked';
  if not found then raise exception 'booking_not_found'; end if;
  perform _hold_credit(p_booking, p_value is distinct from 'no_show' or (select no_show_uses_class from studio_rules));
end $$;

create or replace function public.staff_book(p_client uuid, p_session uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as
$$ begin perform _require_staff(); return _book(p_client, p_session, true, true); end $$;

create or replace function public.staff_cancel_booking(p_booking uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as
$$ begin perform _require_staff(); return _cancel(p_booking, true); end $$;

create or replace function public.staff_add_client(p_name text, p_email text, p_phone text) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid;
begin
  perform _require_staff();
  insert into clients (name, email, phone) values (trim(p_name), nullif(lower(trim(p_email)), ''), nullif(trim(p_phone), '')) returning id into v_id;
  return v_id;
exception when unique_violation then raise exception 'email_in_use';
end $$;

create or replace function public.staff_mark_waiver(p_client uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as
$$ begin perform _require_staff(); update clients set waiver_signed_at = coalesce(waiver_signed_at, now()) where id = p_client; end $$;

-- For Venmo, Zelle, Cash App, cash, checks and passes bought before the app. Covers any unpaid bookings too.
create or replace function public.staff_add_pass(p_client uuid, p_product text, p_method text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; b record; v_pass uuid;
begin
  perform _require_staff();
  insert into purchases (client_id, product_id, amount_cents, status, method, paid_at)
  select p_client, id, price_cents, 'paid', left(p_method, 30), now() from products where id = p_product returning id into v_id;
  if v_id is null then raise exception 'product_not_found'; end if;
  perform _give_pass(v_id);
  for b in select k.id, s.type_id, s.starts_at from bookings k join class_sessions s on s.id = k.session_id
           where k.client_id = p_client and k.status = 'booked' and k.pass_id is null order by s.starts_at loop
    v_pass := _find_pass(p_client, b.type_id, greatest(b.starts_at, now()));
    if v_pass is not null then update bookings set pass_id = v_pass where id = b.id; perform _hold_credit(b.id, true); end if;
  end loop;
end $$;

create or replace function public.staff_adjust_pass(p_pass uuid, p_change int) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_staff();
  update passes set credits_left = credits_left + p_change where id = p_pass and credits_left is not null;
exception when check_violation then raise exception 'no_classes_left';
end $$;

-- Passes sold on other terms keep them: staff can set the last day by hand.
create or replace function public.staff_set_pass_end(p_pass uuid, p_last_day date) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform _require_staff();
  if p_last_day is null then raise exception 'missing_fields'; end if;
  update passes set expires_at = (p_last_day + time '23:59:59') at time zone 'America/Chicago', warned_at = null where id = p_pass;
end $$;

create or replace function public.staff_end_pass(p_pass uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as
$$ begin perform _require_staff(); update passes set active = false where id = p_pass; end $$;

-- ------------------------------------------------------------
-- 8. Lock the functions down
-- ------------------------------------------------------------
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname as nm from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('_when','_require_staff','_tell','_find_pass','_hold_credit','_seats','_book','_fill_from_waitlist','_cancel','_give_pass',
      'is_staff','my_client_id','save_profile','sign_waiver','list_sessions','book_session','cancel_booking','start_purchase','gift_card_try','fulfil_purchase','queue_reminders','claim_messages',
      'staff_add_sessions','staff_set_capacity','staff_cancel_session','staff_set_attendance','staff_book','staff_cancel_booking','staff_add_client','staff_mark_waiver','staff_add_pass','staff_adjust_pass','staff_set_pass_end','staff_end_pass')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.nm in ('fulfil_purchase','queue_reminders','claim_messages') then execute format('grant execute on function %s to service_role', f.sig);
    elsif left(f.nm, 1) <> '_' then execute format('grant execute on function %s to authenticated', f.sig); end if;
  end loop;
end $$;

-- ------------------------------------------------------------
-- 9. Classes and prices (from Square and the website, January 2027).
--    Running this file again keeps any prices changed in the app.
-- ------------------------------------------------------------
insert into public.class_types (id, name, short_name, about, minutes, capacity, sort) values
 ('mbb','MBB Group','MBB','Mat, ball and bar in one lively group class. Good for all levels. To join online by Zoom, text Euna after you book.',50,12,1),
 ('fab','The Fab Five Circuit','Fab Five','Rotate through the Cadillac, Spine Corrector, Wunda Chair, Reformer and Ladder Barrel. Intermediate and advanced, 2 to 5 members.',50,5,2),
 ('silver','Silver Powerhouse','Silver','Chair Pilates for ages 60 and over. Build core strength, posture and balance at your own pace. No mat work.',45,12,3),
 ('teen','Teen Powerhouse','Teen','Pilates for ages 13 to 17. Build strength and body confidence in a small group.',50,10,4)
on conflict (id) do nothing;

insert into public.products (id, section, name, note, price_cents, class_types, credits, lasts, needs_rate, sort) values
 ('mbb1','Group','MBB single class','Up to 12 members',1500,'{mbb}',1,null,null,1),
 ('mbb10','Group','MBB 10-class pass','Use within 60 days',13000,'{mbb}',10,'60 days',null,2),
 ('mbb_month','Group','MBB unlimited','One month',12000,'{mbb}',null,'1 month',null,3),
 ('fab1','Group','Fab Five single class','Up to 5 members',2500,'{fab}',1,null,null,4),
 ('hybrid_month','Group','Hybrid unlimited','One month, MBB and Fab Five',18000,'{mbb,fab}',null,'1 month',null,5),
 ('beginner','Private','Beginner''s intro','Two private sessions, 50 minutes each',12000,'{private}',2,null,null,10),
 ('beginner_ins','Private','Beginner''s intro, SilverSneakers','Two private sessions, 50 minutes each',10000,'{private}',2,null,'insurance',11),
 ('five1','Private','5 Machine Circuit 1:1','One session, 50 minutes',8500,'{private}',1,null,null,12),
 ('five4','Private','5 Machine Circuit 4-pack','Four private sessions',30000,'{private}',4,null,null,13),
 ('hybrid1','Private','Hybrid 1:1','MBB and three machines',7000,'{private}',1,null,null,14),
 ('hybrid1_disc','Private','Hybrid 1:1, discounted','Military, students and ages 60+',6000,'{private}',1,null,'discount',15),
 ('hybrid4','Private','Hybrid 1:1 4-pack','Four private sessions',25000,'{private}',4,null,null,16),
 ('hybrid4_disc','Private','Hybrid 1:1 4-pack, discounted','Military, students and ages 60+',22000,'{private}',4,null,'discount',17),
 ('online1','Private','MBB 1:1 online','One session by Zoom',6000,'{private}',1,null,null,18),
 ('duet1','Private','Duet','One session for two people',9000,'{private}',1,null,null,19),
 ('duet4','Private','Duet 4-pack','Four sessions for two people',32000,'{private}',4,null,null,20),
 ('silver1','Senior','Silver single class','Ages 60 and over',800,'{silver}',1,null,null,30),
 ('silver1_ins','Senior','Silver single class, with insurance','SilverSneakers or similar',500,'{silver}',1,null,'insurance',31),
 ('silver_month','Senior','Silver unlimited','One month',7000,'{silver}',null,'1 month',null,32),
 ('teen1','Teen','Teen single class','Ages 13 to 17',1000,'{teen}',1,null,null,40),
 ('teen_month','Teen','Teen unlimited','One month, ages 13 to 17',10000,'{teen}',null,'1 month',null,41)
on conflict (id) do nothing;

-- January 2027: the 10-class pass went from $150 for 40 days to $130 for 60 days. Passes already bought are not touched.
update public.products set price_cents = 13000, lasts = '60 days', note = 'Use within 60 days'
 where id = 'mbb10' and price_cents = 15000 and lasts = interval '40 days';

commit;

-- Check this list. It should show only the studio's own logins.
select u.email as staff_login from public.staff s join auth.users u on u.id = s.user_id;
