-- Billing notes: things to bill a family for that aren't hikes or boarding
-- (grooming, a new leash, ...). Admin adds them by date from the dashboard;
-- they show under the family on the monthly report. Several per family per
-- day are fine. Admin only.
create table billing_notes (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references clients (id) on delete cascade,
  date date not null,
  note text not null check (btrim(note) <> ''),
  created_at timestamptz not null default now()
);

create index billing_notes_date_idx on billing_notes (date);

alter table billing_notes enable row level security;

create policy "billing_notes_admin_select" on billing_notes for select using (is_admin());
create policy "billing_notes_admin_insert" on billing_notes for insert with check (is_admin());
create policy "billing_notes_admin_update" on billing_notes for update using (is_admin()) with check (is_admin());
create policy "billing_notes_admin_delete" on billing_notes for delete using (is_admin());
