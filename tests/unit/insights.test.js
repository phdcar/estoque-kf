import test from 'node:test';
import assert from 'node:assert/strict';
import {
  consumption, forecastDays, suggestLevels, rateText, forecastText, consumeLots, withQuantity, addLot, setLotExpiry, lotsTotal,
  expiriesByMonth, stockValue, monthSummary, orderText, whatsappUrl, brl, countedProduct, photoExpiryConflict,
} from '../../js/insights.js';

const now = new Date('2026-11-26T12:00:00');
const mv = (daysAgo, type, delta, extra = {}) => ({ id: Math.random() + '', productId: 'a', name: 'Seringa', type, delta,
  at: new Date(now.getTime() - daysAgo * 864e5).toISOString(), ...extra });

test('consumo: saídas e conferência contam; entrada, perda e correção de cadastro não', () => {
  const ms = [mv(20, 'entrada', 50), mv(14, 'saida', -10), mv(7, 'conferencia', -5), mv(3, 'ajuste', 1), mv(2, 'perda', -4)];
  const c = consumption(ms, 'a', now);
  assert.equal(c.used, 15);
  assert.equal(c.days, 20);
  assert.ok(Math.abs(c.perDay - 0.75) < 1e-9);
  assert.equal(c.enough, true);
  assert.equal(forecastDays({ quantity: 7 }, c), 9);
  assert.deepEqual(suggestLevels(c), { min: 6, ideal: 23 });
});

test('correção de cadastro (ajuste) para menos não vira consumo', () => {
  const ms = [mv(20, 'entrada', 20), mv(5, 'ajuste', -5)];
  const c = consumption(ms, 'a', now);
  assert.equal(c.used, 0);
  assert.equal(c.enough, false);
});

test('consumo: pouco histórico não prevê; janela de 30 dias', () => {
  const c = consumption([mv(3, 'saida', -6)], 'a', now);
  assert.equal(c.enough, false);
  assert.equal(forecastDays({ quantity: 5 }, c), null);
  assert.equal(suggestLevels(c), null);
  const old = consumption([mv(90, 'entrada', 10), mv(60, 'saida', -30), mv(10, 'saida', -3)], 'a', now);
  assert.equal(old.used, 3); assert.equal(old.days, 30);
  assert.equal(consumption([], 'a', now).perDay, 0);
});

test('textos de consumo e previsão', () => {
  assert.equal(rateText(0), 'Sem consumo registrado');
  assert.equal(rateText(2), '~2 por dia');
  assert.equal(rateText(0.5), '~3,5 por semana');
  assert.equal(rateText(0.05), '~1,5 por mês');
  assert.equal(forecastText(0), 'Acaba hoje');
  assert.equal(forecastText(1), 'Acaba em ~1 dia');
  assert.equal(forecastText(12), 'Acaba em ~12 dias');
  assert.equal(forecastText(200), 'Dura mais de 6 meses');
});

test('lotes: sai primeiro o que vence primeiro', () => {
  const lots = [{ id: 'b', expiry: '2027-05-01', qty: 10 }, { id: 'a', expiry: '2027-01-01', qty: 4 }];
  assert.deepEqual(consumeLots(lots, 6), [{ id: 'b', expiry: '2027-05-01', qty: 8 }]);
  const p = { id: 'x', quantity: 14, lots, expiry: '2027-01-01' };
  const q = withQuantity(p, 12);
  assert.deepEqual(q.lots.map(l => [l.id, l.qty]), [['a', 2], ['b', 10]]);
  assert.equal(q.expiry, '2027-01-01');
  const r = withQuantity(p, 9);
  assert.deepEqual(r.lots.map(l => [l.id, l.qty]), [['b', 9]]);
  assert.equal(r.expiry, '2027-05-01');
  // aumentar a quantidade sem lote não mexe nos lotes
  assert.equal(lotsTotal(withQuantity(p, 20)), 14);
  // lote novo com a mesma validade soma
  const s = addLot(p, { id: 'c', expiry: '2027-01-01', qty: 3 });
  assert.deepEqual(s.lots.map(l => [l.expiry, l.qty]), [['2027-01-01', 7], ['2027-05-01', 10]]);
  assert.equal(addLot({ id: 'y', quantity: 0, expiry: '' }, { id: 'd', expiry: '2026-12-20', qty: 5 }).expiry, '2026-12-20');
});

test('saída consome primeiro o lote que vence antes; a parte sem lote sai depois', () => {
  // 10 unidades: 3 num lote que vence logo, 7 sem lote
  const p = { id: 'x', quantity: 10, expiry: '2027-03-01', lots: [{ id: 'A', expiry: '2026-12-20', qty: 3 }] };
  let q = withQuantity(p, 8); // saíram 2: o lote A fica com 1
  assert.deepEqual(q.lots.map(l => [l.id, l.qty]), [['A', 1]]);
  assert.equal(q.expiry, '2026-12-20');
  q = withQuantity(q, 2); // saíram mais 6: o lote A acaba e as 2 que sobram não têm lote
  assert.deepEqual(q.lots, []);
  assert.equal(q.quantity, 2);
  assert.equal(q.expiry, '');
});

test('conferência com foto: a validade lida só entra em produto sem lote, e não é desfeita na saída seguinte', () => {
  const comLote = { id: 'x', quantity: 10, expiry: '2026-12-20', lots: [{ id: 'A', expiry: '2026-12-20', qty: 4 }, { id: 'B', expiry: '2027-06-01', qty: 6 }] };
  const c = countedProduct(comLote, 9, '2027-09-01');
  assert.equal(c.expiry, '2026-12-20'); // lotes mandam
  assert.equal(withQuantity(c, 8).expiry, '2026-12-20');
  const semLote = { id: 'y', quantity: 5, expiry: '2026-12-01', lots: [] };
  assert.equal(countedProduct(semLote, 5, '2027-03-15').expiry, '2027-03-15');
  assert.equal(countedProduct(semLote, 5, '').expiry, '2026-12-01');
});

test('contagem com foto: validade que não bate com nenhum lote pede confirmação; se confirmada, corrige o lote que vence primeiro', () => {
  const p = { id: 'x', quantity: 10, expiry: '2026-12-20', lots: [{ id: 'A', expiry: '2026-12-20', qty: 4 }, { id: 'B', expiry: '2027-06-01', qty: 6 }] };
  assert.equal(photoExpiryConflict(p, '2027-09-01'), true);
  assert.equal(photoExpiryConflict(p, '2027-06-01'), false); // já existe lote com essa data
  assert.equal(photoExpiryConflict(p, ''), false);
  // sem confirmação: lotes mantidos
  assert.equal(countedProduct(p, 9, '2027-09-01').lots.map(l => l.expiry).join(), '2026-12-20,2027-06-01');
  // confirmada: o lote A (que vence primeiro) passa a 01/09/2027; depois sai 1 unidade (a contagem é 9)
  const ok = countedProduct(p, 9, '2027-09-01', { corrigirLote: true });
  assert.deepEqual(ok.lots.map(l => [l.expiry, l.qty]), [['2027-06-01', 5], ['2027-09-01', 4]]); // saiu 1 do lote que vence antes
  assert.equal(ok.expiry, '2027-06-01');
  assert.equal(ok.quantity, 9);
  // data que já existe em outro lote: os lotes se juntam, nada se perde
  const junta = countedProduct(p, 10, '2027-06-01', { corrigirLote: true });
  assert.equal(lotsTotal(junta), 10);
  // produto sem lote: a foto vira a validade direto
  assert.equal(countedProduct({ id: 'y', quantity: 5, expiry: '2026-12-01', lots: [] }, 5, '2027-03-15').expiry, '2027-03-15');
});

test('conferência com foto e lotes: a correção do lote não some na saída seguinte', () => {
  const p = { id: 'x', quantity: 10, expiry: '2026-12-20', lots: [{ id: 'A', expiry: '2026-12-20', qty: 4 }, { id: 'B', expiry: '2027-06-01', qty: 6 }] };
  const c = countedProduct(p, 9, '2027-09-01', { corrigirLote: true });
  assert.equal(withQuantity(c, 8).expiry, '2027-06-01');
});

test('vencimentos por mês (lotes e validade única)', () => {
  const ps = [
    { id: '1', name: 'Seringa', quantity: 14, lots: [{ id: 'a', expiry: '2026-12-20', qty: 4 }, { id: 'b', expiry: '2027-02-10', qty: 10 }] },
    { id: '2', name: 'Álcool', quantity: 3, expiry: '2026-12-05' },
    { id: '3', name: 'Agulha', quantity: 50, expiry: 'ND' },
    { id: '4', name: 'Soro', quantity: 2, expiry: '2026-10-01' },
    { id: '5', name: 'Gaze', quantity: 9, expiry: '2028-01-01' },
  ];
  const m = expiriesByMonth(ps, now, 6);
  assert.deepEqual(m.map(x => [x.month, x.overdue, x.items.map(i => `${i.name}:${i.qty}`).join(',')]), [
    ['2026-10', true, 'Soro:2'], ['2026-12', false, 'Álcool:3,Seringa:4'], ['2027-02', false, 'Seringa:10'],
  ]);
});

test('custo: valor em estoque, gasto do mês, por fornecedor, perdas e consumo', () => {
  assert.deepEqual(stockValue([{ quantity: 10, price: 2.5 }, { quantity: 3, price: null }, { quantity: 4, price: 0 }]), { value: 25, priced: 2, missing: 1 });
  const ms = [
    { productId: 'a', name: 'Seringa', type: 'entrada', delta: 10, price: 2, supplier: 'Cremer', at: '2026-11-10T12:00:00' },
    { productId: 'b', name: 'Fio', type: 'entrada', delta: 2, price: 30, supplier: 'Mercado Livre', at: '2026-11-11T12:00:00' },
    { productId: 'a', name: 'Seringa', type: 'saida', delta: -3, price: 2, at: '2026-11-12T12:00:00' },
    { productId: 'a', name: 'Seringa', type: 'conferencia', delta: -1, price: 2, at: '2026-11-13T12:00:00' },
    { productId: 'b', name: 'Fio', type: 'perda', delta: -1, price: 30, at: '2026-11-14T12:00:00' },
    { productId: 'a', name: 'Seringa', type: 'entrada', delta: 5, price: 2, supplier: 'Cremer', at: '2026-10-30T12:00:00' },
  ];
  const s = monthSummary(ms, '2026-11');
  assert.equal(s.spend, 80);
  assert.equal(s.losses, 30); assert.equal(s.lossUnits, 1);
  assert.deepEqual(s.bySupplier.map(x => [x.supplier, x.value]), [['Mercado Livre', 60], ['Cremer', 20]]);
  assert.deepEqual(s.usage.map(u => [u.name, u.units, u.value]), [['Seringa', 4, 8]]);
  assert.equal(brl(1234.5).replace(/\s/g, ' '), 'R$ 1.234,50');
});

test('texto do pedido e link do WhatsApp', () => {
  const t = orderText('Dental Cremer', [{ qty: 10, name: 'Seringa 5 ml' }, { qty: 2, name: 'Álcool 70%' }], now);
  assert.equal(t, 'Olá! Pedido da Clínica KF (26/11/2026) para Dental Cremer:\n• 10 × Seringa 5 ml\n• 2 × Álcool 70%\n\nObrigado!');
  assert.match(whatsappUrl(t), /^https:\/\/wa\.me\/\?text=Ol%C3%A1!/);
});

test('histórico de preços: mudanças, tendência e fornecedores', async () => {
  const { priceHistory, priceTrend, priceBySupplier, pctText } = await import('../../js/insights.js');
  const mv = (type, price, supplier, at, delta = 0) => ({ productId: 'a', type, price, supplier, at, delta });
  const moves = [
    mv('saida', 10, 'X', '2026-10-01T10:00:00Z', -1),       // saída não conta como preço
    mv('preco', 10, 'X', '2026-10-02T10:00:00Z'),
    mv('entrada', 10, 'X', '2026-10-05T10:00:00Z', 5),      // mesmo preço e fornecedor: ignora
    mv('entrada', 9, 'Y', '2026-10-20T10:00:00Z', 5),
    mv('preco', 12, 'X', '2026-11-10T10:00:00Z'),
    mv('preco', 5, 'X', '2026-11-11T10:00:00Z', 0), // outro produto abaixo
  ];
  moves[5].productId = 'b';
  const h = priceHistory(moves, 'a');
  assert.deepEqual(h.map(x => [x.price, x.supplier]), [[10, 'X'], [9, 'Y'], [12, 'X']]);
  const t = priceTrend(h, 12);
  assert.equal(t.prev, 9); assert.equal(t.dir, 'up'); assert.equal(Math.round(t.pct), 33);
  assert.equal(priceTrend(h, 9).dir, 'down');
  assert.equal(priceTrend([], 7).dir, 'same');
  assert.equal(priceTrend(h, null), null);
  assert.deepEqual(priceBySupplier(h).map(s => [s.supplier, s.last, s.min]), [['Y', 9, 9], ['X', 12, 10]]);
  assert.equal(pctText(33.333), '+33,3%');
  assert.equal(pctText(-5), '-5%');
});

test('ordem da conferência: perto do mínimo e mais usados primeiro', async () => {
  const { countPlan } = await import('../../js/insights.js');
  const now = new Date('2026-11-26T12:00:00Z');
  const ps = [{ id: 'a', name: 'Álcool' }, { id: 'b', name: 'Bisturi' }, { id: 'c', name: 'Compressa' }, { id: 'd', name: 'Dente' }, { id: 'e', name: 'Esponja' }];
  const mv = (productId, type, delta, at) => ({ productId, type, delta, at });
  const moves = [
    mv('b', 'saida', -2, '2026-11-25T10:00:00Z'),
    mv('c', 'saida', -9, '2026-11-10T10:00:00Z'),
    mv('d', 'saida', -50, '2026-09-01T10:00:00Z'),   // antigo: não conta
    mv('e', 'preco', 0, '2026-11-25T10:00:00Z'),     // preço não é movimento de estoque
  ];
  const plan = countPlan(ps, moves, now, p => p.id === 'a');
  assert.deepEqual(plan.first.map(x => x.p.id), ['a', 'c', 'b']);
  assert.deepEqual(plan.later.map(x => x.p.id), ['d', 'e']);
  assert.equal(plan.first[2].moved7, true);
});

import { leadTimes, effectiveLead, lateDays, normPhone, phoneText, whatsappTo, DEFAULT_LEAD } from '../../js/insights.js';

test('fornecedor: prazo real é a média dos pedidos recebidos; cadastro só vale sem histórico', () => {
  const o = (sup, made, got, status = 'recebido') => ({ supplier: sup, status, createdAt: made, receivedAt: got });
  const lt = leadTimes([o('Galderma', '2026-11-01T10:00:00Z', '2026-11-05T10:00:00Z'), o('Galderma', '2026-11-10T10:00:00Z', '2026-11-16T10:00:00Z'),
    o('Galderma', '2026-11-20T10:00:00Z', null, 'feito'), o('Cremer', '2026-11-01T10:00:00Z', '2026-11-01T15:00:00Z')]);
  assert.deepEqual(lt.get('Galderma'), { days: 5, n: 2 });
  assert.deepEqual(lt.get('Cremer'), { days: 1, n: 1 });            // mesmo dia conta como 1
  const sups = [{ name: 'Galderma', leadDays: 10 }, { name: 'Victa', leadDays: 4 }];
  assert.deepEqual(effectiveLead('Galderma', lt, sups), { days: 5, source: 'real', n: 2 });
  assert.deepEqual(effectiveLead('Victa', lt, sups), { days: 4, source: 'cadastro', n: 0 });
  assert.equal(effectiveLead('Outro', lt, sups), null);
});

test('pedido atrasado: passou do prazo (7 dias sem prazo)', () => {
  const now = new Date('2026-12-10T12:00:00Z');
  const o = { status: 'feito', createdAt: '2026-12-01T12:00:00Z' };
  assert.equal(lateDays(o, 5, now), 4);
  assert.equal(lateDays(o, null, now), 9 - DEFAULT_LEAD);
  assert.equal(lateDays(o, 12, now), 0);
  assert.equal(lateDays({ ...o, status: 'recebido' }, 1, now), 0);
});

test('WhatsApp do fornecedor: número normalizado e link direto', () => {
  assert.equal(normPhone('(71) 99999-8888'), '5571999998888');
  assert.equal(normPhone('+55 71 3333-4444'), '557133334444');
  assert.equal(normPhone(''), '');
  assert.equal(normPhone('123'), null);
  assert.equal(phoneText('5571999998888'), '(71) 99999-8888');
  assert.equal(whatsappTo('5571999998888', 'oi'), 'https://wa.me/5571999998888?text=oi');
});

test('alterar a validade de um lote (versão 0.9.12)', () => {
  const p = { id: 'x', quantity: 14, expiry: '2027-01-01', lots: [{ id: 'a', expiry: '2027-01-01', qty: 4 }, { id: 'b', expiry: '2027-05-01', qty: 10 }] };
  // data corrigida para depois do outro lote: a validade do produto passa a ser a do lote b
  const r = setLotExpiry(p, 'a', '2027-08-01');
  assert.deepEqual(r.lots.map(l => [l.id, l.expiry, l.qty]), [['b', '2027-05-01', 10], ['a', '2027-08-01', 4]]);
  assert.equal(r.expiry, '2027-05-01');
  assert.equal(r.quantity, 14);
  // não altera o produto original
  assert.equal(p.lots[0].expiry, '2027-01-01');
  // mesma data de outro lote: viram um lote só, sem perder quantidade
  const m = setLotExpiry(p, 'b', '2027-01-01');
  assert.deepEqual(m.lots.map(l => [l.expiry, l.qty]), [['2027-01-01', 14]]);
  assert.equal(p.lots[0].qty, 4);
  // data inválida ou lote inexistente: nada muda
  assert.equal(setLotExpiry(p, 'a', ''), p);
  assert.equal(setLotExpiry(p, 'z', '2027-02-02'), p);
});
