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
  ) > 10 then
    raise exception 'Absensi datang hanya diperbolehkan dalam radius 10 meter dari Boai TCM Health.';
  end if;

  new.status := 'CHECKED_IN';
  new.check_in_at := now();
  new.check_out_at := null;
  new.created_at := now();
  new.updated_at := now();
  return new;
end;
$$;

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
  ) > 10 then
    raise exception 'Absensi pulang hanya diperbolehkan dalam radius 10 meter dari Boai TCM Health.';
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
