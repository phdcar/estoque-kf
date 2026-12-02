-- Estoque KF versão 0.9.8: produto vendido em caixa.
-- unidades_caixa = quantas unidades vêm em cada caixa (vazio = vendido por unidade).
-- O estoque continua contado em unidades; a caixa serve para pedir e para informar o preço.
-- Nenhum dado existente muda. Pode rodar de novo sem problema.
alter table public.produtos add column if not exists unidades_caixa int check (unidades_caixa >= 2);

-- preço por caixa: o preço unitário guardado pode ter frações de centavo (ex.: R$ 100,00 a caixa com 30 = R$ 3,3333 a unidade),
-- para que a caixa volte exatamente ao valor da nota. Só aumenta a precisão; nenhum valor muda.
alter table public.produtos   alter column preco type numeric(14,4);
alter table public.movimentos alter column preco type numeric(14,4);

select 'Versão 0.9.8 instalada: produto vendido em caixa.' as resultado;
