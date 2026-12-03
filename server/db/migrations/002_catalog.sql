create table products (
  id             bigint generated always as identity primary key,
  sku            text    not null unique,
  slug           text    not null unique,
  name           text    not null,
  roast_level    text    not null check (roast_level in ('light','medium','dark')),
  tasting_notes  text,                                 -- "Jasmine • Citrus • Honey"
  description    text,
  weight_g       int     not null check (weight_g > 0),
  price_satang   int     not null check (price_satang >= 0),
  stock_qty      int     not null default 0 check (stock_qty >= 0),
  is_active      boolean not null default true,
  sort_order     int     not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table bundles (
  id                bigint generated always as identity primary key,
  slug              text    not null unique,
  name              text    not null,                  -- "3 Pack"
  pick_count        int     not null check (pick_count > 1),
  allow_duplicates  boolean not null default true,
  price_satang      int     not null check (price_satang >= 0),
  is_active         boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table bundle_options (                          -- which products may be picked in a bundle
  bundle_id   bigint not null references bundles(id)  on delete cascade,
  product_id  bigint not null references products(id) on delete restrict,
  primary key (bundle_id, product_id)
);

create trigger products_updated before update on products for each row execute function set_updated_at();
create trigger bundles_updated before update on bundles for each row execute function set_updated_at();
