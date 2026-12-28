// Fotografa telas que a bateria principal não mostra, na janela do iPhone (390x844), no claro e no escuro:
// confirmações de segurar, pedidos (lista, aberto, recebimento, recebido, cancelado), cadastro e edição.
// Uso: node tests/e2e/telas.mjs <pasta de saída> [pasta do app]
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { FakeSupabase, FAKE_URL } from './fake-supabase.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const OUT = path.resolve(process.argv[2] || 'telas');
const ROOT = path.resolve(process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'));
const PORT = 8131, URL = `http://localhost:${PORT}/`;
const NOW = '2026-12-04T10:00:00-03:00'; // sexta: sem conferência pendente
mkdirSync(OUT, { recursive: true });
const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));

const at = d => new Date(Date.parse(NOW) - d * 864e5).toISOString();
function seed() {
  const f = new FakeSupabase();
  const dono = '00000000-0000-4000-8000-000000000001', func = '00000000-0000-4000-8000-000000000002';
  f.users.set('dono@kf.com', { id: dono, email: 'dono@kf.com', password: 'senha-teste-123', meta: {}, created: at(60) });
  f.tables.membros.push({ user_id: dono, nome: 'Carlos', papel: 'dono', criado_em: at(60) }, { user_id: func, nome: 'Bruna', papel: 'funcionario', criado_em: at(59) });
  Object.assign(f.tables.config[0], { inicio: '2026-12-01', servidor_em: at(60), atualizado_em: at(60) });
  const p = (n, nome, quantidade, minimo, ideal, x = {}) => f.tables.produtos.push({ id: `10000000-0000-4000-8000-00000000000${n}`, nome, quantidade, minimo, ideal, foto_chave: null,
    fornecedor: 'Dental Cremer', categoria: 'Insumos', validade: '2027-08-31', sem_validade: false, criado_em: at(30), criado_por: 'Carlos', atualizado_em: at(2), atualizado_por: 'Carlos',
    excluido: false, preco: 12.5, codigo_barras: null, unidades_caixa: null, lotes: [], servidor_em: at(2), ...x });
  p(1, 'Agulha 32G 6mm', 0, 10, 40, { sem_validade: true, validade: null, unidades_caixa: 100, preco: 0.89 });
  p(2, 'Luva de Procedimento Nitrílica sem Pó Tamanho M', 4, 10, 30, { preco: 38.9 });
  p(3, 'Álcool 70% 1L', 5, 5, 12, { fornecedor: 'Mercado Livre' });
  p(4, 'Toxina Botulínica 100U', 6, 2, 8, { categoria: 'Medicamentos', preco: 890, validade: '2026-11-20', lotes: [{ id: 'l1', validade: '2026-11-20', qtd: 2 }, { id: 'l2', validade: '2027-06-30', qtd: 4 }] });
  p(5, 'Gaze Estéril', 40, 10, 40);
  const o = (n, fornecedor, status, d, itens, x = {}) => f.tables.pedidos.push({ id: `20000000-0000-4000-8000-00000000000${n}`, fornecedor, itens, status, criado_em: at(d), criado_por: 'Carlos',
    recebido_em: null, recebido_por: null, atualizado_em: at(d), servidor_em: at(d), ...x });
  const i = (n, nome, qtd, preco, x = {}) => ({ id: `10000000-0000-4000-8000-00000000000${n}`, nome, qtd, preco, recebido: null, ...x });
  o(1, 'Dental Cremer', 'feito', 1, [i(1, 'Agulha 32G 6mm', 100, 0.89, { caixa: 100, caixas: 1 }), i(2, 'Luva de Procedimento Nitrílica sem Pó Tamanho M', 26, null)]);
  o(2, 'Mercado Livre', 'feito', 0, [i(3, 'Álcool 70% 1L', 7, 12.5)]);
  o(3, 'Dental Cremer', 'recebido', 3, [i(5, 'Gaze Estéril', 20, 4.2, { recebido: 20 })], { recebido_em: at(1), recebido_por: 'Bruna' });
  o(4, 'Mercado Livre', 'cancelado', 3, [i(3, 'Álcool 70% 1L', 7, 12.5)]);
  return f;
}

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const erros = [];
try {
  for (const tema of ['claro', 'escuro']) {
    const fake = seed();
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
    await fake.attach(ctx);
    await ctx.addInitScript(([url, t]) => {
      window.__KF_CONFIG = { url, key: 'x', realtime: false, pollSeconds: 60, clockToleranceMs: Infinity, foldsOpen: true };
      localStorage.setItem('kf-tema', t);
    }, [FAKE_URL, tema]);
    const pg = await ctx.newPage();
    pg.on('pageerror', e => erros.push(`${tema}: ${e.message}`));
    await pg.clock.install({ time: new Date(NOW) });
    const idle = async () => { await pg.evaluate(() => window.__app.idle()); await pg.waitForTimeout(1100); };
    const nav = async h => { await pg.goto(URL + h); await pg.waitForFunction(() => !!window.__app); await idle(); };
    const foto = async n => {
      await pg.waitForTimeout(700);
      await pg.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
      const m = await pg.evaluate(() => ({ sw: document.documentElement.scrollWidth, cor: [...document.querySelectorAll('#main *, .overlay *')].filter(e => ['rgb(205, 178, 126)', 'rgb(233, 227, 216)', 'rgb(243, 239, 231)'].includes(getComputedStyle(e).color) && e.textContent.trim() && !e.children.length).map(e => e.textContent.trim().slice(0, 30)) }));
      if (m.sw > 390 || m.cor.length) console.log(`  atenção ${tema}/${n}: largura ${m.sw}, texto dourado/marfim ${JSON.stringify(m.cor)}`);
      await pg.screenshot({ path: path.join(OUT, `${tema}-${n}.png`) });
    };
    const rola = async y => { await pg.evaluate(v => window.scrollTo(0, v), y); await pg.waitForTimeout(300); };
    const ate = async s => { await pg.locator(s).first().evaluate(e => e.scrollIntoView({ block: 'center' })); await pg.waitForTimeout(400); };
    const segurar = async (alvo, n) => { await ate(alvo); await pg.locator(alvo).first().click(); await pg.waitForSelector('.hold-ov'); await foto(n); await pg.click('.hold-no'); };

    await pg.goto(URL); await pg.waitForSelector('#em');
    await pg.fill('#em', 'dono@kf.com'); await pg.fill('#pw', 'senha-teste-123'); await pg.click('#go');
    await pg.waitForFunction(() => window.__app && document.querySelector('nav.tabs a')); await idle();
    await pg.evaluate(async () => { await window.__app.cloud.requestSync(); }); await idle();
    const P = n => `#produto/10000000-0000-4000-8000-00000000000${n}`, O = n => `#pedido/20000000-0000-4000-8000-00000000000${n}`;

    // pedidos
    await nav('#painel'); await ate('.card.orders'); await foto('01-lista-de-pedidos');
    await nav(O(1)); await foto('02-pedido-aberto'); await rola(560); await foto('03-pedido-aberto-fim');
    await segurar('#o-cancel', '04-segurar-cancelar-pedido');
    await pg.click('#o-rcv-open'); await pg.waitForTimeout(900); await foto('05-receber');
    await pg.click('#rcv button[type=submit]'); await pg.waitForTimeout(600); await foto('06-receber-erro');
    await nav(O(3)); await foto('07-pedido-recebido');
    await nav(O(4)); await foto('08-pedido-cancelado');
    // cadastro e edição
    await nav('#novo'); await foto('09-cadastro'); await rola(620); await foto('10-cadastro-meio'); await rola(9999); await foto('11-cadastro-fim');
    await pg.click('#save'); await pg.waitForTimeout(900); await foto('12-cadastro-erro');
    await nav('#editar/' + P(4).split('/')[1]); await foto('13-edicao-lotes'); await rola(480); await foto('14-edicao-lotes-meio');
    await nav('#editar/' + P(1).split('/')[1]); await rola(620); await foto('15-edicao-caixa');
    // confirmações de segurar
    await nav(P(5)); await segurar('#del', '16-segurar-excluir-produto');
    await nav(P(4)); await ate('#lotes'); await foto('17-lotes');
    const desc = pg.locator('#lotes button', { hasText: /descartar/i }).first();
    if (await desc.count()) { await desc.click(); await pg.waitForSelector('.hold-ov'); await foto('18-segurar-descartar-lote'); await pg.click('.hold-no'); }
    await nav('#ajustes');
    await segurar('button[data-nome]', '19-segurar-tirar-acesso');
    await pg.locator('button', { hasText: /gerar.*código|código novo|novo código/i }).first().click(); await pg.waitForSelector('.hold-ov'); await foto('20-segurar-codigo-novo');
    // com o dedo no botão, no meio do preenchimento
    const b = await pg.locator('.hold-yes').boundingBox();
    await pg.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await pg.mouse.down(); await pg.waitForTimeout(350);
    await pg.screenshot({ path: path.join(OUT, `${tema}-21-segurando.png`) }); await pg.mouse.up(); await pg.click('.hold-no');
    await nav('#painel'); await ate('.supplier'); await foto('22-pedido-sugerido');
    await nav('#novo'); await pg.fill('#nm', 'Seringa 5ml'); await pg.click('a.back'); await pg.waitForSelector('.leave-no'); await foto('23-sair-sem-salvar');
    await ctx.close(); console.log('ok', tema);
  }
} finally { await browser.close(); server.kill(); }
if (erros.length) { console.log('ERROS', erros); process.exit(1); }
