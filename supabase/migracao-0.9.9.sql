-- Estoque KF versão 0.9.9: fornecedores com WhatsApp e prazo de entrega.
-- id = nome do fornecedor, igual ao que está nos produtos. O prazo cadastrado é só o ponto de partida:
-- o app calcula o prazo real pela média dos pedidos recebidos (feito -> recebido).
-- Só cria uma tabela nova. Pode rodar de novo sem problema.
create table if not exists public.fornecedores (
  id            text primary key check (length(trim(id)) > 0),
  whatsapp      text check (whatsapp is null or whatsapp ~ '^\d{10,15}$'),   -- só dígitos, com DDI (ex.: 5571999998888)
  prazo_dias    int  check (prazo_dias is null or prazo_dias between 1 and 120),
  atualizado_em timestamptz not null,
  servidor_em   timestamptz not null default now()
);
create index if not exists fornecedores_servidor_em on public.fornecedores (servidor_em);

drop trigger if exists kf_servidor on public.fornecedores;
create trigger kf_servidor before insert or update on public.fornecedores
  for each row execute function public.kf_produto_ultima_vence();

alter table public.fornecedores enable row level security;
revoke all on public.fornecedores from anon, authenticated;
grant select, insert, update on public.fornecedores to authenticated;
grant select on public.fornecedores to service_role;

drop policy if exists kf_forn_ler on public.fornecedores;
create policy kf_forn_ler on public.fornecedores for select to authenticated using (public.kf_e_membro());
drop policy if exists kf_forn_criar on public.fornecedores;
create policy kf_forn_criar on public.fornecedores for insert to authenticated with check (public.kf_e_dono());
drop policy if exists kf_forn_alterar on public.fornecedores;
create policy kf_forn_alterar on public.fornecedores for update to authenticated
  using (public.kf_e_dono()) with check (public.kf_e_dono());

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'fornecedores') then
    alter publication supabase_realtime add table public.fornecedores;
  end if;
end $$;

select 'Versão 0.9.9 instalada: fornecedores com WhatsApp e prazo de entrega.' as resultado;
