create extension if not exists citext;

create or replace function set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

-- ───────── identity ─────────
create table users (
  id             bigint generated always as identity primary key,
  line_user_id   text        not null unique,          -- LINE "sub" from the ID token
  display_name   text        not null,
  picture_url    text,
  email          citext,                               -- only if LINE grants the email scope
  phone          text,                                 -- entered by the user at checkout
  role           text        not null default 'customer' check (role in ('customer','admin')),
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create table sessions (                                -- HTTP-only cookie holds the raw token
  id           uuid        primary key default gen_random_uuid(),
  user_id      bigint      not null references users(id) on delete cascade,
  token_hash   bytea       not null unique,            -- sha256(token); raw token never stored
  user_agent   text,
  ip           inet,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now(),
  revoked_at   timestamptz
);
create index on sessions (user_id);

create table addresses (
  id              bigint generated always as identity primary key,
  user_id         bigint  not null references users(id) on delete cascade,
  recipient_name  text    not null,
  phone           text    not null,
  line1           text    not null,                    -- house no., street, building
  line2           text,
  subdistrict     text    not null,                    -- ตำบล/แขวง
  district        text    not null,                    -- อำเภอ/เขต
  province        text    not null,
  postal_code     char(5) not null check (postal_code ~ '^[0-9]{5}$'),
  is_default      boolean not null default false,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index on addresses (user_id);
create unique index addresses_one_default on addresses (user_id) where is_default;

create trigger users_updated before update on users for each row execute function set_updated_at();
create trigger addresses_updated before update on addresses for each row execute function set_updated_at();
