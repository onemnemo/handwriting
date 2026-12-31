-- Handwriting collection: Supabase (Postgres) schema, version 2.
-- Run all of it in the Supabase SQL editor. It works on an empty project and on one that ran version 1.
-- Running it again changes nothing. Existing sessions and samples are kept, and the old page keeps working.
-- Visitors can only call the functions at the end. They cannot read, change or list anything.

begin;

create table if not exists public.sessions (
  id               uuid primary key,               -- the contribution code, known only to the writer
  consent_version  text        not null,
  consent_public   boolean     not null default false,
  mode             text        not null default '',
  created_at       timestamptz not null default now()
);
create table if not exists public.samples (
  id          bigint generated always as identity primary key,
  session_id  uuid        not null references public.sessions(id) on delete cascade,
  prompt      text        not null,
  kind        text        not null default 'word',
  language    text        not null default 'en',
  strokes     jsonb,                               -- version 1 samples only
  width       int         not null,
  height      int         not null,
  dpr         real,
  input_type  text,
  created_at  timestamptz not null default now()
);

alter table public.sessions
  add column if not exists writer_no  bigint generated always as identity, -- used in exports instead of the code
  add column if not exists hand       text,
  add column if not exists style      text,
  add column if not exists tool       text,
  add column if not exists written    int not null default 0,
  add column if not exists updated_at timestamptz not null default now();
alter table public.samples alter column strokes drop not null;
alter table public.samples
  add column if not exists client_id       uuid,   -- made on the device, so a repeated upload is stored once
  add column if not exists ink             bytea,  -- packed strokes, see ink.js
  add column if not exists points          int,
  add column if not exists source          text,   -- word, corpus, made, symbols or anchor
  add column if not exists doubtful        boolean not null default false,
  add column if not exists consent_version text;

create unique index if not exists sessions_writer_no_idx on public.sessions (writer_no);
create unique index if not exists samples_client_idx on public.samples (client_id);
create index if not exists samples_session_idx on public.samples (session_id);

alter table public.sessions enable row level security;
alter table public.samples  enable row level security;
-- No policies on purpose: the public key gets no direct table access at all.
revoke all on public.sessions, public.samples from anon, authenticated;

-- Everything in this schema is out of reach of the API.
create schema if not exists collector;
revoke all on schema collector from public, anon, authenticated;

create table if not exists collector.totals (language text primary key, samples bigint not null default 0);
create table if not exists collector.salts  (day date primary key, salt text not null);
create table if not exists collector.visits (
  day date not null, who text not null, writers int not null default 0, samples int not null default 0,
  primary key (day, who)
);

-- Keeps the counters right for every way samples come and go, also when a writer is deleted.
create or replace function collector.count_added() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into collector.totals as t (language, samples)
    select language, count(*) from added group by language order by language
    on conflict (language) do update set samples = t.samples + excluded.samples;
  update public.sessions s set written = s.written + a.n
    from (select session_id, count(*) n from added group by session_id) a where s.id = a.session_id;
  return null;
end $$;
create or replace function collector.count_removed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update collector.totals t set samples = t.samples - r.n
    from (select language, count(*) n from removed group by language) r where t.language = r.language;
  update public.sessions s set written = s.written - r.n
    from (select session_id, count(*) n from removed group by session_id) r where s.id = r.session_id;
  return null;
end $$;
drop trigger if exists count_added on public.samples;
drop trigger if exists count_removed on public.samples;
create trigger count_added after insert on public.samples
  referencing new table as added for each statement execute function collector.count_added();
create trigger count_removed after delete on public.samples
  referencing old table as removed for each statement execute function collector.count_removed();

-- Count what is there already.
lock table public.samples in share row exclusive mode;
delete from collector.totals;
insert into collector.totals (language, samples) select language, count(*) from public.samples group by language;
update public.sessions s set written = c.n
  from (select x.id, count(m.id) n from public.sessions x left join public.samples m on m.session_id = x.id group by x.id) c
  where s.id = c.id and s.written <> c.n;

-- Limits per network address and day. The address itself is never stored, only a hash with a random salt that is
-- thrown away with the counts after a day. Without an address in the request nothing is limited.
create or replace function collector.visit(p_writers int, p_samples int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  headers json := nullif(current_setting('request.headers', true), '')::json;
  address text := coalesce(headers ->> 'cf-connecting-ip', split_part(headers ->> 'x-forwarded-for', ',', 1));
  today date := (now() at time zone 'utc')::date;
  secret text;
  seen collector.visits;
begin
  if pg_catalog.pg_database_size(pg_catalog.current_database()) > 450 * 1024 * 1024 then
    raise sqlstate 'PT507' using message = 'storage full';
  end if;
  if coalesce(trim(address), '') = '' then return; end if;
  begin
    -- One household or phone gets a whole /64 of IPv6 addresses.
    if family(address::inet) = 6 then address := network(set_masklen(address::inet, 64))::text; end if;
  exception when others then null;
  end;
  insert into collector.salts values (today, gen_random_uuid()::text || gen_random_uuid()::text) on conflict do nothing;
  if found then
    delete from collector.visits where day < today;
    delete from collector.salts where day < today;
  end if;
  select salt into secret from collector.salts where day = today;
  insert into collector.visits as v values
    (today, encode(sha256(convert_to(secret || address, 'UTF8')), 'hex'), p_writers, p_samples)
    on conflict (day, who) do update set writers = v.writers + excluded.writers, samples = v.samples + excluded.samples
    returning * into seen;
  if seen.writers > 100 or seen.samples > 5000 then
    raise sqlstate 'PT429' using message = 'too many today';
  end if;
end $$;

-- ===== What visitors can call =====

-- Starts a writer, or changes what they told us. The answer about the public dataset counts for all their samples.
create or replace function public.save_writer(
  p_code uuid, p_consent_version text, p_public boolean, p_hand text, p_style text, p_tool text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_code is null or p_public is null or coalesce(length(p_consent_version), 0) not between 1 and 32
     or p_hand not in ('right', 'left', 'both')
     or p_style not in ('print', 'cursive', 'mixed')
     or p_tool not in ('apple-pencil', 's-pen', 'other-pen', 'finger', 'mouse') then
    raise exception 'invalid writer';
  end if;
  update public.sessions set consent_version = p_consent_version, consent_public = p_public,
    hand = p_hand, style = p_style, tool = p_tool, updated_at = now() where id = p_code;
  if found then return; end if;
  perform collector.visit(1, 0);
  insert into public.sessions (id, consent_version, consent_public, mode, hand, style, tool)
    values (p_code, p_consent_version, p_public, 'v2', p_hand, p_style, p_tool) on conflict (id) do nothing;
end $$;

create or replace function public.submit_ink(
  p_code uuid, p_id uuid, p_prompt text, p_kind text, p_source text, p_lang text, p_ink text, p_points int,
  p_width int, p_height int, p_dpr real, p_input text, p_doubtful boolean
) returns void
language plpgsql security definer set search_path = '' as $$
declare
  writer public.sessions;
  packed bytea;
begin
  select * into writer from public.sessions where id = p_code;
  if not found then raise sqlstate 'PT404' using message = 'unknown writer'; end if;
  if p_id is null or coalesce(length(p_prompt), 0) not between 1 and 200
     or p_kind is null or p_kind not in ('word', 'phrase')
     or p_source is null or p_source not in ('word', 'corpus', 'made', 'symbols', 'anchor')
     or p_lang is null or p_lang !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$'
     or p_points is null or p_points not between 1 and 30000
     or p_width is null or p_width not between 50 and 8000 or p_height is null or p_height not between 50 and 8000
     or p_input is null or p_input not in ('pen', 'touch', 'mouse')
     or coalesce(length(p_ink), 0) not between 4 and 160000 then
    raise exception 'invalid sample';
  end if;
  packed := decode(p_ink, 'base64');
  if get_byte(packed, 0) not in (1, 2) then raise exception 'invalid sample'; end if;
  if exists (select 1 from public.samples where client_id = p_id) then return; end if;
  if writer.written >= 5000 then raise sqlstate 'PT429' using message = 'writer limit'; end if;
  perform collector.visit(0, 1);
  insert into public.samples (session_id, client_id, prompt, kind, source, language, ink, points, width, height, dpr,
      input_type, doubtful, consent_version)
    values (p_code, p_id, p_prompt, p_kind, p_source, p_lang, packed, p_points, p_width, p_height, p_dpr,
      p_input, coalesce(p_doubtful, false), writer.consent_version)
    on conflict (client_id) do nothing;
end $$;

-- Deletes one sample that its writer found wrong. Whoever has the code and the id of the sample may do that.
create or replace function public.remove_sample(p_code uuid, p_id uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.samples where session_id = p_code and client_id = p_id;
$$;

-- Deletes a writer and everything they wrote. Whoever has the code may do that. Gives how many samples there were.
create or replace function public.delete_writer(p_code uuid) returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  select count(*) into n from public.samples where session_id = p_code;
  delete from public.sessions where id = p_code;
  if not found then return -1; end if;
  return n;
end $$;

-- The numbers on the start page.
create or replace function public.get_totals() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object(
    'writers', (select count(*) from public.sessions where written > 0),
    'samples', (select coalesce(sum(samples), 0) from collector.totals),
    'languages', (select coalesce(json_object_agg(language, samples), '{}'::json) from collector.totals where samples > 0));
$$;

revoke all on all functions in schema collector from public, anon, authenticated;
revoke all on function public.save_writer(uuid, text, boolean, text, text, text) from public, authenticated;
revoke all on function public.submit_ink(uuid, uuid, text, text, text, text, text, int, int, int, real, text, boolean) from public, authenticated;
revoke all on function public.remove_sample(uuid, uuid) from public, authenticated;
revoke all on function public.delete_writer(uuid) from public, authenticated;
revoke all on function public.get_totals() from public, authenticated;
grant execute on function public.save_writer(uuid, text, boolean, text, text, text) to anon;
grant execute on function public.submit_ink(uuid, uuid, text, text, text, text, text, int, int, int, real, text, boolean) to anon;
grant execute on function public.remove_sample(uuid, uuid) to anon;
grant execute on function public.delete_writer(uuid) to anon;
grant execute on function public.get_totals() to anon;

commit;
