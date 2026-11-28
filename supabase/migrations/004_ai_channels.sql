-- 网页上配置的 AI 渠道：可以保存多个，同一时间只有一个生效
-- 密钥在服务端用 AUTH_SECRET 派生的密钥加密后保存（AES-256-GCM），数据库里没有明文
create table if not exists public.ai_channels (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 40),
  provider text not null default 'auto',
  base_url text not null check (base_url ~ '^https?://'),
  model text,
  reasoning_effort text,
  api_key_encrypted text not null,
  api_key_hint text,
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ai_channels_single_active_idx on public.ai_channels (is_active) where is_active;

drop trigger if exists ai_channels_updated_at on public.ai_channels;
create trigger ai_channels_updated_at before update on public.ai_channels for each row execute function public.set_updated_at();

-- 只允许服务端（service_role）访问；不建任何策略，浏览器端的 anon key 读不到
alter table public.ai_channels enable row level security;
