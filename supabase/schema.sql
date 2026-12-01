create table if not exists public.user_settings (
  device_id text primary key,
  user_level smallint not null default 1 check (user_level between 1 and 3),
  updated_at timestamptz not null default now()
);
create table if not exists public.user_favorites (
  device_id text not null,
  item_id text not null,
  created_at timestamptz not null default now(),
  primary key (device_id, item_id)
);
create index if not exists user_favorites_device_idx on public.user_favorites (device_id);
create table if not exists public.cakto_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null,
  order_id text,
  email text,
  customer_name text,
  amount numeric,
  status text not null default 'registrado',
  detail text,
  payload jsonb
);
create index if not exists cakto_events_order_event_idx on public.cakto_events (order_id, event);
create index if not exists cakto_events_email_idx on public.cakto_events (email);
alter table public.user_settings  enable row level security;
alter table public.user_favorites enable row level security;
alter table public.cakto_events   enable row level security;
drop policy if exists "settings_own_select" on public.user_settings;
drop policy if exists "settings_own_insert" on public.user_settings;
drop policy if exists "settings_own_update" on public.user_settings;
create policy "settings_own_select" on public.user_settings for select to authenticated using (device_id = 'usr_' || auth.uid()::text);
create policy "settings_own_insert" on public.user_settings for insert to authenticated with check (device_id = 'usr_' || auth.uid()::text);
create policy "settings_own_update" on public.user_settings for update to authenticated using (device_id = 'usr_' || auth.uid()::text) with check (device_id = 'usr_' || auth.uid()::text);
drop policy if exists "favorites_own_select" on public.user_favorites;
drop policy if exists "favorites_own_insert" on public.user_favorites;
drop policy if exists "favorites_own_delete" on public.user_favorites;
create policy "favorites_own_select" on public.user_favorites for select to authenticated using (device_id = 'usr_' || auth.uid()::text);
create policy "favorites_own_insert" on public.user_favorites for insert to authenticated with check (device_id = 'usr_' || auth.uid()::text);
create policy "favorites_own_delete" on public.user_favorites for delete to authenticated using (device_id = 'usr_' || auth.uid()::text);
grant select, insert, update on public.user_settings to authenticated;
grant select, insert, delete on public.user_favorites to authenticated;
revoke all on public.cakto_events from anon, authenticated;
