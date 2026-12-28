-- Dogs that live with Jaime: their hikes always start and end at Jaime's house,
-- as if they were always boarding. Set per dog on the client page.
alter table dogs add column lives_at_jaimes boolean not null default false;

-- A dog that lives at Jaime's is picked up from and dropped back there on every
-- hike, however the hike was made or changed (weekly setup, one-off adds, the
-- end of a boarding stay).
create function keep_resident_hikes_at_jaimes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.type = 'hike' and exists (select 1 from dogs where id = new.dog_id and lives_at_jaimes) then
    new.pickup_at_jaimes := true;
    new.dropoff_at_jaimes := true;
  end if;
  return new;
end;
$$;

create trigger schedule_entries_resident_hikes
  before insert or update of dog_id, type, pickup_at_jaimes, dropoff_at_jaimes on schedule_entries
  for each row execute function keep_resident_hikes_at_jaimes();

-- Turning the setting on or off updates hikes already scheduled from today on
-- that haven't happened yet; past hikes keep what they had. Turning it off
-- leaves a boarding stay's hikes alone.
create function apply_lives_at_jaimes()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update schedule_entries
  set pickup_at_jaimes = new.lives_at_jaimes, dropoff_at_jaimes = new.lives_at_jaimes, updated_at = now()
  where dog_id = new.id and type = 'hike' and pickup_status = 'pending' and cancelled = false
    and check_in_date >= current_date
    and (new.lives_at_jaimes or boarding_entry_id is null);
  return null;
end;
$$;

create trigger dogs_apply_lives_at_jaimes
  after update of lives_at_jaimes on dogs
  for each row when (old.lives_at_jaimes is distinct from new.lives_at_jaimes)
  execute function apply_lives_at_jaimes();

-- Larry and Maude live with Jaime. Matched as a pair in one household, so a
-- client's dog that happens to share a name isn't included.
update dogs d
set lives_at_jaimes = true
where lower(btrim(d.name)) in ('larry', 'maude')
  and exists (select 1 from dogs x where x.client_id = d.client_id and lower(btrim(x.name)) = 'larry')
  and exists (select 1 from dogs x where x.client_id = d.client_id and lower(btrim(x.name)) = 'maude');

-- Shows who was switched on: this should list Larry and Maude.
select name, lives_at_jaimes from dogs where lives_at_jaimes order by name;
