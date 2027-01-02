create table if not exists public.attendance_status_overrides (
  user_id uuid not null references auth.users(id) on delete cascade,
  date_key text not null check (date_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  status text not null check (status in ('HADIR', 'TIDAK_HADIR', 'LIBUR')),
  note text not null default '' check (char_length(note) <= 160),
  set_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, date_key)
);

create table if not exists public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  date_key text not null check (date_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  status text not null default 'PENDING' check (status in ('PENDING', 'APPROVED', 'REJECTED')),
  note text not null default '' check (char_length(note) <= 160),
  decided_by uuid null references auth.users(id),
  decided_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, date_key)
);

alter table public.leave_requests enable row level security;

drop policy if exists "leave_requests_own_select" on public.leave_requests;
create policy "leave_requests_own_select"
  on public.leave_requests for select
  using (auth.uid() = user_id or public.is_app_admin());

drop policy if exists "leave_requests_own_insert" on public.leave_requests;
create policy "leave_requests_own_insert"
  on public.leave_requests for insert
  with check (auth.uid() = user_id);

drop policy if exists "leave_requests_admin_update" on public.leave_requests;
create policy "leave_requests_admin_update"
  on public.leave_requests for update
  using (public.is_app_admin())
  with check (public.is_app_admin());

grant select, insert on public.leave_requests to authenticated;
grant update on public.leave_requests to authenticated;

create or replace function public.enforce_monthly_leave_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  leave_count integer;
begin
  if new.status <> 'LIBUR' then
    return new;
  end if;
  select count(*)
    into leave_count
  from public.attendance_status_overrides
  where user_id = new.user_id
    and status = 'LIBUR'
    and date_key like (substr(new.date_key, 1, 7) || '%')
    and date_key <> new.date_key;
  if leave_count >= 4 then
    raise exception 'Kuota libur bulanan maksimal 4 hari sudah tercapai.';
  end if;
  return new;
end;
$$;

drop trigger if exists attendance_status_leave_limit on public.attendance_status_overrides;
create trigger attendance_status_leave_limit
before insert or update on public.attendance_status_overrides
for each row execute function public.enforce_monthly_leave_limit();

alter table public.attendance_status_overrides enable row level security;

drop policy if exists "attendance_status_admin_all" on public.attendance_status_overrides;
create policy "attendance_status_admin_all"
  on public.attendance_status_overrides
  for all
  using (public.is_app_admin())
  with check (public.is_app_admin());

grant select, insert, update, delete on public.attendance_status_overrides to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'attendance_status_overrides'
  ) then
    alter publication supabase_realtime add table public.attendance_status_overrides;
  end if;
end $$;
