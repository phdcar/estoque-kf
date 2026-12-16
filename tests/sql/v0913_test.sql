\set ON_ERROR_STOP 1
-- versão 0.9.13: baixas de dois celulares somam (quantidade_base) e relógio do celular adiantado não trava os outros
insert into public.produtos (id, nome, quantidade, minimo, criado_em, atualizado_em, atualizado_por)
values ('90000000-0000-0000-0000-000000000913', 'Teste Baixas', 10, 2, now(), clock_timestamp() - interval '1 day', 'Dono');

-- dois celulares que viram 10 dão baixa de 1 cada, quase ao mesmo tempo: o estoque tem que ir para 8
update public.produtos set quantidade = 9, quantidade_base = 10, atualizado_em = clock_timestamp() - interval '2 seconds'
  where id = '90000000-0000-0000-0000-000000000913';
update public.produtos set quantidade = 9, quantidade_base = 10, atualizado_em = clock_timestamp() - interval '1 second'
  where id = '90000000-0000-0000-0000-000000000913';
select (quantidade = 8) as baixas_concorrentes_somam from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- celular que só renomeia (base igual ao servidor) não apaga a baixa que outro celular já fez
update public.produtos set nome = 'Teste Baixas 2', quantidade = 8, quantidade_base = 8, atualizado_em = clock_timestamp()
  where id = '90000000-0000-0000-0000-000000000913';
select (quantidade = 8 and nome = 'Teste Baixas 2') as renomear_sem_apagar_baixa from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- celular com versão antiga (sem base) continua gravando o valor direto
update public.produtos set quantidade = 7, quantidade_base = null, atualizado_em = clock_timestamp()
  where id = '90000000-0000-0000-0000-000000000913';
select (quantidade = 7) as celular_antigo_valor_direto from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- a quantidade nunca fica negativa (servidor tem 7; o celular viu 9 e deu baixa de 9)
update public.produtos set quantidade = 0, quantidade_base = 9, atualizado_em = clock_timestamp()
  where id = '90000000-0000-0000-0000-000000000913';
select (quantidade = 0) as nunca_negativo from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- relógio adiantado 2 dias não bloqueia o outro celular, que renomeia com a hora certa
update public.produtos set nome = 'Teste Relogio', atualizado_em = clock_timestamp() + interval '2 days'
  where id = '90000000-0000-0000-0000-000000000913';
update public.produtos set nome = 'Teste Relogio B', atualizado_em = clock_timestamp()
  where id = '90000000-0000-0000-0000-000000000913';
select (nome = 'Teste Relogio B') as relogio_adiantado_nao_trava from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- alteração mais antiga que a do servidor: o nome antigo não entra, mas a baixa entra
update public.produtos set quantidade = 5, quantidade_base = null, atualizado_em = clock_timestamp()
  where id = '90000000-0000-0000-0000-000000000913';
update public.produtos set nome = 'Nome antigo', quantidade = 3, quantidade_base = 5, atualizado_em = clock_timestamp() - interval '3 days'
  where id = '90000000-0000-0000-0000-000000000913';
select (nome = 'Teste Relogio B' and quantidade = 3) as antiga_so_quantidade from public.produtos where id = '90000000-0000-0000-0000-000000000913';

-- alteração antiga sem base (celular antigo): não muda nada, mas o servidor marca a linha como nova (o celular baixa a versão dele)
select servidor_em::text as antes from public.produtos where id = '90000000-0000-0000-0000-000000000913' \gset
select pg_sleep(0.01);
update public.produtos set quantidade = 6, quantidade_base = null, atualizado_em = clock_timestamp() - interval '5 days'
  where id = '90000000-0000-0000-0000-000000000913';
select (quantidade = 3 and servidor_em > :'antes'::timestamptz) as antiga_sem_base_nao_muda_e_avisa from public.produtos where id = '90000000-0000-0000-0000-000000000913';
