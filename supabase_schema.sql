-- =====================================================================
-- HADIRFACE - SKEMA DATABASE SUPABASE (POSTGRESQL + RLS + SERVER TIME)
-- Salin seluruh isi file ini dan jalankan di Supabase SQL Editor.
-- =====================================================================

-- 1. Tabel Profil Karyawan & Descriptor Wajah Biometrik
create table if not exists public.employee_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (char_length(full_name) between 1 and 80),
  email text not null default '' check (char_length(email) <= 120),
  employee_code text not null default '' check (char_length(employee_code) <= 32),
  department text not null default '' check (char_length(department) <= 60),
  face_enrolled boolean not null default false,
  face_descriptor double precision[] not null default '{}',
  face_descriptor_version integer not null default 1 check (face_descriptor_version between 1 and 10),
  shift_start_hour integer not null default 8 check (shift_start_hour between 0 and 23),
  shift_start_minute integer not null default 0 check (shift_start_minute between 0 and 59),
  shift_end_hour integer not null default 17 check (shift_end_hour between 0 and 23),
  shift_end_minute integer not null default 0 check (shift_end_minute between 0 and 59),
  face_updated_at timestamptz null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint face_descriptor_max_len check (coalesce(array_length(face_descriptor, 1), 0) <= 400)
);

-- 2. Tabel Catatan Absensi Harian (Masuk & Pulang Terverifikasi Wajah)
create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  date_key text not null check (date_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  employee_name text not null check (char_length(employee_name) between 1 and 80),
  status text not null default 'CHECKED_IN' check (status in ('CHECKED_IN', 'COMPLETED')),
  check_in_at timestamptz not null default now(),
  check_in_confidence double precision not null check (check_in_confidence between 0 and 100),
  check_in_note text not null default '' check (char_length(check_in_note) <= 160),
  late_minutes integer not null default 0 check (late_minutes between 0 and 1440),
  check_out_at timestamptz null,
  check_out_confidence double precision null check (check_out_confidence is null or (check_out_confidence between 0 and 100)),
  check_out_note text not null default '' check (char_length(check_out_note) <= 160),
  work_duration_minutes integer not null default 0 check (work_duration_minutes between 0 and 1440),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint unique_user_date unique (user_id, date_key)
);

alter table public.attendance_records
  add column if not exists check_in_latitude double precision,
  add column if not exists check_in_longitude double precision,
  add column if not exists check_in_location_accuracy double precision,
  add column if not exists check_out_latitude double precision,
  add column if not exists check_out_longitude double precision,
  add column if not exists check_out_location_accuracy double precision;

comment on column public.attendance_records.check_in_latitude is
  'Koordinat GPS karyawan saat absensi datang.';
comment on column public.attendance_records.check_out_latitude is
  'Koordinat GPS karyawan saat absensi pulang.';

comment on table public.attendance_records is
  'Catatan absensi harian. Waktu datang/pulang disimpan sebagai timestamptz dari waktu server Supabase.';
comment on column public.attendance_records.check_in_at is
  'WAKTU DATANG: otomatis diisi now() oleh trigger server saat absensi masuk.';
comment on column public.attendance_records.check_out_at is
  'WAKTU PULANG: otomatis diisi now() oleh trigger server saat status menjadi COMPLETED.';

alter table public.attendance_records
  alter column check_in_at set default now();

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'attendance_status_time_consistency'
      and conrelid = 'public.attendance_records'::regclass
  ) then
    alter table public.attendance_records
      add constraint attendance_status_time_consistency
      check (
        (status = 'CHECKED_IN' and check_out_at is null)
        or
        (status = 'COMPLETED' and check_out_at is not null)
      );
  end if;
end $$;

-- Buat profil otomatis saat akun Supabase Auth berhasil didaftarkan.
create or replace function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.employee_profiles (
    user_id,
    full_name,
    email,
    face_enrolled,
    face_descriptor
  )
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)), 80),
    coalesce(new.email, ''),
    false,
    '{}'::double precision[]
  )
  on conflict (user_id) do update
  set
    full_name = case
      when public.employee_profiles.full_name = '' then excluded.full_name
      else public.employee_profiles.full_name
    end,
    email = excluded.email,
    updated_at = now();
  return new;
end;
$$;

revoke all on function public.handle_new_auth_user() from public;
grant execute on function public.handle_new_auth_user() to authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_auth_user();

insert into public.employee_profiles (
  user_id,
  full_name,
  email,
  face_enrolled,
  face_descriptor
)
select
  u.id,
  left(coalesce(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)), 80),
  coalesce(u.email, ''),
  false,
  '{}'::double precision[]
from auth.users u
where not exists (
  select 1
  from public.employee_profiles p
  where p.user_id = u.id
)
on conflict (user_id) do nothing;

create index if not exists idx_attendance_user_date
  on public.attendance_records (user_id, date_key desc);

-- 3. Trigger Server-Side Timestamp & Penguncian Status COMPLETED
create or replace function public.handle_profile_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.user_id := old.user_id;
  new.created_at := old.created_at;
  new.updated_at := now();
  if new.face_enrolled is true and (
    new.face_descriptor is distinct from old.face_descriptor or
    old.face_enrolled is false
  ) then
    new.face_updated_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists trg_employee_profiles_update on public.employee_profiles;
create trigger trg_employee_profiles_update
before update on public.employee_profiles
for each row execute function public.handle_profile_update();

create or replace function public.handle_attendance_insert()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.check_in_latitude is null or new.check_in_longitude is null then
    raise exception 'Lokasi GPS wajib diisi untuk absensi datang.';
  end if;
  if (
    6371000 * 2 * asin(
      sqrt(
        sin(radians(new.check_in_latitude - (-6.9884131)) / 2) ^ 2 +
        cos(radians(-6.9884131)) * cos(radians(new.check_in_latitude)) *
        sin(radians(new.check_in_longitude - 110.3822467) / 2) ^ 2
      )
    )
  ) > 100 then
    raise exception 'Absensi datang hanya diperbolehkan dalam radius 100 meter dari Boai TCM Health.';
  end if;
  new.status := 'CHECKED_IN';
  new.check_in_at := now();
  new.check_out_at := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_attendance_insert on public.attendance_records;
create trigger trg_attendance_insert
before insert on public.attendance_records
for each row execute function public.handle_attendance_insert();

create or replace function public.handle_attendance_update()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.status = 'COMPLETED' then
    raise exception 'Catatan absensi yang sudah selesai tidak dapat diubah.';
  end if;
  if new.status <> 'COMPLETED' then
    raise exception 'Pembaruan hanya diizinkan untuk menyelesaikan absen pulang.';
  end if;
  if new.check_out_latitude is null or new.check_out_longitude is null then
    raise exception 'Lokasi GPS wajib diisi untuk absensi pulang.';
  end if;
  if (
    6371000 * 2 * asin(
      sqrt(
        sin(radians(new.check_out_latitude - (-6.9884131)) / 2) ^ 2 +
        cos(radians(-6.9884131)) * cos(radians(new.check_out_latitude)) *
        sin(radians(new.check_out_longitude - 110.3822467) / 2) ^ 2
      )
    )
  ) > 100 then
    raise exception 'Absensi pulang hanya diperbolehkan dalam radius 100 meter dari Boai TCM Health.';
  end if;
  new.user_id := old.user_id;
  new.date_key := old.date_key;
  new.check_in_at := old.check_in_at;
  new.check_in_confidence := old.check_in_confidence;
  new.check_in_note := old.check_in_note;
  new.late_minutes := old.late_minutes;
  new.created_at := old.created_at;
  new.check_out_at := now();
  new.work_duration_minutes := greatest(0, least(1440, floor(extract(epoch from (now() - old.check_in_at)) / 60)::integer));
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_attendance_update on public.attendance_records;
create trigger trg_attendance_update
before update on public.attendance_records
for each row execute function public.handle_attendance_update();

-- 4. Row Level Security (RLS) - Isolasi Data Per Karyawan
alter table public.employee_profiles enable row level security;
alter table public.attendance_records enable row level security;

-- Role admin aplikasi. Tambahkan user admin ke tabel ini setelah akun Auth dibuat.
create table if not exists public.app_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.app_admins enable row level security;

drop policy if exists "app_admins_select_self" on public.app_admins;
create policy "app_admins_select_self"
  on public.app_admins for select
  using (auth.uid() = user_id);

create or replace function public.is_app_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.app_admins
    where user_id = auth.uid()
  );
$$;

revoke all on function public.is_app_admin() from public;
grant execute on function public.is_app_admin() to authenticated;

drop policy if exists "attendance_admin_select_all" on public.attendance_records;
create policy "attendance_admin_select_all"
  on public.attendance_records for select
  using (public.is_app_admin());

drop policy if exists "profiles_admin_select_all" on public.employee_profiles;
create policy "profiles_admin_select_all"
  on public.employee_profiles for select
  using (public.is_app_admin());

drop policy if exists "profiles_admin_update_all" on public.employee_profiles;
create policy "profiles_admin_update_all"
  on public.employee_profiles for update
  using (public.is_app_admin())
  with check (public.is_app_admin());

grant select on public.app_admins to authenticated;
grant select on public.employee_profiles to authenticated;
grant select on public.attendance_records to authenticated;

insert into public.app_admins (user_id)
select id
from auth.users
where lower(email) = 'admin@boaitcm.com'
on conflict (user_id) do nothing;

drop policy if exists "profiles_select_own" on public.employee_profiles;
create policy "profiles_select_own"
  on public.employee_profiles for select
  using (auth.uid() = user_id);

drop policy if exists "profiles_insert_own" on public.employee_profiles;
create policy "profiles_insert_own"
  on public.employee_profiles for insert
  with check (auth.uid() = user_id);

drop policy if exists "profiles_update_own" on public.employee_profiles;
create policy "profiles_update_own"
  on public.employee_profiles for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists "attendance_select_own" on public.attendance_records;
create policy "attendance_select_own"
  on public.attendance_records for select
  using (auth.uid() = user_id);

drop policy if exists "attendance_insert_own" on public.attendance_records;
create policy "attendance_insert_own"
  on public.attendance_records for insert
  with check (auth.uid() = user_id and status = 'CHECKED_IN');

drop policy if exists "attendance_update_own_open" on public.attendance_records;
create policy "attendance_update_own_open"
  on public.attendance_records for update
  using (auth.uid() = user_id and status = 'CHECKED_IN')
  with check (auth.uid() = user_id and status = 'COMPLETED');

-- Hak akses eksplisit untuk pengguna yang sudah login (tanpa izin hapus absensi)
grant usage on schema public to authenticated;
grant select, insert, update on public.employee_profiles to authenticated;
grant select, insert, update on public.attendance_records to authenticated;
revoke delete on public.attendance_records from anon, authenticated;

-- Aktifkan sinkronisasi real-time antara Website & Android APK
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'attendance_records'
  ) then
    alter publication supabase_realtime add table public.attendance_records;
  end if;
end $$;


