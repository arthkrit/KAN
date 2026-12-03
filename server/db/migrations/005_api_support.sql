-- API support: daily order-number counter, payment method, stock-deduction flag.
create table order_counters (
  day date primary key,
  n   int  not null check (n > 0)
);

alter table payments
  add column method text check (method in ('promptpay','card'));

alter table orders
  add column stock_deducted boolean not null default false;
