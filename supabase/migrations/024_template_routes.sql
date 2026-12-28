-- Template Routes: the weekly defaults now have their own page. Each day's
-- routes are set up from the template, and changes on the Routes page are for
-- that one day only (they used to become the new weekly default).

-- Who usually drives each route on each weekday. With each dog's usual route
-- and place in line (dog_weekly_pattern.default_*), this is the weekly template
-- every day's routes are set up from. Edited on the Template Routes page.
create table template_routes (
  day_of_week int not null check (day_of_week between 0 and 6),
  route_number int not null check (route_number between 1 and 3),
  employee_id uuid references employees (id) on delete set null,
  primary key (day_of_week, route_number)
);

alter table template_routes enable row level security;
create policy "template_routes_select_authenticated" on template_routes for select
  using (auth.role() = 'authenticated');

alter table routes add column driver_override boolean not null default false;
alter table schedule_entries add column pickup_override boolean not null default false;
alter table schedule_entries add column dropoff_override boolean not null default false;

-- The template starts out as what each weekday would have begun with next
-- time: the dogs' saved routes and order (already stored), plus the drivers
-- from the latest day set up for that weekday.
insert into template_routes (day_of_week, route_number, employee_id)
select extract(dow from r.date)::int, r.route_number, r.employee_id
from routes r
where r.date = (select max(x.date) from routes x where extract(dow from x.date) = extract(dow from r.date));

-- Upcoming days already set up differently keep their differences.
update routes r
set driver_override = true
from template_routes t
where r.date >= current_date and t.day_of_week = extract(dow from r.date) and t.route_number = r.route_number
  and r.employee_id is distinct from t.employee_id;

update schedule_entries se
set pickup_override = true
from routes r, dog_weekly_pattern dwp
where se.pickup_route_id = r.id and r.date >= current_date
  and dwp.dog_id = se.dog_id and dwp.day_of_week = extract(dow from r.date)
  and dwp.default_route_number is distinct from r.route_number;

update schedule_entries se
set dropoff_override = true
from routes r, dog_weekly_pattern dwp
where se.dropoff_route_id = r.id and r.date >= current_date
  and dwp.dog_id = se.dog_id and dwp.day_of_week = extract(dow from r.date)
  and dwp.default_dropoff_route_number is distinct from r.route_number;

-- Routes page changes no longer write weekly defaults.
drop function save_route_as_default(uuid, text);
drop function clear_default_route(uuid, int, text);
drop function carry_routes_forward(date, text);
drop function set_default_route(uuid, int, int);

-- Sets up a day from the template: creates its routes with their usual drivers,
-- then places each regular dog that isn't on a route yet. Safe to call
-- repeatedly: it only fills in blanks, and skips anything admin changed for
-- just that day (the *_override flags), including a dog taken off a route.
-- Days gone by are left as they were.
create or replace function apply_default_routes_for_date(p_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dow int := extract(dow from p_date);
  v_entry record;
  v_route_id uuid;
  v_next_order int;
begin
  if auth.role() <> 'authenticated' then
    raise exception 'Not signed in';
  end if;

  -- A day of slack so an evening in US time (already tomorrow in UTC) still counts as today.
  if p_date < current_date - 1 then
    return;
  end if;

  insert into routes (date, route_number, employee_id)
  select p_date, n, t.employee_id
  from generate_series(1, 3) n
  left join template_routes t on t.day_of_week = v_dow and t.route_number = n
  where t.employee_id is not null
    or exists (
      select 1 from dog_weekly_pattern dwp
      where dwp.day_of_week = v_dow and n in (dwp.default_route_number, dwp.default_dropoff_route_number)
    )
  on conflict (date, route_number) do nothing;

  for v_entry in
    select se.id, dwp.default_route_number as route_number, dwp.default_pickup_order as default_order
    from schedule_entries se
    join dog_weekly_pattern dwp on dwp.dog_id = se.dog_id and dwp.day_of_week = v_dow
    where se.type = 'hike'
      and se.check_in_date = p_date
      and se.cancelled = false
      and se.pickup_route_id is null
      and not se.pickup_override
      and dwp.default_route_number is not null
    order by dwp.default_pickup_order nulls last, se.created_at
  loop
    v_route_id := null;
    select id into v_route_id from routes where date = p_date and route_number = v_entry.route_number;
    if v_route_id is not null then
      if v_entry.default_order is not null then
        v_next_order := v_entry.default_order;
      else
        select coalesce(max(pickup_route_order) + 1, 0) into v_next_order
        from schedule_entries where pickup_route_id = v_route_id;
      end if;
      update schedule_entries set pickup_route_id = v_route_id, pickup_route_order = v_next_order
      where id = v_entry.id;
    end if;
  end loop;

  for v_entry in
    select se.id, dwp.default_dropoff_route_number as route_number, dwp.default_dropoff_order as default_order
    from schedule_entries se
    join dog_weekly_pattern dwp on dwp.dog_id = se.dog_id and dwp.day_of_week = v_dow
    where se.type = 'hike'
      and se.check_out_date = p_date
      and se.cancelled = false
      and se.late_pickup_by_owner = false
      and se.dropoff_route_id is null
      and not se.dropoff_override
      and dwp.default_dropoff_route_number is not null
    order by dwp.default_dropoff_order nulls last, se.created_at
  loop
    v_route_id := null;
    select id into v_route_id from routes where date = p_date and route_number = v_entry.route_number;
    if v_route_id is not null then
      if v_entry.default_order is not null then
        v_next_order := v_entry.default_order;
      else
        select coalesce(max(dropoff_route_order) + 1, 0) into v_next_order
        from schedule_entries where dropoff_route_id = v_route_id;
      end if;
      update schedule_entries set dropoff_route_id = v_route_id, dropoff_route_order = v_next_order
      where id = v_entry.id;
    end if;
  end loop;
end;
$$;

-- Brings days already set up from p_from on in line with a weekday's template,
-- leaving one-day changes alone, and any day where a route has started.
-- Internal: callers check permissions.
create function reapply_template(p_day_of_week int, p_from date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_date date;
begin
  for v_date in
    select date from routes
    where date >= p_from and extract(dow from date) = p_day_of_week
    group by date
    having bool_and(status = 'pending')
  loop
    update routes r
    set employee_id = t.employee_id
    from template_routes t
    where r.date = v_date and not r.driver_override
      and t.day_of_week = p_day_of_week and t.route_number = r.route_number;

    update schedule_entries se
    set pickup_route_id = null, pickup_route_order = null
    from routes r, dog_weekly_pattern dwp
    where se.pickup_route_id = r.id and r.date = v_date
      and se.type = 'hike' and se.pickup_status = 'pending' and not se.pickup_override
      and dwp.dog_id = se.dog_id and dwp.day_of_week = p_day_of_week;

    update schedule_entries se
    set dropoff_route_id = null, dropoff_route_order = null
    from routes r, dog_weekly_pattern dwp
    where se.dropoff_route_id = r.id and r.date = v_date
      and se.type = 'hike' and se.dropoff_status = 'pending' and not se.dropoff_override
      and dwp.dog_id = se.dog_id and dwp.day_of_week = p_day_of_week;

    perform apply_default_routes_for_date(v_date);
  end loop;
end;
$$;

revoke execute on function reapply_template(int, date) from public, anon, authenticated;

-- Sets a dog's template route (both pickup and dropoff) for a weekday, from
-- the Weekly Schedule page's per-day route picker. p_from: first day already
-- set up that should follow the change.
create function set_default_route(p_dog_id uuid, p_day_of_week int, p_route_number int, p_from date default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Only admin can set default routes';
  end if;

  insert into dog_weekly_pattern (dog_id, day_of_week, default_route_number, default_dropoff_route_number)
  values (p_dog_id, p_day_of_week, p_route_number, p_route_number)
  on conflict (dog_id, day_of_week)
  do update set default_route_number = excluded.default_route_number,
                default_dropoff_route_number = excluded.default_dropoff_route_number,
                default_pickup_order = null,
                default_dropoff_order = null;

  if p_from is not null then
    perform reapply_template(p_day_of_week, p_from);
  end if;
end;
$$;

grant execute on function set_default_route(uuid, int, int, date) to authenticated;

-- Template Routes page: puts these dogs, in this order, on a weekday's route
-- for pickups or dropoffs (p_route_number null takes them off). Only dogs that
-- hike on that weekday every week are on the template.
create function set_template_route(
  p_day_of_week int, p_field text, p_route_number int, p_dog_ids uuid[], p_from date
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Only admin can change template routes';
  end if;

  if p_field = 'pickup' then
    update dog_weekly_pattern dwp
    set default_route_number = p_route_number,
        default_pickup_order = case when p_route_number is not null then (d.pos - 1)::int end
    from unnest(p_dog_ids) with ordinality as d(dog_id, pos)
    where dwp.dog_id = d.dog_id and dwp.day_of_week = p_day_of_week;
  elsif p_field = 'dropoff' then
    update dog_weekly_pattern dwp
    set default_dropoff_route_number = p_route_number,
        default_dropoff_order = case when p_route_number is not null then (d.pos - 1)::int end
    from unnest(p_dog_ids) with ordinality as d(dog_id, pos)
    where dwp.dog_id = d.dog_id and dwp.day_of_week = p_day_of_week;
  else
    raise exception 'p_field must be pickup or dropoff';
  end if;

  perform reapply_template(p_day_of_week, p_from);
end;
$$;

grant execute on function set_template_route(int, text, int, uuid[], date) to authenticated;

-- Template Routes page: who usually drives a route on a weekday.
create function set_template_driver(p_day_of_week int, p_route_number int, p_employee_id uuid, p_from date)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Only admin can change template routes';
  end if;

  insert into template_routes (day_of_week, route_number, employee_id)
  values (p_day_of_week, p_route_number, p_employee_id)
  on conflict (day_of_week, route_number) do update set employee_id = excluded.employee_id;

  perform reapply_template(p_day_of_week, p_from);
end;
$$;

grant execute on function set_template_driver(int, int, uuid, date) to authenticated;

-- Routes page: who drives a route on one day (creating the route if needed).
-- The template and other weeks aren't affected.
create or replace function set_route_employee(p_date date, p_route_number int, p_employee_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_admin() then
    raise exception 'Only admin can assign routes';
  end if;

  insert into routes (date, route_number, employee_id, driver_override)
  values (p_date, p_route_number, p_employee_id, true)
  on conflict (date, route_number)
  do update set employee_id = excluded.employee_id, driver_override = true;
end;
$$;

grant execute on function set_route_employee(date, int, uuid) to authenticated;

-- Shows the drivers the template starts with.
select t.day_of_week, t.route_number, e.display_name as driver
from template_routes t left join employees e on e.id = t.employee_id
order by t.day_of_week, t.route_number;
