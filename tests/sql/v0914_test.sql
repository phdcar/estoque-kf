\set ON_ERROR_STOP 1
-- versão 0.9.14: hora do servidor para o app conferir o relógio do celular
select has_function_privilege('authenticated', 'public.kf_agora()', 'execute') as agora_para_membro;
select (not has_function_privilege('anon', 'public.kf_agora()', 'execute')) as agora_nao_para_anonimo;
select (abs(extract(epoch from (public.kf_agora() - clock_timestamp()))) < 60) as agora_e_hora_do_servidor;
