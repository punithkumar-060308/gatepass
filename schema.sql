-- GatePass: free QR entry passes for college club events.
-- https://github.com/punithkumar-060308/gatepass
--
-- Run this whole file once in the Supabase SQL editor (Dashboard → SQL Editor → New query → paste → Run).
-- It is idempotent: running it again changes nothing. Every object it creates is prefixed gp_,
-- so it can share a Supabase project with other apps.
--
-- Security model
--   • Organisers sign in (Supabase Auth). They own their events, passes and scans through RLS.
--   • Attendees never sign in. A pass is read by its 32-character random token through gp_pass(),
--     which returns that one pass and nothing else.
--   • Gate staff never sign in. They hold the event's 8-character gate code. Every staff action
--     (join, scan, look up, counter) is a SECURITY DEFINER function that checks the code first.
--   • The first scan of a pass is recorded by one INSERT guarded by a unique partial index
--     (gp_scans_first_once), so two gates can never both accept the same pass.

-- ─────────────────────────────────────────────────────────────── helpers

create extension if not exists pgcrypto with schema extensions;

-- 8 characters from a 31-letter alphabet without look-alikes (no I, L, O, 0, 1): 31^8 ≈ 8.5 × 10^11.
create or replace function public.gp_new_code()
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  b bytea;
  i int;
  v int;
  v_out text := '';
begin
  while char_length(v_out) < 8 loop
    b := extensions.gen_random_bytes(16);
    for i in 0..15 loop
      v := get_byte(b, i);
      if v < 248 and char_length(v_out) < 8 then          -- 248 = 31 × 8, rejection keeps it unbiased
        v_out := v_out || substr(alphabet, (v % 31) + 1, 1);
      end if;
    end loop;
  end loop;
  return v_out;
end;
$$;

-- 24 random bytes → 32 URL-safe characters (192 bits). Unguessable.
create or replace function public.gp_new_token()
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_');
$$;

-- Accepts "abcd-2345", "ABCD 2345", etc.
create or replace function public.gp_norm_code(p text)
returns text
language sql
immutable
set search_path = ''
as $$
  select upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- ─────────────────────────────────────────────────────────────── tables

create table if not exists public.gp_events (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  club        text not null default '' check (char_length(club) <= 80),
  starts_at   timestamptz not null,
  venue       text not null default '' check (char_length(venue) <= 120),
  art         smallint not null default 0 check (art between 0 and 9),
  poster_url  text not null default '' check (char_length(poster_url) <= 500),
  enabled_modules text[] not null default array['registration', 'checkin']
    check (cardinality(enabled_modules) >= 1 and enabled_modules <@ array['registration','checkin','food','refreshments','volunteers','sessions']),
  module_config jsonb not null default '{}'::jsonb,
  gate_code   text not null unique default public.gp_new_code() check (gate_code ~ '^[A-HJKMNP-Z2-9]{8}$'),
  created_at  timestamptz not null default now()
);
alter table public.gp_events add column if not exists poster_url text not null default '' check (char_length(poster_url) <= 500);
alter table public.gp_events add column if not exists enabled_modules text[] not null default array['registration', 'checkin'];
alter table public.gp_events add column if not exists module_config jsonb not null default '{}'::jsonb;
create index if not exists gp_events_owner_idx on public.gp_events (owner_id, starts_at desc);

create table if not exists public.gp_passes (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  token       text not null unique default public.gp_new_token() check (char_length(token) >= 32),
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  contact     text not null default '' check (char_length(contact) <= 160),
  team_name   text not null default '' check (char_length(team_name) <= 120),
  reg_status  text not null default 'confirmed' check (reg_status in ('confirmed', 'pending', 'cancelled')),
  revoked     boolean not null default false,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now()
);
alter table public.gp_passes add column if not exists revoked boolean not null default false;
alter table public.gp_passes add column if not exists revoked_at timestamptz;
alter table public.gp_passes add column if not exists team_name text not null default '' check (char_length(team_name) <= 120);
alter table public.gp_passes add column if not exists reg_status text not null default 'confirmed' check (reg_status in ('confirmed', 'pending', 'cancelled'));
create index if not exists gp_passes_event_idx on public.gp_passes (event_id, created_at);

-- Every scan of a known pass. is_first marks the one that let the person in.
create table if not exists public.gp_scans (
  id          bigint generated always as identity primary key,
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  pass_id     uuid not null references public.gp_passes (id) on delete cascade,
  is_first    boolean not null,
  gate        text not null default 'Gate' check (char_length(gate) between 1 and 40),
  device      text not null default '' check (char_length(device) <= 40),
  scanned_at  timestamptz not null default now()
);
-- The rule the whole app rests on: at most one accepted scan per pass.
create unique index if not exists gp_scans_first_once on public.gp_scans (pass_id) where is_first;
create index if not exists gp_scans_event_idx on public.gp_scans (event_id, scanned_at desc);
create index if not exists gp_scans_pass_idx on public.gp_scans (pass_id);

create table if not exists public.gp_module_claims (
  id          bigint generated always as identity primary key,
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  pass_id     uuid not null references public.gp_passes (id) on delete cascade,
  module      text not null check (module in ('food', 'refreshments')),
  item_key    text not null check (char_length(btrim(item_key)) between 1 and 80),
  quantity    smallint not null default 1 check (quantity between 1 and 20),
  operator    text not null default '' check (char_length(operator) <= 80),
  claimed_at  timestamptz not null default now()
);
create index if not exists gp_claims_event_idx on public.gp_module_claims (event_id, module, item_key, claimed_at desc);
create index if not exists gp_claims_pass_idx on public.gp_module_claims (pass_id, module, item_key);

create table if not exists public.gp_volunteers (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 120),
  contact     text not null default '' check (char_length(contact) <= 160),
  role        text not null default 'entry' check (role in ('registration', 'entry', 'food', 'refreshments', 'sessions', 'coordinator')),
  counter     text not null default '' check (char_length(counter) <= 80),
  created_at  timestamptz not null default now()
);
create index if not exists gp_volunteers_event_idx on public.gp_volunteers (event_id, created_at);

create table if not exists public.gp_sessions (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 120),
  location    text not null default '' check (char_length(location) <= 120),
  starts_at   timestamptz,
  ends_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists gp_sessions_event_idx on public.gp_sessions (event_id, starts_at, created_at);

create table if not exists public.gp_session_attendance (
  id          bigint generated always as identity primary key,
  event_id    uuid not null references public.gp_events (id) on delete cascade,
  session_id  uuid not null references public.gp_sessions (id) on delete cascade,
  pass_id     uuid not null references public.gp_passes (id) on delete cascade,
  operator    text not null default '' check (char_length(operator) <= 80),
  checked_at  timestamptz not null default now()
);
create unique index if not exists gp_session_att_once on public.gp_session_attendance (session_id, pass_id);
create index if not exists gp_session_att_event_idx on public.gp_session_attendance (event_id, session_id);

-- ─────────────────────────────────────────────────────────────── privileges + RLS

alter table public.gp_events enable row level security;
alter table public.gp_passes enable row level security;
alter table public.gp_scans  enable row level security;

revoke all on public.gp_events, public.gp_passes, public.gp_scans from anon, authenticated;

grant select, delete on public.gp_events to authenticated;
grant insert (name, club, starts_at, venue, art, poster_url, enabled_modules, module_config) on public.gp_events to authenticated;
grant update (name, club, starts_at, venue, art, poster_url, enabled_modules, module_config) on public.gp_events to authenticated;

grant select, delete on public.gp_passes to authenticated;
grant insert (event_id, name, contact, team_name, reg_status) on public.gp_passes to authenticated;
grant update (name, contact, team_name, reg_status, revoked, revoked_at) on public.gp_passes to authenticated;

grant select, delete on public.gp_scans to authenticated;   -- no direct insert: scans go through gp_scan()

drop policy if exists gp_events_owner_select on public.gp_events;
create policy gp_events_owner_select on public.gp_events
  for select to authenticated using (owner_id = (select auth.uid()));
drop policy if exists gp_events_owner_insert on public.gp_events;
create policy gp_events_owner_insert on public.gp_events
  for insert to authenticated with check (owner_id = (select auth.uid()));
drop policy if exists gp_events_owner_update on public.gp_events;
create policy gp_events_owner_update on public.gp_events
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
drop policy if exists gp_events_owner_delete on public.gp_events;
create policy gp_events_owner_delete on public.gp_events
  for delete to authenticated using (owner_id = (select auth.uid()));

drop policy if exists gp_passes_owner_all on public.gp_passes;
create policy gp_passes_owner_all on public.gp_passes
  for all to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_passes.event_id and e.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.gp_events e where e.id = gp_passes.event_id and e.owner_id = (select auth.uid())));

drop policy if exists gp_scans_owner_select on public.gp_scans;
create policy gp_scans_owner_select on public.gp_scans
  for select to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_scans.event_id and e.owner_id = (select auth.uid())));
drop policy if exists gp_scans_owner_delete on public.gp_scans;
create policy gp_scans_owner_delete on public.gp_scans
  for delete to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_scans.event_id and e.owner_id = (select auth.uid())));

-- ─────────────────────────────────────────────────────────────── attendee: read one pass

create or replace function public.gp_pass(p_token text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'name', p.name,
    'revoked', p.revoked,
    'revoked_at', p.revoked_at,
    'event', json_build_object('name', e.name, 'club', e.club, 'starts_at', e.starts_at, 'venue', e.venue, 'art', e.art, 'poster_url', e.poster_url, 'enabled_modules', e.enabled_modules),
    'checked_in_at', s.scanned_at,
    'gate', s.gate
  )
  from public.gp_passes p
  join public.gp_events e on e.id = p.event_id
  left join public.gp_scans s on s.pass_id = p.id and s.is_first
  where p.token = p_token and char_length(p_token) >= 32;
$$;

-- ─────────────────────────────────────────────────────────────── gate staff

create or replace function public.gp_counts(p_event uuid)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'total',   (select count(*) from public.gp_passes where event_id = p_event and not revoked),
    'checked', (select count(*) from public.gp_scans where event_id = p_event and is_first),
    'bounced', (select count(*) from public.gp_scans where event_id = p_event and not is_first)
  );
$$;

-- Join a gate: returns the event (no passes) or null for a wrong code.
create or replace function public.gp_gate_join(p_code text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'event_id', e.id, 'name', e.name, 'club', e.club, 'starts_at', e.starts_at, 'venue', e.venue, 'art', e.art, 'poster_url', e.poster_url,
    'enabled_modules', e.enabled_modules,
    'module_config', e.module_config,
    'sessions', coalesce((
      select json_agg(json_build_object('id', s.id, 'title', s.title, 'location', s.location, 'starts_at', s.starts_at, 'ends_at', s.ends_at) order by s.starts_at nulls last, s.created_at)
      from public.gp_sessions s where s.event_id = e.id
    ), '[]'::json),
    'counts', public.gp_counts(e.id)
  )
  from public.gp_events e
  where e.gate_code = public.gp_norm_code(p_code);
$$;

-- Internal: admit a pass. The INSERT … ON CONFLICT on gp_scans_first_once is the atomic step.
create or replace function public.gp_admit(p_event uuid, p_pass uuid, p_name text, p_gate text, p_device text)
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_gate   text := left(coalesce(nullif(btrim(p_gate), ''), 'Gate'), 40);
  v_device text := left(coalesce(p_device, ''), 40);
  v_first  public.gp_scans;
  v_tries  int;
begin
  insert into public.gp_scans (event_id, pass_id, is_first, gate, device)
  values (p_event, p_pass, true, v_gate, v_device)
  on conflict (pass_id) where is_first do nothing
  returning * into v_first;

  if found then
    return json_build_object('status', 'ok', 'name', p_name, 'scanned_at', v_first.scanned_at,
                             'gate', v_first.gate, 'counts', public.gp_counts(p_event));
  end if;

  -- Someone got in on this pass already. Log the attempt and report the first scan.
  select * into v_first from public.gp_scans where pass_id = p_pass and is_first;
  insert into public.gp_scans (event_id, pass_id, is_first, gate, device)
  values (p_event, p_pass, false, v_gate, v_device);
  select count(*) into v_tries from public.gp_scans where pass_id = p_pass and not is_first;

  return json_build_object('status', 'dup', 'name', p_name, 'first_at', v_first.scanned_at,
                           'first_gate', v_first.gate, 'same_device', v_first.device = v_device and v_device <> '',
                           'repeats', v_tries, 'counts', public.gp_counts(p_event));
end;
$$;

-- Scan a pass token at the gate.
create or replace function public.gp_scan(p_code text, p_token text, p_gate text default 'Gate', p_device text default '')
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event uuid;
  v_pass  public.gp_passes;
begin
  select id into v_event from public.gp_events where gate_code = public.gp_norm_code(p_code);
  if v_event is null then
    return json_build_object('status', 'bad_code');
  end if;

  select * into v_pass from public.gp_passes where token = p_token;
  if not found then
    return json_build_object('status', 'unknown');
  end if;
  if v_pass.event_id <> v_event then
    return json_build_object('status', 'wrong_event');
  end if;
  if v_pass.revoked then
    return json_build_object('status', 'revoked', 'name', v_pass.name, 'revoked_at', v_pass.revoked_at,
                             'counts', public.gp_counts(v_event));
  end if;

  return public.gp_admit(v_event, v_pass.id, v_pass.name, p_gate, p_device);
end;
$$;

-- Dead phone at the gate: look a guest up by name (contact is masked).
create or replace function public.gp_gate_find(p_code text, p_query text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(json_agg(r order by r.name), '[]'::json)
  from (
    select p.id, p.name, p.revoked,
           case when p.contact = '' then ''
                when position('@' in p.contact) > 0
                  then left(p.contact, 2) || '•••' || substr(p.contact, position('@' in p.contact))
                else '•••' || right(regexp_replace(p.contact, '\D', '', 'g'), 4)
           end as hint,
           s.scanned_at as checked_in_at, s.gate
    from public.gp_events e
    join public.gp_passes p on p.event_id = e.id
    left join public.gp_scans s on s.pass_id = p.id and s.is_first
    where e.gate_code = public.gp_norm_code(p_code)
      and char_length(btrim(coalesce(p_query, ''))) >= 2
      and p.name ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
    order by p.name
    limit 8
  ) r;
$$;

-- Admit someone found by name.
create or replace function public.gp_gate_admit(p_code text, p_pass uuid, p_gate text default 'Gate', p_device text default '')
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event      uuid;
  v_name       text;
  v_revoked    boolean;
  v_revoked_at timestamptz;
begin
  select e.id, p.name, p.revoked, p.revoked_at into v_event, v_name, v_revoked, v_revoked_at
  from public.gp_events e join public.gp_passes p on p.event_id = e.id
  where e.gate_code = public.gp_norm_code(p_code) and p.id = p_pass;
  if v_event is null then
    return json_build_object('status', 'unknown');
  end if;
  if v_revoked then
    return json_build_object('status', 'revoked', 'name', v_name, 'revoked_at', v_revoked_at,
                             'counts', public.gp_counts(v_event));
  end if;
  return public.gp_admit(v_event, p_pass, v_name, p_gate, p_device);
end;
$$;

-- Live counter + the last few scans, for gate phones (they poll this).
create or replace function public.gp_gate_stats(p_code text)
returns json
language sql
stable
security definer
set search_path = ''
as $$
  select json_build_object(
    'counts', public.gp_counts(e.id),
    'recent', coalesce((
      select json_agg(x order by x.scanned_at desc)
      from (
        select p.name, s.gate, s.is_first, s.scanned_at
        from public.gp_scans s join public.gp_passes p on p.id = s.pass_id
        where s.event_id = e.id
        order by s.scanned_at desc
        limit 6
      ) x
    ), '[]'::json)
  )
  from public.gp_events e
  where e.gate_code = public.gp_norm_code(p_code);
$$;

-- ─────────────────────────────────────────────────────────────── organiser helpers

-- New gate code (old one stops working immediately).
create or replace function public.gp_rotate_code(p_event uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_code text;
begin
  update public.gp_events set gate_code = public.gp_new_code()
  where id = p_event and owner_id = auth.uid()
  returning gate_code into v_code;
  return v_code;
end;
$$;

-- ─────────────────────────────────────────────────────────────── function privileges

revoke all on function public.gp_new_code()                              from public, anon, authenticated;
revoke all on function public.gp_new_token()                             from public, anon, authenticated;
revoke all on function public.gp_counts(uuid)                            from public, anon, authenticated;
revoke all on function public.gp_admit(uuid, uuid, text, text, text)     from public, anon, authenticated;
revoke all on function public.gp_pass(text)                              from public;
revoke all on function public.gp_gate_join(text)                         from public;
revoke all on function public.gp_scan(text, text, text, text)            from public;
revoke all on function public.gp_gate_find(text, text)                   from public;
revoke all on function public.gp_gate_admit(text, uuid, text, text)      from public;
revoke all on function public.gp_gate_stats(text)                        from public;
revoke all on function public.gp_rotate_code(uuid)                       from public, anon;

-- Column defaults call these as the inserting user.
grant execute on function public.gp_new_code()  to authenticated;
grant execute on function public.gp_new_token() to authenticated;

grant execute on function public.gp_pass(text)                         to anon, authenticated;
grant execute on function public.gp_gate_join(text)                    to anon, authenticated;
grant execute on function public.gp_scan(text, text, text, text)       to anon, authenticated;
grant execute on function public.gp_gate_find(text, text)              to anon, authenticated;
grant execute on function public.gp_gate_admit(text, uuid, text, text) to anon, authenticated;
grant execute on function public.gp_gate_stats(text)                   to anon, authenticated;
grant execute on function public.gp_rotate_code(uuid)                  to authenticated;

-- ─────────────────────────────────────────────────────────────── realtime (organiser's live counter)

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'gp_scans') then
    alter publication supabase_realtime add table public.gp_scans;
  end if;
end;
$$;

-- ─────────────────────────────────────────────────────────────── modular event RLS + grants

alter table public.gp_module_claims      enable row level security;
alter table public.gp_volunteers         enable row level security;
alter table public.gp_sessions           enable row level security;
alter table public.gp_session_attendance enable row level security;

revoke all on public.gp_module_claims, public.gp_volunteers, public.gp_sessions, public.gp_session_attendance from anon, authenticated;

grant select, delete on public.gp_module_claims to authenticated;
grant insert (event_id, pass_id, module, item_key, quantity, operator) on public.gp_module_claims to authenticated;

grant select, delete on public.gp_volunteers to authenticated;
grant insert (event_id, name, contact, role, counter) on public.gp_volunteers to authenticated;
grant update (name, contact, role, counter) on public.gp_volunteers to authenticated;

grant select, delete on public.gp_sessions to authenticated;
grant insert (event_id, title, location, starts_at, ends_at) on public.gp_sessions to authenticated;
grant update (title, location, starts_at, ends_at) on public.gp_sessions to authenticated;

grant select, delete on public.gp_session_attendance to authenticated;
grant insert (event_id, session_id, pass_id, operator) on public.gp_session_attendance to authenticated;

drop policy if exists gp_claims_owner_all on public.gp_module_claims;
create policy gp_claims_owner_all on public.gp_module_claims
  for all to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_module_claims.event_id and e.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.gp_events e where e.id = gp_module_claims.event_id and e.owner_id = (select auth.uid())));

drop policy if exists gp_volunteers_owner_all on public.gp_volunteers;
create policy gp_volunteers_owner_all on public.gp_volunteers
  for all to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_volunteers.event_id and e.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.gp_events e where e.id = gp_volunteers.event_id and e.owner_id = (select auth.uid())));

drop policy if exists gp_sessions_owner_all on public.gp_sessions;
create policy gp_sessions_owner_all on public.gp_sessions
  for all to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_sessions.event_id and e.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.gp_events e where e.id = gp_sessions.event_id and e.owner_id = (select auth.uid())));

drop policy if exists gp_session_att_owner_all on public.gp_session_attendance;
create policy gp_session_att_owner_all on public.gp_session_attendance
  for all to authenticated
  using (exists (select 1 from public.gp_events e where e.id = gp_session_attendance.event_id and e.owner_id = (select auth.uid())))
  with check (exists (select 1 from public.gp_events e where e.id = gp_session_attendance.event_id and e.owner_id = (select auth.uid())));

-- ─────────────────────────────────────────────────────────────── modular QR identity RPCs

create or replace function public.gp_pass_lookup(p_code text, p_token text)
returns json
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_event uuid;
  v_pass  public.gp_passes;
  v_first public.gp_scans;
begin
  select id into v_event from public.gp_events where gate_code = public.gp_norm_code(p_code);
  if v_event is null then
    return json_build_object('status', 'bad_code');
  end if;

  select * into v_pass from public.gp_passes where token = p_token;
  if not found then
    return json_build_object('status', 'unknown');
  end if;
  if v_pass.event_id <> v_event then
    return json_build_object('status', 'wrong_event');
  end if;
  if v_pass.revoked then
    return json_build_object('status', 'revoked', 'name', v_pass.name, 'revoked_at', v_pass.revoked_at);
  end if;

  select * into v_first from public.gp_scans where pass_id = v_pass.id and is_first;
  return json_build_object(
    'status', 'ok',
    'pass', json_build_object('id', v_pass.id, 'name', v_pass.name, 'contact', v_pass.contact, 'team_name', v_pass.team_name, 'reg_status', v_pass.reg_status),
    'checked_in', case when v_first.id is not null then json_build_object('scanned_at', v_first.scanned_at, 'gate', v_first.gate) else null end,
    'claims', coalesce((
      select json_agg(json_build_object('module', c.module, 'item_key', c.item_key, 'quantity', c.quantity, 'claimed_at', c.claimed_at, 'operator', c.operator) order by c.claimed_at desc)
      from public.gp_module_claims c where c.pass_id = v_pass.id
    ), '[]'::json),
    'sessions', coalesce((
      select json_agg(a.session_id)
      from public.gp_session_attendance a where a.pass_id = v_pass.id
    ), '[]'::json)
  );
end;
$$;

create or replace function public.gp_claim_item(p_code text, p_pass uuid, p_module text, p_item_key text, p_operator text default '')
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event      public.gp_events;
  v_pass       public.gp_passes;
  v_cfg        jsonb;
  v_item       jsonb;
  v_allow_mult boolean := false;
  v_limit      int := 1;
  v_count      int := 0;
  v_last       public.gp_module_claims;
  v_new        public.gp_module_claims;
begin
  select * into v_event from public.gp_events where gate_code = public.gp_norm_code(p_code);
  if not found then
    return json_build_object('status', 'bad_code');
  end if;

  select * into v_pass from public.gp_passes where id = p_pass and event_id = v_event.id;
  if not found then
    return json_build_object('status', 'unknown');
  end if;
  if v_pass.revoked then
    return json_build_object('status', 'revoked', 'name', v_pass.name);
  end if;
  if p_module not in ('food', 'refreshments') then
    return json_build_object('status', 'invalid_module');
  end if;

  v_cfg := coalesce(v_event.module_config -> p_module, '{}'::jsonb);
  select elem into v_item
  from jsonb_array_elements(coalesce(v_cfg -> 'items', '[]'::jsonb)) elem
  where elem ->> 'key' = p_item_key
  limit 1;

  if v_item is not null then
    v_allow_mult := coalesce((v_item ->> 'allow_multiple')::boolean, false);
    v_limit := greatest(1, coalesce((v_item ->> 'limit')::int, 1));
  end if;

  select count(*)::int into v_count
  from public.gp_module_claims
  where pass_id = v_pass.id and module = p_module and item_key = p_item_key;

  if (not v_allow_mult and v_count >= 1) or (v_count >= v_limit) then
    select * into v_last
    from public.gp_module_claims
    where pass_id = v_pass.id and module = p_module and item_key = p_item_key
    order by claimed_at desc limit 1;
    return json_build_object('status', 'duplicate', 'name', v_pass.name, 'item_key', p_item_key, 'count', v_count, 'last_at', v_last.claimed_at, 'last_operator', v_last.operator);
  end if;

  insert into public.gp_module_claims (event_id, pass_id, module, item_key, quantity, operator)
  values (v_event.id, v_pass.id, p_module, btrim(p_item_key), 1, left(coalesce(p_operator, ''), 80))
  returning * into v_new;

  return json_build_object('status', 'ok', 'name', v_pass.name, 'item_key', v_new.item_key, 'count', v_count + 1, 'claimed_at', v_new.claimed_at);
end;
$$;

create or replace function public.gp_session_checkin(p_code text, p_pass uuid, p_session uuid, p_operator text default '')
returns json
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_event   uuid;
  v_pass    public.gp_passes;
  v_session public.gp_sessions;
  v_att     public.gp_session_attendance;
begin
  select id into v_event from public.gp_events where gate_code = public.gp_norm_code(p_code);
  if v_event is null then
    return json_build_object('status', 'bad_code');
  end if;

  select * into v_pass from public.gp_passes where id = p_pass and event_id = v_event;
  if not found then
    return json_build_object('status', 'unknown');
  end if;
  if v_pass.revoked then
    return json_build_object('status', 'revoked', 'name', v_pass.name);
  end if;

  select * into v_session from public.gp_sessions where id = p_session and event_id = v_event;
  if not found then
    return json_build_object('status', 'unknown_session');
  end if;

  insert into public.gp_session_attendance (event_id, session_id, pass_id, operator)
  values (v_event, v_session.id, v_pass.id, left(coalesce(p_operator, ''), 80))
  on conflict (session_id, pass_id) do nothing
  returning * into v_att;

  if found then
    return json_build_object('status', 'ok', 'name', v_pass.name, 'session', v_session.title, 'checked_at', v_att.checked_at);
  end if;

  select * into v_att from public.gp_session_attendance where session_id = v_session.id and pass_id = v_pass.id;
  return json_build_object('status', 'duplicate', 'name', v_pass.name, 'session', v_session.title, 'checked_at', v_att.checked_at);
end;
$$;

revoke all on function public.gp_pass_lookup(text, text) from public;
revoke all on function public.gp_claim_item(text, uuid, text, text, text) from public;
revoke all on function public.gp_session_checkin(text, uuid, uuid, text) from public;

grant execute on function public.gp_pass_lookup(text, text) to anon, authenticated;
grant execute on function public.gp_claim_item(text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.gp_session_checkin(text, uuid, uuid, text) to anon, authenticated;

-- ─────────────────────────────────────────────────────────────── storage (event posters)

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('gp-posters', 'gp-posters', true, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists gp_posters_public_read on storage.objects;
create policy gp_posters_public_read on storage.objects
  for select to public
  using (bucket_id = 'gp-posters');

drop policy if exists gp_posters_owner_insert on storage.objects;
create policy gp_posters_owner_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'gp-posters'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists gp_posters_owner_update on storage.objects;
create policy gp_posters_owner_update on storage.objects
  for update to authenticated
  using (
    bucket_id = 'gp-posters'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  )
  with check (
    bucket_id = 'gp-posters'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );

drop policy if exists gp_posters_owner_delete on storage.objects;
create policy gp_posters_owner_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'gp-posters'
    and (storage.foldername(name))[1] = (select auth.uid()::text)
  );
