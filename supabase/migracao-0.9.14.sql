-- =====================================================================
-- Estoque Clínica KF versão 0.9.14: hora do celular.
--  * o app compara a hora do celular com a do servidor e avisa para corrigir o relógio quando a diferença passa de 5 minutos.
-- Rodar UMA vez no Supabase → SQL Editor. Pode rodar de novo sem problema.
-- =====================================================================
create or replace function public.kf_agora() returns timestamptz
language sql stable as $$ select clock_timestamp() $$;
revoke all on function public.kf_agora() from public, anon;
grant execute on function public.kf_agora() to authenticated;

select 'Versão 0.9.14 instalada: relógio do celular.' as resultado;
