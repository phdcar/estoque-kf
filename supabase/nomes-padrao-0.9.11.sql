-- Versão 0.9.11 (02/12/2026): nomes no padrão do app, pedido do dono.
-- Primeira letra de cada palavra maiúscula, menos de/da/do/das/dos/e/a/o e as preposições curtas
-- (com, para, em, no, por, sem...). Códigos (32G, UI, XP) e unidades (ml, mm, cm, g, L) preservados.
-- Correções de grafia: Dyspot -> Dysport, Stimulete -> Stimulate, Formula -> Fórmula, "6mm" -> "6 mm", "1 G" -> "1 g".
-- O app também aplica o padrão sozinho ao salvar e ao ler (js/titulo.js); este script deixa o banco igual.
begin;

create temp table _nomes(antigo text primary key, novo text not null) on commit drop;
insert into _nomes values
  ('Agulha 32G 6mm', 'Agulha 32G 6 mm'),
  ('Anestésico xilestesin sem vaso', 'Anestésico Xilestesin sem Vaso'),
  ('Caixa perfurocortante', 'Caixa Perfurocortante'),
  ('Campo de mesa descartável branco', 'Campo de Mesa Descartável Branco'),
  ('Cânula 22G com agulha 22G', 'Cânula 22G com Agulha 22G'),
  ('Clorexidina 2% 1 L – riohex', 'Clorexidina 2% 1 L – Riohex'),
  ('Demaquilante em lenço', 'Demaquilante em Lenço'),
  ('Demaquilante líquido', 'Demaquilante Líquido'),
  ('Disco de algodão', 'Disco de Algodão'),
  ('Fio nicrolylon 2.0 – lifting', 'Fio Nicrolylon 2.0 – Lifting'),
  ('Flaconete de água para injeção 10 ml', 'Flaconete de Água para Injeção 10 ml'),
  ('Flaconete de soro fisiológico estéril 10 ml', 'Flaconete de Soro Fisiológico Estéril 10 ml'),
  ('Gaze estéril', 'Gaze Estéril'),
  ('Hidratante labial – potenza', 'Hidratante Labial – Potenza'),
  ('Kit cirúrgico perio', 'Kit Cirúrgico Perio'),
  ('Lâmina de bisturi nº 11', 'Lâmina de Bisturi nº 11'),
  ('Luva cirúrgica 6,5', 'Luva Cirúrgica 6,5'),
  ('Papel grau 5 cm', 'Papel Grau 5 cm'),
  ('Pincel para gloss', 'Pincel para Gloss'),
  ('Sabão enzimático', 'Sabão Enzimático'),
  ('Saco para lixo contaminado', 'Saco para Lixo Contaminado'),
  ('Seringa 1 ml com luer lock', 'Seringa 1 ml com Luer Lock'),
  ('Seringa 3 ml com luer lock e agulha 22G', 'Seringa 3 ml com Luer Lock e Agulha 22G'),
  ('Seringa 5 ml com luer lock', 'Seringa 5 ml com Luer Lock'),
  ('Xilestesin com vaso', 'Xilestesin com Vaso'),
  ('Ácido tranexâmico', 'Ácido Tranexâmico'),
  ('Dipirona 1 G', 'Dipirona 1 g'),
  ('Pomada anestésica (medicamento)', 'Pomada Anestésica (Medicamento)'),
  ('Pomada diprogenta', 'Pomada Diprogenta'),
  ('Lyft lido renova', 'Lyft Lido Renova'),
  ('Lyft renova', 'Lyft Renova'),
  ('Protocolo alaive', 'Protocolo Alaive'),
  ('Stimulete', 'Stimulate'),
  ('Toxina botulínica (nabota)', 'Toxina Botulínica (Nabota)'),
  ('Toxina botulínica dyspot', 'Toxina Botulínica Dysport'),
  ('Volume plus', 'Volume Plus');

create temp table _fornecedores(antigo text primary key, novo text not null) on commit drop;
insert into _fornecedores values
  ('loja de produtos Emanuel', 'Loja de Produtos Emanuel'),
  ('Loja de produtos Emanuel', 'Loja de Produtos Emanuel'),
  ('Formula', 'Fórmula'),
  ('Farmácia de manipulação', 'Farmácia de Manipulação');

-- produtos num comando só (o aviso por e-mail sai uma vez, com a lista das mudanças);
-- atualizado_em muda para os celulares baixarem o nome novo
update public.produtos p set nome = coalesce(n.novo, p.nome), fornecedor = coalesce(f.novo, p.fornecedor),
       atualizado_em = now(), atualizado_por = 'Padrão de nomes 0.9.11'
from public.produtos q
left join _nomes n on n.antigo = q.nome
left join _fornecedores f on f.antigo = q.fornecedor
where q.id = p.id and (n.novo is not null or f.novo is not null);

-- histórico de movimentos e pedidos (só a grafia)
update public.movimentos m set produto = n.novo from _nomes n where m.produto = n.antigo;
update public.movimentos m set fornecedor = f.novo from _fornecedores f where m.fornecedor = f.antigo;
update public.pedidos o set fornecedor = f.novo, atualizado_em = now() from _fornecedores f where o.fornecedor = f.antigo;
update public.pedidos o set itens = (
    select jsonb_agg(case when n.novo is not null then i || jsonb_build_object('nome', n.novo) else i end order by ord)
    from jsonb_array_elements(o.itens) with ordinality as e(i, ord)
    left join _nomes n on n.antigo = i->>'nome'),
  atualizado_em = now()
where exists (select 1 from jsonb_array_elements(o.itens) i join _nomes n on n.antigo = i->>'nome');
update public.fornecedores s set id = f.novo from _fornecedores f where s.id = f.antigo;

commit;

select (select count(*) from public.produtos where not excluido) as produtos,
       (select string_agg(distinct fornecedor, ', ' order by fornecedor) from public.produtos where not excluido) as fornecedores;

-- Ajuste pedido pelo dono no mesmo dia (já aplicado): os dois anestésicos com o mesmo nome-base,
-- grafia da marca Xylestesin, e o nome Angélica com acento.
begin;
create temp table _n(antigo text primary key, novo text) on commit drop;
insert into _n values ('Anestésico Xilestesin sem Vaso', 'Anestésico Xylestesin sem Vaso'), ('Xilestesin com Vaso', 'Anestésico Xylestesin com Vaso');
update public.produtos p set nome = n.novo, atualizado_em = now(), atualizado_por = 'Padrão de nomes 0.9.11' from _n n where p.nome = n.antigo;
update public.movimentos m set produto = n.novo from _n n where m.produto = n.antigo;
update public.pedidos o set itens = (select jsonb_agg(case when n.novo is not null then i || jsonb_build_object('nome', n.novo) else i end order by ord)
    from jsonb_array_elements(o.itens) with ordinality as e(i, ord) left join _n n on n.antigo = i->>'nome'), atualizado_em = now()
 where exists (select 1 from jsonb_array_elements(o.itens) i join _n n on n.antigo = i->>'nome');
update public.membros set nome = 'Angélica Santana de Lima' where nome = 'Angelica Santana de Lima';
update public.movimentos set por_nome = 'Angélica Santana de Lima' where por_nome = 'Angelica Santana de Lima';
update public.conferencias set por_nome = 'Angélica Santana de Lima' where por_nome = 'Angelica Santana de Lima';
update public.pedidos set criado_por = 'Angélica Santana de Lima' where criado_por = 'Angelica Santana de Lima';
update public.pedidos set recebido_por = 'Angélica Santana de Lima' where recebido_por = 'Angelica Santana de Lima';
commit;
