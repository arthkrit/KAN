-- ───────── orders ─────────
create table orders (
  id                 bigint generated always as identity primary key,
  order_no           text   not null unique,
  user_id            bigint not null references users(id) on delete restrict,
  status             text   not null default 'pending_payment' check (status in
                       ('pending_payment','paid','packing','shipped','delivered','cancelled','refunded')),
  subtotal_satang    int    not null check (subtotal_satang >= 0),
  discount_satang    int    not null default 0 check (discount_satang >= 0),
  shipping_satang    int    not null default 0 check (shipping_satang >= 0),
  total_satang       int    not null check (total_satang >= 0),
  -- shipping snapshot (copied from addresses at checkout)
  ship_name          text   not null,
  ship_phone         text   not null,
  ship_line1         text   not null,
  ship_line2         text,
  ship_subdistrict   text   not null,
  ship_district      text   not null,
  ship_province      text   not null,
  ship_postal_code   char(5) not null,
  customer_note      text,
  carrier            text,
  tracking_no        text,
  paid_at            timestamptz,
  shipped_at         timestamptz,
  delivered_at       timestamptz,
  cancelled_at       timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  check (total_satang = subtotal_satang - discount_satang + shipping_satang)
);
create index on orders (user_id, created_at desc);
create index on orders (status);

-- Same parent/child shape as cart_items. Child lines carry unit_price 0;
-- the bundle line carries the bundle price.
create table order_items (
  id                 bigint generated always as identity primary key,
  order_id           bigint not null references orders(id) on delete cascade,
  parent_item_id     bigint,
  product_id         bigint references products(id) on delete restrict,
  bundle_id          bigint references bundles(id)  on delete restrict,
  name_snapshot      text   not null,                  -- "Dark Roast 250 g" / "3 Pack"
  sku_snapshot       text,
  unit_price_satang  int    not null check (unit_price_satang >= 0),
  qty                int    not null check (qty > 0),
  line_total_satang  int    not null check (line_total_satang = unit_price_satang * qty),
  unique (order_id, id),
  foreign key (order_id, parent_item_id) references order_items (order_id, id) on delete cascade,
  check (
    (parent_item_id is null     and num_nonnulls(product_id, bundle_id) = 1) or
    (parent_item_id is not null and product_id is not null and bundle_id is null)
  )
);
create index on order_items (order_id);
create index on order_items (product_id);

create table payments (
  id              bigint generated always as identity primary key,
  order_id        bigint not null references orders(id) on delete restrict,
  provider        text   not null,                     -- 'promptpay', 'card', … (gateway name)
  provider_ref    text,                                -- gateway charge/transaction id
  amount_satang   int    not null check (amount_satang > 0),
  status          text   not null default 'pending' check (status in
                    ('pending','succeeded','failed','expired','refunded')),
  raw_payload     jsonb,                               -- last webhook body, for audit
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (provider, provider_ref)
);
create index on payments (order_id);

create table order_status_history (
  id           bigint generated always as identity primary key,
  order_id     bigint not null references orders(id) on delete cascade,
  from_status  text,
  to_status    text   not null,
  changed_by   bigint references users(id),           -- null = system / webhook
  note         text,
  created_at   timestamptz not null default now()
);
create index on order_status_history (order_id, created_at);


create trigger orders_updated before update on orders for each row execute function set_updated_at();
create trigger payments_updated before update on payments for each row execute function set_updated_at();
