-- Reader Tracker schema. Run once in the Supabase SQL editor.

-- One profile per auth user; created automatically on signup.
create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  username   text not null unique check (username ~ '^[a-z0-9_]{3,24}$'),
  created_at timestamptz not null default now()
);

-- One row per series a user is reading.
create table public.entries (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  title      text not null check (length(title) between 1 and 200),
  chapter    numeric not null default 0 check (chapter >= 0),
  last_url   text,
  last_site  text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index entries_user_title on public.entries (user_id, lower(title));
create index entries_updated on public.entries (updated_at desc);

-- "On site X, URL slug Y means entry Z" — remembered after the first prompt.
create table public.entry_links (
  user_id  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  site     text not null,
  slug     text not null,
  entry_id uuid not null references public.entries(id) on delete cascade,
  primary key (user_id, site, slug)
);
create index entry_links_entry on public.entry_links (entry_id);

-- Create the profile from the username passed at signup.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, username)
  values (new.id, lower(new.raw_user_meta_data ->> 'username'));
  return new;
end $$;

revoke execute on function public.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep updated_at fresh.
create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end $$;

create trigger entries_touch
  before update on public.entries
  for each row execute function public.touch_updated_at();

-- Row Level Security: everyone logged in can SEE all progress (friends view),
-- but can only CHANGE their own.
alter table public.profiles    enable row level security;
alter table public.entries     enable row level security;
alter table public.entry_links enable row level security;

create policy "profiles are readable" on public.profiles
  for select to authenticated using (true);

create policy "entries are readable" on public.entries
  for select to authenticated using (true);
create policy "insert own entries" on public.entries
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "update own entries" on public.entries
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "delete own entries" on public.entries
  for delete to authenticated using (user_id = (select auth.uid()));

create policy "manage own links" on public.entry_links
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.entries e
                where e.id = entry_id and e.user_id = (select auth.uid()))
  );

-- Table privileges (new Supabase projects don't grant these by default).
-- Logged-out users get nothing; RLS above limits what logged-in users can touch.
revoke all on public.profiles, public.entries, public.entry_links from anon;
revoke truncate, references, trigger on public.profiles, public.entries, public.entry_links from authenticated;

grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.entries to authenticated;
grant select, insert, update, delete on public.entry_links to authenticated;

-- Keep-alive: pinged daily (GitHub Actions + extension alarm) so the free-tier
-- project isn't paused for inactivity. Reads no data.
create function public.ping() returns text
language sql stable set search_path = '' as $$ select 'pong'::text $$;

revoke execute on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
