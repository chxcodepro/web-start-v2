-- 名称和地址与 API Key 分开加密，列表查询无需读取密钥。
create table if not exists public.api_cards (
  id uuid primary key,
  details_encrypted text not null,
  api_key_encrypted text not null,
  created_at timestamptz not null default now()
);

alter table public.api_cards enable row level security;
revoke all on public.api_cards from anon, authenticated;
grant select, insert, update, delete on public.api_cards to service_role;
