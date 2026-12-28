import { db } from './db.js';
import { initLiquid } from './liquid.js';
import { CONFIG } from './config.js';
import { processPhoto, shelfJpeg } from './lineart.js';
import { ymd, countStatus, history, isCountWeekday, sinceLastCount } from './schedule.js';
import { level, isLow, missing, need, shoppingList, shoppingText, itemNote, FORECAST_HORIZON, ORDER_COVER, summary, buy, titleCase, searchProducts, fold, expiryLevel, expiryText, daysToExpiry, EXPIRY_SOON, NO_EXPIRY } from './stock.js';
import { illustrationFor, SKETCH_FILTER } from './illustrations.js';
import { I } from './icons.js';
import * as cloud from './cloud.js';
import { startAmbient, skyState, PERIOD_NAME, tapURI } from './ambient.js';
import { consumption, forecastDays, suggestLevels, rateText, forecastText, withQuantity, countedProduct, photoExpiryConflict, addLot, lotsTotal, sortedLots,
  expiriesByMonth, stockValue, monthSummary, monthKey, brl, orderText, whatsappUrl, priceHistory, priceTrend, priceBySupplier, pctText, countPlan, leadTimes, effectiveLead, lateDays, normPhone, phoneText, whatsappTo, DEFAULT_LEAD, setLotExpiry } from './insights.js';
import { scanBarcode } from './scanner.js';
import { vigiarTitulos } from './titulo.js';
import { lookupBarcode, isRetailCode } from './barcode-lookup.js';
import { installSwipe } from './swipe.js';

export const APP_VERSION = '0.9.32';
export { isLow };

// ---------- utilidades ----------
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID()
  : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
      const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16);
    }));
const fmtDay = s => { const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
const WEEK = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
const weekday = s => { const [y, m, d] = s.split('-').map(Number); return WEEK[new Date(y, m - 1, d).getDay()]; };
const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const monthName = m => { const [y, mo] = m.split('-').map(Number); return `${MONTHS[mo - 1]} de ${y}`; };
const fmtTime = iso => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const fmtDateTime = iso => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const byName = (a, b) => a.name.localeCompare(b.name, 'pt-BR', { sensitivity: 'base' });
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const DEFAULT_CATEGORIES = ['Insumos', 'Medicamentos', 'Produtos'];

function toast(msg) {
  for (const old of $$('.toast')) old.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

function overlay(msg) {
  const o = document.createElement('div');
  o.className = 'overlay';
  o.textContent = msg;
  document.body.appendChild(o);
  return () => o.remove();
}

const now = () => new Date();

// ---------- estado ----------
const S = {
  profile: null,          // { role: 'dono' | 'funcionario', name }
  schedule: null,         // { startDate: 'AAAA-MM-DD', deadline: 'HH:MM' }
  products: [],
  counts: [],
  moves: [],              // movimentos (entrada, saída, ajuste, conferência, perda)
  orders: [],             // pedidos de compra
  cons: new Map(),        // id -> consumo calculado
  thumbs: new Map(),      // id -> { line, orig, key } (URLs de objeto)
};

async function load() {
  S.profile = await db.get('settings', 'profile') || null;
  S.schedule = await db.get('settings', 'schedule') || null;
  S.products = (await db.all('products')).filter(p => !p.deleted);
  S.counts = await db.all('counts');
  S.moves = (await db.all('moves')).sort((a, b) => a.at.localeCompare(b.at));
  S.orders = (await db.all('orders')).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  S.suppliers = await db.all('suppliers');
  S.leads = leadTimes(S.orders);
  S.cons = new Map(S.products.map(p => [p.id, consumption(S.moves, p.id, now())]));
  updateBadge();
  ensurePush();
}

// ---------- fornecedores (versão 0.9.9) ----------
const supOf = name => S.suppliers.find(x => x.name === name) || null;
const leadOf = name => effectiveLead(name, S.leads, S.suppliers);
const phoneOf = name => supOf(name)?.phone || '';
const supWa = (name, text) => whatsappTo(phoneOf(name), text);
const leadText = l => !l ? '' : l.source === 'real' ? `entrega em ~${plural(l.days, 'dia', 'dias')} (média de ${plural(l.n, 'pedido', 'pedidos')})` : `entrega em ~${plural(l.days, 'dia', 'dias')}`;
const lateOf = o => lateDays(o, leadOf(o.supplier)?.days, now());

// ---------- movimentos de estoque ----------
// Toda mudança de quantidade gera um movimento (para consumo, previsão, custo e relatório).
function makeMove(p, after, type, extra = {}) {
  return {
    id: uuid(), productId: p.id, name: p.name, type, delta: after - Number(p.quantity), before: Number(p.quantity), after,
    price: extra.price ?? (p.price ?? null), supplier: extra.supplier ?? (p.supplier || ''), orderId: extra.orderId || null,
    note: extra.note || '', by: S.profile.name, at: now().toISOString(), _dirty: true,
  };
}
const touch = p => ({ ...p, updatedAt: new Date().toISOString(), updatedBy: S.profile.name, _dirty: true });
// muda a quantidade de um produto, ajusta os lotes e grava o movimento junto.
// Uma mudança de cada vez: cada uma lê o estoque já gravado pela anterior (toques rápidos não se atropelam).
let qtyQueue = Promise.resolve();
function setQty(id, after, type, extra = {}) {
  const job = qtyQueue.then(async () => {
    const p = await db.get('products', id);
    if (!p || after < 0 || after === Number(p.quantity)) return p;
    const m = makeMove(p, after, type, extra);
    const next = touch(withQuantity(p, after));
    await db.saveMoves([next], [m]);
    cloud.syncSoon();
    return next;
  });
  qtyQueue = job.catch(() => {});
  return job;
}
// soma ou tira unidades a partir do estoque gravado na hora (e não do número que estava na tela)
function addQty(id, delta, extra = {}) {
  const job = qtyQueue.then(async () => {
    const p = await db.get('products', id);
    if (!p || !delta) return p;
    const after = Math.max(0, Number(p.quantity) + delta);
    if (after === Number(p.quantity)) return p;
    const m = makeMove(p, after, after > Number(p.quantity) ? 'entrada' : 'saida', extra);
    const next = touch(withQuantity(p, after));
    await db.saveMoves([next], [m]);
    cloud.syncSoon();
    return next;
  });
  qtyQueue = job.catch(() => {});
  return job;
}

// número no ícone do app (iPhone com iOS 16.4+ e app instalado na tela de início; Android/Chrome)
// = produtos abaixo do alerta + vencidos. Com o app fechado, só atualiza quando houver notificação push (etapa 3).
const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushCanAsk = () => typeof Notification !== 'undefined' && Notification.permission !== 'granted' && ('setAppBadge' in navigator || 'PushManager' in window);
// avisos já liberados neste celular: Ajustes mostra o estado com ponto verde, nos três visuais
const pushIsOn = () => typeof Notification !== 'undefined' && Notification.permission === 'granted';
function pushStatusText() {
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  if (ios && !standalone()) return 'No iPhone, primeiro instale o app na tela de início (veja abaixo) e abra por lá. Precisa do iOS 16.4 ou mais novo.';
  if (typeof Notification === 'undefined' || !('PushManager' in window || 'setAppBadge' in navigator)) return 'Este celular ou navegador não aceita notificações do app.';
  if (Notification.permission === 'granted') return 'Avisos ativos neste celular.';
  if (Notification.permission === 'denied') return 'As notificações estão bloqueadas. Libere nos ajustes do celular.';
  return 'Ainda não ativado neste celular.';
}
// inscreve este celular no push (dono e funcionários) e guarda no banco
async function pushSubscribe() {
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(await cloud.pushKey()) });
  await cloud.pushSave(sub);
  return sub;
}
// permissão já dada (ex.: funcionário que só tinha o número no ícone): inscreve sem perguntar, uma vez por abertura
let pushChecked = false;
function ensurePush() {
  if (pushChecked || !S.profile || !navigator.onLine) return;
  pushChecked = true;
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !('PushManager' in window) || !('serviceWorker' in navigator)) return;
    pushSubscribe().catch(() => { pushChecked = false; });
  } catch { /* sem suporte */ }
}
// liga as notificações neste celular (usado no cartão do painel e em Ajustes); escreve o andamento em el
async function activatePush(el) {
  const say = t => { if (el) el.textContent = t; };
  const r = await Notification.requestPermission();
  if (r !== 'granted') { say('Permissão negada. Para ativar depois, libere as notificações do app nos ajustes do celular.'); return false; }
  updateBadge();
  if ('PushManager' in window) {
    say('Ativando…');
    const sub = await pushSubscribe();
    await cloud.pushTest(sub.endpoint, badgeCount());
    say('Ativado neste celular. Enviei uma notificação de teste.');
  } else say('Número no ícone ativado neste celular.');
  return true;
}
// versão 0.9: cartão no painel para ninguém esquecer de ligar os avisos (some depois de ligar; "Agora não" esconde por 7 dias)
const PUSH_LATER = 'kf-avisos-depois';
function pushCard() {
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') return '';
  try { if (Number(localStorage.getItem(PUSH_LATER) || 0) > Date.now()) return ''; } catch { /* ignore */ }
  const ios = /iPhone|iPad/.test(navigator.userAgent);
  const what = isOwner() ? 'o resumo e o aviso de conferência atrasada na segunda-feira' : 'o lembrete da conferência de segunda-feira';
  let body, btn = '';
  if (ios && !standalone()) body = `No iPhone, os avisos só funcionam com o app na Tela de Início. Toque em <b>Compartilhar</b> (o quadrado com a seta) e em <b>Adicionar à Tela de Início</b>. Depois abra o app pelo ícone novo e toque em <b>Ativar avisos</b>.`;
  else if (typeof Notification === 'undefined' || !('PushManager' in window || 'setAppBadge' in navigator)) return '';
  else if (Notification.permission === 'denied') body = 'Os avisos deste app estão bloqueados no celular. Libere em Ajustes do celular → Notificações → Estoque KF.';
  else { body = `Receba neste celular ${what}.`; btn = `<button class="block" id="pc-on">Ativar avisos</button>`; }
  return `<div class="card push-card" id="push-card">
      <h4>Ative os avisos neste celular</h4>
      <p class="small" id="pc-st" style="margin:0 0 12px">${body}</p>
      <div style="display:flex;gap:8px">${btn}<button class="secondary" id="pc-later" style="flex:1">Agora não</button></div>
    </div>`;
}
function bindPushCard() {
  const on = $('#pc-on'), later = $('#pc-later');
  if (later) later.onclick = () => { try { localStorage.setItem(PUSH_LATER, String(Date.now() + 7 * 864e5)); } catch { /* ignore */ } $('#push-card')?.remove(); };
  if (on) on.onclick = async () => {
    on.disabled = true;
    try {
      if (await activatePush($('#pc-st'))) { on.remove(); later?.remove(); setTimeout(() => $('#push-card')?.remove(), 4000); }
      else on.disabled = false;
    } catch (e) { $('#pc-st').textContent = 'Não foi possível ativar: ' + (e?.message || e); on.disabled = false; }
  };
}
const badgeCount = () => S.products.filter(p => isLow(p) || expiryLevel(p, now()) === 'vencido').length;
function updateBadge() {
  try {
    if (!('setAppBadge' in navigator) || !S.profile) return;
    const n = badgeCount();
    (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  } catch { /* sem suporte */ }
}

async function photoUrls(p) {
  if (!p.photoKey) return null;
  const cached = S.thumbs.get(p.id);
  if (cached && cached.key === p.photoKey) return cached;
  const rec = await db.get('photos', p.id);
  if (!rec) return null;
  if (cached) { URL.revokeObjectURL(cached.line); URL.revokeObjectURL(cached.orig); }
  const urls = { key: p.photoKey, line: URL.createObjectURL(rec.lineart), orig: URL.createObjectURL(rec.original) };
  S.thumbs.set(p.id, urls);
  return urls;
}

// miniatura: foto (desenho de traço) quando existe; senão, o desenho esquemático do produto
const thumbHtml = p => `<span class="thumb ill" data-thumb="${p.id}">${illustrationFor(p.name)}</span>`;
async function fillThumbs(root) {
  for (const el of $$('[data-thumb]', root)) {
    const p = S.products.find(x => x.id === el.dataset.thumb);
    const u = p && await photoUrls(p);
    if (!u) continue;
    const img = document.createElement('img');
    img.className = 'thumb';
    img.alt = '';
    img.src = u.line;
    el.replaceWith(img);
  }
}

function status() {
  return countStatus({
    now: now(),
    start: S.schedule?.startDate || ymd(now()),
    deadline: S.schedule?.deadline || '18:00',
    counts: S.counts,
    productCount: S.products.length,
    productDays: S.products.map(p => ymd(new Date(p.createdAt))),
  });
}

const isOwner = () => S.profile?.role === 'dono';
const locked = () => !isOwner() && status().locked;
const roleName = r => (r === 'dono' ? 'Dono' : 'Funcionário');
const categories = () => [...new Set([...DEFAULT_CATEGORIES, ...S.products.map(p => (p.category || '').trim()).filter(Boolean)])]
  .sort((a, b) => a.localeCompare(b, 'pt-BR'));
const suppliers = () => [...new Set(S.products.map(p => (p.supplier || '').trim()).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, 'pt-BR'));

// ---------- navegação ----------
// visual único do app: Relevo. O tema é escolha em Ajustes > Aparência: claro (padrão) ou escuro
const COR_TEMA = { claro: '#DADFDB', escuro: '#1A1E1C' };
const temaSalvo = () => { try { return localStorage.getItem('kf-tema') === 'escuro' ? 'escuro' : 'claro'; } catch { return 'claro'; } };
function applyVisual() {
  const el = document.documentElement, t = temaSalvo();
  el.dataset.visual = 'relevo';
  if (t === 'escuro') el.dataset.tema = 'escuro'; else delete el.dataset.tema;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', COR_TEMA[t]);
  document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute('content', t === 'escuro' ? 'black-translucent' : 'default');
}
function setTema(t) { try { localStorage.setItem('kf-tema', t); } catch { /* sem armazenamento: vale só nesta abertura */ } applyVisual(); }
applyVisual();
initLiquid();
// confirmação de ações que pedem cuidado: no Relevo é "segurar para confirmar"; no Atual, o aviso de sempre
function askConfirm(msg) {
  if (document.documentElement.dataset.visual !== 'relevo') return Promise.resolve(confirm(msg));
  return new Promise(resolve => {
    const ov = document.createElement('div');
    ov.className = 'overlay hold-ov';
    // a pergunta em destaque e a consequência abaixo; o rótulo é repetido dentro do preenchimento para trocar de cor junto com ele
    const [, ask, why] = msg.match(/^([^?]*\?)\s*([^]*)$/) || [msg, msg, ''];
    ov.innerHTML = `<div class="hold-box" role="alertdialog" aria-modal="true" aria-label="${esc(msg)}"><p><strong>${esc(ask)}</strong>${why ? ` <span>${esc(why)}</span>` : ''}</p>
      <button type="button" class="hold-yes"><span class="lbl">Segure para confirmar</span><span class="fill" aria-hidden="true">Segure para confirmar</span></button>
      <button type="button" class="secondary hold-no">Voltar</button></div>`;
    document.body.append(ov);
    const yes = ov.querySelector('.hold-yes');
    let timer = null;
    const done = v => { clearTimeout(timer); ov.remove(); resolve(v); };
    const stop = () => { clearTimeout(timer); yes.classList.remove('holding'); };
    yes.addEventListener('pointerdown', e => { e.preventDefault(); yes.classList.add('holding'); timer = setTimeout(() => done(true), 900); });
    for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) yes.addEventListener(ev, stop);
    ov.querySelector('.hold-no').onclick = () => done(false);
  });
}
// cadastro com alterações não salvas: pergunta antes de sair (link, aba, deslizar ou voltar do celular)
const formSujo = () => S.profile && ['novo', 'editar'].includes(lastRoute.split('/')[0]) && !!$('#main form#f')?.dataset.dirty;
let perguntaSair = null;
function askLeave() {
  return perguntaSair ||= new Promise(resolve => {
    document.activeElement?.blur?.();
    const ov = document.createElement('div');
    ov.className = 'overlay hold-ov';
    ov.innerHTML = `<div class="hold-box" role="alertdialog" aria-modal="true" aria-label="Sair sem salvar?"><p><strong>Sair sem salvar?</strong> <span>O que você mudou neste cadastro será perdido.</span></p>
      <button type="button" class="leave-no">Continuar editando</button>
      <button type="button" class="danger leave-yes">Sair sem salvar</button></div>`;
    document.body.append(ov);
    const done = v => { perguntaSair = null; ov.remove(); resolve(v); };
    ov.querySelector('.leave-no').onclick = () => done(false);
    ov.querySelector('.leave-yes').onclick = () => done(true);
    ov.querySelector('.leave-no').focus({ preventScroll: true });
  });
}
const main = () => $('#main');

function route() {
  const h = location.hash.replace(/^#\/?/, '') || 'painel';
  const [name, arg] = h.split('/');
  return { name, arg };
}

function go(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

// telas de entrada (entrar, criar conta, nova senha): sem cabeçalho e sem abas; a marca aparece só no centro
let recuperando = false; // o celular abriu pelo link "Esqueci a Senha" e falta criar a senha nova
let avisoInicial = '';

function renderChrome(r) {
  const entrada = recuperando || !S.profile;
  document.body.classList.toggle('entrada', entrada);
  $('#who').innerHTML = entrada ? '' : `${esc(S.profile.name)} · <span class="role">${roleName(S.profile.role)}</span><br><span id="sync"></span>`;
  renderSyncBadge();
  const tabs = $('#tabs');
  if (entrada) { tabs.classList.add('hidden'); document.body.classList.remove('has-tabs'); return; }
  tabs.classList.remove('hidden'); document.body.classList.add('has-tabs');
  const lk = locked();
  const alerts = S.products.filter(isLow).length;
  const items = [
    ['painel', I.radar, 'Painel', alerts],
    ['estoque', I.box, 'Estoque'],
    ['conferencia', status().locked ? I.alert : I.check, 'Conferência'],
    ...(isOwner() ? [['historico', I.calendar, 'Relatórios']] : []),
    ['ajustes', I.gear, 'Ajustes'],
  ];
  const active = k => r.name === k || (k === 'estoque' && ['produto', 'novo', 'editar', 'codigo'].includes(r.name)) || (k === 'historico' && r.name === 'precos') || (k === 'painel' && (r.name === 'pedido' || (r.name === 'precos' && !isOwner()))) || (k === 'ajustes' && r.name === 'fornecedores');
  tabs.innerHTML = items.map(([k, ico, label, badge]) =>
    `<a href="#${k}" class="${active(k) ? 'on' : ''} ${lk && k !== 'conferencia' ? 'disabled' : ''}" data-tab="${k}"
      ${active(k) ? 'aria-current="page"' : ''}>${ico}${label}${badge ? `<span class="dot">${badge}</span>` : ''}</a>`).join('');
}

let rendering = Promise.resolve();
let lastRoute = '';
function render() {
  rendering = rendering.then(doRender).catch(err => {
    console.error(err);
    main().innerHTML = `<div class="banner red">${I.alert}<span>Erro: ${esc(err.message)}</span></div>`;
  });
  return rendering;
}

async function doRender() {
  await load();
  let r = route();
  if (recuperando) { renderChrome(r); return viewNovaSenha(); }
  if (!S.profile) {
    renderChrome(r);
    const aviso = avisoInicial;
    avisoInicial = '';
    return viewSetup('entrar', aviso);
  }
  // bloqueio: nos dias de conferência o funcionário só acessa a tela de conferência
  if (locked() && r.name !== 'conferencia') {
    history_replace('#conferencia');
    r = route();
  }
  renderChrome(r);
  const key = r.name + '/' + (r.arg || '');
  const changed = key !== lastRoute; lastRoute = key;
  ANIM.forEach(c => main().classList.toggle(c, false));
  if (changed) {
    void main().offsetWidth; main().classList.add('enter');
    if (swipeDir) main().classList.add(swipeDir === 'left' ? 'from-right' : 'from-left');
    window.scrollTo(0, 0);
  }
  swipeDir = '';
  if (r.name !== 'painel') main().classList.remove('inc-staged');
  switch (r.name) {
    case 'novo': return viewForm(null);
    case 'editar': return viewForm(r.arg);
    case 'produto': return viewProduct(r.arg);
    case 'codigo': return viewBarcode(decodeURIComponent(r.arg || ''));
    case 'pedido': return viewOrder(r.arg);
    case 'estoque': return viewList(r.arg);
    case 'conferencia': return viewCount();
    case 'historico': return isOwner() ? viewHistory() : viewDashboard();
    case 'precos': return viewPrices();
    case 'ajustes': return viewSettings();
    case 'fornecedores': return viewSuppliers(decodeURIComponent(r.arg || ''));
    default: return viewDashboard();
  }
}

// ---------- deslizar para os lados ----------
// esquerda = próxima aba; direita = voltar (telas de detalhe) ou aba anterior
let swipeDir = '';
function swipeNav(dir) {
  if (!S.profile) return;
  if (dir === 'right') {
    const back = $('#main a.back');
    if (back) return leaveTo(back.getAttribute('href'), 'right');
  }
  const tabs = $$('#tabs a[data-tab]:not(.disabled)').map(a => a.dataset.tab);
  const i = tabs.indexOf($('#tabs a.on')?.dataset.tab);
  if (i < 0) return;
  // numa tela de detalhe (produto, pedido, preços…) conta a aba a que ela pertence
  const j = i + (dir === 'left' ? 1 : -1);
  if (j < 0 || j >= tabs.length) return nudge(dir);
  leaveTo('#' + tabs[j], dir);
}
async function leaveTo(hash, dir = '') {
  if (formSujo()) {
    if (perguntaSair || !await askLeave()) return;
    delete $('#main form#f')?.dataset.dirty;
  }
  swipeDir = dir;
  go(hash);
}
const ANIM = ['enter', 'from-left', 'from-right', 'nudge-left', 'nudge-right'];
function nudge(dir) {
  const m = main();
  ANIM.forEach(c => m.classList.toggle(c, false)); void m.offsetWidth;
  m.classList.add('nudge-' + dir);
}

function history_replace(hash) {
  window.history.replaceState(null, '', hash);
}

// ---------- tela: entrar / criar conta ----------
async function finishLogin(member) {
  // dados guardados antes da sincronização (etapa 1) neste celular
  if (!(await db.get('settings', 'cloudLinked'))) {
    const old = (await db.all('products')).filter(p => !p.deleted);
    if (old.length && confirm(`Este celular tem ${plural(old.length, 'produto cadastrado', 'produtos cadastrados')} antes da sincronização.\n\nOK: enviar para a nuvem.\nCancelar: apagar deste celular.`)) {
      for (const p of old) await db.put('products', { ...p, _dirty: true, _photoDirty: !!p.photoKey });
    } else {
      await db.clearData();
    }
    await db.clearStore('counts'); // contagens antigas eram de teste
    await db.put('settings', true, 'cloudLinked');
  }
  await db.put('settings', { role: member.papel, name: member.nome, userId: member.user_id, email: member.email }, 'profile');
  cloud.startAuto();
  await cloud.requestSync();
  go('#painel');
}

function viewSetup(mode = 'entrar', info = '') {
  const mark = `<div class="mark"><div class="logo"></div><h2>Clínica KF</h2><p>Gestão de Estoque</p></div>`;
  if (!cloud.configured()) {
    main().innerHTML = `<div class="auth">${mark}<div class="banner red">${I.alert}<span>O app ainda não está ligado ao servidor (falta a chave do Supabase).</span></div></div>`;
    return;
  }
  const tabs = `<div class="toggle" role="tablist">
      <button type="button" class="${mode === 'entrar' ? 'on' : ''}" data-m="entrar">Entrar</button>
      <button type="button" class="${mode === 'criar' ? 'on' : ''}" data-m="criar">Criar conta</button>
    </div>`;
  let body;
  if (mode === 'entrar') {
    body = `
      ${tabs}
      ${info ? `<div class="banner green">${I.info}<span>${esc(info)}</span></div>` : ''}
      <form id="f" autocomplete="on" class="card">
        <label for="em" style="margin-top:0">E-mail</label>
        <input id="em" type="email" autocomplete="username" inputmode="email" required>
        <label for="pw">Senha</label>
        <input id="pw" type="password" autocomplete="current-password" required>
        <div id="err" class="banner red hidden" style="margin:14px 0 0"></div>
        <p style="margin-top:16px"><button class="block" type="submit" id="go">Entrar</button></p>
        <p class="esqueci"><button class="link-btn" type="button" id="esq">Esqueci a Senha</button></p>
      </form>`;
  } else if (mode === 'criar') {
    body = `
      ${tabs}
      <form id="f" autocomplete="on" class="card">
        <label for="nm" style="margin-top:0">Seu nome</label>
        <input id="nm" type="text" maxlength="60" required placeholder="Ex.: Ana" autocomplete="name">
        <label for="em">E-mail</label>
        <input id="em" type="email" autocomplete="username" inputmode="email" required>
        <label for="pw">Senha</label>
        <input id="pw" type="password" autocomplete="new-password" minlength="6" required>
        <div class="hint">Mínimo de 6 caracteres.</div>
        <label for="cd">Código da clínica</label>
        <input id="cd" type="text" maxlength="12" autocapitalize="characters" placeholder="Peça ao dono">
        <div class="hint">Funcionário: use o código que aparece em Ajustes, no celular do dono.
        Dono: deixe em branco ao criar a primeira conta da clínica.</div>
        <div id="err" class="banner red hidden" style="margin:14px 0 0"></div>
        <p style="margin-top:16px"><button class="block" type="submit" id="go">Criar conta</button></p>
      </form>`;
  } else { // logado, mas ainda não faz parte da clínica
    body = `
      <h2 style="text-align:center">Entrar na clínica</h2>
      <form id="f" class="card">
        <label for="nm" style="margin-top:0">Seu nome</label>
        <input id="nm" type="text" maxlength="60" required>
        <label for="cd">Código da clínica</label>
        <input id="cd" type="text" maxlength="12" autocapitalize="characters" placeholder="Peça ao dono">
        <div id="err" class="banner red ${info ? '' : 'hidden'}" style="margin:14px 0 0">${esc(info)}</div>
        <p style="margin-top:16px"><button class="block" type="submit" id="go">Continuar</button></p>
        <p><button class="block secondary" type="button" id="out">Sair desta conta</button></p>
      </form>`;
  }
  main().innerHTML = `<div class="auth">${mode === 'entrar-clinica' ? '' : mark}${body}</div>`;
  if (mode === 'entrar-clinica') $('#out').onclick = async () => { await cloud.signOut(); viewSetup(); };
  $$('.toggle button').forEach(b => { b.onclick = () => viewSetup(b.dataset.m); });
  // aviso no lugar do erro: vermelho para falha, verde para "pronto, confira seu e-mail"
  const avisa = (m, ok = false) => { const el = $('#err'); el.textContent = m; el.className = `banner ${ok ? 'green' : 'red'}${m ? '' : ' hidden'}`; el.style.margin = '14px 0 0'; };
  const showErr = m => avisa(m);
  if (mode === 'entrar') $('#esq').onclick = async () => {
    const em = $('#em').value.trim();
    if (!em) return avisa('Digite seu e-mail acima para receber o link.');
    const btn = $('#esq');
    btn.disabled = true;
    try {
      await cloud.enviarRecuperacao(em);
      avisa('Se este e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Confira também a caixa de spam.', true);
    } catch (err) { avisa(cloud.errorText(err)); }
    finally { btn.disabled = false; }
  };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    showErr('');
    const btn = $('#go');
    btn.disabled = true;
    let created = false;
    try {
      if (mode === 'entrar') {
        await cloud.signIn($('#em').value.trim(), $('#pw').value);
        const m = await cloud.myMembership();
        if (!m) return viewSetup('entrar-clinica');
        return await finishLogin(m);
      }
      const name = $('#nm').value.trim();
      if (!name) throw new Error('Informe seu nome.');
      if (mode === 'criar') {
        const r = await cloud.signUp($('#em').value.trim(), $('#pw').value, name);
        if (r.needsConfirm) return viewSetup('entrar', 'Conta criada. Abra o e-mail de confirmação que enviamos e depois entre aqui.');
        created = true;
      }
      const m = await cloud.join(name, $('#cd')?.value.trim());
      await finishLogin(m);
    } catch (err) {
      // conta criada, mas o código da clínica estava errado: pede só o código de novo
      if (created) return viewSetup('entrar-clinica', cloud.errorText(err));
      showErr(cloud.errorText(err));
    } finally { if (document.body.contains(btn)) btn.disabled = false; }
  };
}

// tela aberta pelo link do e-mail "Esqueci a Senha": cria a senha nova e entra
function viewNovaSenha() {
  const mark = `<div class="mark"><div class="logo"></div><h2>Clínica KF</h2><p>Gestão de Estoque</p></div>`;
  main().innerHTML = `<div class="auth">${mark}
    <h2 style="text-align:center;margin-bottom:14px">Criar Nova Senha</h2>
    <form id="f" autocomplete="off" class="card">
      <label for="pw" style="margin-top:0">Nova senha</label>
      <input id="pw" type="password" autocomplete="new-password" minlength="6" required>
      <label for="pw2">Repita a nova senha</label>
      <input id="pw2" type="password" autocomplete="new-password" minlength="6" required>
      <div class="hint">Mínimo de 6 caracteres.</div>
      <div id="err" class="banner red hidden" style="margin:14px 0 0"></div>
      <p style="margin-top:16px"><button class="block" type="submit" id="go">Salvar Senha</button></p>
      <p><button class="block secondary" type="button" id="out">Cancelar</button></p>
    </form></div>`;
  const showErr = m => { const el = $('#err'); el.textContent = m; el.classList.toggle('hidden', !m); };
  $('#out').onclick = async () => { recuperando = false; await cloud.signOut(); viewSetup(); };
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const a = $('#pw').value;
    if (a !== $('#pw2').value) return showErr('As senhas não são iguais.');
    showErr('');
    const btn = $('#go');
    btn.disabled = true;
    try {
      await cloud.novaSenha(a);
      recuperando = false;
      const m = await cloud.myMembership();
      if (!m) return viewSetup('entrar-clinica');
      toast('Senha nova salva.');
      return await finishLogin(m);
    } catch (err) {
      showErr(cloud.errorText(err));
    } finally { if (document.body.contains(btn)) btn.disabled = false; }
  };
}

// ---------- peças comuns ----------
// hora do celular errada (versão 0.9.14): as alterações ficam com a hora errada; o app pede para corrigir o relógio
function clockBanner() {
  const st = cloud.state;
  if (!st.clockWrong) return '';
  const mins = Math.round(Math.abs(st.clockOffsetMs) / 60000);
  const quanto = mins < 120 ? plural(mins, 'minuto', 'minutos') : mins < 2880 ? plural(Math.round(mins / 60), 'hora', 'horas') : plural(Math.round(mins / 1440), 'dia', 'dias');
  return `<div class="banner red">${I.clock}<span><b>A hora deste celular está errada.</b> Ela está ${quanto} ${st.clockOffsetMs > 0 ? 'atrasada' : 'adiantada'}. Ative a data e a hora automáticas nos ajustes do celular, para as alterações ficarem com a hora certa.</span></div>`;
}
function countBanner() {
  const st = status();
  const daysTxt = ds => ds.map(d => `${weekday(d)}, ${fmtDay(d)}`).join('; ');
  if (st.missing?.length) {
    return isOwner()
      ? `<a href="#historico" class="banner red">${I.alert}<span><b>Conferência não feita</b> e ainda sem justificativa: ${daysTxt(st.missing)}.</span></a>`
      : `<a href="#conferencia" class="banner red">${I.alert}<span><b>Falta justificar</b> por que não houve conferência: ${daysTxt(st.missing)}.</span></a>`;
  }
  if (st.state === 'atrasada') {
    return `<a href="#conferencia" class="banner red">${I.alert}<span><b>Conferência atrasada.</b> ${isOwner() ? 'O prazo de hoje passou e o funcionário ainda não contou o estoque.' : 'O prazo de hoje passou. Faça a contagem agora.'}</span></a>`;
  }
  if (st.state === 'pendente') {
    return `<a href="#conferencia" class="banner amber">${I.check}<span>Conferência de hoje ainda não feita. Prazo até ${esc(S.schedule?.deadline || '18:00')}.</span></a>`;
  }
  if (st.state === 'feita' && isOwner() && st.due === st.today) {
    return `<div class="banner green">${I.ok}<span>Conferência de hoje feita por ${esc(st.count.by)} às ${fmtTime(st.count.at)}.</span></div>`;
  }
  return '';
}

const LEVEL = {
  esgotado: ['Esgotado', 'red'], critico: ['Abaixo do mínimo', 'red'], atencao: ['No limite', 'amber'],
  ok: ['Em dia', 'green'], 'sem-minimo': ['Sem mínimo', 'gray'], 'esgotado-sem-minimo': ['Sem mínimo', 'gray'],
};

const EXP_TONE = { vencido: 'red', 'vence-logo': 'amber', ok: 'gray' };
function expPill(p) {
  const e = expiryLevel(p, now());
  if (e !== 'vencido' && e !== 'vence-logo') return '';
  return `<span class="pill exp ${EXP_TONE[e]}" title="Validade ${fmtDay(p.expiry)}">${I.clock || ''}${expiryText(p, now())}</span>`;
}

// previsão para a lista de compras: dias até acabar e consumo por dia (null sem histórico suficiente)
function forecastOf(p) {
  const c = S.cons.get(p.id);
  const d = forecastDays(p, c);
  return d == null ? null : { days: d, perDay: c.perDay };
}

function fcPill(p) {
  const d = forecastDays(p, S.cons.get(p.id));
  if (d == null || d > 21) return '';
  return `<span class="pill fc ${d <= 7 ? 'red-soft' : 'amber'}" title="${forecastText(d)}">${I.trend}${d <= 0 ? 'acaba hoje' : `~${d} ${d === 1 ? 'dia' : 'dias'}`}</span>`;
}

function prodRow(p) {
  const l = level(p);
  const [label, tone] = LEVEL[l];
  const low = isLow(p);
  // produto "Em Dia" (acima do mínimo): barra azul parada, sem pulso
  const emDia = l === 'ok';
  const miss = missing(p);
  const hasMin = Number(p.min) >= 1;
  const pct = hasMin ? Math.min(100, Math.round(100 * p.quantity / (p.min * 2))) : 0;
  // linha enxuta: foto, nome, nível em uma linha e a quantidade num botão só (tocar abre o ajuste na própria linha)
  return `
    <li class="prod ${low ? 'low' : ''} ${l === 'atencao' ? 'warn' : ''}" data-id="${p.id}" data-level="${l}">
      <a class="th" href="#produto/${p.id}" aria-label="${esc(p.name)}">${thumbHtml(p)}${low ? '<span class="ping" aria-hidden="true"></span>' : ''}</a>
      <div class="info">
        <a class="name" href="#produto/${p.id}">${esc(p.name)}</a>
        <div class="level">${hasMin ? `<span class="bar ${emDia ? 'ideal' : tone}" title="${p.quantity} de ${p.min}"><i style="width:${pct}%"></i></span>` : ''}<span class="st ${tone}">${label}</span>${expPill(p)}${fcPill(p)}${miss.length ? `<span class="miss">Falta: ${miss.join(', ')}</span>` : ''}</div>
      </div>
      <button type="button" class="qpill" data-qopen aria-expanded="false" aria-label="Mudar a quantidade de ${esc(p.name)}: ${p.quantity} em estoque">
        <span class="n">${p.quantity}</span><span class="of">mín. ${hasMin ? p.min : '—'}</span>
      </button>
    </li>`;
}

// ---- quantidade: abrir, ajustar, confirmar (nada é gravado antes do Confirmar) ----
// A linha do produto se abre no lugar; o resto da lista recua. Um toque sem querer não muda mais o estoque,
// e vários toques viram um movimento só, com o total.
let qEdit = null;   // { list, id, delta }: ajuste aberto (sobrevive aos redesenhos da tela)
let qPulse = null;  // { list, id }: linha que acabou de ser confirmada (pulsa uma vez)
addEventListener('hashchange', () => { qEdit = null; });
const QED_HOLD_MS = 420, QED_REPEAT_MS = 85;
function qedHtml(p) {
  return `<div class="qed" role="group" aria-label="Mudar a quantidade de ${esc(p.name)}"><div class="qed-in"><div class="qed-pad">
      <div class="qed-row">
        <button type="button" class="qed-b" data-act="dec" aria-label="Diminuir">−</button>
        <input class="qed-v" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" autocomplete="off" aria-label="Nova quantidade">
        <button type="button" class="qed-b" data-act="inc" aria-label="Aumentar">+</button>
      </div>
      ${Number(p.min) >= 1 ? '<div class="qed-lv" aria-hidden="true"><i></i><b></b><span>mín. ' + p.min + '</span></div>' : ''}
      <p class="qed-sum" aria-live="polite"></p>
      <div class="qed-act"><button type="button" class="secondary" data-qcancel>Cancelar</button><button type="button" class="qed-ok" data-qok>Confirmar</button></div>
    </div></div></div>`;
}
function qedPaint(li, p, { keepInput = false, dir = 0 } = {}) {
  const base = Number(p.quantity), after = Math.max(0, base + qEdit.delta), d = after - base;
  qEdit.delta = d;
  const v = li.querySelector('.qed-v');
  if (!keepInput) v.value = String(after);
  if (dir) { v.classList.remove('up', 'down'); void v.offsetWidth; v.classList.add(dir > 0 ? 'up' : 'down'); }
  const sum = li.querySelector('.qed-sum');
  sum.innerHTML = d === 0 ? 'Toque em − ou + ou digite a quantidade'
    : `<b>${d > 0 ? 'Entrada' : 'Saída'} de ${Math.abs(d)}</b> · de ${base} para ${after}`;
  sum.className = `qed-sum ${d > 0 ? 'in' : d < 0 ? 'out' : ''}`;
  const ok = li.querySelector('[data-qok]');
  ok.disabled = d === 0;
  ok.textContent = d > 0 ? 'Confirmar Entrada' : d < 0 ? 'Confirmar Saída' : 'Confirmar';
  li.querySelector('.qed-b[data-act="dec"]').classList.toggle('end', after === 0);
  const lv = li.querySelector('.qed-lv');
  if (lv) {
    lv.querySelector('i').style.width = Math.min(100, 100 * after / (p.min * 2)) + '%';
    lv.className = `qed-lv ${after < p.min ? 'red' : after === Number(p.min) ? 'amber' : 'ok'}`;
  }
}
function qedOpen(list, li, animate) {
  const p = S.products.find(x => x.id === li.dataset.id);
  if (!p) { qEdit = null; return; }
  li.insertAdjacentHTML('beforeend', qedHtml(p));
  li.classList.add('editing');
  li.querySelector('[data-qopen]').setAttribute('aria-expanded', 'true');
  list.classList.add('q-staged');
  qedPaint(li, p);
  const ed = li.querySelector('.qed');
  if (!animate) { ed.classList.add('open', 'still'); return; }
  requestAnimationFrame(() => requestAnimationFrame(() => ed.classList.add('open')));
  setTimeout(() => { if (li.isConnected && li.classList.contains('editing')) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, 340);
}
function qedClose(list, animate = true) {
  qEdit = null;
  list.classList.remove('q-staged');
  for (const li of list.querySelectorAll('li.editing')) {
    li.classList.remove('editing');
    li.querySelector('[data-qopen]')?.setAttribute('aria-expanded', 'false');
    const ed = li.querySelector('.qed');
    if (!ed) continue;
    ed.classList.remove('open', 'still');
    if (animate) setTimeout(() => ed.remove(), 300); else ed.remove();
  }
}
function bindQty(list) {
  // a tela foi redesenhada (sincronização, por exemplo): o ajuste aberto volta como estava
  if (qEdit && qEdit.list === list.id) {
    const li = list.querySelector(`li[data-id="${qEdit.id}"]`);
    if (li) qedOpen(list, li, false); else qEdit = null;
  }
  if (qPulse && qPulse.list === list.id) {
    list.querySelector(`li[data-id="${qPulse.id}"] .qpill`)?.classList.add('pulse');
    qPulse = null;
  }
  const cur = () => { const li = list.querySelector('li.editing'); return li && { li, p: S.products.find(x => x.id === li.dataset.id) }; };
  const step = (dir) => {
    const c = cur(); if (!c || !c.p || !qEdit) return false;
    if (Number(c.p.quantity) + qEdit.delta + dir < 0) {   // já está em zero: o número bate e volta (elástico)
      const v = c.li.querySelector('.qed-v'); v.classList.remove('up', 'down', 'bump'); void v.offsetWidth; v.classList.add('bump');
      return false;
    }
    qEdit.delta += dir; qedPaint(c.li, c.p, { dir });
    return true;
  };
  let hold = 0, rep = 0, held = false;
  const stop = () => { clearTimeout(hold); clearInterval(rep); hold = rep = 0; };
  list.onpointerdown = e => {
    const b = e.target.closest('.qed-b'); if (!b) return;
    stop(); held = false;
    const dir = b.dataset.act === 'inc' ? 1 : -1;
    // segurar o botão corre os números; soltar para
    hold = setTimeout(() => { held = true; rep = setInterval(() => { if (!step(dir)) stop(); }, QED_REPEAT_MS); }, QED_HOLD_MS);
  };
  list.onpointerup = list.onpointercancel = list.onpointerleave = stop;
  list.oninput = e => {
    const v = e.target.closest('.qed-v'); const c = cur(); if (!v || !c || !c.p) return;
    const digits = v.value.replace(/\D/g, ''); if (digits !== v.value) v.value = digits;
    qEdit.delta = digits === '' ? 0 : Number(digits) - Number(c.p.quantity);
    qedPaint(c.li, c.p, { keepInput: true });
  };
  list.onfocusin = e => { const v = e.target.closest('.qed-v'); if (v) setTimeout(() => v.select(), 0); };
  list.addEventListener('focusout', e => { const v = e.target.closest?.('.qed-v'); const c = cur(); if (v && c && c.p && qEdit) qedPaint(c.li, c.p); });
  list.onkeydown = e => { if (e.key === 'Enter' && e.target.closest('.qed-v')) { e.preventDefault(); e.target.blur(); } };
  list.onclick = async e => {
    const act = e.target.closest('.qed-b');
    if (act) { if (held) { held = false; return; } step(act.dataset.act === 'inc' ? 1 : -1); return; }
    if (e.target.closest('[data-qcancel]')) { qedClose(list); return; }
    const ok = e.target.closest('[data-qok]');
    if (ok) {
      const c = cur(); if (!c || !qEdit || !qEdit.delta || ok.disabled) return;
      ok.disabled = true;
      const { id, delta } = qEdit, before = c.p;
      const p = await addQty(id, delta);
      qedClose(list); qPulse = { list: list.id, id };
      if (p && delta < 0 && isLow(p) && !isLow(before)) toast(`${p.name} ficou abaixo do mínimo`);
      await new Promise(r => setTimeout(r, 240));   // a linha se fecha antes de a lista se redesenhar
      render();
      return;
    }
    const open = e.target.closest('[data-qopen]');
    if (!open) return;
    const li = open.closest('li');
    if (li.classList.contains('editing')) { qedClose(list); return; }
    for (const other of $$('ul.list.q-staged')) qedClose(other, false);
    qEdit = { list: list.id, id: li.dataset.id, delta: 0 };
    qedOpen(list, li, true);
  };
}

// radar desenhado: cada ponto é um produto em alerta ou no limite
function radarSvg(products) {
  const hash = s => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const blips = products.filter(p => ['esgotado', 'critico', 'atencao'].includes(level(p))).map(p => {
    const a = (hash(p.id) % 360) * Math.PI / 180;
    const r = 30 + 38 * Math.min(1, p.quantity / (p.min * 1.5 || 1));
    const red = isLow(p);
    return `<circle class="blip" style="animation-delay:${((hash(p.id) % 360) / 360 * 4).toFixed(2)}s" cx="${(75 + r * Math.cos(a)).toFixed(1)}" cy="${(75 + r * Math.sin(a)).toFixed(1)}" r="${red ? 4 : 3}" fill="${red ? '#F2A49C' : '#EBCB8B'}"/>`;
  }).join('');
  return `<svg viewBox="0 0 150 150" aria-hidden="true">
    <defs><linearGradient id="sw" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#CDB27E" stop-opacity="0"/><stop offset="1" stop-color="#CDB27E" stop-opacity=".45"/></linearGradient></defs>
    <circle cx="75" cy="75" r="72" fill="#0E1520" stroke="rgba(205,178,126,.45)"/>
    ${[54, 36, 18].map(r => `<circle cx="75" cy="75" r="${r}" fill="none" stroke="rgba(243,239,231,.10)"/>`).join('')}
    <path d="M75 3v144M3 75h144" stroke="rgba(243,239,231,.07)"/>
    <g class="sweep"><path d="M75 75L75 3A72 72 0 0 1 133.2 32.6z" fill="url(#sw)"/><path d="M75 75L133.2 32.6" stroke="#CDB27E" stroke-width="1.2"/></g>
    ${blips}
  </svg>`;
}

// avisos de conferência do Painel (versão 0.9.31): caixas pequenas, um título e uma linha, lado a lado.
// O aviso vermelho (atrasada ou sem justificativa) continua inteiro no alto, em countBanner.
function countNotes() {
  if (!S.products.length) return '';
  const st = sinceLastCount({ now: now(), counts: S.counts, deadline: S.schedule?.deadline });
  const box = (cls, href, title, sub) => `<${href ? `a href="${href}"` : 'div'} class="note ${cls}"><strong>${title}</strong><small>${sub}</small></${href ? 'a' : 'div'}>`;
  const past = isOwner() ? '#historico' : '';
  const boxes = [];
  if (st.today) boxes.push(box('since ok', past, 'Estoque conferido hoje', `${fmtTime(st.last.at)} · ${esc(st.last.by)}`));
  else {
    if (status().state === 'pendente') boxes.push(box('today', '#conferencia', 'Conferência de hoje', `Pendente até ${esc(S.schedule?.deadline || '18:00')}`));
    if (!st.last) boxes.push(box('since amber', '', 'Nenhuma conferência', 'A primeira aparece aqui'));
    else {
      const next = status().next;
      const sub = st.days ? `${plural(st.days, 'segunda', 'segundas')} sem conferência` : st.pendingToday || !next ? `Por ${esc(st.last.by)}` : `Próxima: segunda, ${fmtDay(next).slice(0, 5)}`;
      boxes.push(box(`since ${st.days >= 2 ? 'red' : st.days ? 'amber' : 'calm'}`, past, `Última em ${fmtDay(st.last.date).slice(0, 5)}`, sub));
    }
  }
  return `<div class="notes">${boxes.join('')}</div>`;
}

// pedidos que passaram do prazo de entrega do fornecedor (versão 0.9.9)
function lateBanner() {
  const late = S.orders.filter(o => o.status === 'feito' && lateOf(o) > 0);
  if (!late.length) return '';
  const o = late[0];
  return `<a class="banner red late-banner" href="#pedido/${o.id}">${I.clock}<span><b>${late.length === 1 ? `Pedido de ${esc(o.supplier)} atrasado` : `${late.length} pedidos atrasados`}</b>
    ${late.length === 1 ? `Feito há ${plural(Math.floor((now() - Date.parse(o.createdAt)) / 864e5), 'dia', 'dias')}; a entrega costuma levar ${plural(leadOf(o.supplier)?.days || DEFAULT_LEAD, 'dia', 'dias')}. Cobre o fornecedor.` : late.map(x => esc(x.supplier)).join(', ') + '. Cobre os fornecedores.'}</span></a>`;
}

// ---------- versão 0.9.10: preços em queda (busca semanal nos fornecedores) ----------
// Toda segunda de manhã a busca grava as ofertas no banco; aqui o dono vê só as quedas reais da última rodada.
const OFFERS_KEY = 'kf-ofertas';
const OFFERS_DAYS = 8; // a rodada de segunda fica no painel até a próxima
function latestDrops(rows) {
  if (!rows?.length) return [];
  const last = rows.reduce((m, r) => (r.rodada > m ? r.rodada : m), '');
  if ((now() - Date.parse(last + 'T12:00:00')) / 864e5 > OFFERS_DAYS) return [];
  return rows.filter(r => r.rodada === last).sort((a, b) => Number(b.queda_pct) - Number(a.queda_pct));
}
// centavos quebrados (ex.: gaze a R$ 0,077) aparecem com 3 casas; o resto com 2
const fmtUnit = v => (Number(v) < 1 ? Number(v).toFixed(3) : Number(v).toFixed(2)).replace('.', ',');
function cachedDrops() { try { return JSON.parse(localStorage.getItem(OFFERS_KEY) || '[]'); } catch { return []; } }
function offersCard(rows) {
  const list = latestDrops(rows);
  if (!list.length) return '';
  const day = new Date(list[0].rodada + 'T12:00:00').toLocaleDateString('pt-BR', { day: 'numeric', month: 'long' });
  return `<section class="card offers" aria-label="Preços em queda">
      <div class="of-hd"><h4>Preços em queda</h4><span>Busca de ${day}</span></div>
      ${list.map(o => `<a class="of-it"${o.link ? ` href="${esc(o.link)}" target="_blank" rel="noopener"` : ''}>
        <span class="of-n">${esc(titleCase(o.produto))}<small>${esc(titleCase(o.loja))}${o.embalagem ? ' · ' + esc(o.embalagem) : ''}</small></span>
        <span class="of-p"><b>R$ ${fmtUnit(o.preco_unit ?? o.preco)}</b><small>${o.antes_unit != null ? `antes ${fmtUnit(o.antes_unit)} · ` : ''}−${Math.round(Number(o.queda_pct))}%</small></span>
        ${o.recomendacao ? `<span class="of-r">${esc(o.recomendacao)}</span>` : ''}</a>`).join('')}
      <p class="of-ft">Preço por unidade, com frete para Salvador.</p>
    </section>`;
}
async function refreshDrops() {
  if (!isOwner() || !navigator.onLine) return;
  try {
    const rows = await cloud.priceDrops();
    try { localStorage.setItem(OFFERS_KEY, JSON.stringify(rows)); } catch { /* ignore */ }
    const box = $('#offers');
    if (box) box.innerHTML = offersCard(rows);
  } catch { /* sem conexão ou tabela ainda não criada: mantém o que havia */ }
}

// ---------- tela: painel (radar) ----------
const FOCO = { 'fornecedor': 'fn', 'categoria': 'ct', 'estoque mínimo': 'mn', 'validade': 'vl', 'preço': 'pr' }; // campo que falta, por motivo
let pendingFocus = null; // campo a destacar ao abrir o cadastro vindo do cartão de incompleto
document.addEventListener('click', e => { const a = e.target.closest?.('.inc-row'); if (a) pendingFocus = a.dataset.focus || null; }, true);
// dobras do Painel: cada seção é um título com o número; tocar abre o conteúdo no lugar.
// O Painel cabe em poucas telas, e o que está aberto continua aberto enquanto o app estiver em uso.
const foldState = {};
const FOLDS_OPEN = !!CONFIG.foldsOpen;   // os testes automáticos abrem todas
function dobra(key, title, n, body, { tone = '', sub = '', open = false } = {}) {
  const on = foldState[key] ?? (FOLDS_OPEN || open);
  return `<section class="fold ${tone}${on ? ' open' : ''}" data-fold="${key}">
      <button type="button" class="fold-h" aria-expanded="${on}" aria-controls="fold-${key}">
        <span class="fold-n">${n}</span>
        <span class="fold-t">${title}${sub ? `<small>${sub}</small>` : ''}</span>
        <svg class="fold-c" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </button>
      <div class="fold-b" id="fold-${key}"><div class="fold-in"><div class="fold-pad">${body}</div></div></div>
    </section>`;
}
function bindFolds() {
  for (const f of $$('.fold')) f.querySelector('.fold-h').onclick = () => {
    const on = !f.classList.contains('open');
    foldState[f.dataset.fold] = on;
    f.classList.toggle('open', on);
    f.querySelector('.fold-h').setAttribute('aria-expanded', String(on));
    if (on) setTimeout(() => { if (f.getBoundingClientRect().top > innerHeight * .6) f.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, 360);
  };
}
let incOpen = false; // cartão de cadastro incompleto aberto (persiste entre desenhos do Painel)
async function viewDashboard() {
  const sm = summary(S.products, now());
  const exp = S.products.filter(p => ['vencido', 'vence-logo'].includes(expiryLevel(p, now()))).sort((a, b) => daysToExpiry(a, now()) - daysToExpiry(b, now()) || byName(a, b));
  const alerts = S.products.filter(isLow).sort((a, b) => (a.quantity - a.min) - (b.quantity - b.min) || byName(a, b));
  const inc = S.products.filter(p => missing(p).length).sort(byName);
  const list = shoppingList(S.products, { forecast: forecastOf, lead: s => leadOf(s)?.days });
  const openOrders = S.orders.filter(o => o.status === 'feito');
  // quantidade do pedido (versão 0.9.7): a sugestão do app pode ser ajustada para mais ou para menos.
  // Antes do pedido, o ajuste fica guardado neste aparelho; depois do pedido, muda o próprio pedido.
  const openOf = sup => S.orders.find(x => x.status === 'feito' && x.supplier === sup);
  const drafts = loadOrderQty();
  for (const id of Object.keys(drafts)) if (!list.some(g => !openOf(g.supplier) && g.items.some(i => i.id === id))) delete drafts[id];
  saveOrderQty(drafts);
  // com caixa (produto com "caixa com N"), o pedido pode ser em caixas; o estoque segue em unidades
  const chosen = (g, i) => orderChoice(openOf(g.supplier), i, boxOf(S.products.find(x => x.id === i.id)));
  const picked = g => g.items.map(i => ({ ...i, pick: chosen(g, i) })).filter(i => i.pick.units > 0);
  const waHref = g => supWa(g.supplier, orderText(g.supplier, picked(g).map(i => i.pick.cx
    ? { qty: `${i.pick.q} cx`, name: `${i.name} (caixa com ${i.pick.box})` } : { qty: i.pick.q, name: i.name }), now()));
  const months = expiriesByMonth(S.products, now(), 6);
  // a saudação segue o mesmo período do sobretítulo (noite, amanhecer, manhã, meio-dia, tarde, pôr do sol)
  const per = skyState(now()).name;
  const hello = per === 'noite' ? 'Boa noite' : per === 'amanhecer' || per === 'manha' || (per === 'meiodia' && now().getHours() < 12) ? 'Bom dia' : 'Boa tarde';
  const today = now().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' });
  const todayCap = today.charAt(0).toUpperCase() + today.slice(1);
  const pmiss = stockValue(S.products).missing;
  // pendente e feita viram caixas pequenas (countNotes); aqui fica só o aviso vermelho
  const urgent = countBanner().includes('banner red') ? countBanner() : '';
  const incHero = `<div class="inc-hero${incOpen ? ' open' : ''}" id="inc-card">
      <button type="button" class="inc-open" id="inc-toggle" aria-expanded="${incOpen ? 'true' : 'false'}" aria-controls="inc-body">
        <span class="inc-ico-round" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></span>
        <span class="inc-text"><b class="inc-num">${sm.incompleto}</b><span class="inc-label">Cadastro incompleto</span><small class="inc-why">${pmiss ? plural(pmiss, 'produto sem preço cadastrado', 'produtos sem preço cadastrado') : `Faltam dados em ${plural(inc.length, 'produto', 'produtos')}`}</small></span>
        <span class="inc-ico" aria-hidden="true"><svg class="ic-down" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg><svg class="ic-up" viewBox="0 0 24 24"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      </button>
      <div class="inc-body" id="inc-body"><div class="inc-inner">
        ${pmiss ? `<a class="btn inc-fill" href="#precos">${I.money}Preencher Preços (${pmiss} faltando)</a>` : ''}
        ${inc.slice(0, 8).map((p, i) => `<a class="it inc-row" style="--i:${i}" data-focus="${FOCO[missing(p)[0]] || 'fn'}" href="#editar/${p.id}"><span>${esc(p.name)}<br><span class="inc-sub">Falta: ${missing(p).join(', ')}</span></span><span class="inc-go">Completar</span></a>`).join('')}
        ${inc.length > 8 ? `<a class="inc-all" href="#estoque/incompleto">Ver lista completa (${inc.length}) ›</a>` : ''}
      </div></div>
    </div>`;
  main().innerHTML = `
    <div class="hello">
      <div class="eyebrow">${PERIOD_NAME[skyState(now()).name]} · ${fmtTime(now().toISOString())}</div>
      <h2>${hello}, ${esc(S.profile.name.split(' ')[0])}</h2>
      <div class="d">${todayCap}</div>
      <div class="orn" aria-hidden="true"><i></i><b></b><i></i></div>
    </div>
    ${clockBanner()}${urgent}
    ${lateBanner()}

    <section class="radar-card" aria-label="Radar de estoque">
      <div class="face-tap" aria-hidden="true"><div class="shB"><div class="shP"></div></div></div>
      <div class="kpis">
        <a class="kpi red${sm.alerta?'':' zero'}" href="#estoque/alerta"><span><i style="background:#F2A49C"></i>Abaixo do mínimo</span><b>${sm.alerta}</b></a>
        <a class="kpi red${sm.esgotado?'':' zero'}" href="#estoque/alerta"><span><i style="background:#E0796F"></i>Esgotados (zerados)</span><b>${sm.esgotado}</b></a>
        <a class="kpi amber${sm.atencao?'':' zero'}" href="#estoque/atencao"><span><i style="background:#EBCB8B"></i>No limite</span><b>${sm.atencao}</b></a>
        <a class="kpi green${sm.ok?'':' zero'}" href="#estoque/ok"><span><i style="background:#9ED2B5"></i>Em dia</span><b>${sm.ok}</b></a>
        <a class="kpi ${sm.vencido ? 'red' : 'gray'}${sm.vencido?'':' zero'}" href="#estoque/validade"><span><i style="background:#C99A92"></i>Vencidos</span><b>${sm.vencido}</b></a>
        <a class="kpi amber" href="#estoque/validade"><span><i style="background:#E8C27A"></i>Vencem em ${EXPIRY_SOON} dias</span><b>${sm.venceLogo}</b></a>
        ${inc.length ? incHero : `<a class="kpi gray" href="#estoque/incompleto"><span><i style="background:#9A9284"></i>Cadastro incompleto</span><b>0</b></a>`}
      </div>
      ${countNotes()}
      <div class="radar ${sm.alerta ? 'alert' : ''}">${radarSvg(S.products)}
        <div class="ctr"><b id="radar-n">${sm.alerta}</b><span>Em alerta</span></div></div>
    </section>

    ${alerts.length ? dobra('alerta', 'Abaixo do Mínimo', alerts.length, `<ul class="list" id="alist">${alerts.map(prodRow).join('')}</ul>`, { tone: 'red', open: true }) : ''}

    ${openOrders.length ? `<h3>Pedidos em andamento (${openOrders.length})</h3>
    <div class="card orders">${openOrders.map(o => `<a class="it" href="#pedido/${o.id}"><span>${esc(o.supplier)}<small>${plural(o.items.length, 'item', 'itens')} · feito em ${fmtDay(ymd(new Date(o.createdAt)))} por ${esc(o.createdBy || '—')}</small></span>${lateOf(o) ? `<span class="q red">Atrasado ${plural(lateOf(o), 'dia', 'dias')}</span>` : '<span class="q gold">Receber</span>'}</a>`).join('')}</div>` : ''}

    ${list.length ? dobra('pedido', 'Pedido Sugerido', list.reduce((n, g) => n + g.items.length, 0), `
    <p class="small muted sub-lead">Entra o que está abaixo do mínimo e o que vai acabar em até ${FORECAST_HORIZON} dias no ritmo de uso. Com uso registrado, a quantidade cobre ${ORDER_COVER} dias.</p>
    <div class="card" id="shop">
      ${list.map(g => `
        <div class="supplier">
          <div class="hd"><b>${esc(g.supplier)}${leadOf(g.supplier) ? `<small>${leadText(leadOf(g.supplier))}</small>` : ''}</b><span class="small muted">${plural(g.items.length, 'item', 'itens')}</span></div>
          ${g.items.map(i => oqRow(g, i, chosen(g, i))).join('')}
          ${(() => { const o = openOf(g.supplier);
            return o ? `<a class="order-tag ${lateOf(o) ? 'late' : ''}" href="#pedido/${o.id}">${I.cart}Pedido feito em ${fmtDay(ymd(new Date(o.createdAt))).slice(0, 5)} · ${lateOf(o) ? `atrasado ${plural(lateOf(o), 'dia', 'dias')}` : 'ver pedido'}</a>`
              : `<div class="sup-actions"><a class="btn secondary small-btn" target="_blank" rel="noopener" data-wa="${esc(g.supplier)}" href="${waHref(g)}">${I.chat}WhatsApp</a>
                <button type="button" class="small-btn" data-order="${esc(g.supplier)}">${I.cart}Pedido feito</button></div>`; })()}
        </div>`).join('')}
      <button class="block gold" id="share">${I.share}Enviar lista de reposição</button>
    </div>`, { sub: plural(list.length, 'fornecedor', 'fornecedores') }) : ''}

    ${exp.length ? dobra('validade', 'Validade', exp.length, `<ul class="list" id="elist">${exp.map(prodRow).join('')}</ul>`, { tone: sm.vencido ? 'red' : 'amber', sub: sm.vencido ? plural(sm.vencido, 'vencido', 'vencidos') : `a vencer em ${EXPIRY_SOON} dias` }) : ''}

    ${months.length ? dobra('meses', 'Vencimentos por Mês', months.length, `
    <div class="card months">${months.map(m => `<div class="month ${m.overdue ? 'over' : ''}"><div class="mh"><b>${m.overdue ? 'Já vencidos' : cap(monthName(m.month))}</b><span>${plural(m.items.reduce((n, i) => n + i.qty, 0), 'unidade', 'unidades')}</span></div>
      ${m.items.map(i => `<a class="it" href="#produto/${i.id}"><span>${esc(i.name)}</span><span class="q">${i.qty} un · ${fmtDay(i.expiry).slice(0, 5)}</span></a>`).join('')}</div>`).join('')}</div>`, { sub: 'próximos 6 meses' }) : ''}

    ${isOwner() ? `<div id="offers">${offersCard(cachedDrops())}</div>` : ''}
    ${pushCard()}
    <p class="foot">Clínica KF · Estoque ${APP_VERSION}</p>`;
  for (const l of [$('#alist'), $('#elist')]) if (l) bindQty(l);
  bindFolds();
  bindPushCard();
  const incT = $('#inc-toggle');
  if (incT) incT.onclick = () => { incOpen = !incOpen; $('#inc-card').classList.toggle('open', incOpen); incT.setAttribute('aria-expanded', String(incOpen)); main().classList.toggle('inc-staged', incOpen); };
  main().classList.toggle('inc-staged', incOpen && inc.length > 0);
  refreshDrops();
  $$('[data-order]').forEach(b => b.onclick = async () => {
    const g = list.find(x => x.supplier === b.dataset.order);
    if (!g) return;
    const items = picked(g);
    if (!items.length) return toast('Nenhum item com quantidade para pedir.');
    const ts = new Date().toISOString();
    const o = { id: uuid(), supplier: g.supplier, status: 'feito', createdAt: ts, createdBy: S.profile.name, updatedAt: ts, _dirty: true,
      items: items.map(i => { const pr = S.products.find(x => x.id === i.id);
        return { id: i.id, name: i.name, qty: i.pick.units, price: pr?.price ?? null, ...(i.pick.cx ? { box: i.pick.box, boxes: i.pick.q } : {}) }; }) };
    const left = loadOrderQty();
    for (const i of g.items) delete left[i.id];
    saveOrderQty(left);
    await db.put('orders', o); cloud.syncSoon(); toast('Pedido registrado. Confira o valor.'); go('#pedido/' + o.id);
  });
  const sh = $('#share');
  if (sh) sh.onclick = async () => {
    const text = shoppingText(list.map(g => ({ ...g, items: picked(g).map(i => ({ ...i, need: i.pick.cx ? `${i.pick.q} cx de ${i.pick.box}` : i.pick.q })) }))
      .filter(g => g.items.length), now());
    try {
      if (navigator.share) { await navigator.share({ title: 'Reposição de estoque · Clínica KF', text }); return; }
      await navigator.clipboard.writeText(text);
      toast('Lista copiada. Cole no WhatsApp ou no e-mail.');
    } catch (e) {
      if (e?.name !== 'AbortError') toast('Não foi possível compartilhar a lista.');
    }
  };
  const shop = $('#shop');
  if (shop) bindOrderQty(shop, { list, waHref });
  await fillThumbs(main());
}

// ---------- quantidade ajustável no pedido sugerido (versão 0.9.7) ----------
// Antes do pedido, o ajuste fica guardado neste aparelho; depois do pedido, muda o próprio pedido.
// Produto com "caixa com N" pode ser pedido em caixas (cx) ou unidades (un); o estoque segue em unidades.
const ORDER_QTY = 'kf-pedido-qtd';
function loadOrderQty() { try { return JSON.parse(localStorage.getItem(ORDER_QTY) || '{}') || {}; } catch { return {}; } }
function saveOrderQty(m) { try { localStorage.setItem(ORDER_QTY, JSON.stringify(m)); } catch { /* ignore */ } }
const boxOf = p => Number(p?.perBox) >= 2 ? Number(p.perBox) : 0;
const inBoxes = (units, box) => Math.ceil(units / box);
const fmtMoney = v => Number(v).toFixed(2).replace('.', ',');
// sugestão do app na unidade escolhida
const sugIn = (need, box, cx) => cx ? inBoxes(need, box) : need;
// o que está escolhido para o item: { q (na unidade escolhida), cx, box, units, sug }
function orderChoice(o, i, box) {
  if (o) {
    const it = o.items.find(x => x.id === i.id);
    const ib = Number(it?.box) >= 2 ? Number(it.box) : box;
    const cx = it ? !!it.box : !!box;
    const q = it ? (cx ? Number(it.boxes) : Number(it.qty)) : 0;
    return { q, cx, box: ib, units: it ? Number(it.qty) : 0, sug: sugIn(i.need, ib, cx) };
  }
  const d = loadOrderQty()[i.id];
  const cx = !!box && (d && typeof d === 'object' ? !!d.cx : true);
  const sug = sugIn(i.need, box, cx);
  const q = d && typeof d === 'object' && Number.isInteger(d.q) && d.q >= 0 ? d.q : sug;
  return { q, cx, box, units: cx ? q * box : q, sug };
}
// texto da quantidade de um item de pedido: "2 cx de 50 (100 un)" ou "45"
const qtyText = i => i.box ? `${i.boxes} cx de ${i.box} (${i.qty} un)` : `${i.qty}`;
const orderLine = i => i.box ? { qty: `${i.boxes} cx`, name: `${i.name} (caixa com ${i.box})` } : { qty: i.qty, name: i.name };
const oqCap = (q, sug) => q === sug ? 'sugerido' : `sugerido ${sug}`;
// seletor un / cx de N (aparece só em produto vendido em caixa)
const unitSeg = (box, cx, extra = '') => box ? `<span class="useg" role="group" aria-label="Pedir em unidades ou caixas">
    <button type="button" class="${cx ? '' : 'on'}" data-u="un" aria-pressed="${!cx}">un</button><button type="button" class="${cx ? 'on' : ''}" data-u="cx" aria-pressed="${cx}">cx de ${box}</button></span>${extra}` : '';
const eqUnits = c => c.cx ? `<span class="eq">${c.units} un</span>` : '';
function oqRow(g, i, c) {
  const note = i.reason === 'previsao' ? `<b class="fc">Previsão</b> · ${itemNote(i).replace(/, /g, ' · ')}` : cap(itemNote(i)).replace(/, /g, ' · ');
  const note2 = note.replace(/ideal (\d)/g, '<span class="nw">ideal $1</span>');
  return `<div class="it oi-row ${c.q === 0 ? 'off' : ''}" data-id="${i.id}" data-sup="${esc(g.supplier)}" data-need="${i.need}">
    <div class="oi-head">${thumbHtml(i)}<div class="nm"><a href="#produto/${i.id}">${esc(i.name)}<small>${note2}${i.perDay ? ` · <span class="nw">uso ${rateText(i.perDay)}</span>` : ''}</small></a>
      ${c.box ? `<div class="uline">${unitSeg(c.box, c.cx, eqUnits(c))}</div>` : ''}</div></div>
    <div class="qty oq ${c.q !== c.sug ? 'chg' : ''}">
      <button type="button" class="secondary" data-oq="-1" aria-label="Pedir menos ${esc(i.name)}">−</button>
      <label class="ov"><input class="n" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" value="${c.q}" aria-label="Quantidade a pedir de ${esc(i.name)}"><span class="of">${oqCap(c.q, c.sug)}</span></label>
      <button type="button" class="secondary" data-oq="1" aria-label="Pedir mais ${esc(i.name)}">+</button>
    </div>
  </div>`;
}
// os toques entram numa fila e cada ajuste parte do valor salvo (não do que está na tela),
// para que toques rápidos ou uma sincronização no meio do caminho nunca percam um ajuste
let oqQueue = Promise.resolve();
function bindOrderQty(shop, { list, waHref }) {
  // how: { delta } | { value } | { cx } (troca un/cx convertendo a quantidade)
  const apply = async (id, sup, need, how) => {
    const g = list.find(x => x.supplier === sup);
    const item = g.items.find(x => x.id === id);
    const pbox = boxOf(S.products.find(x => x.id === id));
    const o = (await db.all('orders')).find(x => x.status === 'feito' && x.supplier === sup);
    const cur = orderChoice(o, item, pbox);
    let { cx, box } = cur;
    let q = cur.q;
    if (how.cx != null && how.cx !== cx && box) { cx = how.cx; q = cx ? inBoxes(q, box) : q * box; }
    else if (how.value != null) q = how.value;
    else q += how.delta || 0;
    q = Math.max(0, Math.min(9999, q));
    if (o) {
      const k = o.items.findIndex(x => x.id === id);
      if (q === 0 && k >= 0 && o.items.length === 1) {
        q = 1;
        toast('Para desistir do pedido inteiro, abra o pedido e toque em Cancelar pedido.');
      }
      const units = cx ? q * box : q;
      const next = { ...(k >= 0 ? o.items[k] : { id, name: item.name, price: S.products.find(x => x.id === id)?.price ?? null }), qty: units };
      if (cx) Object.assign(next, { box, boxes: q }); else { next.box = undefined; next.boxes = undefined; }
      if (k >= 0 && q === 0) o.items.splice(k, 1);
      else if (k >= 0) o.items[k] = JSON.parse(JSON.stringify(next));
      else if (q > 0) o.items.push(JSON.parse(JSON.stringify(next)));
      o.updatedAt = new Date().toISOString(); o._dirty = true;
      await db.put('orders', o);
      const i = S.orders.findIndex(x => x.id === o.id);
      if (i >= 0) S.orders[i] = o;
      cloud.syncSoon();
    } else {
      const drafts = loadOrderQty();
      const sug = sugIn(need, box, cx);
      if (q === sug && cx === !!box) delete drafts[id]; else drafts[id] = { q, cx };
      saveOrderQty(drafts);
    }
    // a tela pode ter sido redesenhada enquanto isso: atualiza a linha que está visível agora
    const row = $$('#shop .oi-row').find(r => r.dataset.id === id && r.dataset.sup === sup);
    if (!row) return;
    const c = orderChoice(o, item, pbox);
    const inp = $('input.n', row);
    if (document.activeElement !== inp) inp.value = c.q;
    $('.of', row).textContent = oqCap(c.q, c.sug);
    $('.oq', row).classList.toggle('chg', c.q !== c.sug);
    row.classList.toggle('off', c.q === 0);
    const ul = $('.uline', row);
    if (ul) ul.innerHTML = unitSeg(c.box, c.cx, eqUnits(c));
    if (!o) { const wa = $$('#shop [data-wa]').find(a => a.dataset.wa === sup); if (wa) wa.href = waHref(g); }
  };
  const set = (row, how) => {
    const args = [row.dataset.id, row.dataset.sup, Number(row.dataset.need), how];
    oqQueue = oqQueue.then(() => apply(...args)).catch(err => { console.error(err); toast('Não foi possível salvar a quantidade.'); });
    return oqQueue;
  };
  shop.addEventListener('click', e => {
    const u = e.target.closest('.useg button[data-u]');
    if (u) { set(u.closest('.oi-row'), { cx: u.dataset.u === 'cx' }); return; }
    const b = e.target.closest('button[data-oq]');
    if (!b) return;
    const row = b.closest('.oi-row');
    const inp = $('input.n', row);
    inp.value = Math.max(0, Number(inp.value || 0) + Number(b.dataset.oq)); // resposta imediata na tela
    set(row, { delta: Number(b.dataset.oq) });
  });
  for (const inp of $$('.oi-row input.n', shop)) {
    inp.addEventListener('focus', () => inp.select());
    inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('change', () => { const row = inp.closest('.oi-row'); set(row, { value: Math.round(Number(inp.value)) || 0 }); });
  }
}

// seletor un / cx nos formulários (entrada e recebimento): troca rótulos e converte os valores digitados
function bindUnitForm(scope, box, { qty, price, qtyLabel, priceLabel, onChange } = {}) {
  const seg = $('.useg', scope);
  if (!seg) return () => false;
  const isCx = () => $('button[data-u="cx"]', seg).classList.contains('on');
  seg.onclick = e => {
    const b = e.target.closest('button[data-u]');
    if (!b) return;
    const cx = b.dataset.u === 'cx';
    if (cx === isCx()) return;
    $$('button', seg).forEach(x => { const on = (x.dataset.u === 'cx') === cx; x.classList.toggle('on', on); x.setAttribute('aria-pressed', on); });
    if (qty && qty.value.trim()) { const n = Number(qty.value); if (Number.isFinite(n)) qty.value = cx ? inBoxes(n, box) : n * box; }
    if (price && price.value.trim()) { const v = parsePrice(price.value); if (v != null) price.value = fmtMoney(cx ? v * box : v / box); }
    if (qtyLabel) qtyLabel.textContent = qtyLabel.dataset[cx ? 'cx' : 'un'];
    if (priceLabel) priceLabel.textContent = priceLabel.dataset[cx ? 'cx' : 'un'];
    onChange?.(cx);
  };
  return isCx;
}

// ---------- tela: lista de produtos ----------
let searchTerm = '';

// ---------- prévia da busca (versão 0.8.1): ao digitar, mostra os produtos que podem ser ----------
function markMatch(name, term) {
  const f = fold(name), toks = fold(term).split(/\s+/).filter(Boolean);
  if (f.length !== name.length || !toks.length) return esc(name);
  const on = new Array(name.length).fill(false);
  for (const t of toks) { const i = f.indexOf(t); if (i >= 0) for (let k = i; k < i + t.length; k++) on[k] = true; }
  let out = '', open = false;
  for (let i = 0; i < name.length; i++) {
    if (on[i] && !open) { out += '<mark>'; open = true; }
    if (!on[i] && open) { out += '</mark>'; open = false; }
    out += esc(name[i]);
  }
  return out + (open ? '</mark>' : '');
}
function showSuggest(q) {
  const box = $('#q-sug');
  if (!box) return;
  if (!fold(q.value) || document.activeElement !== q) { box.classList.add('hidden'); q.setAttribute('aria-expanded', 'false'); return; }
  const all = searchProducts(S.products, q.value);
  const hits = all.slice(0, 6);
  box.innerHTML = hits.length ? hits.map((p, i) => `<a class="sg ${i === 0 ? 'first' : ''}" role="option" href="#produto/${p.id}" data-id="${p.id}">
      <span class="n"><span class="t">${markMatch(p.name, q.value)}</span><small>${esc(p.supplier || 'Sem fornecedor')}</small></span>
      <span class="q ${isLow(p) ? 'red' : ''}">${Number(p.quantity) === 0 ? 'esgotado' : `tem ${p.quantity}`}</span></a>`).join('')
      + (all.length > hits.length ? `<div class="more">Mais ${all.length - hits.length} na lista abaixo</div>` : '')
    : `<div class="more">Nenhum produto com “${esc(q.value.trim())}”</div>`;
  box.classList.remove('hidden');
  q.setAttribute('aria-expanded', 'true');
}
function bindSuggest(q) {
  const box = $('#q-sug');
  // o toque na sugestão abre o produto antes de o campo perder o foco
  box.addEventListener('pointerdown', e => { const a = e.target.closest('a.sg'); if (a) { e.preventDefault(); go('#produto/' + a.dataset.id); } });
  q.addEventListener('focus', () => showSuggest(q));
  q.addEventListener('blur', () => setTimeout(() => showSuggest(q), 150));
  q.addEventListener('keydown', e => {
    if (e.key === 'Escape') q.blur();
    if (e.key === 'Enter') { const a = $('#q-sug a.sg'); if (a) { e.preventDefault(); go('#produto/' + a.dataset.id); } }
  });
}
let pendingBarcode = '';
let pendingName = ''; // nome sugerido pela base pública (versão 0.8.2)
let category = '';
const FILTERS = [['todos', 'Todos'], ['alerta', 'Repor'], ['validade', 'Validade']];
const matchFilter = (p, f) => f === 'alerta' ? isLow(p) : f === 'atencao' ? level(p) === 'atencao'
  : f === 'ok' ? level(p) === 'ok' : f === 'validade' ? ['vencido', 'vence-logo'].includes(expiryLevel(p, now())) : f === 'incompleto' ? missing(p).length > 0 : true;

async function viewList(filter = 'todos') {
  if (!FILTERS.some(([k]) => k === filter)) filter = 'todos';
  const low = S.products.filter(isLow);
  const cats = categories().filter(c => S.products.some(p => p.category === c));
  if (category && !cats.includes(category)) category = '';
  const base = S.products.filter(p => !category || p.category === category);
  const items = base.filter(p => matchFilter(p, filter)).sort(filter === 'validade' ? (a, b) => daysToExpiry(a, now()) - daysToExpiry(b, now()) : (a, b) => (isLow(b) - isLow(a)) || byName(a, b));
  const count = f => base.filter(p => matchFilter(p, f)).length;
  main().innerHTML = `
    ${clockBanner()}${countBanner()}
    ${low.length ? `<div class="banner red" id="low-banner">${I.alert}<span>${low.length} ${low.length === 1 ? 'produto abaixo' : 'produtos abaixo'} do mínimo: ${low.map(p => esc(p.name)).join(', ')}</span></div>` : ''}
    <div class="eyebrow">Estoque</div>
    <div class="title-row"><h2>Produtos <span class="muted" style="font-family:var(--sans);font-size:16px">(${category ? `${base.length} de ${S.products.length}` : S.products.length})</span></h2>
      <a href="#novo" class="btn add-btn" id="add">${I.plus}Novo</a></div>
    ${S.products.length ? `<div class="search-row">${S.products.length > 1 ? `<div class="search" id="q-box">${I.search}<input type="search" id="q" placeholder="Nome ou fornecedor" value="${esc(searchTerm)}" aria-label="Buscar produto" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="q-sug"></div>` : '<span></span>'}
      <button type="button" class="secondary small-btn" id="l-scan">${I.scan}Ler código</button><div class="suggest hidden" id="q-sug" role="listbox"></div></div>` : ''}
    ${cats.length > 1 ? `<div class="seg" id="cats" role="tablist" aria-label="Categoria"><button type="button" role="tab" class="seg-b ${!category ? 'on' : ''}" data-c="">Todas</button>${cats.map(c =>
      `<button type="button" role="tab" class="seg-b ${c === category ? 'on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}
    ${S.products.length ? `<div class="stat-grid" id="filters">${FILTERS.map(([k, t]) => { const n = count(k);
      return `<button type="button" class="stat ${n ? '' : 'zero'} ${k === filter ? 'on' : ''} ${k === 'alerta' && n ? 'red' : ''} ${k === 'validade' && n ? 'amber' : ''}" data-f="${k}"><b>${n}</b><span>${t}</span></button>`; }).join('')}</div>` : ''}
    ${S.products.length === 0 ? `<div class="card empty">${I.box}<p>Nenhum produto cadastrado ainda.</p><p>Toque em <b>Produto</b> para cadastrar o primeiro.</p></div>` : ''}
    ${S.products.length && !items.length ? `<div class="card empty">${I.ok}<p>Nenhum produto neste filtro.</p></div>` : ''}
    <ul class="list" id="plist">${items.map(prodRow).join('')}</ul>`;
  const applySearch = () => {
    const hits = new Set(searchProducts(S.products, searchTerm).map(p => p.id));
    const on = !!fold(searchTerm);
    $$('#plist li').forEach(li => li.classList.toggle('hidden', on && !hits.has(li.dataset.id)));
  };
  const ls = $('#l-scan');
  if (ls) ls.onclick = async () => {
    const code = await scanBarcode();
    if (!code) return;
    const prod = S.products.find(x => x.barcode === code);
    if (prod) return go('#produto/' + prod.id);
    go('#codigo/' + encodeURIComponent(code));
  };
  const q = $('#q');
  if (q) { q.oninput = () => { searchTerm = q.value; applySearch(); showSuggest(q); }; applySearch(); bindSuggest(q); }
  $$('#filters .stat').forEach(b => { b.onclick = () => go(b.dataset.f === 'todos' ? '#estoque' : '#estoque/' + b.dataset.f); });
  $$('#cats .seg-b').forEach(b => { b.onclick = () => { category = b.dataset.c; render(); }; });
  bindQty($('#plist'));
  await fillThumbs(main());
}

// ---------- produto: consumo, lotes, entrada e movimentos (versão 0.7) ----------
const MOVE_NAME = { entrada: 'Entrada', saida: 'Saída', ajuste: 'Ajuste', conferencia: 'Conferência', perda: 'Perda (descarte)', preco: 'Preço' };

// ---------- histórico de preços ----------
const dayOf = iso => fmtDay(ymd(new Date(iso)));
function trendHtml(p) {
  const t = priceTrend(priceHistory(S.moves, p.id), p.price);
  if (!t) return '';
  if (t.prev == null) return t.since ? `<small class="tr">Preço desde ${dayOf(t.since)}</small>` : '';
  return `<small class="tr ${t.dir}">Antes ${brl(t.prev)} <em>${t.dir === 'up' ? '▲' : '▼'} ${pctText(t.pct)}</em></small>`;
}
function sparkline(h) {
  const w = 300, ht = 64, pad = 8, ps = h.map(x => x.price), mn = Math.min(...ps), mx = Math.max(...ps), rng = mx - mn || 1;
  const pts = h.map((x, i) => [pad + (w - 2 * pad) * (i / (h.length - 1)), mx === mn ? ht / 2 : ht - pad - (ht - 2 * pad) * ((x.price - mn) / rng)]);
  const line = pts.map(q => q.map(v => v.toFixed(1)).join(',')).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${ht}" preserveAspectRatio="none" aria-hidden="true"><polygon points="${pad},${ht} ${line} ${w - pad},${ht}"/><polyline points="${line}"/></svg>`;
}
function priceDetails(p) {
  const h = priceHistory(S.moves, p.id);
  if (!h.length) return `<p class="small muted ph-empty">Ainda sem histórico. A partir de agora, cada preço novo fica registrado aqui, com a data e o fornecedor.</p>`;
  const ps = h.map(x => x.price);
  const sup = priceBySupplier(h);
  const rev = [...h].reverse().slice(0, 12);
  return `${h.length > 1 ? `${sparkline(h)}<div class="spark-legend"><span>${dayOf(h[0].at)}</span><span>Menor ${brl(Math.min(...ps))} · maior ${brl(Math.max(...ps))}</span><span>hoje</span></div>` : ''}
    <ul class="ph">${rev.map((x, i) => { const prev = rev[i + 1]; const pct = prev && prev.price ? (x.price - prev.price) / prev.price * 100 : null;
      return `<li><span>${dayOf(x.at)}<small>${esc(x.supplier || 'Sem fornecedor')} · ${x.kind === 'entrada' ? 'compra' : 'preço atualizado'}</small></span>
        <b>${brl(x.price)}${pct ? `<em class="${pct > 0 ? 'up' : 'down'}">${pct > 0 ? '▲' : '▼'} ${pctText(pct)}</em>` : ''}</b></li>`; }).join('')}</ul>
    ${sup.length > 1 ? `<div class="ph-sup"><span class="lbl">Comparar fornecedores · último preço</span>${sup.map((x, i) => `<div><span>${esc(x.supplier)}${i === 0 ? ' <span class="pill green">mais barato</span>' : ''}<small>em ${dayOf(x.lastAt)}${x.min < x.last ? ` · já foi ${brl(x.min)}` : ''}</small></span><b>${brl(x.last)}</b></div>`).join('')}</div>` : ''}`;
}
function productExtras(p) {
  const c = S.cons.get(p.id);
  const d = forecastDays(p, c);
  const sug = suggestLevels(c);
  const sugDiff = sug && (sug.min !== Number(p.min) || sug.ideal !== Number(p.ideal));
  const lots = sortedLots(p);
  const loose = Math.max(0, Number(p.quantity) - lotsTotal(p));
  const nd = p.expiry === NO_EXPIRY;
  const moves = S.moves.filter(m => m.productId === p.id && m.type !== 'preco').slice(-8).reverse();
  return `
    <h3>Consumo e previsão</h3>
    <div class="card stats">
      <div class="stat"><span>Consumo médio</span><b>${c && c.used ? rateText(c.perDay) : 'Sem consumo registrado'}</b>
        <small>${c && c.used ? `${c.used} usados nos últimos ${c.days} ${c.days === 1 ? 'dia' : 'dias'}` : 'Aparece quando o estoque for usado (botão −, conferência).'}</small></div>
      <div class="stat"><span>Previsão</span><b class="${d != null && d <= 7 ? 'red' : d != null && d <= 21 ? 'amber' : ''}">${d != null ? forecastText(d) : 'Ainda sem previsão'}</b>
        <small>${d != null ? 'No ritmo de uso atual.' : 'Precisa de pelo menos 1 semana de uso registrado.'}</small></div>
      ${sug ? `<div class="stat wide"><span>Sugestão pelo uso real</span><b>Alerta ${sug.min} · ideal ${sug.ideal}</b>
        <small>Alerta = 1 semana de uso; ideal = 1 mês. Hoje: alerta ${Number(p.min) || '—'}, ideal ${Number(p.ideal) || '—'}.</small>
        ${sugDiff ? `<button type="button" class="secondary small-btn" id="use-sug">Usar sugestão</button>` : ''}</div>` : ''}
    </div>
    <h3>Histórico de preços</h3>
    <div class="card price-hist">${priceDetails(p)}${isOwner() ? `<a class="small-link" href="#precos">${I.money}Atualizar preços de todos os produtos</a>` : ''}</div>
    ${nd ? '' : `
    <h3>Lotes e validade</h3>
    <div class="card" id="lotes">
      ${lots.length ? `<ul class="lots">${lots.map((l, i) => {
        const days = Math.round((Date.parse(l.expiry + 'T12:00:00') - now().getTime()) / 864e5);
        const tone = days < 0 ? 'red' : days <= EXPIRY_SOON ? 'amber' : '';
        return `<li class="${tone}"><div class="lot-t"><b>${fmtDay(l.expiry)}</b>${i === 0 ? ' <span class="pill gold">Usar primeiro</span>' : ''}</div>
          <span class="q">${l.qty} un</span>
          <small>${days < 0 ? `Venceu há ${-days} ${-days === 1 ? 'dia' : 'dias'}` : days === 0 ? 'Vence hoje' : `Vence em ${days} ${days === 1 ? 'dia' : 'dias'}`}</small>
          <button type="button" class="link-btn lot-ed" data-lot-edit="${l.id}">Alterar</button>
          ${days < 0 ? `<button type="button" class="danger small-btn" data-discard="${l.id}">Descartar</button>` : ''}</li>`; }).join('')}</ul>`
        : `<p class="muted small" style="margin-top:0">Nenhum lote separado. ${p.expiry ? `Validade única: ${fmtDay(p.expiry)}.` : ''}</p>`}
      ${loose > 0 ? `<p class="small muted">${plural(loose, 'unidade', 'unidades')} sem lote informado.</p>
      <form class="inline-form" id="lot-f"><div class="row"><div><label for="lot-d">Validade do lote</label><input type="date" id="lot-d"></div>
        <div><label for="lot-q">Quantidade</label><input type="number" id="lot-q" inputmode="numeric" min="1" max="${loose}" step="1" value="${loose}"></div></div>
        <button type="submit" class="secondary block">${I.layers}Separar em lote</button></form>` : ''}
    </div>`}
    <h3>Registrar entrada</h3>
    <form class="card inline-form" id="in-f">
      ${boxOf(p) ? `<div class="pr-base" id="in-u"><span class="muted">Chegou em</span>${unitSeg(boxOf(p), true)}</div>` : ''}
      <div class="row"><div><label for="in-q" id="in-ql" data-un="Unidades que chegaram" data-cx="Caixas que chegaram">${boxOf(p) ? 'Caixas que chegaram' : 'Quantidade que chegou'}</label><input type="number" id="in-q" inputmode="numeric" min="1" step="1" placeholder="Ex.: ${boxOf(p) ? 2 : 10}"></div>
        <div><label for="in-p" id="in-pl" data-un="Preço da unidade (R$)" data-cx="Preço da caixa (R$)">${boxOf(p) ? 'Preço da caixa (R$)' : 'Preço unitário (R$)'}</label><input type="text" id="in-p" inputmode="decimal" placeholder="Opcional" value="${p.price != null ? fmtMoney(Number(p.price) * (boxOf(p) || 1)) : ''}"></div></div>
      ${nd ? '' : `<label for="in-d">Validade deste lote</label><input type="date" id="in-d">`}
      <div class="hint">Use quando chegar mercadoria fora de um pedido. A quantidade entra no estoque${nd ? '' : ' e o lote passa a contar na validade'}.</div>
      <button type="submit" class="block">${I.inbox}Lançar entrada</button>
    </form>
    ${moves.length ? `<h3>Últimos movimentos</h3>
    <div class="card moves">${moves.map(m => `<div class="mv"><span class="t">${MOVE_NAME[m.type] || m.type}<small>${fmtDateTime(m.at)} · ${esc(m.by)}</small></span>
      <b class="${m.delta < 0 ? 'neg' : 'pos'}">${m.delta > 0 ? '+' : ''}${m.delta}</b></div>`).join('')}</div>` : ''}`;
}

// corrige a validade de um lote direto na lista (ex.: data digitada errada na entrada)
function editLot(p, lotId, li) {
  if (!li || li.classList.contains('editing')) return;
  const lot = (p.lots || []).find(l => l.id === lotId);
  if (!lot) return;
  const back = li.innerHTML, cls = li.className;
  li.className = 'editing';
  li.innerHTML = `<form class="lot-edit" novalidate>
      <label for="le-d">Nova Validade</label>
      <input type="date" id="le-d" value="${esc(lot.expiry)}">
      <div class="btns"><button type="button" class="secondary small-btn" id="le-x">Cancelar</button><button type="submit" class="small-btn">Salvar</button></div>
    </form>`;
  const inp = $('#le-d', li);
  $('#le-x', li).onclick = () => { li.className = cls; li.innerHTML = back; };
  $('form', li).onsubmit = async e => {
    e.preventDefault();
    const d = inp.value;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return toast('Informe a nova validade.');
    if (d === lot.expiry) return $('#le-x', li).click();
    const cur = await db.get('products', p.id);
    if (!(cur.lots || []).some(l => l.id === lotId)) { toast('Este lote mudou. Confira de novo.'); return render(); }
    const merged = (cur.lots || []).some(l => l.id !== lotId && l.expiry === d);
    await db.put('products', touch(setLotExpiry(cur, lotId, d)));
    cloud.syncSoon();
    toast(merged ? `Validade alterada para ${fmtDay(d)} e juntada ao lote com a mesma data.` : `Validade alterada para ${fmtDay(d)}.`);
    render();
  };
}

const parsePrice = t => { const v = String(t || '').trim().replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'); return /^\d+(\.\d{1,2})?$/.test(v) ? Number(v) : null; };

function bindProductExtras(p) {
  const us = $('#use-sug');
  if (us) us.onclick = async () => {
    const sug = suggestLevels(S.cons.get(p.id));
    const cur = await db.get('products', p.id);
    await db.put('products', touch({ ...cur, min: sug.min, ideal: sug.ideal }));
    cloud.syncSoon(); toast(`Alerta ${sug.min} e ideal ${sug.ideal} salvos.`); render();
  };
  const discard = async b => {
    const cur = await db.get('products', p.id);
    const lot = (cur.lots || []).find(l => l.id === b.dataset.discard);
    if (!lot || !await askConfirm(`Descartar ${lot.qty} un vencidas em ${fmtDay(lot.expiry)}? Isso entra como perda no relatório.`)) return;
    const after = Math.max(0, Number(cur.quantity) - Number(lot.qty));
    const m = makeMove(cur, after, 'perda', { note: `Lote vencido em ${fmtDay(lot.expiry)}` });
    const lots = (cur.lots || []).filter(l => l.id !== lot.id);
    const next = touch({ ...cur, quantity: after, lots, expiry: lots.length ? sortedLots({ lots })[0].expiry : (after ? '' : cur.expiry) });
    await db.saveMoves([next], [m]); cloud.syncSoon(); toast('Lote descartado.'); render();
  };
  // um só ouvinte no cartão de lotes: continua valendo quando a linha volta da edição
  const lotCard = $('#lotes');
  if (lotCard) lotCard.onclick = e => {
    const ed = e.target.closest('[data-lot-edit]'), ds = e.target.closest('[data-discard]');
    if (ed) editLot(p, ed.dataset.lotEdit, ed.closest('li'));
    else if (ds) discard(ds);
  };
  const vlLots = $('#vl-lots');
  if (vlLots) vlLots.onclick = () => {
    const card = $('#lotes');
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const btns = $$('[data-lot-edit]', card);
    if (btns.length === 1) editLot(p, btns[0].dataset.lotEdit, btns[0].closest('li'));
  };
  const lf = $('#lot-f');
  if (lf) lf.onsubmit = async e => {
    e.preventDefault();
    const d = $('#lot-d').value, q = Number($('#lot-q').value);
    const cur = await db.get('products', p.id);
    const loose = Number(cur.quantity) - lotsTotal(cur);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return toast('Informe a validade do lote.');
    if (!(q >= 1 && q <= loose)) return toast(`A quantidade precisa ser de 1 a ${loose}.`);
    await db.put('products', touch(addLot(cur, { id: uuid(), expiry: d, qty: q })));
    cloud.syncSoon(); toast('Lote separado.'); render();
  };
  const box = boxOf(p);
  const inCx = box ? bindUnitForm($('#in-u'), box, { qty: $('#in-q'), price: $('#in-p'), qtyLabel: $('#in-ql'), priceLabel: $('#in-pl') }) : () => false;
  $('#in-f').onsubmit = async e => {
    e.preventDefault();
    const typed = Number($('#in-q').value);
    if (!(Number.isInteger(typed) && typed >= 1)) return toast(inCx() ? 'Informe quantas caixas chegaram.' : 'Informe quantas unidades chegaram.');
    const q = inCx() ? typed * box : typed;
    const pt = $('#in-p').value.trim();
    const typedPrice = pt ? parsePrice(pt) : null;
    if (pt && typedPrice == null) return toast('Preço inválido. Use só números, por exemplo 12,50.');
    const price = typedPrice != null && inCx() ? Math.round(typedPrice / box * 10000) / 10000 : typedPrice;
    const d = $('#in-d')?.value || '';
    const cur = await db.get('products', p.id);
    const m = makeMove(cur, Number(cur.quantity) + q, 'entrada', { price: price ?? cur.price ?? null });
    let next = { ...cur, quantity: Number(cur.quantity) + q, price: price ?? cur.price ?? null };
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) next = addLot(next, { id: uuid(), expiry: d, qty: q });
    await db.saveMoves([touch(next)], [m]); cloud.syncSoon(); toast(`Entrada de ${q} un lançada${inCx() ? ` (${typed} cx)` : ''}.`); render();
  };
}

// ---------- tela: pedido de compra ----------
function supInfoHtml(o) {
  const l = leadOf(o.supplier), late = lateOf(o), ph = phoneOf(o.supplier);
  const bits = [ph ? `WhatsApp ${phoneText(ph)}` : 'Sem WhatsApp cadastrado', l ? leadText(l) : ''].filter(Boolean);
  return `${late ? `<div class="banner red">${I.clock}<span>Atrasado ${plural(late, 'dia', 'dias')}. Cobre o fornecedor.</span></div>` : ''}
    <p class="small muted">${bits.join(' · ')}${isOwner() ? ` · <a href="#fornecedores/${encodeURIComponent(o.supplier)}">${ph ? 'editar' : 'cadastrar'}</a>` : ''}</p>`;
}

async function viewOrder(id) {
  const o = S.orders.find(x => x.id === id);
  if (!o) return go('#painel');
  const open = o.status === 'feito';
  const pr = i => S.products.find(x => x.id === i.id);
  const total = items => items.reduce((n, i) => n + (i.price != null ? Number(i.price) * Number(i.qty) : 0), 0);
  const noPrice = items => items.filter(i => i.price == null).length;
  const totalHtml = items => `<span>Total do pedido</span><b>${noPrice(items) === items.length ? '—' : brl(total(items))}</b>${noPrice(items) ? `<small>${plural(noPrice(items), 'item sem valor', 'itens sem valor')}</small>` : ''}`;
  if (!open) {
    main().innerHTML = `
    <a class="back" href="#painel">${I.back}Painel</a>
    <div class="eyebrow">Pedido de compra</div>
    <h2>${esc(o.supplier)}</h2>
    <p class="lead small">Feito em ${fmtDateTime(o.createdAt)} por ${esc(o.createdBy || '—')}.${o.status === 'recebido' ? ` Recebido em ${fmtDateTime(o.receivedAt)} por ${esc(o.receivedBy || '—')}.` : ' Cancelado.'}</p>
    <div class="card order-items">
      ${o.items.map(i => `<div class="oi"><div class="oh"><b>${esc(i.name)}</b><small>pedido: ${qtyText(i)}${i.price != null ? ` · ${brl(i.price * (i.box || 1))} ${i.box ? 'a caixa' : 'a unidade'}` : ''}</small></div>
        ${o.status === 'recebido' ? `<small>Recebido: <b>${i.received ?? i.qty}</b> un</small>` : ''}</div>`).join('')}
      <div class="o-total">${totalHtml(o.items)}</div>
    </div>`;
    return;
  }
  const suppliers = [...new Set([o.supplier, ...S.products.map(p => String(p.supplier || '').trim()).filter(Boolean)])]
    .sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
  const itemHtml = (i, k) => {
    const p = pr(i), cx = !!i.box;
    const q = cx ? Number(i.boxes) : Number(i.qty);
    return `<div class="pi" data-k="${k}">
      <div class="pi-h"><b>${esc(i.name)}</b><span class="lt">${i.price != null ? brl(Number(i.price) * Number(i.qty)) : ''}</span></div>
      <div class="pi-r">
        <div class="qty oq">
          <button type="button" class="secondary" data-pq="-1" aria-label="Menos ${esc(i.name)}">−</button>
          <label class="ov"><input class="n" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" value="${q}" aria-label="Quantidade de ${esc(i.name)}"><span class="of">${cx ? `${i.qty} un` : 'unidades'}</span></label>
          <button type="button" class="secondary" data-pq="1" aria-label="Mais ${esc(i.name)}">+</button>
        </div>
        <label class="pp"><span class="pp-l">Valor pago${cx ? ' por caixa' : ' por unidade'}</span><span class="pp-f"><i>R$</i><input class="pv" type="text" inputmode="decimal" maxlength="12" placeholder="0,00" value="${i.price != null ? fmtMoney(Number(i.price) * (cx ? i.box : 1)) : ''}" aria-label="Valor pago de ${esc(i.name)}"></span></label>
      </div>
      ${p && boxOf(p) || i.box ? `<div class="uline">${unitSeg(i.box || boxOf(p), cx)}<span class="eq">${p ? `tem ${p.quantity} un` : ''}</span></div>` : p ? `<div class="uline"><button type="button" class="link-btn box-ask">Veio em caixa?</button><span class="eq">tem ${p.quantity} un</span></div>
        <div class="box-f hidden"><span>Caixa com</span><input class="bx-n" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" placeholder="50" aria-label="Unidades por caixa de ${esc(i.name)}"><span>unidades</span><button type="button" class="small-btn bx-ok">Usar</button></div>`
        : '<div class="uline"><span class="eq">produto excluído</span></div>'}
    </div>`;
  };
  main().innerHTML = `
    <a class="back" href="#painel">${I.back}Painel</a>
    <div class="eyebrow">Pedido de compra</div>
    <div class="sup-row"><h2 id="o-sup-n">${esc(o.supplier)}</h2>
      <label class="sup-pick">Trocar<select id="o-sup" aria-label="Fornecedor do pedido">${suppliers.map(s => `<option ${s === o.supplier ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label></div>
    <p class="lead small">Feito em ${fmtDateTime(o.createdAt)} por ${esc(o.createdBy || '—')}.</p>
    <div class="sup-info" id="sup-info">${supInfoHtml(o)}</div>
    <div class="card order-items" id="ped">
      ${o.items.map(itemHtml).join('')}
      <div class="o-total" id="o-total">${totalHtml(o.items)}</div>
    </div>
    <p><a class="btn secondary block" id="o-wa" target="_blank" rel="noopener" href="${supWa(o.supplier, orderText(o.supplier, o.items.map(orderLine), new Date(o.createdAt)))}">${I.chat}Enviar pelo WhatsApp</a></p>
    <p><button type="button" class="block" id="o-rcv-open">${I.inbox}Receber mercadoria</button></p>
    <form id="rcv" class="card order-items hidden" novalidate>
      <p class="small muted" style="margin:0 0 4px">Confira o que chegou e a validade de cada item. Tudo entra no estoque de uma vez, com o valor pago.</p>
      <div id="rcv-items"></div>
      <div id="rerr" class="banner red hidden" role="alert"></div>
      <button type="submit" class="block">${I.inbox}Lançar no estoque</button>
    </form>
    <p><button type="button" class="block danger" id="o-cancel">Cancelar pedido</button></p>`;

  // cada mudança salva o pedido na hora (fila: toques rápidos nunca se perdem)
  let q = Promise.resolve();
  const save = mutate => {
    q = q.then(async () => {
      const cur = await db.get('orders', o.id);
      if (!cur || cur.status !== 'feito') return;
      mutate(cur);
      cur.updatedAt = new Date().toISOString(); cur._dirty = true;
      await db.put('orders', cur);
      Object.assign(o, cur);
      const k = S.orders.findIndex(x => x.id === o.id); if (k >= 0) S.orders[k] = cur;
      cloud.syncSoon();
      paint();
    }).catch(err => { console.error(err); toast('Não foi possível salvar o pedido.'); });
    oqQueue = oqQueue.then(() => q);
    return q;
  };
  const paint = () => {
    for (const el of $$('#ped .pi')) {
      const i = o.items[Number(el.dataset.k)];
      if (!i) continue;
      const cx = !!i.box;
      const inp = $('input.n', el);
      if (document.activeElement !== inp) inp.value = cx ? i.boxes : i.qty;
      $('.of', el).textContent = cx ? `${i.qty} un` : 'unidades';
      $('.lt', el).textContent = i.price != null ? brl(Number(i.price) * Number(i.qty)) : '';
      $('.pp-l', el).textContent = `Valor pago${cx ? ' por caixa' : ' por unidade'}`;
      const pv = $('.pv', el);
      if (document.activeElement !== pv) pv.value = i.price != null ? fmtMoney(Number(i.price) * (cx ? i.box : 1)) : '';
      const seg = $('.useg', el);
      if (seg) $$('button', seg).forEach(b => { const on = (b.dataset.u === 'cx') === cx; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    }
    $('#o-total').innerHTML = totalHtml(o.items);
    $('#o-wa').href = supWa(o.supplier, orderText(o.supplier, o.items.map(orderLine), new Date(o.createdAt)));
    $('#sup-info').innerHTML = supInfoHtml(o);
  };
  const setQty = (it, n) => {
    n = Math.max(0, Math.min(9999, n));
    if (it.box) Object.assign(it, { boxes: n, qty: n * it.box }); else it.qty = n;
  };
  for (const el of $$('#ped .pi')) {
    const k = Number(el.dataset.k);
    el.addEventListener('click', e => {
      const b = e.target.closest('button[data-pq]');
      if (b) {
        const inp = $('input.n', el);
        inp.value = Math.max(0, Number(inp.value || 0) + Number(b.dataset.pq));
        save(c => { const it = c.items[k]; setQty(it, (it.box ? Number(it.boxes) : Number(it.qty)) + Number(b.dataset.pq)); });
        return;
      }
      const u = e.target.closest('.useg button[data-u]');
      if (u) {
        const toCx = u.dataset.u === 'cx';
        const box = Number(o.items[k].box) || boxOf(pr(o.items[k]));
        save(c => {
          const it = c.items[k];
          if (toCx === !!it.box || !box) return;
          if (toCx) Object.assign(it, { box, boxes: inBoxes(Number(it.qty), box), qty: inBoxes(Number(it.qty), box) * box });
          else { delete it.box; delete it.boxes; }
        });
      }
    });
    const inp = $('input.n', el);
    inp.addEventListener('focus', () => inp.select());
    inp.addEventListener('input', () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 4); });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); inp.blur(); } });
    inp.addEventListener('change', () => { const n = Math.round(Number(inp.value)) || 0; save(c => setQty(c.items[k], n)); });
    // produto sem "caixa com": informar aqui mesmo quantas unidades vêm na caixa (grava no cadastro e passa o item para caixas)
    const ask = $('.box-ask', el), bf = $('.box-f', el);
    if (ask) {
      const bn = $('.bx-n', bf);
      ask.onclick = () => { bf.classList.toggle('hidden'); if (!bf.classList.contains('hidden')) bn.focus(); };
      bn.addEventListener('input', () => { bn.value = bn.value.replace(/\D/g, '').slice(0, 5); });
      const use = async () => {
        const n = Number(bn.value);
        if (!(Number.isInteger(n) && n >= 2)) { toast('Informe quantas unidades vêm na caixa (2 ou mais).'); bn.focus(); return; }
        const cur = await db.get('products', o.items[k].id);
        if (!cur) return;
        await db.put('products', touch({ ...cur, perBox: n }));
        await save(c => { const it = c.items[k]; const b = Math.max(1, inBoxes(Number(it.qty) || n, n)); Object.assign(it, { box: n, boxes: b, qty: b * n }); });
        cloud.syncSoon();
        toast(`${o.items[k].name}: caixa com ${n} unidades.`);
        render();
      };
      $('.bx-ok', bf).onclick = use;
      bn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); use(); } });
    }
    const pv = $('.pv', el);
    pv.addEventListener('focus', () => pv.select());
    pv.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); pv.blur(); } });
    pv.addEventListener('change', () => {
      const t = pv.value.trim();
      const v = t ? parsePrice(t) : null;
      if (t && v == null) { toast('Valor inválido. Use só números, por exemplo 12,50.'); pv.focus(); return; }
      save(c => { const it = c.items[k]; it.price = v == null ? null : it.box ? Math.round(v / it.box * 10000) / 10000 : v; });
    });
  }
  $('#o-sup').onchange = () => {
    const s = $('#o-sup').value;
    if (S.orders.some(x => x.id !== o.id && x.status === 'feito' && x.supplier === s)) toast(`Já existe um pedido em aberto para ${s}. Os dois ficam separados.`);
    $('#o-sup-n').textContent = s;
    save(c => { c.supplier = s; });
  };
  $('#o-cancel').onclick = async () => {
    if (!await askConfirm('Cancelar este pedido?')) return;
    await q;
    const cur = await db.get('orders', o.id);
    await db.put('orders', { ...cur, status: 'cancelado', updatedAt: new Date().toISOString(), _dirty: true });
    cloud.syncSoon(); toast('Pedido cancelado.'); go('#painel');
  };

  // recebimento: aparece só quando a mercadoria chega
  $('#o-rcv-open').onclick = async () => {
    await q;
    $('#rcv-items').innerHTML = o.items.map((i, k) => { const p = pr(i); const nd = p?.expiry === NO_EXPIRY; return `
      <div class="oi" data-k="${k}">
        <div class="oh"><b>${esc(i.name)}</b><small>pedido: ${qtyText(i)}${p ? '' : ' · produto excluído'}</small></div>
        ${p ? `<div class="row"><div><label>${i.box ? 'Chegaram (caixas)' : 'Chegaram (unidades)'}</label><input type="number" inputmode="numeric" min="0" step="1" class="r-q" value="${i.box ? i.boxes : i.qty}"></div>
          ${nd ? '<div><label>Validade</label><div class="nd-note">ND · sem validade</div></div>' : '<div><label>Validade</label><input type="date" class="r-d"></div>'}</div>` : ''}
      </div>`; }).join('');
    $('#rcv').classList.remove('hidden');
    $('#o-rcv-open').closest('p').classList.add('hidden');
    $('#rcv').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  $('#rcv').onsubmit = async e => {
    e.preventDefault();
    await q;
    // a mensagem aparece no próprio item, logo acima do campo que falta, e a tela rola até ela
    $$('#rcv input').forEach(i => i.classList.remove('invalid'));
    const err = (t, el, field) => {
      const b = $('#rerr');
      b.textContent = t; b.classList.remove('hidden');
      $('.row', el).before(b);
      field.classList.add('invalid'); field.focus({ preventScroll: true });
      b.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    const ord = await db.get('orders', o.id);
    const products = [], moves = [], items = [];
    for (const el of $$('#rcv-items .oi')) {
      const i = ord.items[Number(el.dataset.k)];
      const cur = await db.get('products', i.id);
      if (!cur || cur.deleted || !$('.r-q', el)) { items.push({ ...i, received: 0 }); continue; }
      const typed = Number($('.r-q', el).value);
      if (!Number.isInteger(typed) || typed < 0) return err('Quantidade inválida.', el, $('.r-q', el));
      const got = i.box ? typed * i.box : typed;
      const d = $('.r-d', el)?.value || '';
      if (got > 0 && cur.expiry !== NO_EXPIRY && !d) return err('Informe a validade, ou mude a quantidade para 0.', el, $('.r-d', el));
      items.push({ ...i, received: got });
      if (!got) continue;
      const price = i.price ?? cur.price ?? null;
      moves.push(makeMove(cur, Number(cur.quantity) + got, 'entrada', { price, supplier: ord.supplier, orderId: ord.id }));
      if (i.price != null && i.price !== cur.price) moves.push(makeMove({ ...cur, quantity: Number(cur.quantity) + got }, Number(cur.quantity) + got, 'preco',
        { note: cur.price != null ? `Antes ${brl(cur.price)}` : 'Primeiro preço', supplier: ord.supplier, orderId: ord.id, price: i.price }));
      let next = { ...cur, quantity: Number(cur.quantity) + got, price };
      if (d) next = addLot(next, { id: uuid(), expiry: d, qty: got });
      products.push(touch(next));
    }
    const ts = new Date().toISOString();
    const order = { ...ord, items, status: 'recebido', receivedAt: ts, receivedBy: S.profile.name, updatedAt: ts, _dirty: true };
    await db.saveMoves(products, moves, { order });
    cloud.syncSoon();
    toast(`Pedido recebido: ${plural(moves.filter(m => m.type === 'entrada').reduce((n, m) => n + m.delta, 0), 'unidade lançada', 'unidades lançadas')} no estoque.`);
    go('#painel');
  };
}

// ---------- tela: detalhe do produto ----------
async function viewProduct(id) {
  const p = S.products.find(x => x.id === id);
  if (!p) return go('#estoque');
  const u = await photoUrls(p);
  const l = level(p);
  const [label, tone] = LEVEL[l];
  const miss = missing(p);
  main().innerHTML = `
    <a class="back" href="#estoque">${I.back}Estoque</a>
    <div class="eyebrow">${esc(p.category || 'Sem categoria')}</div>
    <h2>${esc(p.name)}</h2>
    <div style="margin:6px 0"><span class="pill ${tone}">${label}</span></div>
    ${isLow(p) ? `<div class="banner red">${I.alert}<span>Abaixo do mínimo: tem ${p.quantity}, mínimo ${p.min}. Comprar pelo menos ${need(p)}.</span></div>` : ''}
    ${(() => { const e = expiryLevel(p, now()); return e === 'vencido' ? `<div class="banner red">${I.alert}<span>${expiryText(p, now())} (validade ${fmtDay(p.expiry)}). Separe para descarte.</span></div>`
      : e === 'vence-logo' ? `<div class="banner amber">${I.info}<span>${expiryText(p, now())} (validade ${fmtDay(p.expiry)}). Use este lote primeiro.</span></div>` : ''; })()}
    ${miss.length ? `<div class="banner amber">${I.info}<span>Cadastro incompleto. Falta: ${miss.join(', ')}.</span></div>` : ''}
    <div class="hero">${u ? `<img class="big-img" id="big" src="${u.line}" alt="Desenho do produto">` : illustrationFor(p.name)}</div>
    ${u ? `
      <div class="toggle">
        <button class="on" data-v="line">Desenho</button>
        <button data-v="orig">Foto original</button>
      </div>` : `<p class="small muted" style="text-align:center;margin:0">Desenho ilustrativo. Edite o produto para colocar uma foto.</p>`}
    <div class="facts">
      <div><span>Quantidade</span><b class="${isLow(p) ? 'red' : ''}" id="f-qt">${p.quantity}</b>${boxOf(p) ? `<small class="bx">${Number(p.quantity) % boxOf(p) ? `≈ ${(Number(p.quantity) / boxOf(p)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}` : Number(p.quantity) / boxOf(p)} ${Number(p.quantity) / boxOf(p) === 1 ? 'caixa' : 'caixas'} de ${boxOf(p)}</small>` : ''}</div>
      <div><span>Alerta (mínimo)</span><b ${Number(p.min) >= 1 ? '' : 'class="miss"'}>${Number(p.min) >= 1 ? p.min : 'Não definido'}</b></div>
      <div><span>Estoque ideal</span><b class="${Number(p.ideal) >= 1 ? '' : 'sm muted'}">${Number(p.ideal) >= 1 ? p.ideal : '—'}</b></div>
      <div><span>Comprar</span><b class="${isLow(p) ? 'red' : 'sm muted'}">${isLow(p) ? buy(p) : buy(p) ? `${buy(p)} <small>até o ideal</small>` : 'Nada agora'}</b></div>
      <div><span>Fornecedor</span><b class="${p.supplier ? 'sm' : 'miss'}">${p.supplier ? esc(p.supplier) : 'Não informado'}</b></div>
      <div><span>Categoria</span><b class="${p.category ? 'sm' : 'miss'}">${p.category ? esc(p.category) : 'Não informada'}</b></div>
      <div><span>Preço unitário</span><b class="sm ${p.price != null ? '' : 'muted'}">${p.price != null ? brl(p.price) : 'Não informado'}</b>${boxOf(p) ? `<small class="bx">Caixa com ${boxOf(p)}${p.price != null ? ` · ${brl(p.price * boxOf(p))}` : ''}</small>` : ''}${trendHtml(p)}</div>
      <div><span>Valor em estoque</span><b class="sm ${p.price != null ? '' : 'muted'}">${p.price != null ? brl(p.price * p.quantity) : '—'}</b></div>
      <div class="wide"><span>Validade</span><b id="f-vl" class="sm ${!p.expiry ? 'miss' : ''} ${{ vencido: 'red', 'vence-logo': 'amber' }[expiryLevel(p, now())] || ''}">${p.expiry === NO_EXPIRY ? 'ND · sem validade' : p.expiry ? `${fmtDay(p.expiry)}${expiryLevel(p, now()) === 'ok' ? '' : ` <small>· ${expiryText(p, now())}</small>`}` : 'Não informada'}</b>${(p.lots || []).length ? `<button type="button" class="link-btn vl-edit" id="vl-lots">Alterar validade</button>` : `<a class="vl-edit" href="#editar/${p.id}">${p.expiry ? 'Alterar validade' : 'Informar validade'}</a>`}</div>
    </div>
    ${productExtras(p)}
    <p class="small muted">Atualizado em ${fmtDateTime(p.updatedAt)}${p.updatedBy ? ' por ' + esc(p.updatedBy) : ''}.</p>
    <p><a class="btn block" href="#editar/${p.id}">${I.edit}Editar produto</a></p>
    <p><button class="block danger" id="del">${I.trash}Excluir produto</button></p>`;
  if (u) {
    $$('.toggle button').forEach(b => b.onclick = () => {
      $$('.toggle button').forEach(x => x.classList.toggle('on', x === b));
      $('#big').src = b.dataset.v === 'orig' ? u.orig : u.line;
    });
  }
  bindProductExtras(p);
  $('#del').onclick = async () => {
    if (!await askConfirm(`Excluir "${p.name}"? Isso não pode ser desfeito.`)) return;
    const cur = await db.get('products', p.id);
    await db.put('products', { ...cur, deleted: true, updatedAt: new Date().toISOString(), updatedBy: S.profile.name, _dirty: true });
    await db.del('photos', p.id);
    cloud.syncSoon();
    toast('Produto excluído');
    go('#estoque');
  };
}

// ---------- tela: cadastro / edição ----------
async function viewForm(id) {
  const p = id ? S.products.find(x => x.id === id) : null;
  if (id && !p) return go('#estoque');
  let newPhoto = null; // { original, lineart }
  const existing = p ? await photoUrls(p) : null;
  const req = '<span class="req" aria-hidden="true">*</span>';
  main().innerHTML = `
    <a class="back" href="${p ? '#produto/' + p.id : '#estoque'}">${I.back}Voltar</a>
    <div class="eyebrow">${p ? 'Editar' : 'Novo'}</div>
    <h2>${p ? 'Editar produto' : 'Novo produto'}</h2>
    <p class="lead small">Todos os campos com ${req} são obrigatórios.</p>
    <form id="f" autocomplete="off" novalidate class="card">
      <label for="nm" style="margin-top:0">Nome do produto ${req}</label>
      <input id="nm" type="text" maxlength="80" value="${esc(p?.name || (!p && pendingName) || '')}" placeholder="Ex.: Luva de Procedimento M">
      ${!p && pendingName ? `<div class="hint gold-hint">Nome sugerido pela base pública do código de barras. Confira e ajuste antes de salvar.</div>` : ''}
      <label for="ct">Categoria ${req}</label>
      <input id="ct" type="text" maxlength="40" list="ct-list" value="${esc(p?.category || '')}" placeholder="Ex.: Insumos">
      <datalist id="ct-list">${categories().map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <label for="fn">Fornecedor ${req}</label>
      <input id="fn" type="text" maxlength="60" list="fn-list" value="${esc(p?.supplier || '')}" placeholder="Ex.: Dental Cremer">
      <datalist id="fn-list">${suppliers().map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="hint">Onde a clínica compra este produto.</div>
      <div class="row">
        <div><label for="qt">Quantidade atual ${req}</label>
          <input id="qt" type="number" inputmode="numeric" min="0" step="1" value="${p ? p.quantity : ''}"></div>
        <div><label for="mn">Alerta (mínimo) ${req}</label>
          <input id="mn" type="number" inputmode="numeric" min="1" step="1" value="${p && Number(p.min) >= 1 ? p.min : ''}"></div>
      </div>
      <div class="hint">Abaixo do alerta, o produto fica vermelho, entra no radar e você recebe o e-mail.</div>
      ${p && (p.lots || []).length ? `<label>Data de validade</label>
      <div class="lot-note">${I.calendar}<span>Controlada pelos lotes: vence primeiro em <b>${fmtDay(sortedLots(p)[0]?.expiry || p.expiry)}</b>. Para alterar, toque em <a href="#produto/${p.id}">Alterar</a> no lote, na página do produto.</span></div>` : `
      <label for="vl">Data de validade ${req}</label>
      <div class="row vrow">
        <input id="vl" type="date" value="${p?.expiry && p.expiry !== NO_EXPIRY ? esc(p.expiry) : ''}" ${p?.expiry === NO_EXPIRY ? 'disabled' : ''}>
        <label class="nd"><input type="checkbox" id="nd" ${p?.expiry === NO_EXPIRY ? 'checked' : ''}><span>ND</span><small>sem validade</small></label>
      </div>
      <div class="hint">Do lote que está na prateleira (o que vence primeiro). Vencidos ficam vermelhos; a ${EXPIRY_SOON} dias do vencimento o produto entra no radar.</div>`}
      <label for="id">Estoque ideal</label>
      <input id="id" type="number" inputmode="numeric" min="1" step="1" value="${p && Number(p.ideal) >= 1 ? p.ideal : ''}">
      <div class="hint">Opcional. A lista de compras sugere comprar até o ideal.</div>
      <div class="row">
        <div><label for="cx">Caixa com</label>
          <div class="sfx"><input id="cx" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5" placeholder="Avulso" value="${boxOf(p) || ''}"><span>un</span></div></div>
        <div><label for="pr" id="pr-l" data-un="Preço da unidade (R$)" data-cx="Preço da caixa (R$)">${boxOf(p) ? 'Preço da caixa (R$)' : 'Preço da unidade (R$)'}</label>
          <input id="pr" type="text" inputmode="decimal" maxlength="12" placeholder="Ex.: 12,50" value="${p?.price != null ? esc(fmtMoney(Number(p.price) * (boxOf(p) || 1))) : ''}"></div>
      </div>
      <div class="pr-base ${boxOf(p) ? '' : 'hidden'}" id="pr-base"><span class="muted">Preço informado</span>${unitSeg(boxOf(p) || 2, !!boxOf(p))}</div>
      <div class="hint" id="pr-hint"></div>
      <label for="bc">Código de barras</label>
      <div class="bc-row"><input id="bc" type="text" inputmode="numeric" maxlength="40" value="${esc(p?.barcode || pendingBarcode || '')}" placeholder="Opcional">
        <button type="button" class="secondary icon-btn" id="bc-scan" aria-label="Ler código de barras com a câmera">${I.scan}</button></div>
      ${isOwner() ? `<a class="small-link" href="#precos">${I.money}Atualizar preços de todos os produtos</a>` : ''}
      <div class="hint">O preço mostra quanto dinheiro está no estoque e quanto se gasta por mês. O código de barras deixa a conferência mais rápida.</div>
      <label>Foto</label>
      <div class="row">
        <button type="button" class="secondary" id="cam">${I.camera}Tirar foto</button>
        <button type="button" class="secondary" id="gal">${I.image}Da galeria</button>
      </div>
      <div class="hint">Opcional. Sem foto, o app mostra um desenho ilustrativo do produto.</div>
      <input type="file" id="f-cam" accept="image/*" capture="environment" class="hidden">
      <input type="file" id="f-gal" accept="image/*" class="hidden">
      <div class="photos ${existing ? '' : 'hidden'}" id="pv">
        <figure><img id="pv-line" src="${existing?.line || ''}" alt=""><figcaption>Desenho de traço</figcaption></figure>
        <figure><img id="pv-orig" src="${existing?.orig || ''}" alt=""><figcaption>Foto original</figcaption></figure>
      </div>
      <div id="err" class="banner red hidden" role="alert" style="margin:14px 0 0"></div>
      <p style="margin-top:16px"><button class="block" type="submit" id="save">Salvar</button></p>
    </form>`;
  pendingBarcode = ''; pendingName = '';
  $('#bc-scan').onclick = async () => {
    const c = await scanBarcode('Leia o código de barras do produto');
    if (!c) return;
    $('#bc').value = c;
    // produto novo sem nome: tenta sugerir pelo código nas bases públicas
    if (!p && !$('#nm').value.trim() && isRetailCode(c)) {
      const s = await lookupBarcode(c);
      if (s && !$('#nm').value.trim()) { $('#nm').value = titleCase(s.name); toast('Nome sugerido pela base pública. Confira antes de salvar.'); }
    }
  };
  // caixa (versão 0.9.7): "caixa com N" e o preço digitado por unidade ou por caixa; guarda sempre o preço da unidade
  const cxIn = $('#cx'), prIn = $('#pr'), prL = $('#pr-l'), base = $('#pr-base');
  let curBox = boxOf(p), isCx = () => false;
  const priceHint = () => {
    const v = parsePrice(prIn.value), h = $('#pr-hint');
    if (!curBox) h.textContent = 'Caixa com: quantas unidades vêm em cada caixa. Deixe vazio se o produto é comprado avulso.';
    else if (v == null) h.textContent = 'O estoque continua contado em unidades.';
    else h.textContent = isCx() ? `Sai a R$ ${fmtMoney(v / curBox)} a unidade. O estoque continua contado em unidades.`
      : `A caixa sai a R$ ${fmtMoney(v * curBox)}. O estoque continua contado em unidades.`;
  };
  const mountSeg = cx => {
    base.innerHTML = `<span class="muted">Preço informado</span>${unitSeg(curBox || 2, cx)}`;
    isCx = bindUnitForm(base, curBox || 2, { price: prIn, priceLabel: prL, onChange: priceHint });
    prL.textContent = prL.dataset[cx ? 'cx' : 'un'];
  };
  mountSeg(!!curBox);
  cxIn.oninput = () => {
    cxIn.value = cxIn.value.replace(/\D/g, '').slice(0, 5);
    const box = Number(cxIn.value) >= 2 ? Number(cxIn.value) : 0;
    const wasCx = !!curBox && isCx();
    if (!box && wasCx) { const v = parsePrice(prIn.value); if (v != null) prIn.value = fmtMoney(v / curBox); }
    curBox = box;
    base.classList.toggle('hidden', !box);
    mountSeg(!!box && wasCx);
    priceHint();
  };
  prIn.addEventListener('input', priceHint);
  priceHint();
  if ($('#nd')) $('#nd').onchange =() => { $('#vl').disabled = $('#nd').checked; if ($('#nd').checked) $('#vl').value = ''; $('#vl').dispatchEvent(new Event('input')); };
  $('#cam').onclick = () => $('#f-cam').click();
  $('#gal').onclick = () => $('#f-gal').click();
  const onFile = async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const done = overlay('Transformando a foto em desenho…');
    try {
      newPhoto = await processPhoto(file);
      $('#pv-line').src = URL.createObjectURL(newPhoto.lineart);
      $('#pv-orig').src = URL.createObjectURL(newPhoto.original);
      $('#pv').classList.remove('hidden');
    } catch (err) {
      showErr('Não foi possível usar essa foto: ' + err.message);
    } finally { done(); }
  };
  $('#f-cam').onchange = onFile;
  $('#f-gal').onchange = onFile;
  const showErr = (m, field) => {
    const el = $('#err'); el.textContent = m; el.classList.remove('hidden');
    $$('#f input').forEach(i => i.classList.toggle('invalid', i.id === field));
    // a mensagem sobe para logo acima do rótulo do primeiro campo com erro, e a tela rola até ela: quem tocou em Salvar vê o porquê
    let anchor = field && document.querySelector(`#f label[for="${field}"]`);
    // sobe até o filho direto do formulário, para a mensagem ocupar a largura toda mesmo dentro de uma linha de duas colunas
    while (anchor && anchor.parentNode !== $('#f')) anchor = anchor.parentNode;
    if (anchor) $('#f').insertBefore(el, anchor);
    if (field) $('#' + field).focus({ preventScroll: true });
    (anchor || el).scrollIntoView({ block: 'center', behavior: 'smooth' });
  };
  if (pendingFocus) {
    const f = pendingFocus; pendingFocus = null;
    const lab = document.querySelector(`#f label[for="${f}"]`), inp = $('#' + f);
    if (lab) lab.classList.add('need-l');
    if (inp) inp.classList.add('need');
    requestAnimationFrame(() => { const el = lab || inp; if (el) window.scrollTo({ top: el.getBoundingClientRect().top + scrollY - 220, behavior: 'smooth' }); });
  }
  $('#f').onsubmit = async e => {
    e.preventDefault();
    const name = titleCase($('#nm').value.trim().replace(/\s+/g, ' '));
    const cat = titleCase($('#ct').value.trim().replace(/\s+/g, ' '));
    const sup = titleCase($('#fn').value.trim().replace(/\s+/g, ' '));
    const qt = $('#qt').value.trim(), mn = $('#mn').value.trim();
    const idl = $('#id').value.trim();
    const lotted = !!(p && (p.lots || []).length);
    const nd = !lotted && $('#nd').checked, vl = lotted ? p.expiry : nd ? NO_EXPIRY : $('#vl').value.trim();
    const prTxt = $('#pr').value.trim().replace(/\s|R\$/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.');
    const bc = $('#bc').value.trim();
    if (!name) return showErr('Informe o nome do produto.', 'nm');
    const dup = S.products.find(x => x.id !== p?.id && x.name.trim().toLowerCase() === name.toLowerCase());
    if (dup) return showErr(`Já existe um produto chamado "${dup.name}".`, 'nm');
    if (!cat) return showErr('Informe a categoria (ex.: Insumos).', 'ct');
    if (!sup) return showErr('Informe o fornecedor.', 'fn');
    if (!/^\d+$/.test(qt)) return showErr('Informe a quantidade atual (número inteiro, 0 ou mais).', 'qt');
    if (!/^\d+$/.test(mn) || Number(mn) < 1) return showErr('Informe o estoque mínimo (número inteiro, 1 ou mais).', 'mn');
    if (idl && !/^\d+$/.test(idl)) return showErr('Estoque ideal: use um número inteiro.', 'id');
    if (!vl) return showErr('Informe a data de validade ou marque ND (sem validade).', 'vl');
    if (vl !== NO_EXPIRY && !/^\d{4}-\d{2}-\d{2}$/.test(vl)) return showErr('Data de validade inválida.', 'vl');
    if (prTxt && !(/^\d+(\.\d{1,2})?$/.test(prTxt))) return showErr('Preço inválido. Use só números, por exemplo 12,50.', 'pr');
    const cxTxt = $('#cx').value.trim();
    if (cxTxt && !(/^\d+$/.test(cxTxt) && Number(cxTxt) >= 2)) return showErr('Caixa com: informe quantas unidades vêm na caixa (2 ou mais) ou deixe vazio.', 'cx');
    const perBox = cxTxt ? Number(cxTxt) : null;
    const unitPrice = !prTxt ? null : perBox && isCx() ? Math.round(Number(prTxt) / perBox * 10000) / 10000 : Number(prTxt);
    const dupBc = bc && S.products.find(x => x.id !== p?.id && x.barcode === bc);
    if (dupBc) return showErr(`Esse código de barras já está no produto "${dupBc.name}".`, 'bc');
    $('#save').disabled = true;
    const ts = new Date().toISOString();
    const rec = p ? { ...(await db.get('products', p.id)) } : { id: uuid(), createdAt: ts, createdBy: S.profile.name };
    const oldQty = p ? Number(rec.quantity) : null;
    const oldPrice = p ? (rec.price ?? null) : null;
    Object.assign(rec, { name, category: cat, supplier: sup, min: Number(mn), ideal: idl ? Number(idl) : null, expiry: vl,
      price: unitPrice, perBox, barcode: bc, updatedAt: ts, updatedBy: S.profile.name });
    const moves = [];
    if (p && Number(qt) !== oldQty) { moves.push(makeMove(rec, Number(qt), 'ajuste', { note: 'Editado no cadastro' })); Object.assign(rec, withQuantity(rec, Number(qt))); }
    else rec.quantity = Number(qt);
    if (rec.price != null && rec.price !== oldPrice) moves.push(makeMove(rec, Number(rec.quantity), 'preco', { note: oldPrice != null ? `Antes ${brl(oldPrice)}` : 'Primeiro preço' }));
    rec._dirty = true;
    if (newPhoto) {
      rec._photoDirty = true;
      rec.photoKey = uuid();
      await db.put('photos', { id: rec.id, original: newPhoto.original, lineart: newPhoto.lineart, key: rec.photoKey });
    }
    await db.saveMoves([rec], moves);
    delete $('#f').dataset.dirty;
    cloud.syncSoon();
    toast(p ? 'Produto atualizado' : 'Produto cadastrado');
    go('#produto/' + rec.id);
  };
}

// ---------- tela: código de barras sem produto (versão 0.8.2) ----------
// Procura o código nas bases públicas para sugerir o nome; liga o código a um produto existente ou cadastra um novo.
async function viewBarcode(code) {
  if (!code) return go('#estoque');
  const owner = S.products.find(x => x.barcode === code);
  if (owner) return go('#produto/' + owner.id);
  const retail = isRetailCode(code);
  main().innerHTML = `
    <a class="back" href="#estoque">${I.back}Voltar</a>
    <div class="eyebrow">Código de barras</div>
    <h2>Código novo</h2>
    <p class="lead small">O código <b class="mono">${esc(code)}</b> ainda não está em nenhum produto. Ligue a um produto que já existe ou cadastre um novo. Isso é feito uma vez só: depois, ao ler este código, o app abre o produto na hora.</p>
    <div class="card bc-sug" id="bc-sug">${retail
      ? `<div class="bc-wait">${I.search}<span>Procurando o código nas bases públicas…</span></div>`
      : `<p class="small muted" style="margin:0">Este tipo de código não é de produto de varejo, então não há base pública para consultar.</p>`}
      <p style="margin:14px 0 0"><button class="block" id="bc-new">${I.plus}Cadastrar produto novo</button></p></div>
    <h3>Ligar a um produto que já existe</h3>
    <div class="search" id="bl-box">${I.search}<input type="search" id="bl-q" placeholder="Nome ou fornecedor" autocomplete="off" aria-label="Buscar produto para ligar"></div>
    <div class="card bc-list" id="bl-list"></div>`;
  let sug = null;
  const newBtn = () => { $('#bc-new').onclick = () => { pendingBarcode = code; pendingName = sug ? titleCase(sug.name) : ''; go('#novo'); }; };
  newBtn();
  const list = () => {
    const t = $('#bl-q').value;
    const base = fold(t) ? searchProducts(S.products, t) : [...S.products].sort((a, b) => (!!a.barcode - !!b.barcode) || byName(a, b));
    $('#bl-list').innerHTML = base.length ? base.slice(0, 30).map(p => `<button type="button" class="bl-it" data-id="${p.id}">
        <span><span class="t">${fold(t) ? markMatch(p.name, t) : esc(p.name)}</span><small>${esc(p.supplier || 'Sem fornecedor')}${p.barcode ? ' · já tem outro código' : ''}</small></span><span class="go">Ligar</span></button>`).join('')
      : `<p class="small muted" style="margin:0">Nenhum produto com “${esc(t.trim())}”.</p>`;
    $$('#bl-list .bl-it').forEach(b => b.onclick = async () => {
      const p = await db.get('products', b.dataset.id);
      if (!p) return;
      if (p.barcode && p.barcode !== code && !confirm(`"${p.name}" já tem o código ${p.barcode}. Trocar pelo código ${code}?`)) return;
      await db.saveMoves([{ ...p, barcode: code, updatedAt: new Date().toISOString(), updatedBy: S.profile.name, _dirty: true }], []);
      cloud.syncSoon();
      toast(`Código ligado a ${p.name}.`);
      go('#produto/' + p.id);
    });
  };
  $('#bl-q').oninput = list;
  list();
  if (!retail) return;
  sug = await lookupBarcode(code);
  if (route().name !== 'codigo') return; // a pessoa saiu da tela enquanto procurava
  const box = $('#bc-sug');
  if (sug) {
    box.innerHTML = `<div class="bc-found">${sug.image ? `<img src="${esc(sug.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
        <div><span class="lbl">Sugestão da base pública</span><b>${esc(titleCase(sug.name))}</b><small>${sug.brand ? esc(sug.brand) + ' · ' : ''}${esc(sug.source)}</small></div></div>
      <p style="margin:14px 0 0"><button class="block" id="bc-new">${I.plus}Cadastrar com este nome</button></p>
      <p class="small muted" style="margin:10px 0 0">Confira o nome antes de salvar: as bases públicas são preenchidas por voluntários.</p>`;
    // a busca de produto existente começa pelo que mais parece com a sugestão
    const first = titleCase(sug.name).split(' ')[0];
    if (!$('#bl-q').value && searchProducts(S.products, first).length) { $('#bl-q').value = first; list(); }
  } else {
    box.innerHTML = `<p class="small muted" style="margin:0">Não achei este código nas bases públicas (Open Food Facts e similares). É comum com material de clínica.</p>
      <p style="margin:14px 0 0"><button class="block" id="bc-new">${I.plus}Cadastrar produto novo</button></p>`;
  }
  newBtn();
}

// ---------- tela: conferência ----------
const draftKey = () => 'kf-contagem-' + ymd(now());
function loadDraft() { try { return JSON.parse(localStorage.getItem(draftKey()) || '{}'); } catch { return {}; } }
function saveDraft(d) { try { localStorage.setItem(draftKey(), JSON.stringify(d)); } catch { /* sem espaço */ } }

async function viewJustify(st) {
  main().innerHTML = `
    <div class="banner lock">${I.lock}<span><b>Conferência não feita.</b> A contagem é toda segunda-feira. Explique o motivo para liberar o app.</span></div>
    <div class="eyebrow">Conferência</div>
    <h2>Justificativa</h2>
    <div class="card">
      <p style="margin-top:0">${st.missing.length === 1 ? 'Dia sem conferência:' : 'Dias sem conferência:'}</p>
      <ul id="jdays" style="margin:0 0 6px;padding-left:18px">${st.missing.map(d => `<li>${cap(weekday(d))}, ${fmtDay(d)}</li>`).join('')}</ul>
      <label for="jt">Por que a conferência não foi feita? <span class="req" aria-hidden="true">*</span></label>
      <textarea id="jt" rows="4" maxlength="500" placeholder="Ex.: Faltei por motivo de saúde."></textarea>
      <div class="hint">O dono recebe a justificativa por e-mail e ela fica no histórico.</div>
      <div id="jerr" class="banner red hidden" style="margin:12px 0 0"></div>
      <p style="margin-bottom:0"><button class="block" id="jsend">Enviar justificativa</button></p>
    </div>`;
  $('#jsend').onclick = async () => {
    const text = $('#jt').value.trim().replace(/\s+/g, ' ');
    if (text.length < 10) { $('#jerr').textContent = 'Escreva o motivo com pelo menos 10 letras.'; $('#jerr').classList.remove('hidden'); $('#jt').focus(); return; }
    $('#jsend').disabled = true;
    const offline = !navigator.onLine;
    const rec = { id: uuid(), date: ymd(now()), at: now().toISOString(), by: S.profile.name, role: S.profile.role, items: [], justification: text, days: st.missing, _dirty: true, ...(offline ? { _offline: true } : {}) };
    await db.put('counts', rec);
    cloud.syncSoon();
    toast(offline ? 'Justificativa salva neste celular. Ela vai para o dono quando a internet voltar.' : 'Justificativa enviada ao dono.');
    render();
  };
}

async function viewCount(forceStart) {
  const st = status();
  const products = [...S.products].sort(byName);
  if (st.missing?.length && !isOwner() && !forceStart) return viewJustify(st);
  if (!st.locked && !forceStart) {
    const today = ymd(now());
    let msg;
    if (st.state === 'sem-produtos') msg = 'Cadastre produtos para começar as conferências.';
    else if (st.state === 'primeiro-dia') msg = 'Os produtos foram cadastrados hoje. A conferência obrigatória começa na próxima segunda-feira.';
    else if (st.state === 'nao-iniciada') msg = `A primeira conferência será em ${fmtDay(st.next)} (${weekday(st.next)}).`;
    else if (st.state === 'fim-de-semana') msg = `Hoje não é dia de conferência. A contagem é toda segunda-feira; a próxima é em ${fmtDay(st.next)}.`;
    else if (st.missing?.length) msg = `Conferência de hoje feita. Ainda falta a justificativa de ${plural(st.missing.length, 'segunda-feira', 'segundas-feiras')} sem conferência.`;
    else msg = `Conferência de hoje feita por <b>${esc(st.count.by)}</b> em ${fmtDateTime(st.count.at)}.`;
    main().innerHTML = `
      <div class="eyebrow">Conferência</div>
      <h2>Contagem do estoque</h2>
      <div class="banner green">${I.ok}<span>${msg}</span></div>
      <div class="card">
        <p style="margin-top:0">Próxima conferência: <b>${fmtDay(st.next)}</b> (${weekday(st.next)}).</p>
        <p class="small muted" style="margin-bottom:0">A conferência é semanal, toda segunda-feira. Segunda-feira sem conferência precisa de justificativa.${isCountWeekday(today) ? '' : ' Fora da segunda, a contagem é opcional.'}</p>
      </div>
      ${products.length ? `<button class="block secondary" id="extra">Fazer uma contagem extra agora</button>` : ''}`;
    const ex = $('#extra');
    if (ex) ex.onclick = () => viewCount(true);
    return;
  }
  const draft = loadDraft();
  // sugestões aceitas da contagem por foto (versão 0.9): id -> { validade, lote, updateExpiry }
  const photoInfo = draft.__foto || {};
  const plan = countPlan(products, S.moves, now(), p => ['esgotado', 'critico', 'atencao'].includes(level(p)));
  const tag = x => x.near ? '<span class="pill amber">Atenção</span>' : x.used ? '<span class="pill gray">Mais usado</span>' : x.moved7 ? '<span class="pill gray">Mexido esta semana</span>' : '';
  const item = (x, withTag) => { const p = x.p; return `
        <li class="count-item" data-id="${p.id}">
          ${thumbHtml(p)}
          <div class="info">${esc(p.name)}${p.supplier ? `<small>${esc(p.supplier)}</small>` : ''}${withTag ? tag(x) : ''}<span class="pill gold photo-tag${photoInfo[p.id] ? '' : ' hidden'}">Pela foto</span></div>
          <input type="number" inputmode="numeric" enterkeyhint="next" min="0" step="1" placeholder="?" aria-label="Quantidade de ${esc(p.name)}" value="${esc(draft[p.id] ?? '')}">
        </li>`; };
  const split = plan.first.length && plan.later.length;
  main().innerHTML = `
    ${st.locked && !isOwner() ? `<div class="banner lock">${I.lock}<span><b>Conferência de segunda-feira.</b> Conte todos os produtos para liberar o app.</span></div>` : ''}
    ${st.state === 'atrasada' ? `<div class="banner red">${I.alert}<span>Conferência atrasada: o prazo de hoje (${esc(S.schedule?.deadline || '18:00')}) já passou.</span></div>` : ''}
    <div class="banner amber offline-note${navigator.onLine ? ' hidden' : ''}" id="c-off">${I.info}<span><b>Sem internet.</b> Pode contar normalmente: a conferência fica salva neste celular e é enviada sozinha quando a internet voltar.</span></div>
    <div class="eyebrow">Conferência</div>
    <h2>Contagem do estoque</h2>
    <p class="muted small">Conte cada produto e digite a quantidade que existe de verdade na prateleira.</p>
    <div class="count-tools"><div class="small"><b id="done-n">0</b> de ${products.length} contados</div>
      <div class="ct-btns">
      ${products.some(p => p.barcode) ? `<button type="button" class="secondary small-btn" id="c-scan">${I.scan}Ler código</button>` : ''}</div></div>
    <div class="photo-count card">
      <h4>Contar por foto</h4>
      <p class="small muted" style="margin:0 0 12px">Uma foto por prateleira: o app sugere as quantidades, a validade e o lote, e você confere.</p>
      <div class="pc-btns"><button type="button" class="secondary small-btn" id="c-photo">${I.camera}Tirar foto</button>
      <button type="button" class="secondary small-btn" id="c-album">${I.image}Escolher do álbum</button></div>
    </div>
    <input type="file" accept="image/*" capture="environment" id="c-photo-in" class="hidden">
    <input type="file" accept="image/*" id="c-album-in" class="hidden">
    <div class="progress"><div id="bar" style="width:0%"></div></div>
    <div id="clist">
      ${split ? `<div class="count-sec"><h3>Conferir primeiro <span class="muted h-n">${plan.first.length}</span></h3>
        <p class="small muted">Os que mais mudam e os que estão perto do mínimo. É onde a contagem costuma errar, então conte com calma.</p></div>` : ''}
      <ul class="list">${(split ? plan.first : [...plan.first, ...plan.later].sort((a, b) => byName(a.p, b.p))).map(x => item(x, split)).join('')}</ul>
      ${split ? `<div class="count-sec"><h3>Pouco movimento <span class="muted h-n">${plan.later.length}</span></h3>
        <p class="small muted">Quase não mudaram no último mês.</p></div>
      <ul class="list">${plan.later.map(x => item(x, false)).join('')}</ul>` : ''}
    </div>
    <div id="cerr" class="banner red hidden"></div>
    <div class="sticky-bottom"><button class="block" id="finish" disabled>Concluir conferência</button></div>`;
  const update = () => {
    const d = {};
    let n = 0;
    $$('#clist li').forEach(li => {
      const v = $('input', li).value.trim();
      const ok = /^\d+$/.test(v);
      li.classList.toggle('done', ok);
      if (v !== '') d[li.dataset.id] = v;
      if (ok) n++;
    });
    if (Object.keys(photoInfo).length) d.__foto = photoInfo;
    saveDraft(d);
    $('#done-n').textContent = n;
    $('#bar').style.width = (products.length ? 100 * n / products.length : 0) + '%';
    $('#finish').disabled = n !== products.length;
  };
  $('#clist').oninput = update;
  const cin = $$('#clist input');
  cin.forEach((inp, i) => inp.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const next = cin.slice(i + 1).find(x => x.value.trim() === '') || cin[i + 1];
    if (next) { next.focus(); next.closest('li').scrollIntoView({ block: 'center', behavior: 'smooth' }); } else inp.blur();
  }));
  update();
  // ---- contagem por foto ----
  const pickPhoto = inp => () => {
    if (!navigator.onLine) return toast('A contagem por foto precisa de internet. Sem internet, conte e digite normalmente.');
    inp.value = ''; inp.click();
  };
  $('#c-photo').onclick = pickPhoto($('#c-photo-in'));
  $('#c-album').onclick = pickPhoto($('#c-album-in'));
  const onPhoto = async e => {
    const file = e.target.files?.[0];
    if (!file) return;
    const close = overlay('Analisando a foto… (leva uns 30 segundos)');
    let res;
    try {
      const jpeg = await shelfJpeg(file);
      res = await cloud.photoCount(jpeg, products);
    } catch (e) { close(); return toast('Contagem por foto: ' + (e?.message || e)); }
    close();
    photoReview(res);
  };
  $('#c-photo-in').onchange = onPhoto;
  $('#c-album-in').onchange = onPhoto;
  const photoReview = res => {
    const byId = new Map(products.map(p => [p.id, p]));
    const items = (res.itens || []).filter(i => byId.has(i.produto_id));
    const certeza = { alta: ['Certeza alta', 'green'], media: ['Confira', 'amber'], baixa: ['Pouca certeza', 'red'] };
    const expTxt = v => v.length === 7 ? `${v.slice(5)}/${v.slice(0, 4)}` : fmtDay(v);
    const sheet = document.createElement('div');
    sheet.className = 'photo-sheet';
    sheet.innerHTML = `<div class="ps-box" role="dialog" aria-label="Sugestões da foto">
      <h3 style="margin-top:0">O que a foto mostrou</h3>
      ${items.length ? `<p class="small muted">Confira cada número antes de usar. Você pode corrigir aqui ou depois na lista.</p>
      <ul class="list ps-list">${items.map(i => { const p = byId.get(i.produto_id); const [ct, tone] = certeza[i.certeza] || certeza.baixa;
        const cur = p.expiry && /^\d{4}-/.test(p.expiry) ? p.expiry : '';
        const showExp = i.validade && i.validade.length === 10 && i.validade !== cur;
        return `<li data-id="${p.id}">
          <label class="ps-use"><input type="checkbox" checked aria-label="Usar ${esc(p.name)}"></label>
          <div class="info">${esc(p.name)}<small><span class="pill ${tone}">${ct}</span>${i.validade ? ` Validade ${expTxt(i.validade)}` : ''}${i.lote ? ` · Lote ${esc(i.lote)}` : ''}</small>
            ${i.obs ? `<small class="muted">${esc(i.obs)}</small>` : ''}
            ${showExp ? `<label class="small ps-exp"><input type="checkbox" class="ps-upd"${cur ? '' : ' checked'}> Atualizar validade do cadastro para ${fmtDay(i.validade)}${cur ? ` (hoje ${fmtDay(cur)})` : ''}</label>` : ''}</div>
          <input type="number" inputmode="numeric" min="0" step="1" value="${i.quantidade}" aria-label="Quantidade de ${esc(p.name)}">
        </li>`; }).join('')}</ul>` : `<p>Nenhum produto cadastrado foi reconhecido nesta foto. Tente de mais perto, com boa luz e os rótulos virados para a câmera.</p>`}
      ${res.outros?.length ? `<p class="small muted">Também apareceu na foto (não cadastrado): ${res.outros.map(esc).join(', ')}.</p>` : ''}
      ${items.length ? `<button class="block" id="ps-ok">Usar estas quantidades</button>` : ''}
      <button class="block secondary" id="ps-cancel" style="margin-top:8px">${items.length ? 'Descartar' : 'Fechar'}</button>
    </div>`;
    document.body.appendChild(sheet);
    $('#ps-cancel', sheet).onclick = () => sheet.remove();
    const ok = $('#ps-ok', sheet);
    if (ok) ok.onclick = () => {
      let n = 0;
      for (const li of $$('.ps-list li', sheet)) {
        if (!$('.ps-use input', li).checked) continue;
        const v = $('input[type=number]', li).value.trim();
        if (!/^\d+$/.test(v)) continue;
        const target = $(`#clist li[data-id="${li.dataset.id}"]`);
        if (!target) continue;
        $('input', target).value = v;
        const it = items.find(x => x.produto_id === li.dataset.id);
        photoInfo[li.dataset.id] = { validade: it.validade, lote: it.lote, updateExpiry: !!$('.ps-upd', li)?.checked };
        $('.photo-tag', target).classList.remove('hidden');
        target.classList.add('flash'); setTimeout(() => target.classList.remove('flash'), 1600);
        n++;
      }
      sheet.remove();
      update();
      toast(n ? `${plural(n, 'quantidade preenchida', 'quantidades preenchidas')} pela foto. Confira e tire a foto da próxima prateleira.` : 'Nada foi usado.');
    };
  };
  const cs = $('#c-scan');
  if (cs) cs.onclick = async () => {
    const code = await scanBarcode('Leia o código do produto que vai contar');
    if (!code) return;
    const prod = products.find(x => x.barcode === code);
    if (!prod) return toast('Esse código não está em nenhum produto.');
    const li = $(`#clist li[data-id="${prod.id}"]`);
    li.scrollIntoView({ block: 'center', behavior: 'smooth' });
    li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 1600);
    $('input', li).focus();
  };
  $('#finish').onclick = async () => {
    const values = {};
    for (const li of $$('#clist li')) {
      const v = $('input', li).value.trim();
      if (!/^\d+$/.test(v)) { $('#cerr').textContent = 'Falta contar algum produto.'; $('#cerr').classList.remove('hidden'); return; }
      values[li.dataset.id] = Number(v);
    }
    // contagem por foto: validade lida que não existe em nenhum lote. O app pergunta qual está certa (versão 0.9.14)
    const corrigir = new Set();
    for (const p of (await db.all('products')).filter(x => !x.deleted && x.id in values)) {
      const ph = photoInfo[p.id], primeiro = sortedLots(p)[0];
      if (!ph?.updateExpiry || !primeiro || !photoExpiryConflict(p, ph.validade)) continue;
      const certa = confirm(`${p.name}: a foto leu a validade ${fmtDay(ph.validade)}, e nenhum lote tem essa data.\n\nOK: usar ${fmtDay(ph.validade)} no lote que vence primeiro (hoje ${fmtDay(primeiro.expiry)}).\nCancelar: manter ${fmtDay(primeiro.expiry)}.`);
      if (certa) corrigir.add(p.id);
    }
    $('#finish').disabled = true;
    const at = new Date().toISOString();
    const fresh = (await db.all('products')).filter(p => !p.deleted);
    const items = [];
    const updated = [];
    const moves = [];
    for (const p of fresh) {
      if (!(p.id in values)) continue; // produto criado durante a contagem
      const ph = photoInfo[p.id];
      items.push({ productId: p.id, name: p.name, before: p.quantity, counted: values[p.id],
        ...(ph ? { foto: true, ...(ph.validade ? { validade: ph.validade } : {}), ...(ph.lote ? { lote: ph.lote } : {}) } : {}) });
      if (values[p.id] !== Number(p.quantity)) moves.push(makeMove(p, values[p.id], 'conferencia'));
      const next = { ...countedProduct(p, values[p.id], ph?.updateExpiry ? ph.validade : '', { corrigirLote: corrigir.has(p.id) }), updatedAt: at, updatedBy: S.profile.name, _dirty: true };
      updated.push(next);
    }
    const offline = !navigator.onLine;
    const count = { id: uuid(), date: ymd(now()), at: now().toISOString(), by: S.profile.name, role: S.profile.role, items, _dirty: true, ...(offline ? { _offline: true } : {}) };
    await db.saveMoves(updated, moves, { count });
    cloud.syncSoon();
    try { localStorage.removeItem(draftKey()); } catch { /* ignore */ }
    const lowNow = updated.filter(isLow).length;
    toast(offline ? 'Conferência salva neste celular. Ela será enviada sozinha quando a internet voltar.'
      : `Conferência concluída. App liberado.${lowNow ? ` ${plural(lowNow, 'produto ficou', 'produtos ficaram')} abaixo do mínimo.` : ''}`);
    go('#estoque');
  };
  await fillThumbs(main());
}

// ---------- tela: histórico (dono) ----------
let reportMonth = '';
async function viewHistory() {
  const st = status();
  const rows = S.schedule ? history({ now: now(), start: S.schedule.startDate, deadline: S.schedule.deadline, counts: S.counts, productDays: S.products.map(p => ymd(new Date(p.createdAt))) }) : [];
  const label = {
    'feita': ['Feita', 'ok'], 'justificada': ['Justificada', 'late'], 'nao-feita': ['Não feita', 'bad'], 'primeiro-dia': ['Sem cobrança (produtos novos)', ''],
    'atrasada': ['Atrasada', 'bad'], 'pendente': ['Pendente', 'late'], 'sem-cobranca': ['Sem cobrança (produtos novos)', ''],
  };
  const all = S.counts.filter(c => !c.justification).sort((a, b) => b.at.localeCompare(a.at));
  const justs = S.counts.filter(c => c.justification).sort((a, b) => b.at.localeCompare(a.at));
  const diffs = c => c.items.filter(i => i.counted !== i.before);
  const month = reportMonth || monthKey(now().toISOString());
  const thisMonth = monthKey(now().toISOString());
  const shift = (m, k) => { const [y, mo] = m.split('-').map(Number); const d = new Date(y, mo - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
  const ms = monthSummary(S.moves, month);
  const sv = stockValue(S.products);
  const mrows = S.schedule ? history({ now: now(), start: S.schedule.startDate, deadline: S.schedule.deadline, counts: S.counts, productDays: S.products.map(p => ymd(new Date(p.createdAt))), limit: 31 })
    .filter(r => r.day.startsWith(month) && r.state !== 'sem-cobranca' && r.day !== ymd(now())) : [];
  const cFeitas = mrows.filter(r => r.state === 'feita').length, cJust = mrows.filter(r => r.state === 'justificada').length, cNao = mrows.filter(r => r.state === 'nao-feita').length;
  const mOrders = S.orders.filter(o => monthKey(o.createdAt) === month && o.status !== 'cancelado');
  main().innerHTML = `
    ${clockBanner()}${countBanner()}
    <div class="eyebrow">Relatórios</div>
    <h2>Resumo do mês</h2>
    <div class="month-nav"><button type="button" class="secondary icon-btn" id="m-prev" aria-label="Mês anterior">‹</button>
      <b>${cap(monthName(month))}</b>
      <button type="button" class="secondary icon-btn" id="m-next" aria-label="Próximo mês" ${month >= thisMonth ? 'disabled' : ''}>›</button></div>
    <div class="kpi-grid">
      <div class="kcard"><span>${I.money}Valor hoje</span><b>${brl(sv.value)}</b><small>${sv.missing ? `${plural(sv.missing, 'produto', 'produtos')} sem preço` : '<a href="#precos" id="go-prices">Todos com preço · revisar</a>'}</small></div>
      <div class="kcard"><span>${I.cart}Gasto no mês</span><b>${brl(ms.spend)}</b><small>Entradas de mercadoria</small></div>
      <div class="kcard ${ms.losses ? 'bad' : ''}"><span>${I.trash}Perdas (vencidos)</span><b>${brl(ms.losses)}</b><small>${plural(ms.lossUnits, 'unidade descartada', 'unidades descartadas')}</small></div>
      <div class="kcard ${cNao ? 'bad' : ''}"><span>${I.check}Conferências</span><b>${cFeitas} de ${mrows.length}</b><small>segundas-feiras${cJust ? ` · ${cJust} justificado${cJust > 1 ? 's' : ''}` : ''}${cNao ? ` · ${cNao} sem justificativa` : ''}</small></div>
    </div>
    ${sv.missing ? `<a class="btn secondary block fill-prices" href="#precos" id="fill-prices">${I.money}Preencher preços (${sv.missing} faltando)</a>` : ''}
    ${ms.bySupplier.length ? `<h3>Gasto por fornecedor</h3><div class="card bars">${ms.bySupplier.map(x => `<div class="br"><div class="t"><span>${esc(x.supplier)}</span><b>${brl(x.value)}</b></div>
      <div class="b"><i style="width:${ms.spend && x.value ? Math.max(3, Math.round(100 * x.value / ms.spend)) : 0}%"></i></div><small>${plural(x.units, 'unidade', 'unidades')}</small></div>`).join('')}</div>` : ''}
    ${ms.usage.length ? `<h3>Mais usados no mês</h3><div class="card bars">${ms.usage.slice(0, 10).map(u => `<div class="br"><div class="t"><span>${esc(u.name)}</span><b>${u.units} un</b></div>
      <div class="b"><i style="width:${Math.max(3, Math.round(100 * u.units / ms.usage[0].units))}%"></i></div>${u.value ? `<small>${brl(u.value)}</small>` : ''}</div>`).join('')}</div>` : ''}
    ${mOrders.length ? `<h3>Pedidos do mês</h3><div class="card orders">${mOrders.map(o => `<a class="it" href="#pedido/${o.id}"><span>${esc(o.supplier)}<small>${fmtDay(ymd(new Date(o.createdAt)))} · ${plural(o.items.length, 'item', 'itens')}</small></span><span class="q ${o.status === 'recebido' ? 'ok' : 'gold'}">${o.status === 'recebido' ? 'Recebido' : 'Em andamento'}</span></a>`).join('')}</div>` : ''}
    ${!ms.spend && !ms.usage.length && !mOrders.length ? `<p class="muted small">Ainda não há movimentos neste mês. O resumo se preenche conforme o estoque é usado, recebido e conferido.</p>` : ''}
    <h3>Relatório em PDF</h3>
    <div class="card">
      <p class="small muted" style="margin-top:0">Todo dia 1º, o relatório do mês anterior chega no seu e-mail. Você também pode baixar ou enviar agora.</p>
      <div class="row"><button type="button" class="secondary" id="pdf-dl">${I.download}Baixar PDF</button><button type="button" class="secondary" id="pdf-mail">${I.mail}Enviar por e-mail</button></div>
      <p class="small muted hidden" id="pdf-st" style="margin-bottom:0"></p>
    </div>
    <h2 style="margin-top:44px">Conferências</h2>
    <div class="card small">Conferência semanal, toda segunda-feira, desde ${S.schedule ? fmtDay(S.schedule.startDate) : '—'}. Prazo: ${esc(S.schedule?.deadline || '18:00')}. Segunda-feira sem conferência precisa de justificativa.</div>
    <h3>Por segunda-feira</h3>
    ${rows.length ? `<div class="card" style="padding:4px 12px"><table class="hist days"><tbody>
      ${rows.map(r => `<tr><td>${fmtDay(r.day)}<br><span class="muted small">${cap(weekday(r.day))}</span></td>
        <td><b class="st ${label[r.state][1]}">${label[r.state][0]}</b><br><span class="who-when">${r.count ? `${esc(r.count.by)}<br><span class="muted small">${fmtDateTime(r.count.at)}</span>`
          : r.justification ? `${esc(r.justification.by)}: “${esc(r.justification.justification)}”<br><span class="muted small">${fmtDateTime(r.justification.at)}</span>` : ''}</span></td></tr>`).join('')}
    </tbody></table></div>` : `<p class="muted">Ainda não houve dia de conferência.</p>`}
    ${justs.length ? `<h3>Justificativas</h3>${justs.map(c => `
      <div class="card"><b>${esc(c.by)}</b> <span class="muted small">· ${fmtDateTime(c.at)}</span>
        <div class="small muted">${(c.days || [c.date]).map(d => `${cap(weekday(d))}, ${fmtDay(d)}`).join('; ')}</div>
        <p style="margin-bottom:0">“${esc(c.justification)}”</p></div>`).join('')}` : ''}
    <h3>Todas as contagens</h3>
    ${all.length ? all.map(c => `
      <div class="card">
        <b>${fmtDateTime(c.at)}</b> · ${esc(c.by)} <span class="muted small">(${c.role === 'dono' ? 'dono' : 'funcionário'})</span>
        <div class="small">${plural(c.items.length, 'produto contado', 'produtos contados')}, ${plural(diffs(c).length, 'com diferença', 'com diferença')}.</div>
        ${diffs(c).length ? `<details><summary>Ver diferenças</summary><table class="hist">
          <tr><th>Produto</th><th>Antes</th><th>Contado</th></tr>
          ${diffs(c).map(i => `<tr><td>${esc(i.name)}</td><td>${i.before}</td><td class="${i.counted > i.before ? 'diff-pos' : 'diff-neg'}">${i.counted}</td></tr>`).join('')}
        </table></details>` : ''}
      </div>`).join('') : `<p class="muted">Nenhuma contagem registrada.</p>`}`;
  $('#m-prev').onclick = () => { reportMonth = shift(month, -1); render(); };
  $('#m-next').onclick = () => { if (month < thisMonth) { reportMonth = shift(month, 1); render(); } };
  const pst = t => { const e = $('#pdf-st'); e.textContent = t; e.classList.remove('hidden'); };
  $('#pdf-dl').onclick = async () => {
    pst('Gerando o PDF…');
    try {
      const blob = await cloud.reportPdf(month);
      const file = new File([blob], `estoque-kf-${month}.pdf`, { type: 'application/pdf' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: 'Relatório do estoque' }).catch(() => {}); }
      else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
      pst('PDF pronto.');
    } catch (e) { pst('Não foi possível gerar o PDF: ' + cloud.errorText(e)); }
  };
  $('#pdf-mail').onclick = async () => {
    pst('Enviando…');
    try { const r = await cloud.reportEmail(month); pst(`Relatório enviado para ${r.para || 'o seu e-mail'}.`); }
    catch (e) { pst('Não foi possível enviar: ' + cloud.errorText(e)); }
  };
}

// ---------- tela: ajustes ----------
// ---------- tela: preços (preencher de uma vez, comparar antes e agora) ----------
let priceFilter = null;
const PRICE_FILTERS = [['falta', 'Sem preço'], ['todos', 'Todos'], ['subiu', 'Subiram'], ['baixou', 'Baixaram']];
async function viewPrices() {
  const trend = p => priceTrend(priceHistory(S.moves, p.id), p.price);
  const matches = (p, f) => f === 'todos' || (f === 'falta' ? p.price == null : trend(p)?.dir === (f === 'subiu' ? 'up' : 'down'));
  const counts = () => Object.fromEntries(PRICE_FILTERS.map(([k]) => [k, S.products.filter(p => matches(p, k)).length]));
  let c = counts();
  if (!priceFilter || (priceFilter !== 'todos' && !c[priceFilter])) priceFilter = c.falta ? 'falta' : 'todos';
  const shown = S.products.filter(p => matches(p, priceFilter));
  const groups = [...new Set(shown.map(p => p.supplier || 'Sem fornecedor'))].sort((a, b) => a.localeCompare(b, 'pt-BR'))
    .map(g => [g, shown.filter(p => (p.supplier || 'Sem fornecedor') === g).sort(byName)]);
  const fmt = v => v == null ? '' : Number(v).toFixed(2).replace('.', ',');
  const hasHist = p => priceHistory(S.moves, p.id).length > 0;
  main().innerHTML = `
    <a href="${isOwner() ? '#historico' : '#painel'}" class="back">${I.back}${isOwner() ? 'Relatórios' : 'Painel'}</a>
    <div class="eyebrow">Custo do estoque</div>
    <h2>Preços dos produtos</h2>
    <div class="card price-sum" id="psum"></div>
    <div class="chips" id="pf">${PRICE_FILTERS.map(([k, t]) => `<button type="button" class="chip ${k === priceFilter ? 'on' : ''} ${k === 'subiu' ? 'red' : ''}" data-f="${k}">${t}<span class="c" data-n="${k}">${c[k]}</span></button>`).join('')}</div>
    <p class="small muted">Digite o preço de uma unidade e toque em "Próximo". Cada preço é salvo na hora e fica no histórico, para comparar com o anterior, com outras datas e com outros fornecedores.</p>
    ${!shown.length ? `<div class="card empty">${I.ok}<p>${priceFilter === 'falta' ? 'Todos os produtos já têm preço.' : 'Nenhum produto neste filtro.'}</p></div>` : ''}
    ${groups.map(([g, ps]) => `<h3>${esc(g)} <span class="muted h-n">${ps.length}</span></h3><div class="card price-list">${ps.map(p => `
      <div class="pr-row" data-id="${p.id}">
        <label class="nm" for="pi-${p.id}">${esc(p.name)}<small>${p.quantity} em estoque</small><span class="trw">${trendHtml(p)}</span></label>
        <span class="pin"><i>R$</i><input id="pi-${p.id}" type="text" inputmode="decimal" enterkeyhint="next" autocomplete="off" placeholder="0,00" value="${fmt(p.price)}"></span>
        <b class="st" aria-live="polite"></b>
        <button type="button" class="ph-tog ${hasHist(p) ? '' : 'hidden'}" aria-expanded="false">${I.trend}<span>Histórico</span></button>
        <div class="ph-box hidden"></div>
      </div>`).join('')}</div>`).join('')}`;
  const sum = () => {
    const sv = stockValue(S.products), n = S.products.length - sv.missing;
    c = counts();
    $('#psum').innerHTML = `<div><span>Com preço</span><b>${n} de ${S.products.length}</b></div><div><span>Valor em estoque</span><b>${brl(sv.value)}</b></div>
      ${c.subiu || c.baixou ? `<div class="wide"><span class="up">▲ ${plural(c.subiu, 'subiu', 'subiram')}</span><span class="down">▼ ${plural(c.baixou, 'baixou', 'baixaram')}</span><small>comparado com o preço anterior de cada produto</small></div>` : ''}`;
    $$('#pf [data-n]').forEach(e => { e.textContent = c[e.dataset.n]; });
  };
  sum();
  $$('#pf .chip').forEach(b => b.onclick = () => { priceFilter = b.dataset.f; render(); });
  $$('.ph-tog').forEach(b => b.onclick = () => {
    const row = b.closest('.pr-row'), box = $('.ph-box', row), open = box.classList.contains('hidden');
    if (open) box.innerHTML = priceDetails(S.products.find(x => x.id === row.dataset.id));
    box.classList.toggle('hidden', !open); b.setAttribute('aria-expanded', String(open));
  });
  const inputs = $$('.pr-row input');
  inputs.forEach((inp, i) => {
    const row = inp.closest('.pr-row'), st = $('.st', row), id = row.dataset.id;
    let queue = Promise.resolve();
    // Enter e a saída do campo disparam juntos: grava um de cada vez para não duplicar o histórico
    const save = () => (queue = queue.then(doSave).catch(e => console.error(e)));
    const doSave = async () => {
      const t = inp.value.trim();
      const price = t ? parsePrice(t) : null;
      row.classList.toggle('bad', !!t && price == null);
      if (t && price == null) { st.textContent = 'Inválido'; return; }
      const cur = await db.get('products', id);
      if (!cur || (cur.price ?? null) === price) { if (st.textContent === 'Inválido') st.textContent = ''; return; }
      const next = touch({ ...cur, price });
      const moves = price != null ? [makeMove(next, Number(cur.quantity), 'preco', { note: cur.price != null ? `Antes ${brl(cur.price)}` : 'Primeiro preço' })] : [];
      await db.saveMoves([next], moves);
      S.moves.push(...moves);
      const k = S.products.findIndex(x => x.id === id); if (k >= 0) S.products[k] = next;
      inp.value = fmt(price); st.innerHTML = `${I.ok}<span>Salvo</span>`;
      $('.trw', row).innerHTML = trendHtml(next);
      $('.ph-tog', row).classList.toggle('hidden', !hasHist(next));
      const box = $('.ph-box', row); if (!box.classList.contains('hidden')) box.innerHTML = priceDetails(next);
      sum(); cloud.syncSoon();
    };
    inp.addEventListener('change', save);
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(); if (inputs[i + 1]) inputs[i + 1].focus(); else inp.blur(); } });
  });
}

// ---------- tela: fornecedores (versão 0.9.9) ----------
async function viewSuppliers(focus) {
  const cmp = (a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' });
  const names = [...new Set([...S.products.map(p => String(p.supplier || '').trim()), ...S.suppliers.map(x => x.name), ...S.orders.filter(o => o.status === 'feito').map(o => o.supplier)].filter(Boolean))].sort(cmp);
  const owner = isOwner();
  const row = n => {
    const x = supOf(n), real = S.leads.get(n), np = S.products.filter(p => String(p.supplier || '').trim() === n).length;
    const sub = [plural(np, 'produto', 'produtos'), real ? `entrega real ~${plural(real.days, 'dia', 'dias')} (${plural(real.n, 'pedido', 'pedidos')})` : 'ainda sem pedido recebido'].join(' · ');
    return `<div class="sp" data-n="${esc(n)}">
      <div class="sp-h"><b>${esc(n)}</b><small>${sub}</small></div>
      <div class="row">
        <div><label>WhatsApp</label><input class="sp-ph" type="text" inputmode="tel" autocomplete="off" maxlength="20" placeholder="DDD e número" value="${esc(phoneText(x?.phone || ''))}" ${owner ? '' : 'disabled'}></div>
        <div><label>Prazo de entrega</label><div class="sfx"><input class="sp-ld" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="3" placeholder="${real ? real.days : '—'}" value="${x?.leadDays || ''}" ${owner ? '' : 'disabled'}><span>dias</span></div></div>
      </div>
      <small class="sp-st" aria-live="polite"></small>
    </div>`;
  };
  main().innerHTML = `
    <a class="back" href="#ajustes">${I.back}Ajustes</a>
    <div class="eyebrow">Compras</div>
    <h2>Fornecedores</h2>
    <p class="small muted">Com o WhatsApp cadastrado, o pedido abre direto na conversa do fornecedor. O prazo informado vale até o primeiro pedido recebido; depois, o app usa a média real de entrega dos últimos pedidos e avisa a hora de pedir.</p>
    ${names.length ? `<div class="card sp-list">${names.map(row).join('')}</div>` : `<div class="card empty"><p>Os fornecedores aparecem aqui quando houver produtos cadastrados.</p></div>`}`;
  if (!owner) return;
  for (const el of $$('.sp')) {
    const n = el.dataset.n, st = $('.sp-st', el), ph = $('.sp-ph', el), ld = $('.sp-ld', el);
    const save = async () => {
      const phone = normPhone(ph.value);
      if (phone === null) { st.textContent = 'Número inválido. Use DDD e número, por exemplo (71) 99999-8888.'; st.className = 'sp-st bad'; return; }
      const lt = ld.value.trim();
      if (lt && !(/^\d+$/.test(lt) && Number(lt) >= 1 && Number(lt) <= 120)) { st.textContent = 'Prazo: de 1 a 120 dias.'; st.className = 'sp-st bad'; return; }
      const cur = (await db.get('suppliers', n)) || { name: n };
      const next = { ...cur, phone, leadDays: lt ? Number(lt) : null, updatedAt: new Date().toISOString(), _dirty: true };
      if ((cur.phone || '') === next.phone && (cur.leadDays ?? null) === next.leadDays) { st.textContent = ''; return; }
      await db.put('suppliers', next);
      const k = S.suppliers.findIndex(x => x.name === n);
      if (k >= 0) S.suppliers[k] = next; else S.suppliers.push(next);
      cloud.syncSoon();
      if (phone) ph.value = phoneText(phone);
      st.textContent = 'Salvo'; st.className = 'sp-st ok';
    };
    ph.addEventListener('change', save);
    ld.addEventListener('input', () => { ld.value = ld.value.replace(/\D/g, '').slice(0, 3); });
    ld.addEventListener('change', save);
    for (const i of [ph, ld]) i.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); i.blur(); } });
  }
  if (focus) {
    const el = $$('.sp').find(x => x.dataset.n === focus);
    if (el) { el.scrollIntoView({ block: 'center' }); el.classList.add('focus'); }
  }
}

async function viewSettings() {
  main().innerHTML = `
    <div class="eyebrow">Ajustes</div>
    <h2>Conta e clínica</h2>
    <div class="card">
      <div><b>${esc(S.profile.name)}</b> <span class="muted">(${isOwner() ? 'dono' : 'funcionário'})</span></div>
      <div class="small muted">${esc(S.profile.email || '')}</div>
      <p class="small" id="sync-info"></p>
      <button class="block secondary" id="sync-now">${I.sync}Sincronizar agora</button>
    </div>
    <h3>Aparência</h3>
    <div class="card">
      <div class="seg" id="tema" role="tablist" aria-label="Aparência" style="margin:0">
        <button type="button" role="tab" data-t="claro" class="seg-b ${temaSalvo() === 'claro' ? 'on' : ''}" aria-selected="${temaSalvo() === 'claro'}">Claro</button>
        <button type="button" role="tab" data-t="escuro" class="seg-b ${temaSalvo() === 'escuro' ? 'on' : ''}" aria-selected="${temaSalvo() === 'escuro'}">Escuro</button>
      </div>
    </div>
    ${isOwner() ? `
    <h3>Código da clínica</h3>
    <div class="card">
      <p class="small muted" style="margin-top:0">O funcionário digita este código ao criar a conta no celular dele.</p>
      <div class="code" id="code">${esc(S.schedule?.code || '— (sincronize)')}</div>
      <p style="margin-bottom:0"><button class="block secondary" id="newcode">Gerar código novo</button></p>
    </div>
    <h3>Conferência</h3>
    <div class="card">
      <form id="fs">
        <label for="sd" style="margin-top:0">Primeiro dia de conferência</label>
        <input id="sd" type="date" value="${esc(S.schedule?.startDate || ymd(now()))}">
        <div class="hint">A partir desse dia, a conferência é toda segunda-feira.</div>
        <label for="dl">Horário limite</label>
        <input id="dl" type="time" value="${esc(S.schedule?.deadline || '18:00')}">
        <div class="hint">Passado esse horário sem conferência, ela aparece como atrasada e você recebe um aviso no celular e por e-mail. Segunda-feira que terminar sem conferência precisa de justificativa do funcionário.</div>
        <p style="margin-bottom:0"><button class="block">Salvar conferência</button></p>
      </form>
    </div>
    <h3>Fornecedores</h3>
    <div class="card small">
      <p style="margin-top:0" class="muted">WhatsApp de cada fornecedor, para o pedido abrir direto na conversa, e o prazo de entrega. O app aprende o prazo real a cada pedido recebido.</p>
      <a class="btn secondary block" href="#fornecedores">${I.cart}Fornecedores</a>
    </div>
    <h3>Pessoas com acesso</h3>
    <div class="card"><div id="members" class="small muted">Carregando…</div></div>` : ''}
    <h3>Notificações e número no ícone</h3>
    <div class="card small">
      <p style="margin-top:0">${isOwner() ? 'Receba no celular um aviso a cada mudança no estoque e, na segunda-feira, um resumo às 8h, o lembrete da conferência às 17h e um aviso se a conferência passar do horário limite. O número no ícone do app mostra quantos produtos estão abaixo do alerta (inclui os esgotados) ou vencidos, mesmo com o app fechado.' : 'Receba na segunda-feira, às 17h, o lembrete quando a conferência ainda não foi feita. O número no ícone do app mostra quantos produtos estão abaixo do alerta ou vencidos.'}</p>
      <p id="push-st" class="${pushIsOn() ? 'push-state' : 'muted'}">${pushStatusText()}</p>
      ${pushCanAsk() ? `<p style="margin-bottom:0"><button class="block secondary" id="push-on">Ativar notificações</button></p>` : ''}
    </div>
    <h3>Instalar no celular</h3>
    <div class="card small">
      <p style="margin-top:0"><b>iPhone (Safari):</b> toque em Compartilhar e depois em “Adicionar à Tela de Início”.</p>
      <p style="margin-bottom:0"><b>Android (Chrome):</b> toque no menu ⋮ e depois em “Instalar app” ou “Adicionar à tela inicial”.</p>
    </div>
    <div class="card"><button class="block danger" id="logout">Sair desta conta</button></div>
    <p class="foot">Clínica KF · Estoque ${APP_VERSION}</p>`;
  const info = () => {
    const st = cloud.state;
    const el = $('#sync-info');
    if (!el) return;
    el.textContent = syncText(st) + (st.lastOk ? ` Última sincronização: ${fmtDateTime(st.lastOk)}.` : '');
  };
  info();
  $('#sync-now').onclick = async () => { await cloud.requestSync(); info(); toast(syncText(cloud.state)); };
  document.querySelectorAll('#tema .seg-b').forEach(x => { x.onclick = () => {
    setTema(x.dataset.t);
    document.querySelectorAll('#tema .seg-b').forEach(y => { const on = y === x; y.classList.toggle('on', on); y.setAttribute('aria-selected', on); });
  }; });
  $('#logout').onclick = async () => {
    const n = await cloud.countPending();
    if (n && !await askConfirm(`${n === 1 ? 'Há 1 alteração ainda não enviada' : `Há ${n} alterações ainda não enviadas`}. Se sair agora, ${n === 1 ? 'ela será perdida' : 'elas serão perdidas'}. Sair mesmo assim?`)) return;
    if (!n && !await askConfirm('Sair desta conta neste celular?')) return;
    await cloud.signOut();
    await db.clearData();
    go('#painel');
  };
  const po = $('#push-on');
  if (po) po.onclick = async () => {
    const st = $('#push-st');
    po.disabled = true;
    try {
      if (await activatePush(st)) po.remove(); else po.disabled = false;
    } catch (e) {
      st.textContent = 'Não foi possível ativar: ' + (e?.message || e);
      po.disabled = false;
    }
  };
  if (!isOwner()) return;
  $('#newcode').onclick = async () => {
    if (!await askConfirm('Gerar um código novo? O código atual deixa de funcionar para novos cadastros.')) return;
    try { $('#code').textContent = await cloud.newCode(); toast('Código novo gerado'); }
    catch (e) { toast(cloud.errorText(e)); }
  };
  $('#fs').onsubmit = async e => {
    e.preventDefault();
    if (!$('#sd').value || !$('#dl').value) return;
    await db.put('settings', { ...S.schedule, startDate: $('#sd').value, deadline: $('#dl').value }, 'schedule');
    await db.put('settings', true, 'scheduleDirty');
    cloud.syncSoon();
    toast('Conferência salva');
    render();
  };
  try {
    const list = await cloud.members();
    const phones = await cloud.pushSummary().catch(() => null);
    // a linha de quem está usando este celular segue o que o celular mostra (avisos liberados aqui); as outras vêm do banco
    const pushTxt = id => {
      if (!phones) return '';
      const n = phones.get(id) || 0;
      if (id === S.profile?.userId && pushIsOn()) return '<br><span class="ok-ink">Avisos ligados neste celular</span>';
      return `<br><span class="${n ? 'ok-ink' : 'muted'}">${n ? `Avisos ligados em ${plural(n, 'celular', 'celulares')}` : 'Avisos desligados'}</span>`;
    };
    $('#members').innerHTML = list.map(m => `
      <div class="row" style="padding:8px 0;border-bottom:1px solid var(--line)">
        <div><b style="color:var(--text);font-weight:500">${esc(m.nome)}</b> <span>(${m.papel === 'dono' ? 'dono' : 'funcionário'})</span>${pushTxt(m.user_id)}</div>
        ${m.papel === 'dono' ? '' : `<button class="secondary" style="flex:none;min-height:36px;padding:6px 12px" data-rm="${m.user_id}" data-nome="${esc(m.nome)}">Tirar acesso</button>`}
      </div>`).join('');
    $$('#members [data-rm]').forEach(b => {
      b.onclick = async () => {
        if (!await askConfirm(`Tirar o acesso de ${b.dataset.nome}? A pessoa não verá mais o estoque.`)) return;
        try { await cloud.removeMember(b.dataset.rm); toast('Acesso retirado'); render(); }
        catch (e) { toast(cloud.errorText(e)); }
      };
    });
  } catch (e) {
    $('#members').textContent = 'Não foi possível carregar (' + cloud.errorText(e) + ').';
  }
}

function syncText(st) {
  const pend = n => (n === 1 ? '1 alteração esperando para enviar.' : `${n} alterações esperando para enviar.`);
  if (st.status === 'offline') return st.pending ? `Sem internet. ${pend(st.pending)}` : 'Sem internet.';
  if (st.status === 'syncing') return 'Sincronizando…';
  if (st.status === 'error') return `Erro ao sincronizar: ${st.error}`;
  if (st.status === 'logged-out') return 'Sessão expirada: toque em "Sair desta conta" e entre de novo.';
  if (st.pending) return pend(st.pending);
  if (st.status === 'ok') return 'Tudo sincronizado.';
  return '';
}

// Campos de data: o iPhone mostra a data no idioma da região do aparelho (ex.: "Nov 26, 2026").
// Por cima do campo nativo mostramos sempre DD/MM/AAAA em português; o toque continua abrindo o seletor do iOS.
const fmtBR = v => /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split('-').reverse().join('/') : '';
function enhanceDates(root = document) {
  for (const el of root.querySelectorAll('input[type=date]:not([data-br])')) {
    el.dataset.br = '1';
    const w = document.createElement('span'); w.className = 'dwrap';
    const t = document.createElement('span'); t.className = 'dtext'; t.setAttribute('aria-hidden', 'true');
    el.replaceWith(w); w.append(el, t);
    const up = () => { const f = fmtBR(el.value); t.textContent = f || 'dd/mm/aaaa'; t.classList.toggle('empty', !f); w.classList.toggle('off', el.disabled); };
    el.addEventListener('input', up); el.addEventListener('change', up); up();
  }
}
new MutationObserver(() => enhanceDates()).observe(document.body, { childList: true, subtree: true });

function renderSyncBadge() {
  const el = $('#sync');
  if (!el) return;
  const st = cloud.state;
  let t = '', c = '';
  if (!S.profile) t = '';
  else if (st.status === 'offline') { t = st.pending ? `offline · ${st.pending} pendente${st.pending === 1 ? '' : 's'}` : 'offline'; c = 'bad'; }
  else if (st.status === 'syncing') { t = 'sincronizando'; c = 'wait'; }
  else if (st.status === 'error') { t = 'erro de sincronização'; c = 'bad'; }
  else if (st.status === 'logged-out') { t = 'entre de novo (Ajustes)'; c = 'bad'; }
  else if (st.pending) { t = `${st.pending} pendente${st.pending === 1 ? '' : 's'}`; c = 'wait'; }
  else if (st.status === 'ok') { t = 'sincronizado'; c = 'ok'; }
  el.className = c;
  el.innerHTML = t ? `<i></i>${t}` : '';
}

// ---------- início ----------
$('#defs').innerHTML = SKETCH_FILTER;
// tocar de novo (ou dois toques) na aba em que você já está volta ao topo da tela, como no iPhone
$('#tabs').addEventListener('click', e => {
  const a = e.target.closest('a[data-tab]');
  if (!a) return;
  const cur = location.hash.replace(/^#\/?/, '') || 'painel';
  if (cur === a.dataset.tab) { e.preventDefault(); window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); }
});
$('#ver').textContent = 'versão ' + APP_VERSION;
// versão 0.9.11: títulos, botões, rótulos e abas com a primeira letra de cada palavra maiúscula
vigiarTitulos(document.body);
document.documentElement.style.setProperty('--tap-deep', tapURI(15, 'deep'));
document.documentElement.style.setProperty('--tap-deephi', tapURI(15, 'deephi'));
try { startAmbient(); } catch (e) { console.warn('fundo', e); }
window.addEventListener('hashchange', () => {
  // voltar do celular (ou aviso tocado) com o cadastro alterado: a tela fica onde está até a pessoa decidir
  const aqui = '#' + lastRoute.replace(/\/$/, ''), destino = location.hash;
  if (formSujo() && destino !== aqui) {
    window.history.pushState(null, '', aqui);
    leaveTo(destino);
    return;
  }
  render();
});
// links e abas: pergunta antes de o endereço mudar
document.addEventListener('click', e => {
  const a = e.target.closest?.('a[href^="#"]');
  if (!a || !formSujo()) return;
  e.preventDefault();
  leaveTo(a.getAttribute('href'));
}, true);
installSwipe({ onSwipe: swipeNav, surface: main() });
// marca o formulário como alterado (para perguntar antes de sair e não apagar o que foi digitado)
['input', 'change'].forEach(ev => main().addEventListener(ev, e => { const f = e.target.closest?.('form'); if (f) f.dataset.dirty = '1'; }));
// reavalia o bloqueio quando o app volta para a tela (ex.: virou o dia)
// com um formulário preenchido na tela, só confere o bloqueio: redesenhar apagaria o que foi digitado
document.addEventListener('visibilitychange', () => { if (document.hidden) return; if ($('#main form[data-dirty]')) renderChromeOnly(); else render(); });
setInterval(() => { if (!document.hidden) renderChromeOnly(); }, 60_000);
function renderChromeOnly() {
  if (!S.profile) return;
  const r = route();
  if (locked() && r.name !== 'conferencia') render();
}

// quando chegam dados de outro celular, redesenha (sem atrapalhar quem está digitando)
const toggleOffline = () => $('#c-off')?.classList.toggle('hidden', navigator.onLine);
window.addEventListener('online', toggleOffline);
window.addEventListener('offline', toggleOffline);
cloud.onChange(async (st, changed) => {
  if (st.sentOffline) toast(st.sentOffline === 1 ? 'A conferência salva sem internet foi enviada.' : `${st.sentOffline} registros salvos sem internet foram enviados.`);
  if (st.status === 'removed' && S.profile) {
    await cloud.signOut();
    await db.clearData();
    S.profile = null;
    renderChrome(route());
    return viewSetup('entrar', 'Seu acesso a esta clínica foi retirado pelo dono.');
  }
  renderSyncBadge();
  const info = $('#sync-info');
  if (info) info.textContent = syncText(st);
  if (!changed || !S.profile) return;
  // quantidade sendo digitada: atualiza os dados e o resumo do ajuste, sem redesenhar a tela (o teclado ficaria fechando)
  if (qEdit && document.activeElement?.classList?.contains('qed-v')) {
    await load();
    const li = document.activeElement.closest('li.editing'), p = S.products.find(x => x.id === qEdit.id);
    if (li && p) { qedPaint(li, p, { keepInput: true }); return; }
  }
  const r = route();
  if (['novo', 'editar'].includes(r.name)) return;
  if (r.name === 'conferencia' && $('#clist')) {
    const wasLocked = locked();
    await load();
    if (wasLocked === locked()) return;
  }
  render();
});

if ('serviceWorker' in navigator && !window.__noSW) {
  navigator.serviceWorker.register('sw.js').then(reg => reg.update()).catch(err => console.warn('SW', err));
  // versão nova instalada: recarrega uma vez para usar o código novo (o rascunho da contagem fica guardado)
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded || ['novo', 'editar'].includes(route().name)) return;
    reloaded = true; location.reload();
  });
}

// pede ao navegador para não apagar os dados locais por falta de espaço
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

// usado pelos testes automáticos para esperar a tela terminar de desenhar
window.__app = { render, S, idle: () => rendering.then(() => oqQueue), cloud };
(async () => {
  // link do e-mail "Esqueci a Senha": guarda a sessão de recuperação antes de desenhar a tela
  try { recuperando = await cloud.abrirLinkRecuperacao(); } catch { avisoInicial = 'Este link expirou ou já foi usado. Peça um novo em Esqueci a Senha.'; }
  if (await db.get('settings', 'profile')) cloud.startAuto();
  render();
})();
