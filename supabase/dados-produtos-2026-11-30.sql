-- Categoria nova "Produtos" (planilha Estoque_KF_Clinica.xlsx enviada pelo dono em 30/11/2026).
-- Colunas da planilha: Estoque atual -> quantidade, Alerta -> minimo, Ideal para o mês -> ideal.
-- Validade fica em branco: o dono preenche no app.
begin;
insert into public.produtos (id, nome, quantidade, minimo, ideal, categoria, fornecedor, criado_em, criado_por, atualizado_em, atualizado_por)
select gen_random_uuid(), v.n, v.q, v.a, v.i, 'Produtos', v.f, now(), 'Planilha do dono', now(), 'Planilha do dono'
from (values
  ('Galderma', 'Toxina botulínica Dyspot', 3, 5, 10),
  ('Galderma', 'Lyft', 124, 20, 100),
  ('Galderma', 'Retylane', 0, 10, 30),
  ('Galderma', 'Defyne', 19, 25, 50),
  ('Galderma', 'Refyne', 4, 5, 10),
  ('Galderma', 'Volume', 4, 5, 10),
  ('Galderma', 'Kysse', 3, 5, 10),
  ('Galderma', 'Skinbooster', 2, 4, 8),
  ('Galderma', 'Sculptra', 10, 5, 10),
  ('Neauvia', 'Stimulete', 3, 3, 10),
  ('Renova', 'Toxina botulínica (Nabota)', 1, 1, 1),
  ('Renova', 'Lyft renova', 0, 15, 50),
  ('Renova', 'Lyft Lido Renova', 2, 10, 30),
  ('Renova', 'Volume plus', 12, 15, 50),
  ('Renova', 'Diamond', 1, 1, 1),
  ('Victa', 'Protocolo Alaive', 1, 1, 1)
) as v(f, n, q, a, i)
where not exists (select 1 from public.produtos p where p.nome = v.n and not p.excluido);
commit;
select count(*) as produtos, count(*) filter (where quantidade < minimo) as abaixo_do_alerta
from public.produtos where categoria = 'Produtos' and not excluido;
