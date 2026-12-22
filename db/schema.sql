-- Demo schema: a sauna and spa supplier with a warehouse and a showroom.
create table if not exists products (
  sku            text primary key,
  name           text not null,
  category       text not null,
  supplier       text not null,
  reorder_point  integer not null default 0,
  unit_cost      numeric(10,2) not null,
  active         boolean not null default true
);

create table if not exists inventory (
  sku        text not null references products(sku),
  warehouse  text not null,
  on_hand    integer not null default 0,
  reserved   integer not null default 0,
  primary key (sku, warehouse)
);

create table if not exists purchase_orders (
  po_id          text primary key,
  sku            text not null references products(sku),
  qty            integer not null check (qty > 0),
  status         text not null check (status in ('open', 'received', 'cancelled')),
  expected_date  date
);

-- sku is deliberately not a foreign key: orders arrive from outside systems,
-- and an unknown SKU should be recorded and flagged, not rejected by the database.
create table if not exists orders (
  order_id        text primary key,
  channel         text not null,
  customer_email  text not null,
  sku             text not null,
  qty             integer not null check (qty > 0),
  status          text not null default 'received',
  warehouse       text,
  created_at      timestamptz not null default now()
);

create table if not exists stock_alerts (
  id          serial primary key,
  kind        text not null,          -- reorder | backorder | needs_review
  sku         text,
  order_id    text,
  message     text not null,
  created_at  timestamptz not null default now()
);

create table if not exists workflow_errors (
  id          serial primary key,
  workflow    text,
  node        text,
  message     text,
  execution   text,
  created_at  timestamptz not null default now()
);

create table if not exists data_check_runs (
  id          serial primary key,
  run_at      timestamptz not null default now(),
  issue_count integer not null,
  issues      jsonb not null
);
