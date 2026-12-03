insert into products (sku, slug, name, roast_level, tasting_notes, weight_g, price_satang, sort_order) values
 ('KAN-LR-250', 'light-roast',  'Light Roast',  'light',  'Jasmine • Citrus • Honey',               250, 39000, 1),
 ('KAN-MR-250', 'medium-roast', 'Medium Roast', 'medium', 'Caramel • Milk chocolate • Almond',      250, 39000, 2),
 ('KAN-DR-250', 'dark-roast',   'Dark Roast',   'dark',   'Dark chocolate • Caramel • Roasted nuts',250, 39000, 3)
on conflict (sku) do nothing;

insert into bundles (slug, name, pick_count, allow_duplicates, price_satang)
values ('3-pack', '3 Pack', 3, true, 105000)
on conflict (slug) do nothing;

insert into bundle_options (bundle_id, product_id)
select b.id, p.id from bundles b cross join products p where b.slug = '3-pack'
  and p.sku in ('KAN-LR-250','KAN-MR-250','KAN-DR-250')
on conflict do nothing;
