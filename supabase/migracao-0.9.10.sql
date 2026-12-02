-- Estoque KF versão 0.9.10: avisos semanais de queda de preço, só pelo app (card no Painel e notificação no celular).
-- A busca semanal (segunda de manhã) grava aqui as ofertas encontradas no Mercado Livre e na Dental Cremer,
-- só de quem entrega em Salvador, já com o frete. O app mostra ao dono as quedas da última semana.
-- Só cria coisas novas. Pode rodar de novo sem problema.
create table if not exists public.ofertas_preco (
  id           bigint generated always as identity primary key,
  rodada       date not null,                    -- segunda-feira da busca
  produto_id   uuid,                             -- produto do app (pode faltar)
  produto      text not null,
  loja         text not null,                    -- ex.: Mercado Livre, Dental Cremer
  titulo       text,                             -- título da oferta na loja
  link         text check (link is null or link ~ '^https://'),
  embalagem    text,                             -- ex.: caixa com 100
  preco        numeric(14,2) not null check (preco >= 0),      -- preço total da oferta, com frete
  preco_unit   numeric(14,4) check (preco_unit >= 0),          -- por unidade, com frete
  antes_unit   numeric(14,4) check (antes_unit >= 0),          -- referência: último pago ou menor das últimas semanas
  queda_pct    numeric(6,2),                                   -- quanto caiu em relação à referência
  recomendacao text,                                           -- ex.: Vale antecipar: estoque para 3 semanas
  destaque     boolean not null default false,                 -- queda real, entra no aviso
  criado_em    timestamptz not null default now()
);
create index if not exists ofertas_preco_rodada on public.ofertas_preco (rodada desc);

alter table public.ofertas_preco enable row level security;
revoke all on public.ofertas_preco from anon, authenticated;
grant select on public.ofertas_preco to authenticated;
drop policy if exists kf_ofertas_ler on public.ofertas_preco;
create policy kf_ofertas_ler on public.ofertas_preco for select to authenticated using (public.kf_e_dono());

-- aviso da rodada: notificação no celular do dono. Só quando há queda real.
create or replace function public.kf_aviso_precos(p_rodada date) returns text
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  select count(*) into n
    from public.ofertas_preco o where o.rodada = p_rodada and o.destaque;
  if n = 0 then return 'sem queda'; end if;
  perform public.kf_enviar_push('Preços em queda',
    case when n = 1 then '1 item ficou mais barato. Toque para ver no painel.'
         else n || ' itens ficaram mais baratos. Toque para ver no painel.' end);
  return n || ' itens · notificação enviada';
end $$;
revoke all on function public.kf_aviso_precos(date) from public, anon, authenticated;

select 'Versão 0.9.10 instalada: avisos de queda de preço.' as resultado;
