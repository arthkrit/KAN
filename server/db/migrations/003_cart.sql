-- ───────── cart ─────────
create table carts (
  id          bigint generated always as identity primary key,
  user_id     bigint not null unique references users(id) on delete cascade,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Top-level line: a product OR a bundle, qty = how many.
-- Child line (bundle pick): parent_item_id set, product_id set, qty = bags of that roast per ONE bundle.
create table cart_items (
  id              bigint generated always as identity primary key,
  cart_id         bigint not null references carts(id) on delete cascade,
  parent_item_id  bigint,
  product_id      bigint references products(id),
  bundle_id       bigint references bundles(id),
  qty             int    not null check (qty > 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (cart_id, id),
  foreign key (cart_id, parent_item_id) references cart_items (cart_id, id) on delete cascade,
  check (
    (parent_item_id is null     and num_nonnulls(product_id, bundle_id) = 1) or
    (parent_item_id is not null and product_id is not null and bundle_id is null)
  )
);
create index on cart_items (cart_id);
create index on cart_items (parent_item_id);

create trigger carts_updated before update on carts for each row execute function set_updated_at();
create trigger cart_items_updated before update on cart_items for each row execute function set_updated_at();
