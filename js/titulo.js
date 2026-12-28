// Padrão de escrita do app (regra do dono, 02/12/2026):
// a primeira letra de cada palavra é maiúscula, menos as partículas de ligação
// (de, da, do, das, dos, e, a, o, à, as, os, às, e as preposições curtas com, para, em, no, por, sem...),
// que ficam minúsculas quando não são a primeira palavra.
// Vale para nomes de produto, categoria e fornecedor (ao salvar e ao ler) e para títulos,
// botões, rótulos e abas da tela (aplicado sozinho, ver aplicarTitulos).
// Preserva siglas e códigos (32G, 30 UI, XP, KF, ND), marcas com maiúscula no meio
// (WhatsApp, iPhone) e unidades de medida (ml, mg, mm, cm, g, kg, L, un, cx).

const LIGACAO = ['de', 'da', 'do', 'das', 'dos', 'e', 'a', 'o', 'à', 'as', 'os', 'às'];
const PREPOSICOES = ['com', 'para', 'em', 'no', 'na', 'nos', 'nas', 'por', 'pelo', 'pela', 'pelos', 'pelas', 'sem', 'ao', 'aos', 'ou',
  'neste', 'nesta', 'nestes', 'nestas', 'deste', 'desta', 'destes', 'destas', 'num', 'numa'];
const PARTICULAS = new Set([...LIGACAO, ...PREPOSICOES]);
const SIGLAS = new Set(['XP', 'KF', 'ND', 'UI', 'PDF', 'ABC', 'AA', 'PP', 'GG', 'XG', 'EPI', 'SUS', 'CNPJ', 'DDD', 'PIX', 'iOS']);
const UNIDADES = { ml: 'ml', mg: 'mg', mm: 'mm', cm: 'cm', g: 'g', kg: 'kg', mcg: 'mcg', l: 'L', ui: 'UI', un: 'un', cx: 'cx', h: 'h', min: 'min' };
const ESPECIAIS = { 'e-mail': 'E-mail', 'e-mails': 'E-mails' };
const LETRA = /\p{L}/u;
const NUMERO = /^[\d.,]+$/;

const capitaliza = w => {
  const i = w.search(LETRA);
  return i < 0 ? w : w.slice(0, i) + w.charAt(i).toLocaleUpperCase('pt-BR') + w.slice(i + 1);
};

// Uma "parte" é um pedaço de palavra sem espaço e sem hífen.
function parte(w, { primeira, anterior, tudoMaiusculo, ultima }) {
  const nucleo = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (!nucleo) return w;
  const low = nucleo.toLocaleLowerCase('pt-BR');
  const troca = novo => w.replace(nucleo, novo);
  // número com unidade grudada: 6MM -> 6mm, 30ui -> 30UI; calibre 32G fica maiúsculo
  const nu = nucleo.match(/^(\d+(?:[.,]\d+)?)(\p{L}+)$/u);
  if (nu) {
    const u = nu[2].toLowerCase();
    if (u === 'g' && /^\d+$/.test(nu[1]) && Number(nu[1]) >= 14 && Number(nu[1]) <= 34) return troca(nu[1] + 'G');
    if (UNIDADES[u]) return troca(nu[1] + UNIDADES[u]);
    return troca(nu[1] + nu[2].toUpperCase());
  }
  if (/\d/.test(nucleo)) return troca(nucleo.toUpperCase().replace(/Nº/g, 'nº'));
  // unidade depois de número: "10 ML" -> "10 ml", "1 G" -> "1 g"
  if (anterior && NUMERO.test(anterior) && UNIDADES[low]) return troca(UNIDADES[low]);
  if (low === 'nº' || low === 'n°') return troca('nº');
  if (low === 'x' && anterior && /\d/.test(anterior)) return troca('x'); // 7,5 x 7,5
  // tamanho no fim: "Luva M", "Avental GG"
  if (ultima && !primeira && /^(pp|p|m|g|gg|xg)$/.test(low)) return troca(low.toUpperCase());
  const sigla = [...SIGLAS].find(s => s.toUpperCase() === nucleo.toUpperCase());
  if (sigla) return troca(sigla);
  // marca com maiúscula no meio (WhatsApp, iPhone) fica como foi escrita
  if (!tudoMaiusculo && /\p{Lu}/u.test(nucleo.slice(1)) && /\p{Ll}/u.test(nucleo)) return w;
  if (!primeira && PARTICULAS.has(low)) return troca(low);
  return troca(capitaliza(low));
}

export function titleCase(s) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return t;
  const letras = t.replace(/[^\p{L}]/gu, '');
  const tudoMaiusculo = letras.length > 3 && letras === letras.toLocaleUpperCase('pt-BR');
  const palavras = t.split(' ');
  let anterior = '';
  return palavras.map((w, i) => {
    const low = w.toLocaleLowerCase('pt-BR');
    let out;
    if (ESPECIAIS[low]) out = ESPECIAIS[low];
    else if (/^https?:|@/.test(w)) out = w;
    else {
      const pedacos = w.split('-');
      out = pedacos.map((p, j) => parte(p, {
        primeira: i === 0 && j === 0, anterior: j === 0 ? anterior : '', tudoMaiusculo, ultima: i === palavras.length - 1 && j === pedacos.length - 1,
      })).join('-');
    }
    anterior = w.replace(/[^\p{L}\p{N}.,]/gu, '');
    return out;
  }).join(' ');
}

// ---------- títulos da tela ----------
// Elementos curtos que seguem o padrão: títulos, botões, rótulos de campo, abas e chamadas.
// Frases (avisos, explicações, mensagens) continuam escritas normalmente.
export const SELETOR_TITULOS = [
  'h1', 'h2', 'h3', 'h4', 'button', 'a.btn', 'label', 'legend', 'th',
  '.eyebrow', '.lbl', '#tabs a', '.seg-b', '.stat > span', '.toggle', 'a.back', '.title-row', '.count-sec',
  '.facts > div > span', '.kcard > span', '.kpi > span', '.note > strong', '.ctr > span', '#psum > div > span', '.o-total > span', '.pill', '.level .st',
].join(',');
const IGNORAR = 'input, textarea, select, option, small, .of, .useg, [data-sem-titulo]'; // legendas pequenas seguem minúsculas

const ehFrase = t => {
  const palavras = t.trim().split(/\s+/);
  // contagens ("1 subiu", "3 faltando") e frases ficam como foram escritas
  return palavras.length > 7 || /[.!;]\s+\S/.test(t) || /\.$/.test(t.trim()) || /^[^\p{L}\d]*\d+\s+\p{Ll}/u.test(t.trim());
};

function trataNo(no) {
  const el = no.parentElement;
  if (!el || el.closest(IGNORAR) || !el.closest(SELETOR_TITULOS)) return;
  const v = no.nodeValue;
  if (!v || !LETRA.test(v)) return;
  const dono = el.closest(SELETOR_TITULOS);
  if (ehFrase(dono.textContent)) return;
  // espaços nas pontas fazem parte do layout ("Conferir primeiro <b>")
  const m = v.match(/^(\s*)([\s\S]*?)(\s*)$/);
  // "(3 faltando)": contagem entre parênteses continua minúscula
  let meio = titleCase(m[2]).replace(/\((\d+) (\p{Lu})/gu, (x, n, l) => `(${n} ${l.toLocaleLowerCase('pt-BR')}`);
  // um pedaço que começa no meio do título não é a primeira palavra
  const antes = textoAntes(no, dono);
  if (antes && LETRA.test(antes)) meio = minusculaParticulaInicial(meio);
  const novo = m[1] + meio + m[3];
  if (novo !== v) no.nodeValue = novo;
}

function textoAntes(no, dono) {
  let t = '';
  const w = document.createTreeWalker(dono, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode(); n && n !== no; n = w.nextNode()) t += n.nodeValue;
  return t.trim();
}
function minusculaParticulaInicial(s) {
  const [p, ...r] = s.split(' ');
  return PARTICULAS.has(p.toLocaleLowerCase('pt-BR')) ? [p.toLocaleLowerCase('pt-BR'), ...r].join(' ') : s;
}

export function aplicarTitulos(raiz = document.body) {
  if (!raiz) return;
  const w = document.createTreeWalker(raiz, NodeFilter.SHOW_TEXT);
  const nos = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) nos.push(n);
  if (raiz.nodeType === 3) nos.push(raiz);
  nos.forEach(trataNo);
}

let observador = null;
export function vigiarTitulos(raiz = document.body) {
  aplicarTitulos(raiz);
  if (observador || typeof MutationObserver === 'undefined') return;
  observador = new MutationObserver(lista => {
    for (const m of lista) {
      if (m.type === 'characterData') trataNo(m.target);
      else m.addedNodes.forEach(n => (n.nodeType === 3 ? trataNo(n) : n.nodeType === 1 && aplicarTitulos(n)));
    }
  });
  observador.observe(raiz, { childList: true, subtree: true, characterData: true });
}
