-- =====================================================================
-- Estoque Clínica KF versão 0.9.13: correções de sincronização.
--  * baixas de dois celulares ao mesmo tempo somam as duas (a quantidade chega como mudança sobre a base do celular);
--  * hora do celular adiantada não bloqueia as alterações dos outros celulares.
-- Rodar UMA vez no Supabase → SQL Editor (depois do schema.sql). Pode rodar de novo sem problema.
-- Os celulares com a versão 0.9.12 continuam funcionando; a soma vale quando o celular já está na 0.9.13.
-- =====================================================================
alter table public.produtos add column if not exists quantidade_base int check (quantidade_base >= 0);

-- produto (versão 0.9.13): quantidade e relógio.
--  * a quantidade chega com a base que o celular viu (quantidade_base) e soma a mudança dele ao valor do servidor,
--    então duas baixas feitas ao mesmo tempo ficam as duas (antes, quem gravasse por último apagava a outra);
--  * hora do celular adiantada não trava as alterações dos outros celulares (a hora gravada não passa de 2 min do servidor);
--  * alteração mais antiga que a do servidor continua perdendo nos outros campos, mas a quantidade ainda entra.
create or replace function public.kf_produto_sincroniza() returns trigger
language plpgsql as $$
declare
  quantidade_final int;
  com_base boolean;
begin
  if tg_op = 'INSERT' then
    new.servidor_em := clock_timestamp();
    return new;
  end if;
  if new.atualizado_em > clock_timestamp() + interval '2 minutes' then
    new.atualizado_em := clock_timestamp();
  end if;
  com_base := new.quantidade_base is not null;
  if not com_base then
    quantidade_final := new.quantidade;  -- celular com versão antiga: valor direto, como antes
  else
    quantidade_final := greatest(0, old.quantidade + (new.quantidade - new.quantidade_base));
  end if;
  if new.atualizado_em < old.atualizado_em then
    -- alteração antiga: os outros campos ficam como estão no servidor; a quantidade entra se tiver base.
    -- O servidor marca a linha como nova mesmo assim, para o celular que mandou baixar a versão do servidor.
    new := old;
    if com_base then new.quantidade := quantidade_final; end if;
    new.servidor_em := clock_timestamp();
    return new;
  end if;
  new.quantidade := quantidade_final;
  new.servidor_em := clock_timestamp();
  return new;
end $$;

drop trigger if exists kf_servidor on public.produtos;
create trigger kf_servidor before insert or update on public.produtos
  for each row execute function public.kf_produto_sincroniza();

select 'Versão 0.9.13 instalada: baixas somadas e relógio do celular.' as resultado;
