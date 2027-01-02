-- Clarity calls booked in Cal ID, kept by the cal-booking function so that a
-- cancellation only moves a lead when the person has no other upcoming call.
-- No names or emails. RLS is on with no policies: only the service role reads it.
create table if not exists public.cal_bookings (
  phone text not null,
  starts_at timestamptz not null,
  uid text,
  status text not null default 'booked' check (status in ('booked', 'moved', 'cancelled')),
  updated_at timestamptz not null default now(),
  primary key (phone, starts_at)
);
create index if not exists cal_bookings_uid_idx on public.cal_bookings (uid);
alter table public.cal_bookings enable row level security;
revoke all on public.cal_bookings from anon, authenticated;
grant select, insert, update on public.cal_bookings to service_role;
