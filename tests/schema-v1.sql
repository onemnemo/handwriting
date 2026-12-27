-- Handwriting collection: Supabase (Postgres) schema
-- Run this once in the Supabase SQL editor.
-- Visitors can only call the two functions below. They cannot read, change or delete anything.

create table if not exists public.sessions (
  id               uuid primary key,              -- the contribution code shown to the contributor
  consent_version  text        not null,
  consent_public   boolean     not null default false,  -- optional "public dataset" checkbox
  mode             text        not null,          -- "10", "25", "50" or "endless"
  created_at       timestamptz not null default now()
);

create table if not exists public.samples (
  id          bigint generated always as identity primary key,
  session_id  uuid        not null references public.sessions(id) on delete cascade,
  prompt      text        not null,               -- the word or sentence they were asked to write
  kind        text        not null default 'word',-- word or phrase
  language    text        not null default 'en',  -- language code of the prompt (en, de, pl, nb, zh, ...)
  strokes     jsonb       not null,               -- [[[x, y, t_ms, pressure], ...], ...]
  width       int         not null,               -- drawing area in CSS pixels
  height      int         not null,
  dpr         real,
  input_type  text,                               -- pen, touch or mouse
  created_at  timestamptz not null default now()
);

-- If you already ran an older version of this file:
alter table public.samples add column if not exists language text not null default 'en';
alter table public.samples add column if not exists kind text not null default 'word';
drop function if exists public.submit_sample(uuid, text, text, jsonb, int, int, real, text);
drop function if exists public.submit_sample(uuid, text, jsonb, int, int, real, text);

create index if not exists samples_session_idx on public.samples (session_id);
create index if not exists samples_language_idx on public.samples (language);

alter table public.sessions enable row level security;
alter table public.samples  enable row level security;
-- No policies on purpose: the public key gets no direct table access at all.
revoke all on public.sessions, public.samples from anon, authenticated;

create or replace function public.start_session(
  p_id uuid, p_consent_version text, p_public_ok boolean, p_mode text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_id is null or length(p_consent_version) > 32 or length(p_mode) > 16 then
    raise exception 'invalid session';
  end if;
  insert into sessions (id, consent_version, consent_public, mode)
  values (p_id, p_consent_version, coalesce(p_public_ok, false), p_mode)
  on conflict (id) do nothing;
end $$;

create or replace function public.submit_sample(
  p_session uuid, p_prompt text, p_kind text, p_lang text, p_strokes jsonb,
  p_width int, p_height int, p_dpr real, p_input text
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from sessions where id = p_session) then
    raise exception 'unknown session';
  end if;
  if p_prompt is null or length(p_prompt) = 0 or length(p_prompt) > 200 then
    raise exception 'invalid prompt';
  end if;
  if p_kind is null or p_kind not in ('word', 'phrase') then
    raise exception 'invalid kind';
  end if;
  if p_lang is null or p_lang !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$' then
    raise exception 'invalid language';
  end if;
  if jsonb_typeof(p_strokes) <> 'array'
     or jsonb_array_length(p_strokes) = 0
     or jsonb_array_length(p_strokes) > 300
     or pg_column_size(p_strokes) > 400000 then
    raise exception 'invalid strokes';
  end if;
  if p_width not between 50 and 8000 or p_height not between 50 and 8000 then
    raise exception 'invalid size';
  end if;
  if p_input is not null and p_input not in ('pen', 'touch', 'mouse') then
    raise exception 'invalid input type';
  end if;
  if (select count(*) from samples where session_id = p_session) >= 5000 then
    raise exception 'session limit reached';
  end if;
  insert into samples (session_id, prompt, kind, language, strokes, width, height, dpr, input_type)
  values (p_session, p_prompt, p_kind, p_lang, p_strokes, p_width, p_height, p_dpr, p_input);
end $$;

revoke all on function public.start_session(uuid, text, boolean, text) from public;
revoke all on function public.submit_sample(uuid, text, text, text, jsonb, int, int, real, text) from public;
grant execute on function public.start_session(uuid, text, boolean, text) to anon;
grant execute on function public.submit_sample(uuid, text, text, text, jsonb, int, int, real, text) to anon;
