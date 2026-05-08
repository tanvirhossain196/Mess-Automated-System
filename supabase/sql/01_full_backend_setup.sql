-- ==========================================================
-- Mess Calculator Supabase Backend - FULL SETUP
-- Run this complete file in Supabase Dashboard > SQL Editor.
-- Safe shared database model:
--   - All users share one Supabase database.
--   - Every row has mess_id.
--   - RLS makes sure each mess can only see its own data.
--   - Current frontend app state is stored as JSONB for easy migration.
-- ==========================================================

create extension if not exists pgcrypto;

-- --------------------------
-- 1) TABLES
-- --------------------------

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null default '',
  phone text,
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.messes (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  mess_code text not null unique,
  owner_id uuid not null references auth.users(id) on delete cascade,
  payment_provider text default 'bKash',
  payment_number text,
  payment_receiver_name text,
  status text not null default 'active' check (status in ('active','archived','suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.mess_members (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  display_name text not null,
  phone text,
  role text not null default 'member' check (role in ('moderator','member')),
  status text not null default 'active' check (status in ('active','left','pending','blocked')),
  join_date date default current_date,
  leave_date date,
  opening_balance numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(mess_id, user_id)
);

-- JSONB state keeps your existing single-file app working without rewriting every feature.
-- Only moderators can update this row; all active mess members can read it.
create table if not exists public.mess_app_states (
  mess_id uuid primary key references public.messes(id) on delete cascade,
  app_state jsonb not null default '{}'::jsonb,
  version integer not null default 1,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.payment_requests (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  member_id uuid not null references public.mess_members(id) on delete cascade,
  month_key text not null,
  amount numeric not null check (amount > 0),
  method text not null default 'Cash',
  trx_id text,
  proof_url text,
  note text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  moderator_note text,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  member_id uuid not null references public.mess_members(id) on delete cascade,
  month_key text,
  issue_type text not null default 'General',
  issue_date date,
  title text not null default 'Correction request',
  description text,
  status text not null default 'pending' check (status in ('pending','resolved','rejected','approved')),
  moderator_note text,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  reviewed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  reviewed_at timestamptz
);

create table if not exists public.activity_logs (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  table_name text,
  record_id uuid,
  old_data jsonb,
  new_data jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.notices (
  id uuid primary key default gen_random_uuid(),
  mess_id uuid not null references public.messes(id) on delete cascade,
  title text not null,
  body text,
  priority text not null default 'normal' check (priority in ('low','normal','high')),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

-- --------------------------
-- 2) INDEXES
-- --------------------------

create index if not exists idx_mess_members_mess on public.mess_members(mess_id);
create index if not exists idx_mess_members_user on public.mess_members(user_id);
create index if not exists idx_payment_requests_mess_month on public.payment_requests(mess_id, month_key, status);
create index if not exists idx_disputes_mess_status on public.disputes(mess_id, status);
create index if not exists idx_activity_logs_mess on public.activity_logs(mess_id, created_at desc);

-- --------------------------
-- 3) UPDATED_AT TRIGGER
-- --------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists set_messes_updated_at on public.messes;
create trigger set_messes_updated_at before update on public.messes
for each row execute function public.set_updated_at();

drop trigger if exists set_mess_members_updated_at on public.mess_members;
create trigger set_mess_members_updated_at before update on public.mess_members
for each row execute function public.set_updated_at();

-- --------------------------
-- 4) PROFILE AUTO-CREATE
-- --------------------------

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, full_name, phone)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', ''),
    coalesce(new.raw_user_meta_data->>'phone', null)
  )
  on conflict (id) do update set
    full_name = excluded.full_name,
    phone = coalesce(excluded.phone, public.profiles.phone),
    updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

-- --------------------------
-- 5) SECURITY HELPER FUNCTIONS
-- --------------------------

create or replace function public.is_mess_member(target_mess_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.mess_members mm
    where mm.mess_id = target_mess_id
      and mm.user_id = auth.uid()
      and mm.status = 'active'
  );
$$;

create or replace function public.is_mess_moderator(target_mess_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.mess_members mm
    where mm.mess_id = target_mess_id
      and mm.user_id = auth.uid()
      and mm.role = 'moderator'
      and mm.status = 'active'
  );
$$;

create or replace function public.my_member_id(target_mess_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select mm.id
  from public.mess_members mm
  where mm.mess_id = target_mess_id
    and mm.user_id = auth.uid()
    and mm.status = 'active'
  limit 1;
$$;

-- --------------------------
-- 6) RLS ENABLE
-- --------------------------

alter table public.profiles enable row level security;
alter table public.messes enable row level security;
alter table public.mess_members enable row level security;
alter table public.mess_app_states enable row level security;
alter table public.payment_requests enable row level security;
alter table public.disputes enable row level security;
alter table public.activity_logs enable row level security;
alter table public.notices enable row level security;

-- --------------------------
-- 7) RLS POLICIES
-- --------------------------

-- profiles
DROP POLICY IF EXISTS "profile_select_own" ON public.profiles;
CREATE POLICY "profile_select_own" ON public.profiles
FOR SELECT TO authenticated
USING (id = auth.uid());

DROP POLICY IF EXISTS "profile_insert_own" ON public.profiles;
CREATE POLICY "profile_insert_own" ON public.profiles
FOR INSERT TO authenticated
WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS "profile_update_own" ON public.profiles;
CREATE POLICY "profile_update_own" ON public.profiles
FOR UPDATE TO authenticated
USING (id = auth.uid())
WITH CHECK (id = auth.uid());

-- messes
DROP POLICY IF EXISTS "messes_select_members" ON public.messes;
CREATE POLICY "messes_select_members" ON public.messes
FOR SELECT TO authenticated
USING ((select public.is_mess_member(id)));

DROP POLICY IF EXISTS "messes_insert_owner" ON public.messes;
CREATE POLICY "messes_insert_owner" ON public.messes
FOR INSERT TO authenticated
WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS "messes_update_moderator" ON public.messes;
CREATE POLICY "messes_update_moderator" ON public.messes
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(id)))
WITH CHECK ((select public.is_mess_moderator(id)));

-- mess_members
DROP POLICY IF EXISTS "members_select_mess" ON public.mess_members;
CREATE POLICY "members_select_mess" ON public.mess_members
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "members_update_moderator" ON public.mess_members;
CREATE POLICY "members_update_moderator" ON public.mess_members
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(mess_id)))
WITH CHECK ((select public.is_mess_moderator(mess_id)));

DROP POLICY IF EXISTS "members_insert_moderator" ON public.mess_members;
CREATE POLICY "members_insert_moderator" ON public.mess_members
FOR INSERT TO authenticated
WITH CHECK ((select public.is_mess_moderator(mess_id)) OR user_id = auth.uid());

-- app states
DROP POLICY IF EXISTS "app_state_select_members" ON public.mess_app_states;
CREATE POLICY "app_state_select_members" ON public.mess_app_states
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "app_state_insert_moderator" ON public.mess_app_states;
CREATE POLICY "app_state_insert_moderator" ON public.mess_app_states
FOR INSERT TO authenticated
WITH CHECK ((select public.is_mess_moderator(mess_id)));

DROP POLICY IF EXISTS "app_state_update_moderator" ON public.mess_app_states;
CREATE POLICY "app_state_update_moderator" ON public.mess_app_states
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(mess_id)))
WITH CHECK ((select public.is_mess_moderator(mess_id)));

-- payment requests
DROP POLICY IF EXISTS "payment_requests_select_members" ON public.payment_requests;
CREATE POLICY "payment_requests_select_members" ON public.payment_requests
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "payment_requests_insert_own_or_moderator" ON public.payment_requests;
CREATE POLICY "payment_requests_insert_own_or_moderator" ON public.payment_requests
FOR INSERT TO authenticated
WITH CHECK (
  (select public.is_mess_member(mess_id))
  and (
    member_id = (select public.my_member_id(mess_id))
    or (select public.is_mess_moderator(mess_id))
  )
);

DROP POLICY IF EXISTS "payment_requests_update_moderator" ON public.payment_requests;
CREATE POLICY "payment_requests_update_moderator" ON public.payment_requests
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(mess_id)))
WITH CHECK ((select public.is_mess_moderator(mess_id)));

-- disputes
DROP POLICY IF EXISTS "disputes_select_members" ON public.disputes;
CREATE POLICY "disputes_select_members" ON public.disputes
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "disputes_insert_own_or_moderator" ON public.disputes;
CREATE POLICY "disputes_insert_own_or_moderator" ON public.disputes
FOR INSERT TO authenticated
WITH CHECK (
  (select public.is_mess_member(mess_id))
  and (
    member_id = (select public.my_member_id(mess_id))
    or (select public.is_mess_moderator(mess_id))
  )
);

DROP POLICY IF EXISTS "disputes_update_moderator" ON public.disputes;
CREATE POLICY "disputes_update_moderator" ON public.disputes
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(mess_id)))
WITH CHECK ((select public.is_mess_moderator(mess_id)));

-- activity logs
DROP POLICY IF EXISTS "activity_logs_select_members" ON public.activity_logs;
CREATE POLICY "activity_logs_select_members" ON public.activity_logs
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "activity_logs_insert_members" ON public.activity_logs;
CREATE POLICY "activity_logs_insert_members" ON public.activity_logs
FOR INSERT TO authenticated
WITH CHECK ((select public.is_mess_member(mess_id)) and actor_id = auth.uid());

-- notices
DROP POLICY IF EXISTS "notices_select_members" ON public.notices;
CREATE POLICY "notices_select_members" ON public.notices
FOR SELECT TO authenticated
USING ((select public.is_mess_member(mess_id)));

DROP POLICY IF EXISTS "notices_insert_moderator" ON public.notices;
CREATE POLICY "notices_insert_moderator" ON public.notices
FOR INSERT TO authenticated
WITH CHECK ((select public.is_mess_moderator(mess_id)));

DROP POLICY IF EXISTS "notices_update_moderator" ON public.notices;
CREATE POLICY "notices_update_moderator" ON public.notices
FOR UPDATE TO authenticated
USING ((select public.is_mess_moderator(mess_id)))
WITH CHECK ((select public.is_mess_moderator(mess_id)));

DROP POLICY IF EXISTS "notices_delete_moderator" ON public.notices;
CREATE POLICY "notices_delete_moderator" ON public.notices
FOR DELETE TO authenticated
USING ((select public.is_mess_moderator(mess_id)));

-- --------------------------
-- 8) RPC FUNCTIONS
-- --------------------------

create or replace function public.generate_mess_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  code text;
  tries integer := 0;
begin
  loop
    code := upper(substr(replace(encode(gen_random_bytes(6), 'base64'), '/', 'X'), 1, 8));
    code := regexp_replace(code, '[^A-Z0-9]', '0', 'g');
    exit when not exists (select 1 from public.messes where mess_code = code);
    tries := tries + 1;
    if tries > 20 then
      code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8));
      exit when not exists (select 1 from public.messes where mess_code = code);
    end if;
  end loop;
  return code;
end;
$$;

create or replace function public.create_mess(
  p_mess_name text,
  p_display_name text,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_mess public.messes;
  v_member public.mess_members;
  v_code text;
begin
  if v_user is null then
    raise exception 'You must be logged in';
  end if;
  if nullif(trim(p_mess_name), '') is null then
    raise exception 'Mess name is required';
  end if;
  if nullif(trim(p_display_name), '') is null then
    raise exception 'Display name is required';
  end if;

  v_code := public.generate_mess_code();

  insert into public.messes (name, mess_code, owner_id)
  values (trim(p_mess_name), v_code, v_user)
  returning * into v_mess;

  insert into public.mess_members (mess_id, user_id, display_name, phone, role, status)
  values (v_mess.id, v_user, trim(p_display_name), nullif(trim(coalesce(p_phone,'')), ''), 'moderator', 'active')
  returning * into v_member;

  insert into public.mess_app_states (mess_id, app_state, updated_by)
  values (v_mess.id, '{}'::jsonb, v_user);

  return jsonb_build_object('mess', row_to_json(v_mess), 'member', row_to_json(v_member));
end;
$$;

create or replace function public.join_mess(
  p_mess_code text,
  p_display_name text,
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_mess public.messes;
  v_member public.mess_members;
begin
  if v_user is null then
    raise exception 'You must be logged in';
  end if;
  if nullif(trim(p_display_name), '') is null then
    raise exception 'Display name is required';
  end if;

  select * into v_mess
  from public.messes
  where mess_code = upper(trim(p_mess_code))
    and status = 'active'
  limit 1;

  if v_mess.id is null then
    raise exception 'Invalid mess code';
  end if;

  insert into public.mess_members (mess_id, user_id, display_name, phone, role, status)
  values (v_mess.id, v_user, trim(p_display_name), nullif(trim(coalesce(p_phone,'')), ''), 'member', 'active')
  on conflict (mess_id, user_id) do update set
    display_name = excluded.display_name,
    phone = coalesce(excluded.phone, public.mess_members.phone),
    status = 'active',
    updated_at = now()
  returning * into v_member;

  return jsonb_build_object('mess', row_to_json(v_mess), 'member', row_to_json(v_member));
end;
$$;

create or replace function public.get_my_messes()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'mess', to_jsonb(m),
    'member', to_jsonb(mm)
  ) order by mm.created_at), '[]'::jsonb)
  from public.mess_members mm
  join public.messes m on m.id = mm.mess_id
  where mm.user_id = auth.uid()
    and mm.status = 'active'
    and m.status = 'active';
$$;

create or replace function public.get_mess_payload(p_mess_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_member public.mess_members;
  v_mess public.messes;
  v_state public.mess_app_states;
  v_members jsonb;
  v_payment_requests jsonb;
  v_disputes jsonb;
begin
  if v_user is null then
    raise exception 'You must be logged in';
  end if;

  select * into v_member
  from public.mess_members
  where mess_id = p_mess_id
    and user_id = v_user
    and status = 'active'
  limit 1;

  if v_member.id is null then
    raise exception 'You are not a member of this mess';
  end if;

  select * into v_mess from public.messes where id = p_mess_id limit 1;
  select * into v_state from public.mess_app_states where mess_id = p_mess_id limit 1;

  select coalesce(jsonb_agg(to_jsonb(mm) order by mm.created_at), '[]'::jsonb)
  into v_members
  from public.mess_members mm
  where mm.mess_id = p_mess_id and mm.status = 'active';

  select coalesce(jsonb_agg(to_jsonb(pr) order by pr.created_at desc), '[]'::jsonb)
  into v_payment_requests
  from public.payment_requests pr
  where pr.mess_id = p_mess_id;

  select coalesce(jsonb_agg(to_jsonb(d) order by d.created_at desc), '[]'::jsonb)
  into v_disputes
  from public.disputes d
  where d.mess_id = p_mess_id;

  return jsonb_build_object(
    'mess', to_jsonb(v_mess),
    'member', to_jsonb(v_member),
    'members', v_members,
    'app_state', coalesce(v_state.app_state, '{}'::jsonb),
    'app_version', coalesce(v_state.version, 0),
    'payment_requests', v_payment_requests,
    'disputes', v_disputes
  );
end;
$$;

create or replace function public.save_mess_app_state(
  p_mess_id uuid,
  p_app_state jsonb,
  p_client_version integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_state public.mess_app_states;
begin
  if v_user is null then
    raise exception 'You must be logged in';
  end if;
  if not public.is_mess_moderator(p_mess_id) then
    raise exception 'Only moderator can save main app data';
  end if;

  insert into public.mess_app_states (mess_id, app_state, version, updated_by, updated_at)
  values (p_mess_id, coalesce(p_app_state, '{}'::jsonb), 1, v_user, now())
  on conflict (mess_id) do update set
    app_state = excluded.app_state,
    version = public.mess_app_states.version + 1,
    updated_by = v_user,
    updated_at = now()
  returning * into v_state;

  insert into public.activity_logs (mess_id, actor_id, action, table_name, record_id, new_data)
  values (p_mess_id, v_user, 'save_app_state', 'mess_app_states', p_mess_id, jsonb_build_object('version', v_state.version));

  return jsonb_build_object('ok', true, 'version', v_state.version, 'updated_at', v_state.updated_at);
end;
$$;

create or replace function public.submit_payment_request(
  p_mess_id uuid,
  p_member_id uuid,
  p_month_key text,
  p_amount numeric,
  p_method text default 'Cash',
  p_trx_id text default null,
  p_note text default null,
  p_proof_url text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_request public.payment_requests;
  v_own_member uuid;
begin
  if v_user is null then raise exception 'You must be logged in'; end if;
  if not public.is_mess_member(p_mess_id) then raise exception 'Not allowed'; end if;
  v_own_member := public.my_member_id(p_mess_id);
  if p_member_id <> v_own_member and not public.is_mess_moderator(p_mess_id) then
    raise exception 'Members can submit payment only for themselves';
  end if;

  insert into public.payment_requests (
    mess_id, member_id, month_key, amount, method, trx_id, note, proof_url, status, created_by
  ) values (
    p_mess_id, p_member_id, p_month_key, p_amount, coalesce(p_method, 'Cash'), nullif(trim(coalesce(p_trx_id,'')), ''), p_note, p_proof_url,
    case when public.is_mess_moderator(p_mess_id) then 'approved' else 'pending' end,
    v_user
  ) returning * into v_request;

  insert into public.activity_logs (mess_id, actor_id, action, table_name, record_id, new_data)
  values (p_mess_id, v_user, 'submit_payment_request', 'payment_requests', v_request.id, to_jsonb(v_request));

  return to_jsonb(v_request);
end;
$$;

create or replace function public.review_payment_request(
  p_request_id uuid,
  p_status text,
  p_moderator_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_request public.payment_requests;
begin
  if v_user is null then raise exception 'You must be logged in'; end if;
  if p_status not in ('approved','rejected') then raise exception 'Invalid status'; end if;

  select * into v_request from public.payment_requests where id = p_request_id limit 1;
  if v_request.id is null then raise exception 'Request not found'; end if;
  if not public.is_mess_moderator(v_request.mess_id) then raise exception 'Moderator only'; end if;

  update public.payment_requests
  set status = p_status,
      moderator_note = p_moderator_note,
      reviewed_by = v_user,
      reviewed_at = now()
  where id = p_request_id
  returning * into v_request;

  insert into public.activity_logs (mess_id, actor_id, action, table_name, record_id, new_data)
  values (v_request.mess_id, v_user, 'review_payment_request_' || p_status, 'payment_requests', v_request.id, to_jsonb(v_request));

  return to_jsonb(v_request);
end;
$$;

create or replace function public.submit_dispute(
  p_mess_id uuid,
  p_member_id uuid,
  p_month_key text,
  p_issue_type text,
  p_issue_date date,
  p_title text,
  p_description text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_dispute public.disputes;
  v_own_member uuid;
begin
  if v_user is null then raise exception 'You must be logged in'; end if;
  if not public.is_mess_member(p_mess_id) then raise exception 'Not allowed'; end if;
  v_own_member := public.my_member_id(p_mess_id);
  if p_member_id <> v_own_member and not public.is_mess_moderator(p_mess_id) then
    raise exception 'Members can submit correction only for themselves';
  end if;

  insert into public.disputes (
    mess_id, member_id, month_key, issue_type, issue_date, title, description, created_by
  ) values (
    p_mess_id, p_member_id, p_month_key, coalesce(p_issue_type,'General'), p_issue_date,
    coalesce(nullif(trim(p_title), ''), 'Correction request'), p_description, v_user
  ) returning * into v_dispute;

  insert into public.activity_logs (mess_id, actor_id, action, table_name, record_id, new_data)
  values (p_mess_id, v_user, 'submit_dispute', 'disputes', v_dispute.id, to_jsonb(v_dispute));

  return to_jsonb(v_dispute);
end;
$$;

create or replace function public.review_dispute(
  p_dispute_id uuid,
  p_status text,
  p_moderator_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_dispute public.disputes;
begin
  if v_user is null then raise exception 'You must be logged in'; end if;
  if p_status not in ('approved','resolved','rejected') then raise exception 'Invalid status'; end if;

  select * into v_dispute from public.disputes where id = p_dispute_id limit 1;
  if v_dispute.id is null then raise exception 'Dispute not found'; end if;
  if not public.is_mess_moderator(v_dispute.mess_id) then raise exception 'Moderator only'; end if;

  update public.disputes
  set status = p_status,
      moderator_note = p_moderator_note,
      reviewed_by = v_user,
      reviewed_at = now()
  where id = p_dispute_id
  returning * into v_dispute;

  insert into public.activity_logs (mess_id, actor_id, action, table_name, record_id, new_data)
  values (v_dispute.mess_id, v_user, 'review_dispute_' || p_status, 'disputes', v_dispute.id, to_jsonb(v_dispute));

  return to_jsonb(v_dispute);
end;
$$;

-- --------------------------
-- 9) STORAGE BUCKET + STORAGE RLS
-- --------------------------

-- Safe parsers for storage paths. Expected path: <mess_id>/<user_id>/<file_name>
create or replace function public.storage_path_mess_id(object_name text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, storage
as $$
declare
  v text;
begin
  v := (storage.foldername(object_name))[1];
  return v::uuid;
exception when others then
  return null;
end;
$$;

create or replace function public.storage_path_user_id(object_name text)
returns uuid
language plpgsql
stable
security definer
set search_path = public, storage
as $$
declare
  v text;
begin
  v := (storage.foldername(object_name))[2];
  return v::uuid;
exception when others then
  return null;
end;
$$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'payment-proofs',
  'payment-proofs',
  false,
  5242880,
  array['image/png','image/jpeg','image/webp','image/gif','application/pdf']::text[]
)
on conflict (id) do update set
  public = false,
  file_size_limit = 5242880,
  allowed_mime_types = array['image/png','image/jpeg','image/webp','image/gif','application/pdf']::text[];

-- File path format must be: <mess_id>/<user_id>/<file_name>
DROP POLICY IF EXISTS "payment_proofs_read_members" ON storage.objects;
CREATE POLICY "payment_proofs_read_members" ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'payment-proofs'
  AND public.is_mess_member(public.storage_path_mess_id(name))
);

DROP POLICY IF EXISTS "payment_proofs_upload_members" ON storage.objects;
CREATE POLICY "payment_proofs_upload_members" ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'payment-proofs'
  AND public.is_mess_member(public.storage_path_mess_id(name))
  AND public.storage_path_user_id(name) = auth.uid()
);

DROP POLICY IF EXISTS "payment_proofs_update_own_or_moderator" ON storage.objects;
CREATE POLICY "payment_proofs_update_own_or_moderator" ON storage.objects
FOR UPDATE TO authenticated
USING (
  bucket_id = 'payment-proofs'
  AND public.is_mess_member(public.storage_path_mess_id(name))
  AND (public.storage_path_user_id(name) = auth.uid() OR public.is_mess_moderator(public.storage_path_mess_id(name)))
)
WITH CHECK (
  bucket_id = 'payment-proofs'
  AND public.is_mess_member(public.storage_path_mess_id(name))
);

DROP POLICY IF EXISTS "payment_proofs_delete_moderator" ON storage.objects;
CREATE POLICY "payment_proofs_delete_moderator" ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id = 'payment-proofs'
  AND public.is_mess_moderator(public.storage_path_mess_id(name))
);

-- --------------------------
-- 10) GRANTS
-- --------------------------

grant usage on schema public to anon, authenticated;
grant all on all tables in schema public to authenticated;
grant usage on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;

-- The anon role should not directly edit data. Supabase Auth uses authenticated after login.

-- --------------------------
-- 11) QUICK TEST QUERIES (optional, run after creating users)
-- --------------------------
-- select public.get_my_messes();
