-- Boarding at a sitter's house. A stay is at Jaime's by default, but any of
-- its days can be spent with a sitter (Lauren or Brenda) instead -- the whole
-- stay or just part of it. A day with a sitter has no hike: the dog's regular
-- hike that day is cancelled (reason 'boarding', linked to the stay so it
-- comes back if the day moves home again) and no stay hike is added.
--
-- One row per day the dog is away from Jaime's. No row = at Jaime's.
create table boarding_sitter_days (
  stay_id uuid not null references schedule_entries (id) on delete cascade,
  date date not null,
  sitter text not null check (btrim(sitter) <> ''),
  created_at timestamptz not null default now(),
  primary key (stay_id, date)
);

alter table boarding_sitter_days enable row level security;

-- Admin only; writes go through set_boarding_sitter_days.
create policy "boarding_sitter_days_select" on boarding_sitter_days for select
  using (is_admin());

-- Same as before, plus: a usual hike day the stay cancelled because the dog
-- was with a sitter is un-cancelled.
create or replace function clear_boarding_hikes(p_entry_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay schedule_entries%rowtype;
begin
  select * into v_stay from schedule_entries where id = p_entry_id and type = 'boarding';
  if not found then
    return;
  end if;

  update schedule_entries
  set cancelled = false, cancel_reason = null, updated_at = now()
  where dog_id = v_stay.dog_id and type = 'hike'
    and check_in_date in (v_stay.check_in_date, v_stay.check_out_date)
    and cancelled = true and cancel_reason = 'boarding';

  update schedule_entries se
  set pickup_at_jaimes = false, dropoff_at_jaimes = false, boarding_entry_id = null,
      cancelled = case when se.cancel_reason = 'boarding' then false else se.cancelled end,
      cancel_reason = case when se.cancel_reason = 'boarding' then null else se.cancel_reason end,
      updated_at = now()
  where se.boarding_entry_id = p_entry_id
    and se.pickup_status = 'pending'
    and exists (
      select 1 from dog_weekly_pattern dwp
      where dwp.dog_id = se.dog_id and dwp.day_of_week = extract(dow from se.check_in_date)
    );

  delete from schedule_entries
  where boarding_entry_id = p_entry_id and pickup_status = 'pending';
end;
$$;

-- Same as before, except a day with a sitter gets no hike: the dog's regular
-- hike that day (if any) is cancelled and taken off the routes.
create or replace function build_boarding_hikes(p_entry_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay schedule_entries%rowtype;
  v_day date;
  v_pickup_jaimes boolean;
  v_dropoff_jaimes boolean;
begin
  select * into v_stay from schedule_entries where id = p_entry_id and type = 'boarding' and cancelled = false;
  if not found then
    return;
  end if;

  v_day := v_stay.check_in_date;
  while v_day <= v_stay.check_out_date loop
    v_pickup_jaimes := v_day > v_stay.check_in_date;
    v_dropoff_jaimes := v_day < v_stay.check_out_date or v_stay.after_hours_dropoff;

    if exists (select 1 from boarding_sitter_days where stay_id = p_entry_id and date = v_day) then
      update schedule_entries
      set cancelled = true, cancel_reason = 'boarding', boarding_entry_id = p_entry_id,
          pickup_at_jaimes = false, dropoff_at_jaimes = false,
          pickup_route_id = null, pickup_route_order = null,
          dropoff_route_id = null, dropoff_route_order = null,
          updated_at = now()
      where dog_id = v_stay.dog_id and type = 'hike' and check_in_date = v_day
        and cancelled = false and pickup_status = 'pending';
    elsif not (v_day = v_stay.check_in_date and v_stay.after_hours_pickup) then
      update schedule_entries
      set pickup_at_jaimes = v_pickup_jaimes, dropoff_at_jaimes = v_dropoff_jaimes,
          boarding_entry_id = p_entry_id, updated_at = now()
      where dog_id = v_stay.dog_id and type = 'hike' and check_in_date = v_day and cancelled = false;

      insert into schedule_entries (
        dog_id, type, check_in_date, check_out_date, scheduled_pickup_date, scheduled_dropoff_date,
        pickup_at_jaimes, dropoff_at_jaimes, boarding_entry_id
      )
      select v_stay.dog_id, 'hike', v_day, v_day, v_day, v_day, v_pickup_jaimes, v_dropoff_jaimes, p_entry_id
      where not exists (
        select 1 from schedule_entries se
        where se.dog_id = v_stay.dog_id and se.type = 'hike' and se.check_in_date = v_day
      );
    end if;

    v_day := v_day + 1;
  end loop;
end;
$$;

-- Replaces which days of a stay are spent with a sitter, then rebuilds the
-- stay's hikes. p_dates[i] is with p_sitters[i]; days not listed are at
-- Jaime's. Days outside the stay are ignored.
create function set_boarding_sitter_days(p_entry_id uuid, p_dates date[], p_sitters text[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_stay schedule_entries%rowtype;
begin
  if not is_admin() then
    raise exception 'Only admin can manage boarding';
  end if;
  if coalesce(array_length(p_dates, 1), 0) <> coalesce(array_length(p_sitters, 1), 0) then
    raise exception 'Each day needs a sitter';
  end if;

  select * into v_stay from schedule_entries where id = p_entry_id and type = 'boarding';
  if not found then
    raise exception 'Boarding not found';
  end if;

  perform clear_boarding_hikes(p_entry_id);

  delete from boarding_sitter_days where stay_id = p_entry_id;
  insert into boarding_sitter_days (stay_id, date, sitter)
  select p_entry_id, d.date, btrim(d.sitter)
  from unnest(p_dates, p_sitters) as d(date, sitter)
  where d.date between v_stay.check_in_date and v_stay.check_out_date
  on conflict (stay_id, date) do update set sitter = excluded.sitter;

  perform build_boarding_hikes(p_entry_id);
end;
$$;

grant execute on function set_boarding_sitter_days(uuid, date[], text[]) to authenticated;

-- Same as before, plus sitter days that fall outside the new dates are dropped.
create or replace function change_boarding_dates(p_entry_id uuid, p_check_in date, p_check_out date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry schedule_entries%rowtype;
begin
  if not is_admin() then
    raise exception 'Only admin can manage boarding';
  end if;
  if p_check_out <= p_check_in then
    raise exception 'Check-out must be after check-in';
  end if;

  select * into v_entry from schedule_entries where id = p_entry_id and type = 'boarding';
  if not found then
    raise exception 'Boarding not found';
  end if;

  perform clear_boarding_hikes(p_entry_id);

  update schedule_entries
  set check_in_date = p_check_in,
      check_out_date = p_check_out,
      scheduled_pickup_date = p_check_in,
      scheduled_dropoff_date = p_check_out,
      updated_at = now()
  where id = p_entry_id;

  delete from boarding_sitter_days
  where stay_id = p_entry_id and (date < p_check_in or date > p_check_out);

  -- After-hours legs that were on the old check-in/out day follow it.
  update after_hours_transports set date = p_check_in
  where schedule_entry_id = p_entry_id and kind = 'pickup' and date = v_entry.check_in_date;
  update after_hours_transports set date = p_check_out
  where schedule_entry_id = p_entry_id and kind = 'dropoff' and date = v_entry.check_out_date;

  perform build_boarding_hikes(p_entry_id);
end;
$$;

-- Same as before, plus: undoing a hike that was cancelled because the dog was
-- with a sitter that day brings the dog back to Jaime's for that day.
create or replace function restore_hike(p_entry_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entry schedule_entries%rowtype;
  v_stay_id uuid;
begin
  if not is_admin() then
    raise exception 'Only admin can undo a cancellation';
  end if;

  update schedule_entries
  set cancelled = false, cancel_reason = null, late_cancel = false, updated_at = now()
  where id = p_entry_id and type = 'hike' and cancelled = true
  returning * into v_entry;
  if not found then
    raise exception 'Cancelled hike not found';
  end if;

  select id into v_stay_id
  from schedule_entries
  where type = 'boarding' and cancelled = false and dog_id = v_entry.dog_id
    and check_in_date <= v_entry.check_in_date and check_out_date >= v_entry.check_in_date
  limit 1;

  if v_stay_id is not null then
    delete from boarding_sitter_days where stay_id = v_stay_id and date = v_entry.check_in_date;
    perform clear_boarding_hikes(v_stay_id);
    perform build_boarding_hikes(v_stay_id);
  end if;
end;
$$;
