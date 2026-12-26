-- Run this once: Supabase dashboard > SQL Editor > New query > paste > Run.

create table public.goals (
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) <= 200),
  target_minor bigint not null default 0 check (target_minor >= 0),
  deadline date,
  created_at timestamptz not null default now()
);

create table public.recurring (
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('add','spend')),
  amount numeric not null check (amount > 0),
  currency text not null check (currency in ('GYD','USD')),
  note text not null default '',
  category text,
  frequency text not null check (frequency in ('weekly','biweekly','monthly')),
  anchor_day int not null check (anchor_day between 1 and 31),
  next_date date not null,
  auto boolean not null default true,   -- false = a bill you are reminded to pay
  wallet text check (wallet in ('cash','bank','mmg')),
  created_at timestamptz not null default now()
);

create table public.boxes (
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  name text not null check (char_length(name) <= 200),
  amount_minor bigint not null check (amount_minor > 0),
  frequency text not null check (frequency in ('weekly','biweekly','monthly')),
  members int not null check (members between 2 and 200),
  my_turn int not null check (my_turn between 1 and members),
  start_date date not null,
  paid_before int not null default 0 check (paid_before >= 0),
  drawn_before boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key,
  user_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('add','spend','save','withdraw','move','lend','collect','borrow','repay','box_pay','box_get','open')),
  amount_minor bigint not null check (amount_minor >= 0),   -- GYD cents
  orig_amount numeric not null,
  orig_currency text not null check (orig_currency in ('GYD','USD')),
  rate numeric not null,
  note text not null default '',
  category text,
  goal_id uuid references public.goals on delete cascade,
  recurring_id uuid references public.recurring on delete set null,
  parent_id uuid references public.transactions on delete cascade,  -- links auto-save to its income
  wallet text not null default 'cash' check (wallet in ('cash','bank','mmg')),
  to_wallet text check (to_wallet in ('cash','bank','mmg')),
  person text check (char_length(person) <= 200),
  box_id uuid references public.boxes on delete set null,
  is_bill boolean not null default false,
  occurred_on date not null,
  created_at timestamptz not null default now(),
  unique (recurring_id, occurred_on)
);

create table public.settings (
  user_id uuid primary key references auth.users on delete cascade,
  data jsonb not null default '{}'
);

-- Row Level Security: each signed-in person can only see and change their own rows.
alter table public.goals        enable row level security;
alter table public.recurring    enable row level security;
alter table public.transactions enable row level security;
alter table public.settings     enable row level security;
alter table public.boxes        enable row level security;

create policy own_rows on public.goals        for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on public.recurring    for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on public.transactions for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on public.boxes        for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy own_rows on public.settings     for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

revoke all on public.boxes, public.goals, public.recurring, public.transactions, public.settings from anon;
grant select, insert, update, delete on public.boxes, public.goals, public.recurring, public.transactions, public.settings to authenticated;

-- A harmless function the optional keep-awake job calls (returns 1, reads no data).
create function public.ping() returns int language sql stable as 'select 1';
grant execute on function public.ping() to anon;
