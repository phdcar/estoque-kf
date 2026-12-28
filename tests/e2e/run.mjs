// Teste ponta a ponta no Chromium (emulando dois celulares Android: dono e funcionário)
// com relógio controlado e um Supabase FALSO (tests/e2e/fake-supabase.mjs).
// Uso: node tests/e2e/run.mjs   (gera capturas em tests/e2e/shots/)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
// versão 0.9.11: títulos e botões seguem o padrão de maiúsculas (js/titulo.js); os textos conferidos aqui ignoram maiúsculas
const matchOriginal = assert.match.bind(assert);
assert.match = (s, re, ...r) => matchOriginal(s, re.flags.includes('i') ? re : new RegExp(re.source, re.flags + 'i'), ...r);
import { FakeSupabase, FAKE_URL } from './fake-supabase.mjs';
// usa o Playwright instalado globalmente ou o do projeto
const { chromium, devices } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIX = path.join(ROOT, 'tests/fixtures');
const SHOTS = path.join(ROOT, 'tests/e2e/shots');
mkdirSync(SHOTS, { recursive: true });
const PORT = 8123;
const URL = `http://localhost:${PORT}/`;

const server = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
await new Promise(r => setTimeout(r, 800));

let passed = 0;
const step = async (name, fn) => {
  try { await fn(); passed++; console.log('  ok  ', name); }
  catch (e) { console.log('  FALHOU', name, '\n', e); throw e; }
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] }); // WebGL por software: o botão líquido precisa dele também nos testes
const errors = [];
const fake = new FakeSupabase();
// quantidade (versão 0.9.29): abrir o ajuste na linha, tocar + ou − e confirmar; n positivo entra, negativo sai
async function qty(li, n) {
  const pg = li.page();
  await li.locator('[data-qopen]').click();
  for (let i = 0; i < Math.abs(n); i++) await li.locator(`.qed [data-act=${n > 0 ? 'inc' : 'dec'}]`).click();
  await li.locator('[data-qok]').click();
  await pg.waitForFunction(() => !document.querySelector('.qed'));
  await pg.evaluate(() => window.__app.idle());
}

async function device(label) {
  const ctx = await browser.newContext({ ...devices['Pixel 7'], locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await fake.attach(ctx);
  // o relógio é conferido só no passo próprio (hora de teste muda o relógio do celular); por isso a tolerância começa infinita
  await ctx.addInitScript(url => { window.__KF_CONFIG = { url, key: 'chave-anon-de-teste', realtime: false, pollSeconds: 3, clockToleranceMs: Infinity, foldsOpen: true }; }, FAKE_URL);
  // KF_VISUAL=relevo roda toda a bateria com o visual Relevo ligado; sem a variável, a bateria roda no Atual (os testes de cor são do Atual)
  await ctx.addInitScript(v => { try { localStorage.setItem('kf-visual', v); } catch { /* ignore */ } }, process.env.KF_VISUAL || 'atual');
  // no Relevo a confirmação é "segurar para confirmar": o teste segura o botão sozinho e guarda o aviso em __askLog
  if (process.env.KF_VISUAL) await ctx.addInitScript(() => {
    window.__askLog = [];
    new MutationObserver(() => document.querySelectorAll('.hold-yes:not([data-seen])').forEach(b => {
      b.dataset.seen = '1';
      window.__askLog.push(b.closest('.hold-box').querySelector('p').textContent);
      b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    })).observe(document, { subtree: true, childList: true });
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`[${label}] ${e.message}`));
  page.on('console', m => {
    // falhas de rede esperadas quando o teste desliga a internet
    if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Failed to load resource|ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(`[${label}] console: ${m.text()}`);
  });
  page.on('dialog', d => { (page.__dialogs ||= []).push(d.message()); if (page.__dialogCancel) d.dismiss(); else d.accept(page.__dialogAnswer ?? undefined); });
  return { ctx, page };
}
// navega e espera a tela terminar de desenhar (a renderização é assíncrona)
async function nav(page, hash) {
  // atalho do teste: abandona um cadastro preenchido sem passar pela pergunta (ela tem passo próprio)
  await page.evaluate(() => { const f = document.querySelector('#main form#f'); if (f) delete f.dataset.dirty; }).catch(() => {});
  await page.goto(URL + hash);
  await page.waitForFunction(() => !!window.__app);
  await page.evaluate(() => window.__app.idle());
}
// espera a tela mudar para a rota indicada e terminar de desenhar
async function waitHash(page, prefix) {
  await page.waitForFunction(p => location.hash.startsWith(p), prefix);
  await page.evaluate(() => window.__app.idle());
}
// espera a animação de entrada (fade-up) terminar antes de cada captura numerada, senão sai tela apagada
const shot = async (page, name) => { await page.waitForTimeout(1000); await page.addStyleTag({ content: '.toast{display:none!important}' }); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };
// posição do aviso temporário (toast): a distância até a barra de abas tem de ser a mesma em todas as telas
const avisoPos = async (page, rotulo) => {
  await page.waitForSelector('.toast', { timeout: 4000 }).catch(() => {});
  await page.waitForTimeout(700); // animação de entrada terminada
  const r = await page.evaluate(() => {
    const t = document.querySelector('.toast'); if (!t) return null;
    const b = t.getBoundingClientRect(), tab = document.querySelector('nav.tabs')?.getBoundingClientRect();
    return { texto: t.textContent, fundoAvisoAteBarra: tab ? Math.round(tab.top - b.bottom) : null };
  });
  console.log(`  aviso ${rotulo}: ${JSON.stringify(r)}`);
  return r;
};
// medição de rolagem lateral: scrollWidth da página e os elementos que passam da borda (right > largura da tela)
const medir = async (page, rotulo) => {
  const m = await page.evaluate(() => {
    const w = window.innerWidth;
    const fora = [...document.querySelectorAll('body *')].filter(e => { const b = e.getBoundingClientRect(); return b.width && b.right > w + 0.5; })
      .map(e => ({ tag: e.tagName.toLowerCase(), cls: String(e.className?.baseVal ?? e.className).slice(0, 60), id: e.id, right: Math.round(e.getBoundingClientRect().right) }));
    const cartoes = [...document.querySelectorAll('.card, .since, .kcard, .banner, .stat, .kpi, .radar-card')];
    const cortados = [];
    for (const c of cartoes) { const cb = c.getBoundingClientRect(); if (!cb.width) continue;
      for (const e of c.querySelectorAll('*')) { const b = e.getBoundingClientRect(); if (b.width && (b.right > cb.right + 1 || b.left < cb.left - 1)) { cortados.push({ cartao: c.className.toString().slice(0, 30), el: e.tagName.toLowerCase() + '.' + String(e.className?.baseVal ?? e.className).slice(0, 30) }); break; } } }
    return { w, sw: document.documentElement.scrollWidth, fora: fora.slice(0, 8), total: fora.length, cortados: cortados.slice(0, 8), totalCortados: cortados.length };
  });
  console.log(`  medida ${rotulo}: largura ${m.w}, scrollWidth ${m.sw}, elementos passando da borda ${m.total}, conteúdo fora do cartão ${m.totalCortados}`, m.total ? JSON.stringify(m.fora) : '', m.totalCortados ? JSON.stringify(m.cortados) : '');
  return m;
};
// espera a sincronização terminar
const synced = page => page.evaluate(async () => { await window.__app.cloud.requestSync(); await window.__app.idle(); return window.__app.cloud.state; });
async function signup(page, { name, email, code }) {
  await page.goto(URL);
  await page.waitForFunction(() => !!window.__app);
  await page.click('.toggle button[data-m=criar]');
  await page.fill('#nm', name);
  await page.fill('#em', email);
  await page.fill('#pw', 'senha-teste-123');
  if (code !== undefined) await page.fill('#cd', code);
  await page.click('#go');
}
const setTime = async (page, iso) => { await page.clock.setSystemTime(new Date(iso)); await page.reload(); await page.waitForFunction(() => !!window.__app); await page.evaluate(() => window.__app.idle()); };

async function addProduct(page, { name, qty, min, file, supplier, expiry = 'ND' }) {
  await nav(page, '#novo');
  await page.fill('#nm', name);
  await page.fill('#ct', 'Insumos');
  await page.fill('#fn', supplier || 'Cremer');
  await page.fill('#qt', String(qty));
  await page.fill('#mn', String(min));
  if (expiry === 'ND') await page.check('#nd'); else await page.fill('#vl', expiry);
  const t0 = Date.now();
  await page.setInputFiles('#f-gal', path.join(FIX, file));
  await page.waitForSelector('#pv:not(.hidden)');
  await page.waitForFunction(() => document.querySelector('#pv-line').naturalWidth > 0 && document.querySelector('#pv-orig').naturalWidth > 0);
  const ms = Date.now() - t0;
  const dims = await page.evaluate(() => ({
    lw: document.querySelector('#pv-line').naturalWidth, lh: document.querySelector('#pv-line').naturalHeight,
    ow: document.querySelector('#pv-orig').naturalWidth, oh: document.querySelector('#pv-orig').naturalHeight,
  }));
  await page.click('#save');
  await page.waitForFunction(() => location.hash.startsWith('#produto/'));
  await page.evaluate(() => window.__app.idle());
  try { await page.waitForURL(/#produto\//, { timeout: 10000 }); }
  catch (e) { await shot(page, 'erro-' + name.replace(/\W+/g, '-')); console.log('URL', page.url(), 'err:', await page.textContent('#err').catch(() => '?')); throw e; }
  return { ms, dims };
}

try {
  // ================= Dono cria a conta e a clínica =================
  const own = await device('dono');
  const op = own.page;
  await op.clock.install({ time: new Date('2026-11-26T08:30:00-03:00') }); // quinta, dia de conferência
  let code;
  await step('dono cria a primeira conta e vira dono', async () => {
    await op.goto(URL);
    await op.waitForSelector('.auth #em');
    await shot(op, '01-entrar');
    await signup(op, { name: 'Carlos', email: 'dono@teste.kf' });
    await waitHash(op, '#painel');
    await op.waitForSelector('.radar-card #radar-n'); assert.equal(await op.textContent('#radar-n'), '0'); assert.equal(await op.locator('.fold').count(), 0);
    assert.match(await op.textContent('#who'), /Carlos · Dono/);
  });
  await step('dono define início e prazo da conferência e vê o código da clínica', async () => {
    await nav(op, '#ajustes');
    await op.fill('#sd', '2026-11-26');
    await op.fill('#dl', '18:00');
    await op.click('#fs button');
    await synced(op);
    assert.equal(fake.tables.config[0].inicio, '2026-11-26');
    await nav(op, '#ajustes');
    code = (await op.textContent('#code')).trim();
    assert.equal(code, fake.tables.config[0].codigo_convite);
    await op.waitForSelector('#members .row');
    await shot(op, '08-ajustes-dono');
  });

  // ================= Celular do funcionário =================
  const { ctx, page } = await device('funcionario');
  await page.clock.install({ time: new Date('2026-11-26T09:00:00-03:00') });

  await step('funcionário com código errado não entra; com o código certo entra', async () => {
    await signup(page, { name: 'Bruna', email: 'bruna@teste.kf', code: 'ERRADO' });
    await page.getByText('Código da clínica inválido').waitFor();
    assert.equal(await page.textContent('h2'), 'Entrar na Clínica');
    await page.fill('#nm', 'Bruna');
    await page.fill('#cd', code.toLowerCase());
    await page.click('#go');
    await waitHash(page, '#painel');
    assert.match(await page.textContent('#who'), /Bruna · Funcionário/);
    assert.equal(fake.tables.membros.find(m => m.nome === 'Bruna').papel, 'funcionario');
  });

  await step('senha errada é recusada no login', async () => {
    const tmp = await device('tmp');
    await tmp.page.goto(URL);
    await tmp.page.fill('#em', 'bruna@teste.kf');
    await tmp.page.fill('#pw', 'errada');
    await tmp.page.click('#go');
    await tmp.page.getByText('E-mail ou senha incorretos.').waitFor();
    await tmp.ctx.close();
  });

  await step('validação do cadastro', async () => {
    await nav(page, '#novo');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /nome/);
    await page.fill('#nm', 'Teste');
    await page.fill('#qt', '2');
    await page.fill('#mn', '1');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /categoria/);
    await page.fill('#ct', 'Insumos');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /fornecedor/);
    assert.equal(await page.$eval('#fn', el => el.classList.contains('invalid')), true);
    await page.fill('#fn', 'Cremer');
    await page.fill('#mn', '0');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /mínimo/);
    await page.waitForTimeout(500); await shot(page, 'erro-formulario-minimo');
    await page.fill('#mn', '1');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /validade ou marque ND/);
    await page.check('#nd');
    assert.equal(await page.$eval('#vl', el => el.disabled), true);
    await page.uncheck('#nd');
    assert.ok(page.url().includes('#novo'), 'não pode salvar com campo faltando');
  });

  let r1, r2, r3;
  await step('cadastra produto com foto e gera desenho de traço', async () => {
    r1 = await addProduct(page, { name: 'Luva de Procedimento M', qty: 10, min: 4, file: 'produto.jpg' });
    await avisoPos(page, 'produto cadastrado (Estoque)');
    assert.deepEqual(r1.dims, { lw: 800, lh: 600, ow: 1200, oh: 900 });
    // desenho: fundo branco com traço escuro numa fração razoável da imagem
    const ink = await page.evaluate(async () => {
      const img = document.querySelector('#big');
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let dark = 0, other = 0;
      for (let i = 0; i < d.length; i += 4) { if (d[i] < 128) dark++; if (d[i] !== d[i + 1] || (d[i] !== 255 && d[i] !== 30)) other++; }
      return { ratio: dark / (d.length / 4), other };
    });
    assert.ok(ink.ratio > 0.02 && ink.ratio < 0.25, 'proporção de traço ' + ink.ratio);
    assert.equal(ink.other, 0, 'desenho deve ser só preto e branco');
    await shot(page, '02-produto-desenho');
    await page.click('.toggle button[data-v=orig]');
    assert.equal(await page.evaluate(() => document.querySelector('#big').naturalWidth || 0) >= 0, true);
    await page.waitForFunction(() => document.querySelector('#big').naturalWidth === 1200);
    await shot(page, '03-produto-foto-original');
  });

  await step('foto de celular "em pé" (EXIF) sai na orientação certa', async () => {
    r2 = await addProduct(page, { name: 'Álcool 70% 1L', qty: 3, min: 5, file: 'produto-exif6.jpg', supplier: 'Farmácia', expiry: '2026-12-20' });
    assert.deepEqual(r2.dims, { lw: 800, lh: 600, ow: 1200, oh: 900 });
  });

  await step('foto grande (12 MP, 4032x3024) é processada', async () => {
    r3 = await addProduct(page, { name: 'Gaze Estéril', qty: 20, min: 10, file: 'produto-grande.jpg', expiry: '2027-06-30' });
    assert.deepEqual(r3.dims, { lw: 800, lh: 600, ow: 1600, oh: 1200 });
    console.log('        tempo de conversão (12 MP, Chromium no servidor):', r3.ms, 'ms');
  });

  await step('nome duplicado é recusado', async () => {
    await nav(page, '#novo');
    await page.fill('#nm', 'gaze ESTÉRIL');
    await page.fill('#qt', '1'); await page.fill('#mn', '1');
    await page.click('#save');
    assert.match(await page.textContent('#err'), /Já existe/);
  });

  await step('produto abaixo do mínimo fica vermelho', async () => {
    await nav(page, '#estoque');
    await page.waitForSelector('#plist li');
    const low = await page.$$eval('li.prod.low .name', els => els.map(e => e.textContent));
    assert.deepEqual(low, ['Álcool 70% 1L']);
    assert.match(await page.textContent('#low-banner'), /1 produto abaixo do mínimo: Álcool 70% 1L/);
    const bg = await page.$eval('li.prod.low', el => getComputedStyle(el).borderColor);
    // no visual Relevo o destaque é o texto e a sombra afundada, não a borda
    if (!process.env.KF_VISUAL) assert.equal(bg, 'rgb(224, 121, 111)');
    // vermelho vem primeiro na lista
    assert.equal(await page.$eval('#plist li', el => el.textContent.includes('Álcool')), true);
    await page.waitForFunction(() => [...document.querySelectorAll('img.thumb')].every(i => i.naturalWidth > 0));
    await shot(page, '04-lista-com-vermelho');
  });

  await step('botões + e − atualizam e tiram/colocam o vermelho', async () => {
    const li = () => page.locator('li.prod', { hasText: 'Álcool' });
    // nada muda antes do Confirmar
    await li().locator('[data-qopen]').click();
    await li().locator('.qed [data-act=inc]').click();
    assert.match(await li().locator('.qed-sum').textContent(), /Entrada de 1 · de 3 para 4/);
    assert.equal(await li().locator('.n').textContent(), '3');
    await li().locator('[data-qcancel]').click();
    await page.waitForFunction(() => !document.querySelector('.qed'));
    assert.equal(await li().locator('.n').textContent(), '3');
    await qty(li(), 1);
    await page.waitForFunction(() => document.querySelector('li.prod.low .n')?.textContent === '4');
    await qty(li(), 1);
    await page.waitForFunction(() => !document.querySelector('li.prod.low'));
    assert.equal(await page.$('#low-banner'), null);
    await qty(li(), -1);
    await page.waitForSelector('li.prod.low');
    assert.equal(await li().locator('.n').textContent(), '4');
  });

  await step('editar produto (mínimo) mantém a foto', async () => {
    const id = await page.locator('li.prod', { hasText: 'Gaze' }).getAttribute('data-id');
    await nav(page, '#editar/' + id);
    await page.waitForFunction(() => document.querySelector('#pv-line').naturalWidth > 0);
    await page.fill('#mn', '25');
    await page.click('#save');
    await waitHash(page, '#produto/');
    await page.getByText('Abaixo do mínimo: tem 20, mínimo 25.').waitFor();
    await page.waitForFunction(() => document.querySelector('#big').naturalWidth === 800);
    await nav(page, '#editar/' + id);
    await page.fill('#mn', '10');
    await page.click('#save');
    await waitHash(page, '#produto/');
  });

  await step('dia do cadastro: não bloqueia (produtos recém-cadastrados)', async () => {
    await nav(page, '#estoque');
    assert.equal(await page.$('nav a.disabled'), null);
    await nav(page, '#conferencia');
    await page.getByText('A primeira conferência será em 30/11/2026 (segunda-feira).').waitFor(); // quinta: a primeira é na segunda 30/11
  });

  await step('27/11 (sexta): não é dia de conferência, não bloqueia', async () => {
    await setTime(page, '2026-11-27T08:00:00-03:00');
    await nav(page, '#estoque');
    await page.waitForSelector('#plist');
    assert.equal(await page.$('nav a.disabled'), null);
    await nav(page, '#conferencia');
    await page.getByText('A primeira conferência será em 30/11/2026 (segunda-feira).').waitFor();
  });

  await step('28/11 (sábado): sem conferência obrigatória', async () => {
    await setTime(page, '2026-11-28T09:00:00-03:00');
    await nav(page, '#estoque');
    await page.waitForSelector('#plist');
    assert.equal(await page.$('nav a.disabled'), null);
  });

  await step('30/11 (segunda): bloqueia as outras telas até contar', async () => {
    await setTime(page, '2026-11-30T08:00:00-03:00');
    await nav(page, '#estoque');
    await waitHash(page, '#conferencia');
    await page.getByText('Conte todos os produtos para liberar o app.').waitFor();
    assert.equal(await page.locator('nav a.disabled').count(), 3); // Painel, Estoque e Ajustes
    for (const h of ['#ajustes', '#novo', '#historico']) {
      await nav(page, h);
      await waitHash(page, '#conferencia');
    }
    // contagem cega: não mostra a quantidade do sistema
    const txt = await page.textContent('#clist');
    assert.ok(!/\b(10|4|20)\b/.test(txt), 'não deve mostrar quantidades: ' + txt);
    await page.waitForFunction(() => [...document.querySelectorAll('img.thumb')].every(i => i.naturalWidth > 0));
    await shot(page, '05-conferencia-bloqueada');
  });

  await step('rascunho da contagem sobrevive a fechar o app', async () => {
    const ci = name => page.locator('#clist li', { hasText: name }).locator('input');
    await ci('Álcool').fill('2');
    await ci('Gaze').fill('18');
    assert.equal(await page.isDisabled('#finish'), true);
    await page.reload();
    await page.waitForSelector('#clist');
    assert.equal(await ci('Álcool').inputValue(), '2');
    assert.equal(await ci('Gaze').inputValue(), '18');
    assert.equal(await page.textContent('#done-n'), '2');
  });

  await step('30/11 às 19h sem conferência: ATRASADA e bloqueado', async () => {
    await setTime(page, '2026-11-30T19:00:00-03:00');
    await waitHash(page, '#conferencia');
    await page.getByText('Conferência atrasada: o prazo de hoje (18:00) já passou.').waitFor();
  });

  await step('01/12 (terça): segunda-feira perdida exige justificativa; depois a contagem é opcional', async () => {
    await setTime(page, '2026-12-01T08:00:00-03:00');
    await waitHash(page, '#conferencia');
    await page.waitForSelector('#jt');
    assert.match(await page.textContent('#jdays'), /Segunda-feira, 30\/11\/2026/);
    await page.fill('#jt', 'curto');
    await page.click('#jsend');
    assert.match(await page.textContent('#jerr'), /pelo menos 10 letras/);
    await page.fill('#jt', 'Faltei por motivo de saúde.');
    await shot(page, '16-justificativa');
    await page.click('#jsend');
    await page.getByText('Hoje não é dia de conferência').waitFor();
    assert.equal(await page.$('nav a.disabled'), null);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS, 'qa', 'conferencia-semanal.png') });
    // contagem extra (opcional fora da segunda)
    await page.click('#extra');
    await page.waitForSelector('#clist');
    const ci = name => page.locator('#clist li', { hasText: name }).locator('input');
    for (const [n, v] of [['Álcool', 2], ['Gaze', 18], ['Luva', 9]]) await ci(n).fill(String(v));
    assert.equal(await page.isDisabled('#finish'), false);
    await page.click('#finish');
    await waitHash(page, '#estoque');
    await page.evaluate(() => window.__app.idle());
    const q = await page.$$eval('li.prod', els => Object.fromEntries(els.map(e => [e.querySelector('.name').textContent, e.querySelector('.n').textContent])));
    assert.deepEqual(q, { 'Álcool 70% 1L': '2', 'Gaze Estéril': '18', 'Luva de Procedimento M': '9' });
  });

  await step('após concluir, não bloqueia de novo ao reabrir', async () => {
    await page.reload();
    await page.waitForSelector('#plist');
    assert.ok(!page.url().includes('conferencia'));
  });

  await step('produtos, fotos e quantidades do funcionário chegam no celular do dono', async () => {
    await synced(page);
    assert.equal(fake.tables.produtos.length, 3);
    assert.equal(fake.files.size, 6); // 3 originais + 3 desenhos
    await setTime(op, '2026-12-01T09:00:00-03:00');
    await synced(op);
    await nav(op, '#estoque');
    const q = await op.$$eval('li.prod', els => Object.fromEntries(els.map(e => [e.querySelector('.name').textContent, e.querySelector('.n').textContent])));
    assert.deepEqual(q, { 'Álcool 70% 1L': '2', 'Gaze Estéril': '18', 'Luva de Procedimento M': '9' });
    assert.deepEqual(await op.$$eval('li.prod.low .name', els => els.map(e => e.textContent)), ['Álcool 70% 1L']);
    await op.waitForFunction(() => [...document.querySelectorAll('img.thumb')].length === 3 && [...document.querySelectorAll('img.thumb')].every(i => i.naturalWidth === 800));
    await shot(op, '09-dono-recebeu-produtos');
  });

  await step('dono altera um produto e o funcionário recebe', async () => {
    const li = op.locator('li.prod', { hasText: 'Álcool' });
    await qty(li, 3);
    await op.waitForFunction(() => !document.querySelector('li.prod.low'));
    await synced(op);
    await setTime(page, '2026-12-01T09:05:00-03:00');
    await synced(page);
    await nav(page, '#estoque');
    assert.equal(await page.locator('li.prod', { hasText: 'Álcool' }).locator('.n').textContent(), '5');
    assert.equal(await page.$('li.prod.low'), null);
  });

  await step('sem internet: alteração fica guardada e é enviada quando a internet volta', async () => {
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    const li = page.locator('li.prod', { hasText: 'Gaze' });
    await qty(li, -1);
    await page.waitForFunction(() => /offline · 1 pendente/.test(document.querySelector('#sync')?.textContent || ''));
    await shot(page, '10-offline-pendente');
    assert.equal(fake.tables.produtos.find(p => p.nome === 'Gaze Estéril').quantidade, 18);
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForFunction(() => /sincronizado/.test(document.querySelector('#sync')?.textContent || ''));
    assert.equal(fake.tables.produtos.find(p => p.nome === 'Gaze Estéril').quantidade, 17);
  });

  // versão 0.9.13: as duas mudanças somam (base 9 → +1 offline no funcionário, −1 no dono = 9); antes, valia só a última
  await step('conflito: dois celulares mudam o mesmo produto, as duas mudanças somam', async () => {
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await qty(page.locator('li.prod', { hasText: 'Luva' }), 1); // 09:05 → 10 (offline)
    await setTime(op, '2026-12-01T09:10:00-03:00');
    await nav(op, '#estoque');
    await qty(op.locator('li.prod', { hasText: 'Luva' }), -1);   // 09:10 → 8
    await synced(op);
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await synced(page);
    await nav(page, '#estoque');
    assert.equal(fake.tables.produtos.find(p => p.nome === 'Luva de Procedimento M').quantidade, 9);
    assert.equal(await page.locator('li.prod', { hasText: 'Luva' }).locator('.n').textContent(), '9');
  });

  await step('produto excluído some nos dois celulares', async () => {
    const id = await op.locator('li.prod', { hasText: 'Gaze' }).getAttribute('data-id');
    await nav(op, '#produto/' + id);
    await op.click('#del');
    await avisoPos(op, 'produto excluído (Estoque)');
    await waitHash(op, '#estoque');
    await synced(op);
    await synced(page);
    await nav(page, '#estoque');
    assert.equal(await page.locator('li.prod', { hasText: 'Gaze' }).count(), 0);
    assert.equal(fake.tables.produtos.find(p => p.id === id).excluido, true);
  });

  await step('dono troca o prazo e o funcionário passa a seguir o novo prazo', async () => {
    await nav(op, '#ajustes');
    await op.fill('#dl', '07:00');
    await op.click('#fs button');
    await synced(op);
    await setTime(page, '2026-12-07T08:00:00-03:00'); // segunda-feira, já passou das 07:00
    await synced(page);
    await page.evaluate(() => window.__app.render());
    await waitHash(page, '#conferencia');
    await page.getByText('Conferência atrasada: o prazo de hoje (07:00) já passou.').waitFor();
  });

  await step('dono vê quem conferiu e quando (vindo do celular do funcionário)', async () => {
    await setTime(op, '2026-12-01T20:00:00-03:00');
    await synced(op);
    const page = op;
    await nav(page, '#historico');
    await page.waitForSelector('table.hist');
    const rows = await page.$$eval('table.hist:first-of-type tbody tr', trs => trs.map(tr => [...tr.children].map(td => td.innerText.replace(/\s+/g, ' ').trim())));
    // uma linha por segunda-feira desde o início (26/11): só 30/11
    assert.equal(rows.filter(r => r[0]).length, 1);
    assert.equal(rows[0][0].startsWith('30/11/2026'), true);
    assert.match(rows[0][1], /^Justificada Bruna: “Faltei por motivo de saúde.”/);
    assert.ok(fake.tables.conferencias.some(c => !c.justificativa && c.dia === '2026-12-01'), 'contagem extra de 01/12 chegou');
    const j = fake.tables.conferencias.find(c => c.justificativa);
    assert.deepEqual([j.justificativa, j.dias], ['Faltei por motivo de saúde.', ['2026-11-30']]);
    await page.click('summary');
    await shot(page, '06-historico-dono');
  });

  await step('dono vê aviso de conferência atrasada e nunca é bloqueado', async () => {
    await setTime(op, '2026-12-07T09:00:00-03:00'); // segunda, depois do prazo (07:00)
    await synced(op);
    await nav(op, '#estoque');
    assert.ok(op.url().includes('#estoque'));
    await op.getByText('O prazo de hoje passou e o funcionário ainda não contou o estoque.').waitFor();
    await shot(op, '07-dono-aviso-atrasada');
  });

  await step('radar no painel: alerta, reposição por fornecedor e desenho sem foto', async () => {
    await nav(op, '#novo');
    await op.fill('#nm', 'Agulha 31G');
    await op.fill('#ct', 'Insumos');
    await op.fill('#fn', 'Mercado Livre');
    await op.fill('#qt', '0');
    await op.fill('#mn', '2');
    await op.check('#nd');
    await op.click('#save');
    await waitHash(op, '#produto/');
    await op.waitForSelector('.hero svg.ill');
    await op.getByText('Comprar pelo menos 2.').waitFor();
    await shot(op, '13-produto-sem-foto-desenho');
    await synced(op);
    const row = fake.tables.produtos.find(p => p.nome === 'Agulha 31G');
    assert.equal(row.fornecedor, 'Mercado Livre');
    assert.equal(row.categoria, 'Insumos');
    assert.equal(row.sem_validade, true);
    assert.equal(row.validade, null);
    assert.equal(fake.tables.produtos.find(p => p.nome === 'Álcool 70% 1L').validade, '2026-12-20');
    await nav(op, '#painel');
    await op.waitForFunction(() => document.querySelector('#radar-n')?.textContent === '1');
    assert.deepEqual(await op.$$eval('#alist li.prod .name', els => els.map(e => e.textContent)), ['Agulha 31G']);
    assert.equal(await op.locator('#alist li.prod .ping').count(), 1);
    assert.match(await op.textContent('#shop'), /Mercado Livre.*Agulha 31G/s);
    assert.equal(await op.inputValue('#shop .oi-row:has-text("Agulha 31G") input.n'), '2');
    assert.equal((await op.textContent('#shop .oi-row:has-text("Agulha 31G") .of')).trim(), 'sugerido');
    await op.waitForFunction(() => document.querySelectorAll('.radar .blip').length >= 1);
    assert.match(await op.textContent('.since'), /segundas? sem conferência|Estoque conferido hoje|Última em|Nenhuma conferência/);
    console.log('       aviso do radar:', (await op.textContent('.since')).replace(/\s+/g, ' ').trim());
    await shot(op, '11-painel-radar');
    // capturas do padrão de líquidos: fim da rolagem, par − / + pressionado (sem clique, não muda dados), barra de nível e conferência
    await op.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); for (const el of document.querySelectorAll('main, #app, .view, body > div')) { if (el.scrollHeight > el.clientHeight + 2) el.scrollTop = el.scrollHeight; } });
    await op.waitForTimeout(400); await shot(op, '40-painel-fim');
    await op.evaluate(() => { window.scrollTo(0, 0); for (const el of document.querySelectorAll('main, #app, .view, body > div')) el.scrollTop = 0; });
    await nav(op, '#estoque'); await shot(op, '42-estoque-barra');
    await nav(op, '#conferencia'); await shot(op, '43-conferencia');
    await nav(op, '#painel');
    await nav(op, '#estoque/alerta');
    assert.deepEqual(await op.$$eval('#plist li.prod .name', els => els.map(e => e.textContent)), ['Agulha 31G']);
    await shot(op, '12-estoque-filtro-alerta');
  });

  // versão 0.9.29: o Painel cabe em poucas telas; cada seção é uma dobra que abre no lugar
  await step('Painel em dobras: seção abre e fecha no lugar, sem a lista repetida "No limite"', async () => {
    await nav(op, '#painel');
    assert.equal(await op.locator('#wlist').count(), 0);
    const f = op.locator('.fold[data-fold="alerta"]');
    assert.equal(await f.locator('.fold-h').getAttribute('aria-expanded'), 'true');
    await f.locator('.fold-h').click();
    assert.equal(await f.locator('.fold-h').getAttribute('aria-expanded'), 'false');
    await op.waitForFunction(() => document.querySelector('.fold[data-fold="alerta"] .fold-b').getBoundingClientRect().height < 1);
    // continua fechada depois de a tela se redesenhar
    await op.evaluate(async () => { await window.__app.render(); await window.__app.idle(); });
    assert.equal(await f.locator('.fold-h').getAttribute('aria-expanded'), 'false');
    await f.locator('.fold-h').click();
    await op.waitForFunction(() => document.querySelector('.fold[data-fold="alerta"] .fold-b').getBoundingClientRect().height > 40);
    assert.equal(await op.locator('#alist li.prod').count(), 1);
  });

  await step('validade: radar de vencimento, filtro e ND', async () => {
    await nav(op, '#painel');
    assert.deepEqual(await op.$$eval('#elist li.prod .name', els => els.map(e => e.textContent)), ['Álcool 70% 1L']);
    assert.match(await op.textContent('#elist .pill.exp'), /Vence em \d+ dias/);
    await op.waitForFunction(() => [...document.querySelectorAll('img.thumb')].every(i => i.naturalWidth > 0));
    await shot(op, '14-painel-validade');
    await nav(op, '#estoque/validade');
    assert.deepEqual(await op.$$eval('#plist li.prod .name', els => els.map(e => e.textContent)), ['Álcool 70% 1L']);
    const ag = fake.tables.produtos.find(p => p.nome === 'Agulha 31G').id;
    await nav(op, '#produto/' + ag);
    assert.equal(await op.textContent('#f-vl'), 'ND · sem validade');
    const gz = fake.tables.produtos.find(p => p.nome === 'Álcool 70% 1L').id;
    await nav(op, '#produto/' + gz);
    assert.match(await op.textContent('#f-vl'), /20\/12\/2026 · Vence em \d+ dias/);
    await shot(op, '15-produto-validade');
  });

  // ================= versão 0.7 =================
  const prod = name => fake.tables.produtos.find(p => p.nome === name);
  await step('preço e código de barras no cadastro; movimentos chegam no servidor', async () => {
    const al = prod('Álcool 70% 1L');
    await nav(op, '#editar/' + al.id);
    await op.fill('#pr', '12,50');
    await op.fill('#bc', '7891234567895');
    await op.click('#save');
    await waitHash(op, '#produto/');
    await synced(op);
    assert.equal(Number(prod('Álcool 70% 1L').preco), 12.5);
    assert.equal(prod('Álcool 70% 1L').codigo_barras, '7891234567895');
    assert.match(await op.textContent('.facts'), /Preço unitário\s*R\$\s*12,50/);
    const tipos = new Set(fake.tables.movimentos.map(m => m.tipo));
    assert.ok(tipos.has('conferencia') && tipos.has('saida') && tipos.has('entrada'), 'tipos: ' + [...tipos].join(','));
    assert.ok(fake.tables.movimentos.every(m => m.por_user && m.por_nome));
  });

  await step('registrar entrada com validade cria lote e entra no gasto', async () => {
    const al = prod('Álcool 70% 1L');
    const before = Number(al.quantidade);
    await nav(op, '#produto/' + al.id);
    await op.fill('#in-q', '10');
    await op.fill('#in-d', '2027-03-10');
    await op.click('#in-f button[type=submit]');
    await op.waitForFunction(() => /2027|10\/03/.test(document.querySelector('ul.lots')?.textContent || ''));
    await synced(op);
    const a = prod('Álcool 70% 1L');
    assert.equal(a.quantidade, before + 10);
    assert.deepEqual(a.lotes.map(l => [l.validade, l.qtd]), [['2027-03-10', 10]]);
    const m = fake.tables.movimentos.filter(x => x.produto === 'Álcool 70% 1L' && x.tipo === 'entrada').pop();
    assert.deepEqual([m.delta, Number(m.preco)], [10, 12.5]);
    // as unidades antigas viram um lote vencido e são descartadas como perda
    await op.fill('#lot-d', '2026-11-30');
    await op.click('#lot-f button[type=submit]');
    await op.waitForSelector('[data-discard]');
    assert.match(await op.textContent('ul.lots li:first-child'), /Usar primeiro/);
    await shot(op, '16-lotes');
    await op.click('[data-discard]');
    await op.waitForFunction(() => !document.querySelector('[data-discard]'));
    await synced(op);
    const b = prod('Álcool 70% 1L');
    assert.equal(b.quantidade, 10);
    assert.equal(String(b.validade).slice(0, 10), '2027-03-10');
    assert.ok(fake.tables.movimentos.some(x => x.tipo === 'perda' && x.produto === 'Álcool 70% 1L' && x.delta === -before));
  });

  await step('alterar a validade de um lote depois do cadastro (versão 0.9.12)', async () => {
    const al = prod('Álcool 70% 1L');
    await nav(op, '#produto/' + al.id);
    // "Alterar validade" no quadro de dados abre a edição do único lote
    await op.click('#vl-lots');
    await op.waitForSelector('ul.lots li.editing #le-d');
    assert.equal(await op.inputValue('#le-d'), '2027-03-10');
    await op.waitForTimeout(500);
    await op.locator('#lotes').scrollIntoViewIfNeeded();
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'lote-alterar-validade.png') });
    // cancelar volta a linha como estava, e o botão continua funcionando
    await op.click('#le-x');
    await op.waitForFunction(() => !document.querySelector('ul.lots li.editing'));
    await op.click('[data-lot-edit]');
    await op.fill('#le-d', '2027-04-15');
    await op.click('.lot-edit button[type=submit]');
    await op.waitForFunction(() => !document.querySelector('ul.lots li.editing') && /15\/04\/2027/.test(document.querySelector('ul.lots')?.textContent || ''));
    assert.match(await op.textContent('#f-vl'), /15\/04\/2027/);
    await synced(op);
    const a = prod('Álcool 70% 1L');
    assert.deepEqual(a.lotes.map(l => [l.validade, l.qtd]), [['2027-04-15', 10]]);
    assert.equal(String(a.validade).slice(0, 10), '2027-04-15');
    assert.equal(a.quantidade, 10);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'lote-validade-alterada.png') });
    await op.locator('.facts').screenshot({ path: path.join(SHOTS, 'qa', 'lote-dados-validade.png') });
  });

  await step('pedido de compra: pedido feito, recebido com validade entra no estoque', async () => {
    await nav(op, '#painel');
    const grp = op.locator('.supplier', { hasText: 'Mercado Livre' });
    assert.match(await grp.locator('a', { hasText: 'WhatsApp' }).getAttribute('href'), /^https:\/\/wa\.me\/\?text=.*Agulha%2031G/);
    // versão 0.9.7: a quantidade sugerida pode ser ajustada antes do pedido (para mais e para menos)
    const row = grp.locator('.oi-row', { hasText: 'Agulha 31G' });
    const sug = Number(await row.locator('input.n').inputValue());
    await row.locator('[data-oq="1"]').click(); await row.locator('[data-oq="1"]').click(); await row.locator('[data-oq="1"]').click();
    await row.locator('[data-oq="-1"]').click();
    await op.evaluate(() => window.__app.idle());
    assert.equal(await row.locator('input.n').inputValue(), String(sug + 2));
    assert.equal((await row.locator('.of').textContent()).trim(), `sugerido ${sug}`);
    assert.match(await grp.locator('a', { hasText: 'WhatsApp' }).getAttribute('href'), new RegExp(`text=.*${sug + 2}%20x%20Agulha|text=.*${sug + 2}.*Agulha`));
    await row.locator('input.n').fill('12'); await row.locator('input.n').press('Enter');
    await op.evaluate(() => window.__app.idle());
    assert.equal((await row.locator('.of').textContent()).trim(), `sugerido ${sug}`);
    // o ajuste continua depois de sair e voltar ao painel
    await nav(op, '#estoque'); await nav(op, '#painel');
    assert.equal(await op.inputValue('.supplier:has-text("Mercado Livre") .oi-row:has-text("Agulha 31G") input.n'), '12');
    await grp.locator('[data-order]').click();
    await avisoPos(op, 'pedido registrado (Pedido)');
    // Pedido feito abre o pedido para conferir quantidade e valor pago
    await waitHash(op, '#pedido/');
    await op.waitForSelector('#ped .pi');
    await synced(op);
    const o = fake.tables.pedidos.find(x => x.fornecedor === 'Mercado Livre');
    assert.equal(o.status, 'feito');
    assert.equal(o.itens[0].nome, 'Agulha 31G');
    assert.equal(o.itens[0].qtd, 12);
    // sem preço cadastrado: o total avisa o item sem valor (o valor pago é testado no passo da caixa)
    assert.match((await op.textContent('#o-total')).replace(/\s+/g, ' '), /Total do pedido\s*—\s*1 item sem valor/);
    // fornecedor: lista dos já cadastrados
    assert.ok((await op.$$eval('#o-sup option', els => els.map(e => e.textContent))).length >= 3);
    await op.waitForTimeout(400);
    await op.setViewportSize({ width: 390, height: 844 }); await op.waitForTimeout(500);
    { const med = await medir(op, 'dono pedido de compra (390)'); assert.ok(med.sw <= med.w, `pedido de compra: rolagem lateral (scrollWidth ${med.sw} > ${med.w})`); }
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-tela.png') });
    // depois do pedido feito, o ajuste no painel muda o próprio pedido
    await nav(op, '#painel');
    await row.locator('[data-oq="-1"]').click(); await row.locator('[data-oq="-1"]').click();
    assert.equal(await row.locator('input.n').inputValue(), '10');
    await op.evaluate(() => window.__app.idle());
    await synced(op);
    assert.equal(fake.tables.pedidos.find(x => x.id === o.id).itens[0].qtd, 10);
    await op.setViewportSize({ width: 390, height: 844 });
    await op.evaluate(() => { document.querySelector('.fold[data-fold="pedido"]').scrollIntoView({ block: 'start' }); scrollBy(0, -110); });
    await op.waitForTimeout(500);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-ajustado.png') });
    await op.click('.order-tag');
    await waitHash(op, '#pedido/');
    await op.waitForSelector('#ped'); await op.waitForTimeout(900);
    await shot(op, '17-pedido');
    assert.equal(await op.locator('#rcv').isHidden(), true);
    await op.click('#o-rcv-open');
    const agQ = prod('Agulha 31G').quantidade;
    const want = fake.tables.pedidos.find(x => x.id === o.id).itens[0].qtd;
    assert.equal(want, 10);
    assert.match(await op.textContent('#rcv'), /pedido: 10/);
    // Agulha é ND: não pede validade
    await op.click('#rcv button[type=submit]');
    await waitHash(op, '#painel');
    await synced(op);
    assert.equal(fake.tables.pedidos.find(x => x.id === o.id).status, 'recebido');
    assert.equal(prod('Agulha 31G').quantidade, agQ + want);
    assert.ok(fake.tables.movimentos.some(x => x.pedido_id === o.id && x.tipo === 'entrada' && x.fornecedor === 'Mercado Livre'));
  });

  await step('leitor de código de barras abre o produto (Estoque) e acha o item (Conferência)', async () => {
    await nav(op, '#estoque');
    await op.evaluate(() => { window.__KF_FAKE_SCAN = '7891234567895'; });
    await op.click('#l-scan');
    await waitHash(op, '#produto/');
    assert.equal(await op.textContent('h2'), 'Álcool 70% 1L');
    await op.evaluate(() => { delete window.__KF_FAKE_SCAN; });
  });

  await step('código novo: sugere o nome pela base pública, liga a um produto ou cadastra um novo', async () => {
    // bases públicas imitadas: Open Food Facts conhece 7894900011517; as outras não conhecem nada
    await op.context().route(/open(food|beauty|products)facts\.org\/api\/v2\/product\//, route => {
      const u = route.request().url();
      if (u.includes('openfoodfacts') && u.includes('7894900011517'))
        return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
          body: JSON.stringify({ status: 1, product: { product_name: 'LUVA NITRILICA AZUL', quantity: '100 un', brands: 'Marca Teste' } }) });
      return route.fulfill({ status: 404, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"status":0}' });
    });
    await op.setViewportSize({ width: 390, height: 844 });
    // 1) achou na base: mostra a sugestão e cadastra com o nome
    await nav(op, '#estoque');
    await op.evaluate(() => { window.__KF_FAKE_SCAN = '7894900011517'; });
    await op.click('#l-scan');
    await waitHash(op, '#codigo/7894900011517');
    await op.waitForSelector('.bc-found');
    assert.match(await op.textContent('.bc-found'), /Luva Nitrilica Azul 100 un.*Marca Teste · Open Food Facts/s);
    // a busca de produto existente já começa pela primeira palavra da sugestão
    assert.equal(await op.inputValue('#bl-q'), 'Luva');
    assert.match(await op.textContent('#bl-list'), /Luva de Procedimento M/);
    await op.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'codigo-novo-sugestao.png') });
    await op.click('#bc-new');
    await waitHash(op, '#novo');
    assert.equal(await op.inputValue('#nm'), 'Luva Nitrilica Azul 100 un');
    assert.equal(await op.inputValue('#bc'), '7894900011517');
    assert.match(await op.textContent('#f'), /Nome sugerido pela base pública/);
    // 2) não achou: liga a um produto que já existe
    await nav(op, '#estoque');
    await op.evaluate(() => { window.__KF_FAKE_SCAN = '7890000000017'; });
    await op.click('#l-scan');
    await waitHash(op, '#codigo/7890000000017');
    await op.waitForFunction(() => /Não achei este código/.test(document.querySelector('#bc-sug')?.textContent || ''));
    await op.fill('#bl-q', 'agulha');
    await op.dispatchEvent('#bl-q', 'input');
    await op.click('#bl-list .bl-it');
    await waitHash(op, '#produto/');
    const ag = fake.tables.produtos.find(p => p.nome === 'Agulha 31G');
    await synced(op);
    assert.equal(fake.tables.produtos.find(p => p.id === ag.id).codigo_barras, '7890000000017');
    // 3) ler de novo o mesmo código abre o produto direto
    await nav(op, '#estoque');
    await op.evaluate(() => { window.__KF_FAKE_SCAN = '7890000000017'; });
    await op.click('#l-scan');
    await waitHash(op, '#produto/' + ag.id);
    await op.evaluate(() => { delete window.__KF_FAKE_SCAN; });
    await op.context().unroute(/open(food|beauty|products)facts\.org\/api\/v2\/product\//);
  });

  await step('relatórios: resumo do mês com gasto, perdas e fornecedores', async () => {
    await nav(op, '#historico');
    const t = (await op.textContent('main')).replace(/\s+/g, ' ');
    assert.match(t, /Resumo do mês/);
    assert.match(t, /Gasto no mês\s*R\$\s*125,00/);
    assert.match(t, /Perdas \(vencidos\)\s*R\$\s*\d/);
    assert.match(t, /Gasto por fornecedor/);
    // espera a transição de entrada (fade-up) terminar, senão a captura sai com o cabeçalho ainda apagado
    // o aviso de teste ("Código ligado…") some sozinho em poucos segundos; espera antes da captura
    await op.waitForTimeout(4500);
    await op.screenshot({ path: path.join(SHOTS, '18-relatorios.png'), fullPage: true });
    // tocar de novo na aba atual volta ao topo
    await op.evaluate(() => window.scrollTo(0, 900));
    await op.click('#tabs a[data-tab=historico]');
    await op.waitForFunction(() => window.scrollY === 0);
  });

  await step('preços: preencher de uma vez, salva na hora e sincroniza', async () => {
    await nav(op, '#historico');
    await op.click('.fill-prices');
    await waitHash(op, '#precos');
    const n0 = Number(await op.textContent('[data-n=falta]'));
    assert.ok(n0 >= 1, 'deveria haver produtos sem preço');
    const rows = op.locator('.pr-row');
    const first = await rows.nth(0).getAttribute('data-id');
    await rows.nth(0).locator('input').fill('3,2');
    await rows.nth(0).locator('input').press('Enter');
    await op.waitForFunction(() => /Salvo/.test(document.querySelector('.pr-row .st')?.textContent || ''));
    assert.equal(await op.evaluate(() => document.activeElement === document.querySelectorAll('.pr-row input')[1]), true, 'Enter passa para o próximo');
    assert.equal(await rows.nth(0).locator('input').inputValue(), '3,20');
    assert.equal(await op.textContent('[data-n=falta]'), String(n0 - 1));
    await rows.nth(1).locator('input').fill('abc');
    await rows.nth(1).locator('input').press('Tab');
    await op.waitForSelector('.pr-row.bad');
    await rows.nth(1).locator('input').fill('');
    await rows.nth(1).locator('input').press('Tab');
    await synced(op);
    assert.equal(Number(fake.tables.produtos.find(p => p.id === first).preco), 3.2);
    // preço novo: compara com o anterior (subiu) e mostra o histórico
    await op.click('#pf [data-f=todos]');
    const r0 = op.locator(`.pr-row[data-id="${first}"]`);
    await op.clock.runFor(60000); // um minuto depois
    await r0.locator('input').fill('4');
    await r0.locator('input').press('Tab');
    await op.waitForFunction(id => /Antes R\$\s*3,20.*▲\s*\+25%/.test(document.querySelector(`.pr-row[data-id="${id}"] .tr`)?.textContent || ''), first);
    assert.match(await op.textContent('#psum'), /▲ 1 subiu/);
    await r0.locator('.ph-tog').click();
    const hist = (await r0.locator('.ph-box').textContent()).replace(/\s+/g, ' ');
    assert.match(hist, /R\$\s*4,00\s*▲ \+25%/);
    assert.match(hist, /R\$\s*3,20/);
    await synced(op);
    assert.deepEqual(fake.tables.movimentos.filter(m => m.produto_id === first && m.tipo === 'preco').map(m => [Number(m.preco), m.delta]), [[3.2, 0], [4, 0]]);
    await op.click('#pf [data-f=subiu]');
    await op.waitForSelector('#pf [data-f=subiu].on');
    assert.equal(await op.locator('.pr-row').count(), 1);
    await r0.locator('.ph-tog').click();
    await op.screenshot({ path: path.join(SHOTS, '19-precos.png'), fullPage: true });
    await nav(op, '#produto/' + first);
    assert.match((await op.textContent('.price-hist')).replace(/\s+/g, ' '), /preço atualizado/);
    assert.match(await op.textContent('.facts'), /Antes R\$\s*3,20/);
  });

  await step('conferência rápida: mais usados primeiro e "Próximo" pula para o seguinte', async () => {
    // dois itens parados (sem uso no mês) para separar as seções
    for (const n of ['Campo Cirúrgico', 'Fio de Sutura']) {
      await nav(op, '#novo');
      await op.fill('#nm', n); await op.fill('#ct', 'Insumos'); await op.fill('#fn', 'Dental Cremer');
      await op.fill('#qt', '40'); await op.fill('#mn', '5'); await op.check('#nd');
      await op.click('#save'); await waitHash(op, '#produto/');
    }
    await nav(op, '#conferencia');
    if (await op.$('#extra')) await op.click('#extra');
    await op.waitForSelector('#clist input');
    const names = (await op.locator('#clist li .info').allTextContents()).map(t => t.replace(/\s+/g, ' ').trim());
    console.log('       ordem da contagem:', names.join(' | '));
    const secs = (await op.locator('.count-sec h3').allTextContents()).map(t => t.replace(/\s+/g, ' ').trim());
    assert.deepEqual(secs, ['Conferir Primeiro 3', 'Pouco Movimento 2']);
    assert.match(names[3], /^Campo Cirúrgico/);
    await op.waitForTimeout(900); await op.screenshot({ path: path.join(SHOTS, '20-conferencia-ordem.png'), fullPage: true });
    const inputs = op.locator('#clist input');
    await inputs.nth(0).fill('1');
    await inputs.nth(0).press('Enter');
    assert.equal(await op.evaluate(() => document.activeElement === document.querySelectorAll('#clist input')[1]), true);
    await inputs.nth(0).fill('');
    await op.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('kf-contagem-')).forEach(k => localStorage.removeItem(k)));
  });

  await step('preços em queda: o dono vê a última busca no painel; o funcionário não', async () => {
    const hoje = await op.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
    const velha = '2020-01-06';
    const base = { produto_id: null, titulo: null, destaque: true };
    fake.tables.ofertas_preco.push(
      { ...base, id: 1, rodada: velha, produto: 'Item antigo', loja: 'Mercado Livre', link: 'https://example.com/a', embalagem: null, preco: 10, preco_unit: 10, antes_unit: 20, queda_pct: 50, recomendacao: null },
      { ...base, id: 2, rodada: hoje, produto: 'Seringa 1 ml com luer lock', loja: 'Mercado Livre', link: 'https://example.com/s', embalagem: 'caixa com 100', preco: 111.15, preco_unit: 1.1115, antes_unit: 1.399, queda_pct: 20.55, recomendacao: 'Vale antecipar: dura 6 semanas e não vence.' },
      { ...base, id: 3, rodada: hoje, produto: 'Compressa de gaze estéril 7,5 × 7,5 cm', loja: 'Dental Cremer', link: 'https://example.com/g', embalagem: 'pacote com 10', preco: 0.77, preco_unit: 0.077, antes_unit: 0.096, queda_pct: 19.8, recomendacao: 'Estoque cheio. Esperar.' },
      { ...base, id: 4, rodada: hoje, produto: 'Não é queda', loja: 'Dental Cremer', link: null, embalagem: null, preco: 1, preco_unit: 1, antes_unit: 1, queda_pct: 0, recomendacao: null, destaque: false });
    await op.setViewportSize({ width: 390, height: 844 });
    await nav(op, '#painel');
    await op.waitForSelector('.offers .of-it');
    assert.deepEqual(await op.$$eval('.offers .of-n', els => els.map(e => e.firstChild.textContent.trim())), ['Seringa 1 ml com Luer Lock', 'Compressa de Gaze Estéril 7,5 × 7,5 cm']);
    assert.match(await op.textContent('.offers .of-it:first-of-type .of-p'), /R\$ 1,11.*antes 1,40 · −21%/s);
    assert.equal(await op.getAttribute('.offers .of-it >> nth=0', 'href'), 'https://example.com/s');
    assert.match(await op.textContent('.offers .of-it >> nth=1'), /R\$ 0,077.*antes 0,096 · −20%/s);
    await op.evaluate(() => document.querySelector('.offers').scrollIntoView({ block: 'center' })); await op.waitForTimeout(400);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'precos-em-queda.png') });
    await nav(page, '#painel');
    await page.waitForTimeout(600);
    assert.equal(await page.locator('.offers').count(), 0);
  });

  await step('revisão visual: todas as telas no tamanho do iPhone (390x844)', async () => {
    mkdirSync(path.join(SHOTS, 'qa', 'tela'), { recursive: true });
    const id = fake.tables.produtos.find(p => p.nome === 'Álcool 70% 1L').id;
    const screens = [['dono', op, ['#painel', '#estoque', '#estoque/alerta', '#produto/' + id, '#editar/' + id, '#novo', '#conferencia', '#historico', '#precos', '#ajustes']],
      ['func', page, ['#painel', '#estoque', '#conferencia', '#ajustes']]];
    for (const [who, pg, routes] of screens) {
      await pg.setViewportSize({ width: 390, height: 844 });
      for (const r of routes) {
        await nav(pg, r);
        await pg.waitForTimeout(900);
        // nada pode passar da largura da tela
        const over = await pg.evaluate(() => [...document.querySelectorAll('main *')].filter(e => { if (e.closest('.face-tap, .chips, .hscroll')) return false; const b = e.getBoundingClientRect(); return b.width && (b.right > innerWidth + 1 || b.left < -1); }).slice(0, 5).map(e => e.tagName + '.' + e.className + '#' + e.id));
        assert.deepEqual(over, [], `${who} ${r}: elementos passando da tela`);
        const med = await medir(pg, `${who} ${r}`); assert.ok(med.sw <= med.w, `${who} ${r}: rolagem lateral (scrollWidth ${med.sw} > ${med.w})`);
        if (r.startsWith('#editar')) { await pg.evaluate(() => document.querySelector('.vrow, .lot-note').scrollIntoView({ block: 'center' })); await pg.waitForTimeout(300); await pg.screenshot({ path: path.join(SHOTS, 'qa', 'vrow.png') }); }
        await pg.screenshot({ path: path.join(SHOTS, 'qa', `${who}-${r.slice(1).replace(/\//g, '_').slice(0, 20)}.png`), fullPage: true });
        // a tela como aparece no celular (topo), para revisar o vidro (Liquid Glass) em todas as telas
        await pg.evaluate(() => window.scrollTo(0, 0)); await pg.waitForTimeout(200);
        await pg.screenshot({ path: path.join(SHOTS, 'qa', 'tela', `${who}-${r.slice(1).split('/')[0]}${r.includes('/alerta') ? '-alerta' : ''}.png`) });
        if (r === '#estoque' && who === 'dono') {
          await pg.screenshot({ path: path.join(SHOTS, 'qa', 'estoque-tela-topo.png') });
          await pg.evaluate(() => window.scrollTo(0, 430)); await pg.waitForTimeout(400);
          await pg.screenshot({ path: path.join(SHOTS, 'qa', 'estoque-tela-rolada.png') });
        }
      }
    }
  });

  await step('deslizar o dedo para os lados troca de tela em todas as telas', async () => {
    await op.setViewportSize({ width: 412, height: 839 });
    const cdp = await op.context().newCDPSession(op);
    // gesto de toque real (touchstart/move/end), como o dedo no celular
    const swipe = async (x0, y0, x1, y1, ms = 250) => {
      const pt = (x, y) => [{ x, y, id: 1 }];
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(x0, y0) });
      for (let k = 1; k <= 6; k++) {
        await op.waitForTimeout(ms / 6);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(x0 + (x1 - x0) * k / 6, y0 + (y1 - y0) * k / 6) });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await op.waitForTimeout(150);
      await op.evaluate(() => window.__app.idle());
    };
    const left = (y = 420) => swipe(320, y, 110, y + 10);
    const right = (y = 420) => swipe(110, y, 320, y + 10);
    const hash = () => op.evaluate(() => location.hash);
    const id = fake.tables.produtos.find(p => p.nome === 'Álcool 70% 1L').id;

    // abas principais, da primeira à última e de volta
    await nav(op, '#painel');
    const order = ['#estoque', '#conferencia', '#historico', '#ajustes'];
    for (const h of order) { await left(); assert.equal(await hash(), h, 'esquerda deveria ir para ' + h); }
    await left(); assert.equal(await hash(), '#ajustes', 'última aba: fica onde está');
    for (const h of ['#historico', '#conferencia', '#estoque', '#painel']) { await right(); assert.equal(await hash(), h, 'direita deveria ir para ' + h); }
    await right(); assert.equal(await hash(), '#painel', 'primeira aba: fica onde está');

    // telas de detalhe: direita volta, esquerda vai para a aba seguinte
    await nav(op, '#produto/' + id); await right(); assert.equal(await hash(), '#estoque');
    await nav(op, '#produto/' + id); await left(); assert.equal(await hash(), '#conferencia');
    await nav(op, '#precos'); await right(700); assert.equal(await hash(), '#historico');
    await nav(op, '#estoque/alerta'); await left(700); assert.equal(await hash(), '#conferencia');
    // formulário com alteração pergunta antes de sair (o teste aceita a pergunta)
    await nav(op, '#editar/' + id);
    await op.fill('#nm', 'Álcool 70% 1L teste');
    await op.evaluate(() => document.activeElement.blur());
    const sobre = h => op.evaluate(h => { document.querySelector(h).click(); }, h);
    const perguntou = async () => { await op.waitForSelector('.leave-yes'); assert.match(await op.textContent('.hold-box'), /sair sem salvar/i); assert.equal(await hash(), '#editar/' + id, 'fica no cadastro enquanto pergunta'); };
    const digitado = () => op.inputValue('#nm');
    // trocar de app e voltar não apaga o que foi digitado
    await op.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await op.evaluate(() => window.__app.idle());
    assert.equal(await digitado(), 'Álcool 70% 1L teste', 'trocar de app não apaga');
    // Voltar, aba e voltar do celular: perguntam, e "Continuar editando" mantém tudo
    for (const sair of [() => sobre('#main a.back'), () => sobre('#tabs a[data-tab="painel"]'), () => op.evaluate(() => history.back())]) {
      await sair(); await perguntou();
      await op.click('.leave-no');
      assert.equal(await digitado(), 'Álcool 70% 1L teste', 'continua com o que foi digitado');
    }
    await right(300); await perguntou();
    await op.click('.leave-yes'); await waitHash(op, '#produto/');
    // sem alteração, sai direto
    await nav(op, '#editar/' + id); await sobre('#main a.back'); await waitHash(op, '#produto/');
    assert.equal(await op.locator('.leave-yes').count(), 0, 'sem alteração não pergunta');
    assert.equal(await hash(), '#produto/' + id);
    assert.equal(fake.tables.produtos.find(p => p.id === id).nome, 'Álcool 70% 1L', 'não salvou nada');

    // o que NÃO pode trocar de tela
    await nav(op, '#estoque');
    // os filtros agora quebram linha (não rolam de lado), então deslizar sobre eles troca de tela como no resto
    const chips = await op.locator('#filters').boundingBox();
    assert.equal(await op.evaluate(() => { const e = document.querySelector('#filters'); return e.scrollWidth > e.clientWidth + 2; }), false, 'filtros cabem na tela');
    await swipe(300, chips.y + chips.height / 2, 120, chips.y + chips.height / 2);
    assert.equal(await hash(), '#conferencia', 'deslizar sobre os filtros troca de tela');
    await nav(op, '#estoque');
    await op.focus('#q');
    const q = await op.locator('#q').boundingBox();
    await swipe(q.x + q.width - 20, q.y + q.height / 2, q.x + 20, q.y + q.height / 2);
    assert.equal(await hash(), '#estoque', 'arrastar dentro do campo de busca não troca de tela');
    await swipe(200, 600, 230, 250);
    assert.equal(await hash(), '#estoque', 'rolar para cima/baixo não troca de tela');
    await swipe(8, 420, 300, 420);
    assert.equal(await hash(), '#estoque', 'no navegador, a borda fica para o gesto de voltar do sistema');
    await swipe(300, 700, 260, 700);
    assert.equal(await hash(), '#estoque', 'gesto curto não troca de tela');
    await cdp.detach();
  });

  await step('aviso do radar: 2 segundas-feiras sem conferir fica vermelho', async () => {
    const before = await op.evaluate(() => Date.now());
    await setTime(op, '2026-12-14T19:00:00-03:00'); // segunda depois do prazo; perdidas 07/12 e 14/12
    await nav(op, '#painel');
    await op.waitForFunction(() => document.querySelector('.since')?.classList.contains('red'));
    assert.match(await op.textContent('.since'), /2 segundas sem conferência/);
    const lu = fake.tables.produtos.find(p => p.nome === 'Agulha 31G');
    await nav(op, '#produto/' + lu.id);
    console.log('       consumo (Agulha 31G):', (await op.textContent('.stats')).replace(/\s+/g, ' ').trim().slice(0, 160));
    await nav(op, '#painel');
    await op.waitForTimeout(700);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'radar-3-dias.png'), clip: { x: 0, y: 0, width: 390, height: 844 } });
    await setTime(op, new Date(before).toISOString());
  });

  await step('pedido sugerido: produto acima do mínimo que vai acabar em breve entra na lista (previsão)', async () => {
    // Luva: 3 saídas por dia nos últimos 14 dias; com o estoque atual, acaba em poucos dias
    const prod = await op.evaluate(() => window.__app.S.products.find(p => p.name === 'Luva de Procedimento M'));
    const q = Math.max(Number(prod.quantity), Number(prod.min) + 1);
    await op.evaluate(async ({ id, q }) => {
      const { db } = await import('./js/db.js');
      const p = await db.get('products', id);
      const t = Date.now(), day = 864e5;
      const per = Math.ceil(q / 4); // acaba em ~4 dias
      await db.put('products', { ...p, quantity: q, updatedAt: new Date().toISOString(), _dirty: true });
      for (let i = 14; i >= 1; i--) {
        await db.put('moves', { id: crypto.randomUUID(), productId: id, name: p.name, type: 'saida', delta: -per, before: q + per, after: q,
          price: null, supplier: p.supplier, orderId: null, note: 'teste', by: 'Teste', at: new Date(t - i * day).toISOString(), _dirty: true });
      }
    }, { id: prod.id, q });
    await op.reload(); await op.waitForFunction(() => !!window.__app); await op.evaluate(() => window.__app.idle());
    await nav(op, '#painel');
    const shop = (await op.textContent('#shop')).replace(/\s+/g, ' ');
    console.log('       pedido sugerido:', shop.slice(0, 260));
    assert.match(shop, /Luva de Procedimento M\s*Previsão · tem \d+ · acaba em ~[1-4] dias · uso ~[\d,]+ por dia\s*−\s*sugerido\s*\+/);
    assert.match(await op.inputValue('#shop .oi-row:has-text("Luva de Procedimento M") input.n'), /^[1-9]\d*$/);
    assert.match(await op.textContent('.sub-lead'), /vai acabar em até 10 dias/);
    await op.setViewportSize({ width: 390, height: 844 });
    await op.evaluate(() => { document.querySelector('.fold[data-fold="pedido"]').scrollIntoView({ block: 'start' }); scrollBy(0, -110); });
    await op.waitForTimeout(500);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-sugerido.png') });
  });

  await step('pedido sugerido (QA visual): nomes longos e vários itens com quantidade ajustada', async () => {
    // produtos só neste aparelho (sem _dirty, não sobem para a nuvem) e apagados no fim do passo
    const ids = await op.evaluate(async () => {
      const { db } = await import('./js/db.js');
      const ts = new Date().toISOString();
      const mk = (name, supplier, quantity, min, ideal) => ({ id: crypto.randomUUID(), name, supplier, category: 'Produtos', quantity, min, ideal,
        expiry: 'ND', unit: 'un', createdAt: ts, updatedAt: ts });
      const ps = [mk('Flaconete de soro fisiológico estéril 10 ml', 'AA Cirúrgica', 5, 10, 50), mk('Kysse', 'Galderma', 3, 5, 10),
        mk('Refyne', 'Galderma', 4, 5, 10), mk('Dyspot', 'Galderma', 2, 5, 10)];
      for (const p of ps) await db.put('products', p);
      localStorage.setItem('kf-pedido-qtd', JSON.stringify({ [ps[0].id]: { q: 50, cx: false }, [ps[2].id]: { q: 4, cx: false }, [ps[3].id]: { q: 0, cx: false } }));
      return ps.map(p => p.id);
    });
    await nav(op, '#estoque'); await nav(op, '#painel');
    await op.setViewportSize({ width: 390, height: 844 });
    await op.evaluate(() => { document.querySelector('.fold[data-fold="pedido"]').scrollIntoView({ block: 'start' }); scrollBy(0, -110); });
    await op.waitForTimeout(500);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-nomes-longos.png') });
    assert.equal(await op.inputValue('#shop .oi-row:has-text("Flaconete") input.n'), '50');
    assert.equal((await op.textContent('#shop .oi-row:has-text("Flaconete") .of')).trim(), 'sugerido 45');
    assert.equal(await op.locator('#shop .oi-row.off', { hasText: 'Dyspot' }).count(), 1);
    await op.evaluate(async ids => {
      const { db } = await import('./js/db.js');
      for (const id of ids) await db.del('products', id);
      localStorage.removeItem('kf-pedido-qtd');
    }, ids);
    await nav(op, '#estoque'); await nav(op, '#painel');
  });

  await step('busca: ao digitar mostra a prévia dos produtos (sem acento) e abre o produto', async () => {
    await op.setViewportSize({ width: 390, height: 844 });
    await nav(op, '#estoque');
    await op.click('#q');
    await op.type('#q', 'alc', { delay: 60 });
    await op.waitForSelector('#q-sug:not(.hidden) a.sg');
    const first = await op.textContent('#q-sug a.sg');
    assert.match(first, /Álcool 70% 1L/);
    assert.equal(await op.textContent('#q-sug a.sg mark'), 'Álc');
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'busca-previa.png') });
    // lista abaixo também filtra
    const visible = await op.$$eval('#plist li:not(.hidden) .name', els => els.map(e => e.textContent));
    assert.deepEqual(visible, ['Álcool 70% 1L']);
    // nada encontrado
    await op.fill('#q', 'zzz'); await op.dispatchEvent('#q', 'input');
    assert.match(await op.textContent('#q-sug'), /Nenhum produto com “zzz”/);
    // tocar na sugestão abre o produto
    await op.fill('#q', 'agu'); await op.dispatchEvent('#q', 'input');
    await op.waitForSelector('#q-sug a.sg');
    const id = await op.getAttribute('#q-sug a.sg', 'data-id');
    await op.click('#q-sug a.sg');
    await waitHash(op, '#produto/' + id);
    await nav(op, '#estoque');
    await op.fill('#q', ''); await op.dispatchEvent('#q', 'input');
  });

  await step('contagem por foto: sugere quantidade, validade e lote; a pessoa confere e usa', async () => {
    await nav(op, '#conferencia');
    if (await op.$('#extra')) await op.click('#extra');
    await op.waitForSelector('#c-photo');
    // dois caminhos: câmera (capture) e álbum (sem capture)
    assert.equal(await op.getAttribute('#c-photo-in', 'capture'), 'environment');
    assert.equal(await op.getAttribute('#c-album-in', 'capture'), null);
    await op.setInputFiles('#c-album-in', path.join(FIX, 'produto-grande.jpg'));
    await op.waitForSelector('.photo-sheet .ps-list li');
    assert.equal(fake.fotoCalls, 1);
    // a foto vai reduzida (lado maior até 1800 px) e a lista não leva quantidades (contagem continua cega)
    assert.ok(fake.lastFoto.imagem.length < 1_500_000, 'foto grande demais: ' + fake.lastFoto.imagem.length);
    assert.ok(fake.lastFoto.produtos.every(p => !('quantidade' in p) && !('quantity' in p)));
    const sheet = await op.textContent('.photo-sheet');
    assert.match(sheet, /Campo cirúrgico/); assert.match(sheet, /Lote L2611/); assert.match(sheet, /Validade 03\/2027/);
    assert.match(sheet, /Luvas de procedimento/); assert.match(sheet, /Certeza alta/); assert.match(sheet, /Confira/);
    await op.waitForTimeout(400);
    await op.screenshot({ path: path.join(SHOTS, '30-contagem-por-foto.png') });
    // corrige um número antes de usar
    await op.locator('.ps-list li', { hasText: 'Fio de Sutura' }).locator('input[type=number]').fill('8');
    await op.click('#ps-ok');
    await op.waitForSelector('.photo-sheet', { state: 'detached' });
    const ci = n => op.locator('#clist li', { hasText: n });
    assert.equal(await ci('Campo Cirúrgico').locator('input').inputValue(), '12');
    assert.equal(await ci('Fio de Sutura').locator('input').inputValue(), '8');
    assert.equal(await ci('Campo Cirúrgico').locator('.photo-tag:not(.hidden)').count(), 1);
    await op.screenshot({ path: path.join(SHOTS, '31-contagem-pela-foto-preenchida.png'), fullPage: true });
    // conclui: grava validade nova do Campo cirúrgico e o lote fica no registro da conferência
    for (const inp of await op.locator('#clist input').all()) if (!(await inp.inputValue())) await inp.fill('3');
    await op.click('#finish');
    await waitHash(op, '#estoque');
    await synced(op);
    const campo = fake.tables.produtos.find(p => p.nome === 'Campo Cirúrgico');
    assert.equal(campo.quantidade, 12);
    assert.equal(String(campo.validade).slice(0, 10), '2027-08-31');
    const conf = fake.tables.conferencias[fake.tables.conferencias.length - 1];
    const it = conf.itens.find(i => i.name === 'Campo Cirúrgico');
    assert.equal(it.lote, 'L2611'); assert.equal(it.foto, true);
  });

  await step('contagem por foto com lote: validade que não bate com nenhum lote pergunta qual está certa e corrige o lote', async () => {
    fake.fotoAlcool = true;
    op.__dialogs = [];
    await nav(op, '#conferencia');
    if (await op.$('#extra')) await op.click('#extra');
    await op.waitForSelector('#c-photo');
    await op.setInputFiles('#c-album-in', path.join(FIX, 'produto-grande.jpg'));
    await op.waitForSelector('.photo-sheet .ps-list li');
    const li = op.locator('.photo-sheet .ps-list li', { hasText: 'Álcool 70% 1L' });
    // Álcool tem lote de 15/04/2027; a foto leu 30/09/2027. A pessoa marca "Atualizar validade" e confere
    await li.locator('.ps-upd').check();
    await op.click('#ps-ok');
    await op.waitForSelector('.photo-sheet', { state: 'detached' });
    // a contagem de Álcool é 10 (a foto leu 10); o resto da lista recebe 3
    await op.locator('#clist li', { hasText: 'Álcool 70% 1L' }).locator('input').fill('10');
    for (const inp of await op.locator('#clist input').all()) if (!(await inp.inputValue())) await inp.fill('3');
    await op.click('#finish');
    await waitHash(op, '#estoque');
    // o app perguntou qual validade está certa, com as duas datas
    assert.equal(op.__dialogs.length, 1);
    assert.match(op.__dialogs[0], /Álcool 70% 1L/); assert.match(op.__dialogs[0], /30\/09\/2027/); assert.match(op.__dialogs[0], /15\/04\/2027/);
    await synced(op);
    const al = prod('Álcool 70% 1L');
    // o passo anterior deixou Álcool com 3 no lote; agora a contagem é 10: o lote de 3 recebe a validade da foto e as 7 que sobram não têm lote
    assert.equal(al.quantidade, 10);
    assert.deepEqual(al.lotes.map(l => [l.validade, l.qtd]), [['2027-09-30', 3]]);
    assert.equal(String(al.validade).slice(0, 10), '2027-09-30');
    fake.fotoAlcool = false;
  });

  await step('hora do celular errada: aviso no painel até corrigir o relógio', async () => {
    const certo = new Date().toISOString();
    await setTime(op, '2026-12-01T09:00:00-03:00');
    // o celular confere a hora ao sincronizar (a cada 5 min); aqui forçamos a conferência com a tolerância de produção
    await op.evaluate(() => { const st = window.__app.cloud.state; st.clockToleranceMs = 5 * 60e3; st.clockCheckedAt = 0; });
    await synced(op);
    await nav(op, '#painel');
    await op.getByText('A hora deste celular está errada.').waitFor();
    await op.setViewportSize({ width: 390, height: 844 });
    await op.waitForTimeout(400);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'relogio-errado-390.png') });
    await op.setViewportSize(devices['Pixel 7'].viewport);
    // corrige o relógio: o aviso some
    await setTime(op, certo);
    await op.evaluate(() => { const st = window.__app.cloud.state; st.clockToleranceMs = 5 * 60e3; st.clockCheckedAt = 0; });
    await synced(op);
    await nav(op, '#painel');
    await op.getByText('A hora deste celular está errada.').waitFor({ state: 'detached' });
  });

  await step('sem internet: a conferência fica salva no celular e é enviada quando a internet volta', async () => {
    const before = fake.tables.conferencias.length;
    await nav(op, '#conferencia');
    if (await op.$('#extra')) await op.click('#extra');
    await op.waitForSelector('#clist input');
    await own.ctx.setOffline(true);
    await op.evaluate(() => window.dispatchEvent(new Event('offline')));
    await op.waitForSelector('#c-off:not(.hidden)');
    await op.screenshot({ path: path.join(SHOTS, '32-conferencia-sem-internet.png') });
    // contagem por foto avisa que precisa de internet
    await op.click('#c-photo');
    await op.getByText('A contagem por foto precisa de internet').waitFor();
    for (const inp of await op.locator('#clist input').all()) await inp.fill('5');
    await op.click('#finish');
    await op.getByText('Conferência salva neste celular. Ela será enviada sozinha quando a internet voltar.').waitFor();
    await waitHash(op, '#estoque');
    await op.waitForFunction(() => /offline/.test(document.querySelector('#sync')?.textContent || ''));
    assert.equal(fake.tables.conferencias.length, before);
    // fechar e abrir o app sem internet: continua salva
    await op.reload(); await op.waitForFunction(() => !!window.__app); await op.evaluate(() => window.__app.idle());
    assert.equal(fake.tables.conferencias.length, before);
    await own.ctx.setOffline(false);
    await op.evaluate(() => window.dispatchEvent(new Event('online')));
    await op.getByText('A conferência salva sem internet foi enviada.').waitFor({ timeout: 15000 });
    assert.equal(fake.tables.conferencias.length, before + 1);
  });

  await step('cartão "Ative os avisos" no painel e celulares com avisos em Ajustes', async () => {
    await op.evaluate(() => { try { localStorage.removeItem('kf-avisos-depois'); } catch {} });
    // o Chromium sem tela nega notificações; finge um celular que ainda não respondeu
    await op.addInitScript(() => { try { Object.defineProperty(Notification, 'permission', { get: () => 'default' }); } catch {} });
    await nav(op, '#painel');
    await op.reload(); await op.waitForFunction(() => !!window.__app); await op.evaluate(() => window.__app.idle());
    const perm = await op.evaluate(() => typeof Notification === 'undefined' ? 'none' : Notification.permission);
    if (perm === 'default') {
      await op.waitForSelector('#push-card #pc-on');
      assert.match(await op.textContent('#push-card'), /aviso de conferência atrasada/);
      await op.screenshot({ path: path.join(SHOTS, '33-painel-ativar-avisos.png') });
      await op.click('#pc-later');
      await op.waitForSelector('#push-card', { state: 'detached' });
      await op.reload(); await op.waitForFunction(() => !!window.__app); await op.evaluate(() => window.__app.idle());
      assert.equal(await op.$('#push-card'), null); // "Agora não" esconde por 7 dias
    } else console.log('       (Notification.permission =', perm, ': cartão não se aplica neste navegador)');
    await nav(op, '#ajustes');
    await op.waitForFunction(() => /Avisos desligados/.test(document.querySelector('#members')?.textContent || ''));
    fake.ownerPhones = 1;
    await op.reload(); await op.waitForFunction(() => !!window.__app);
    await op.waitForFunction(() => /Avisos ligados em 1 celular/.test(document.querySelector('#members')?.textContent || ''));
  });

  await step('categorias: Insumos, Medicamentos e Produtos aparecem todas sem arrastar (390x844)', async () => {
    for (const [n, c, f] of [['Dipirona 1 g', 'Medicamentos', 'Farmácia'], ['Sculptra', 'Produtos', 'Galderma']]) {
      await nav(op, '#novo');
      await op.fill('#nm', n); await op.fill('#ct', c); await op.fill('#fn', f);
      await op.fill('#qt', c === 'Produtos' ? '2' : '10'); await op.fill('#mn', '5'); await op.check('#nd');
      await op.click('#save'); await waitHash(op, '#produto/');
    }
    await op.setViewportSize({ width: 390, height: 844 });
    await nav(op, '#estoque');
    const chips = await op.locator('#cats .seg-b').allTextContents();
    assert.deepEqual(chips.map(t => t.trim()), ['Todas', 'Insumos', 'Medicamentos', 'Produtos']);
    const fora = await op.evaluate(() => [...document.querySelectorAll('#cats .seg-b, #filters .stat')].filter(e => { const b = e.getBoundingClientRect(); return b.right > innerWidth + 1 || b.left < -1; }).map(e => e.textContent.trim()));
    assert.deepEqual(fora, [], 'botões passando da tela');
    // categorias numa linha só, nenhum texto cortado
    const tops = await op.evaluate(() => [...new Set([...document.querySelectorAll('#cats .seg-b')].map(e => Math.round(e.getBoundingClientRect().top)))]);
    assert.equal(tops.length, 1, 'categorias numa linha só');
    const cortados = await op.evaluate(() => [...document.querySelectorAll('#cats .seg-b, #filters .stat span')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent));
    assert.deepEqual(cortados, [], 'texto cortado');
    // o botão Novo fica no título, não flutua por cima da lista
    assert.equal(await op.$('.fab'), null);
    await op.waitForTimeout(600);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'estoque-categorias.png') });
    await op.click('#cats .seg-b[data-c=Produtos]');
    await op.evaluate(() => window.__app.idle());
    assert.match(await op.textContent('.title-row h2'), /\(1 de \d+\)/);
    assert.equal(await op.locator('#plist li.prod').count(), 1);
    await op.click('#add'); await waitHash(op, '#novo');
    await nav(op, '#estoque');
    await op.waitForTimeout(600);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'estoque-categoria-produtos.png') });
  });

  await step('caixa: cadastro com preço da caixa, pedido em caixas, recebimento e entrada em caixas', async () => {
    await op.setViewportSize({ width: 390, height: 844 });
    // cadastro: caixa com 10, preço digitado da caixa (R$ 25,00) vira R$ 2,50 a unidade
    await nav(op, '#novo');
    await op.fill('#nm', 'Gaze Estéril 7,5 x 7,5');
    await op.fill('#ct', 'Insumos');
    await op.fill('#fn', 'Casa da Gaze');
    await op.fill('#qt', '3');
    await op.fill('#mn', '5');
    await op.fill('#id', '30');
    await op.check('#nd');
    assert.equal(await op.locator('#pr-base').isHidden(), true);
    await op.fill('#cx', '10');
    assert.equal(await op.locator('#pr-base').isVisible(), true);
    await op.click('#pr-base button[data-u="cx"]');
    assert.equal(await op.textContent('#pr-l'), 'Preço da Caixa (R$)');
    await op.fill('#pr', '25,00');
    await op.dispatchEvent('#pr', 'input');
    assert.match(await op.textContent('#pr-hint'), /R\$ 2,50 a unidade/);
    await op.evaluate(() => scrollTo(0, document.querySelector('#cx').getBoundingClientRect().top + scrollY - 160));
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-cadastro.png') });
    await op.click('#save');
    await waitHash(op, '#produto/');
    await synced(op);
    const gz = () => fake.tables.produtos.find(p => p.nome === 'Gaze Estéril 7,5 x 7,5');
    assert.equal(gz().unidades_caixa, 10);
    assert.equal(Number(gz().preco), 2.5);
    assert.match((await op.textContent('.facts')).replace(/\s+/g, ' '), /R\$ 2,50\s*Caixa com 10 · R\$ 25,00/);
    // pedido sugerido: em caixas por padrão (precisa de 27 un = 3 cx), dá para trocar para unidades e voltar
    await nav(op, '#painel');
    const row = op.locator('#shop .oi-row', { hasText: 'Gaze Estéril' });
    assert.equal(await row.locator('input.n').inputValue(), '3');
    assert.match(await row.locator('.uline').textContent(), /cx de 10\s*30 un/);
    await row.locator('.useg button[data-u="un"]').click();
    await op.evaluate(() => window.__app.idle());
    assert.equal(await row.locator('input.n').inputValue(), '30');
    assert.equal((await row.locator('.of').textContent()).trim(), 'sugerido 27');
    await row.locator('.useg button[data-u="cx"]').click();
    await row.locator('[data-oq="1"]').click();
    await op.evaluate(() => window.__app.idle());
    assert.equal(await row.locator('input.n').inputValue(), '4');
    assert.equal((await row.locator('.of').textContent()).trim(), 'sugerido 3');
    assert.match(await row.locator('.uline').textContent(), /40 un/);
    const grp = op.locator('.supplier', { hasText: 'Casa da Gaze' });
    assert.match(decodeURIComponent(await grp.locator('a', { hasText: 'WhatsApp' }).getAttribute('href')), /4 cx × Gaze Estéril 7,5 x 7,5 \(caixa com 10\)/);
    await op.evaluate(() => { const r = [...document.querySelectorAll('#shop .supplier')].find(s => /Casa da Gaze/.test(s.textContent)); scrollTo(0, r.getBoundingClientRect().top + scrollY - 120); });
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-pedido.png') });
    await grp.locator('[data-order]').click();
    await waitHash(op, '#pedido/');
    await op.waitForSelector('#ped .pi');
    await synced(op);
    const o = fake.tables.pedidos.find(x => x.fornecedor === 'Casa da Gaze');
    assert.deepEqual([o.itens[0].qtd, o.itens[0].caixa, o.itens[0].caixas], [40, 10, 4]);
    // tela do pedido: em caixas, valor pago da caixa já vem do cadastro (R$ 25,00); pagou R$ 26,00
    assert.equal(await op.inputValue('#ped .pi input.n'), '4');
    assert.equal(await op.inputValue('#ped .pi .pv'), '25,00');
    assert.match(await op.textContent('#ped .pi .pp-l'), /por caixa/);
    await op.fill('#ped .pi .pv', '26,00'); await op.press('#ped .pi .pv', 'Enter');
    await op.evaluate(() => window.__app.idle());
    assert.match((await op.textContent('#o-total')).replace(/\s+/g, ' '), /R\$\s*104,00/);
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-pedido-tela.png') });
    // recebimento: chegaram 3 caixas
    await op.click('#o-rcv-open');
    assert.match(await op.textContent('#rcv'), /pedido: 4 cx de 10 \(40 un\)/);
    assert.equal(await op.inputValue('#rcv .r-q'), '4');
    await op.fill('#rcv .r-q', '3');
    await op.waitForTimeout(500);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-receber.png') });
    await op.click('#rcv button[type=submit]');
    await waitHash(op, '#painel');
    await synced(op);
    assert.equal(gz().quantidade, 33);
    assert.equal(Number(gz().preco), 2.6);
    // entrada avulsa em caixas
    await nav(op, '#produto/' + gz().id);
    assert.equal(await op.textContent('#in-ql'), 'Caixas Que Chegaram');
    await op.fill('#in-q', '2');
    await op.click('#in-f button[type=submit]');
    await op.evaluate(() => window.__app.idle());
    await synced(op);
    assert.equal(gz().quantidade, 53);
    // limpa: o produto de teste sai
    await op.click('#del');
    await waitHash(op, '#estoque');
    await synced(op);
  });

  await step('fornecedores: WhatsApp direto, prazo aprendido e aviso de pedido atrasado', async () => {
    await op.setViewportSize({ width: 390, height: 844 });
    await nav(op, '#ajustes');
    await op.click('a[href="#fornecedores"]');
    await waitHash(op, '#fornecedores');
    const sp = n => op.locator('.sp', { has: op.locator('.sp-h b', { hasText: new RegExp(`^${n}$`) }) });
    // Mercado Livre já teve um pedido recebido no mesmo dia: prazo real ~1 dia
    assert.match(await sp('Mercado Livre').locator('.sp-h small').textContent(), /entrega real ~1 dia \(1 pedido\)/);
    await sp('Cremer').locator('.sp-ph').fill('71 99999-8888');
    await sp('Cremer').locator('.sp-ph').press('Enter');
    await op.waitForFunction(() => /Salvo/.test([...document.querySelectorAll('.sp')].find(e => e.dataset.n === 'Cremer').querySelector('.sp-st').textContent));
    assert.equal(await sp('Cremer').locator('.sp-ph').inputValue(), '(71) 99999-8888');
    await sp('Cremer').locator('.sp-ld').fill('5');
    await sp('Cremer').locator('.sp-ld').press('Enter');
    await sp('Mercado Livre').locator('.sp-ph').fill('123');
    await sp('Mercado Livre').locator('.sp-ph').press('Enter');
    assert.match(await sp('Mercado Livre').locator('.sp-st').textContent(), /Número inválido/);
    await op.evaluate(() => window.__app.idle());
    await synced(op);
    const f = fake.tables.fornecedores.find(x => x.id === 'Cremer');
    assert.deepEqual([f.whatsapp, f.prazo_dias], ['5571999998888', 5]);
    await op.evaluate(() => scrollTo(0, 0));
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'fornecedores.png') });
    // painel: prazo no fornecedor e WhatsApp abre direto na conversa
    await nav(op, '#painel');
    const grp = op.locator('.supplier', { hasText: 'Cremer' }).first();
    assert.match(await grp.locator('.hd').textContent(), /entrega em ~5 dias/);
    assert.match(await grp.locator('a', { hasText: 'WhatsApp' }).getAttribute('href'), /^https:\/\/wa\.me\/5571999998888\?text=/);
    // pedido feito há 9 dias com prazo de 5: atrasado 4 dias
    await grp.locator('[data-order]').click();
    await waitHash(op, '#pedido/');
    const oid = op.url().split('#pedido/')[1];
    await op.evaluate(async id => {
      const { db } = await import('./js/db.js');
      const o = await db.get('orders', id);
      await db.put('orders', { ...o, createdAt: new Date(Date.now() - 9 * 864e5).toISOString() });
    }, oid);
    await nav(op, '#estoque'); await nav(op, '#painel');
    assert.match(await op.textContent('.late-banner'), /Pedido de Cremer atrasado/);
    assert.match(await op.textContent('.supplier:has-text("Cremer") .order-tag'), /atrasado 4 dias/);
    await op.waitForTimeout(400);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-atrasado.png') });
    await nav(op, '#pedido/' + oid);
    assert.match(await op.textContent('#sup-info'), /Atrasado 4 dias/);
    assert.match(await op.textContent('#sup-info'), /WhatsApp \(71\) 99999-8888/);
    assert.match(await op.locator('#o-wa').getAttribute('href'), /^https:\/\/wa\.me\/5571999998888\?text=/);
    await op.waitForTimeout(900);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'pedido-atrasado-tela.png') });
    // limpa: cancela o pedido de teste
    await op.click('#o-cancel');
    await waitHash(op, '#painel');
    await synced(op);
  });

  await step('caixa no próprio pedido: produto sem "caixa com" vira 1 cx de 50 a R$ 149, estoque recebe 50 un', async () => {
    await op.setViewportSize({ width: 390, height: 844 });
    await nav(op, '#novo');
    await op.fill('#nm', 'Soro Fisiológico Flaconete 10 ml');
    await op.fill('#ct', 'Insumos');
    await op.fill('#fn', 'AA Cirúrgica');
    await op.fill('#qt', '0');
    await op.fill('#mn', '10');
    await op.fill('#id', '30');
    await op.check('#nd');
    await op.click('#save');
    await waitHash(op, '#produto/');
    await synced(op);
    const sf = () => fake.tables.produtos.find(p => p.nome === 'Soro Fisiológico Flaconete 10 ml');
    assert.equal(sf().unidades_caixa ?? null, null);
    await nav(op, '#painel');
    const row = op.locator('#shop .oi-row', { hasText: 'Soro Fisiológico' });
    await row.locator('input.n').fill('50');
    await row.locator('input.n').press('Enter');
    await op.evaluate(() => window.__app.idle());
    await op.locator('.supplier', { hasText: 'AA Cirúrgica' }).locator('[data-order]').click();
    await waitHash(op, '#pedido/');
    await op.waitForSelector('#ped .pi');
    const pi = op.locator('#ped .pi', { hasText: 'Soro Fisiológico' });
    assert.equal(await pi.locator('input.n').inputValue(), '50');
    assert.equal(await pi.locator('.box-f').isHidden(), true);
    await pi.locator('.box-ask').click();
    await pi.locator('.bx-n').fill('50');
    await op.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-no-pedido-pergunta.png') });
    await pi.locator('.bx-ok').click();
    await op.waitForFunction(() => /por caixa/i.test(document.querySelector('#ped .pi .pp-l')?.textContent || ''));
    await op.evaluate(() => window.__app.idle());
    const pi2 = op.locator('#ped .pi', { hasText: 'Soro Fisiológico' });
    assert.equal(await pi2.locator('input.n').inputValue(), '1');
    assert.match(await pi2.locator('.of').textContent(), /50 un/);
    await pi2.locator('.pv').fill('149');
    await pi2.locator('.pv').press('Enter');
    await op.evaluate(() => window.__app.idle());
    assert.match((await op.textContent('#o-total')).replace(/\s+/g, ' '), /R\$\s*149,00/);
    await synced(op);
    assert.equal(sf().unidades_caixa, 50);
    const o = fake.tables.pedidos.find(x => x.fornecedor === 'AA Cirúrgica' && x.status === 'feito');
    assert.deepEqual([o.itens[0].qtd, o.itens[0].caixa, o.itens[0].caixas], [50, 50, 1]);
    await op.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await op.waitForTimeout(400);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-no-pedido.png') });
    // recebe 1 caixa: estoque fica em 50 unidades (baixa continua por unidade)
    await op.click('#o-rcv-open');
    assert.equal(await op.inputValue('#rcv .r-q'), '1');
    await op.click('#rcv button[type=submit]');
    await waitHash(op, '#painel');
    await synced(op);
    assert.equal(sf().quantidade, 50);
    assert.equal(Number(sf().preco), 2.98);
    await nav(op, '#produto/' + sf().id);
    assert.match((await op.textContent('.facts')).replace(/\s+/g, ' '), /1 caixa de 50/);
    await op.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
    await op.evaluate(() => scrollTo(0, document.querySelector('.facts').getBoundingClientRect().top + scrollY - 140));
    await op.waitForTimeout(300);
    await op.screenshot({ path: path.join(SHOTS, 'qa', 'caixa-no-estoque.png') });
    await op.click('#del');
    await waitHash(op, '#estoque');
    await synced(op);
  });

  // versão 0.9.29: a quantidade só muda com Confirmar, e vários toques viram um movimento só
  await step('quantidade: três toques e Confirmar gravam um movimento só; digitar também vale', async () => {
    await nav(op, '#estoque');
    const li = op.locator('#plist li.prod').first();
    const id = await li.getAttribute('data-id');
    const row = () => op.locator(`#plist li.prod[data-id="${id}"]`);
    const srv = () => fake.tables.produtos.find(p => p.id === id);
    const n0 = srv().quantidade, moves0 = fake.tables.movimentos.filter(m => m.produto_id === id).length;
    await qty(row(), 3);
    await synced(op);
    assert.equal(srv().quantidade, n0 + 3);
    const novos = fake.tables.movimentos.filter(m => m.produto_id === id).slice(moves0);
    assert.equal(novos.length, 1);
    assert.deepEqual([novos[0].tipo, novos[0].antes, novos[0].depois], ['entrada', n0, n0 + 3]);
    // em zero o − não desce mais; digitar o número volta ao valor de antes
    await row().locator('[data-qopen]').click();
    await row().locator('.qed-v').fill(String(n0));
    assert.match(await row().locator('.qed-sum').textContent(), new RegExp(`Saída de 3 · de ${n0 + 3} para ${n0}`));
    assert.equal(await row().locator('[data-qok]').textContent(), 'Confirmar Saída');
    await row().locator('[data-qok]').click();
    await op.waitForFunction(() => !document.querySelector('.qed'));
    await synced(op);
    assert.equal(srv().quantidade, n0);
    assert.equal(await row().locator('.n').textContent(), String(n0));
  });

  await step('quantidade: mudança feita no meio de uma sincronização não conta duas vezes', async () => {
    const li = op.locator('#plist li.prod').first();
    const id = await li.getAttribute('data-id');
    const row = () => op.locator(`#plist li.prod[data-id="${id}"]`);
    const srv = () => fake.tables.produtos.find(p => p.id === id);
    const n0 = srv().quantidade;
    // o servidor recebe a primeira mudança e demora a responder a leitura; a segunda mudança entra nesse intervalo
    const orig = fake.handle; let posted = false, held = false;
    fake.handle = async function (route) {
      const u = route.request().url(), m = route.request().method();
      if (m === 'POST' && u.includes('/rest/v1/produtos')) { const r = await orig.call(this, route); posted = true; return r; }
      if (m === 'GET' && u.includes('/rest/v1/produtos') && posted && !held) { held = true; await new Promise(r => setTimeout(r, 2500)); }
      return orig.call(this, route);
    };
    try {
      await qty(row(), 2);
      for (let i = 0; i < 80 && !held; i++) await op.waitForTimeout(100);
      assert.ok(held, 'a leitura depois do envio foi segurada');
      await qty(row(), 1);
      await op.waitForTimeout(3000);
      await synced(op); await synced(op);
    } finally { fake.handle = orig; }
    assert.equal(srv().quantidade, n0 + 3);
    assert.equal(await row().locator('.n').textContent(), String(n0 + 3));
    await qty(row(), -3);
    await synced(op);
    assert.equal(srv().quantidade, n0);
  });

  await step('sem aceleração gráfica (WebGL) o app abre e responde', async () => {
    const tmp = await device('sem-webgl');
    await tmp.ctx.addInitScript(() => { const g = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, ...a) { return /webgl/.test(t) ? null : g.call(this, t, ...a); }; });
    await tmp.page.goto(URL);
    await tmp.page.waitForSelector('#em', { timeout: 8000 });
    assert.equal(await tmp.page.evaluate(() => new Promise(r => setTimeout(() => r('vivo'), 300))), 'vivo');
    assert.equal(await tmp.page.locator('.liquid-cv').count(), 0);
    await tmp.ctx.close();
  });

  await step('dono tira o acesso do funcionário', async () => {
    await nav(op, '#ajustes');
    await op.waitForSelector('#members [data-rm]');
    await op.click('#members [data-rm]');
    await op.waitForFunction(() => !document.querySelector('#members [data-rm]'));
    assert.equal(fake.tables.membros.length, 1);
  });

  await step('quem perdeu o acesso é desconectado e os dados saem do celular', async () => {
    await page.evaluate(() => window.__app.cloud.requestSync());
    await page.getByText('Seu acesso a esta clínica foi retirado pelo dono.').waitFor();
    const left = await page.evaluate(() => new Promise(r => {
      const q = indexedDB.open('estoque-kf'); q.onsuccess = () => { const g = q.result.transaction('products').objectStore('products').count(); g.onsuccess = () => r(g.result); };
    }));
    assert.equal(left, 0);
  });

  await step('funciona sem internet depois de aberto uma vez', async () => {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await nav(page, '#estoque');
    await page.reload(); // garante que o service worker controla a página
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await ctx.setOffline(true);
    await page.reload();
    await page.waitForSelector('#main h2');
    assert.match(await page.textContent('header .brand'), /Clínica KF/);
    await ctx.setOffline(false);
  });

  await step('manifesto válido para instalação (Chrome)', async () => {
    const cdp = await ctx.newCDPSession(page);
    const m = await cdp.send('Page.getAppManifest');
    assert.equal(m.errors.length, 0, JSON.stringify(m.errors));
    const inst = await cdp.send('Page.getInstallabilityErrors');
    assert.deepEqual(inst.installabilityErrors, []);
  });
  await ctx.close();

  await own.ctx.close();

  assert.deepEqual(errors, [], 'erros no console');
  console.log(`\nTODOS OS ${passed} PASSOS PASSARAM`);
} finally {
  await browser.close();
  server.kill();
}
