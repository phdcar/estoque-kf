// Botão líquido (padrão de líquidos, visual Relevo): gota coral desenhada em WebGL atrás do botão.
// Sem WebGL, ou com "reduzir movimento" ligado, o botão fica com o gradiente de CSS (o mesmo visual, sem a forma líquida).
const SEL = 'html[data-visual="relevo"] .fab, html[data-visual="relevo"] button.block:not(.secondary):not(.danger):not(.ghost), html[data-visual="relevo"] .btn.gold';
const VS = 'attribute vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }';
const FS = `precision mediump float;
uniform vec2 uRes; uniform float uPress; uniform float uT;
float sdRB(vec2 p, vec2 b, float r){ vec2 q = abs(p) - b + r; return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r; }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
void main(){
  vec2 p = (gl_FragCoord.xy - .5 * uRes) / uRes.y;   // centro em 0, altura = 1
  vec2 b = vec2(.5 * uRes.x / uRes.y - .02, .5 - .02);
  float r = .5 - .02;
  float wob = uPress * sin(uT * 9.) * .02;
  float d = sdRB(p, b, r);
  // menisco: uma gota menor se solta do centro quando pressionado
  float g = length(p - vec2(-.16 * uRes.x / uRes.y, .12 * uPress)) - (.10 + wob);
  d = smin(d, g, .18 * (.4 + uPress));
  float a = smoothstep(.006, -.006, d);
  vec3 c = mix(vec3(1., .42, .19), vec3(1., .54, .32), clamp(.5 - p.y + .2, 0., 1.));
  // brilho só como menisco fino na borda de cima, fora do texto
  float hi = smoothstep(.03, .0, abs(d + .016)) * step(.1, p.y) * .55;
  gl_FragColor = vec4(c + hi * vec3(1.), a);
}`;
function shader(gl, type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function attach(el) {
  if (el.__liquid) return;
  const cv = document.createElement('canvas');
  cv.className = 'liquid-cv'; cv.setAttribute('aria-hidden', 'true');
  el.prepend(cv);
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true });
  if (!gl) { cv.remove(); return; }
  const pr = gl.createProgram();
  gl.attachShader(pr, shader(gl, gl.VERTEX_SHADER, VS)); gl.attachShader(pr, shader(gl, gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(pr); gl.useProgram(pr);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uRes = gl.getUniformLocation(pr, 'uRes'), uPress = gl.getUniformLocation(pr, 'uPress'), uT = gl.getUniformLocation(pr, 'uT');
  let press = 0, target = 0, raf = 0;
  const size = () => { const dpr = Math.min(devicePixelRatio || 1, 3); const w = el.clientWidth, h = el.clientHeight; cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); cv.style.width = w + 'px'; cv.style.height = h + 'px'; };
  const draw = (t) => {
    press += (target - press) * .18;
    gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uRes, cv.width, cv.height); gl.uniform1f(uPress, press); gl.uniform1f(uT, t / 1000);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    raf = (Math.abs(target - press) > .002 || target > 0) ? requestAnimationFrame(draw) : 0;
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  el.addEventListener('pointerdown', () => { target = 1; kick(); });
  el.addEventListener('pointerup', () => { target = 0; kick(); });
  el.addEventListener('pointerleave', () => { target = 0; kick(); });
  new ResizeObserver(() => { size(); kick(); }).observe(el);
  size(); kick();
  el.__liquid = true;
}
// ---- barra de nível: a água sobe com superfície viva (onda suave na frente do líquido)
const BAR_FS = `precision mediump float;
uniform vec2 uRes; uniform float uFill; uniform float uT; uniform vec3 uCol;
void main(){
  vec2 p = gl_FragCoord.xy; float r = uRes.y * .5;
  vec2 q = abs(p - .5 * uRes) - (.5 * uRes - 1.) + r; float d = length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
  float edge = uFill * uRes.x + 2. * sin(p.y * .09 + uT * 3.1) * (1. - abs(p.y / uRes.y - .5) * 1.2) + 1.5 * sin(p.y * .21 - uT * 2.3);
  float m = smoothstep(.8, -.8, d) * smoothstep(edge + .6, edge - .6, p.x);
  float hi = smoothstep(4., 0., abs(p.x - edge)) * .35;
  gl_FragColor = vec4((uCol + hi) * m, m);   // premultiplicado: o canvas usa premultipliedAlpha
}`;
// ---- par − / +: uma ponte líquida liga os dois botões quando um deles é pressionado
const PAIR_FS = `precision mediump float;
uniform vec2 uRes; uniform vec4 uA; uniform vec4 uB; uniform float uNeck; uniform float uT;
float circ(vec2 p, vec4 c){ return length(p - c.xy) - c.z; }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.) / k; return min(a, b) - h * h * k * .25; }
void main(){
  vec2 p = gl_FragCoord.xy;
  // ponte: um segmento entre os centros dos botões, cuja espessura cresce com o toque
  vec2 pa = p - uA.xy, ba = uB.xy - uA.xy;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0., 1.);
  float seg = length(pa - ba * h) - 9. * uNeck * uNeck - 2.;
  float d = min(min(circ(p, uA), circ(p, uB)), seg);
  // no meio do par fica o número: a ponte recua ali e só aparece perto dos botões
  float mid = smoothstep(.25, .5, h) * smoothstep(.75, .5, h);
  float a = smoothstep(.8, -.8, d) * uNeck * mix(1., .12, mid);
  vec3 c = mix(vec3(1., .42, .19), vec3(1., .6, .42), clamp((p.y - uRes.y * .4) / uRes.y, 0., 1.));
  gl_FragColor = vec4(c * a * .92, a * .92);   // premultiplicado
}`;
function program(gl, fs, vs = VS) {
  const pr = gl.createProgram();
  gl.attachShader(pr, shader(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(pr, shader(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(pr); gl.useProgram(pr);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  return pr;
}
function attachBar(el) {
  if (el.__liquid) return;
  const cv = document.createElement('canvas'); cv.className = 'liquid-cv'; cv.setAttribute('aria-hidden', 'true');
  el.prepend(cv);
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true });
  if (!gl) { cv.remove(); return; }
  const pr = program(gl, BAR_FS);
  const uRes = gl.getUniformLocation(pr, 'uRes'), uFill = gl.getUniformLocation(pr, 'uFill'), uT = gl.getUniformLocation(pr, 'uT'), uCol = gl.getUniformLocation(pr, 'uCol');
  const size = () => { const dpr = Math.min(devicePixelRatio || 1, 3); cv.width = Math.round(el.clientWidth * dpr); cv.height = Math.round(el.clientHeight * dpr); cv.style.width = el.clientWidth + 'px'; cv.style.height = el.clientHeight + 'px'; };
  const draw = (t) => {
    const fill = Math.max(0, Math.min(1, parseFloat(el.querySelector('i')?.style.width || '0') / 100));
    const red = el.classList.contains('red') || el.classList.contains('low') || el.classList.contains('out');
    const col = red ? [.94, .3, .26] : [1., .42, .19];
    gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uRes, cv.width, cv.height); gl.uniform1f(uFill, fill); gl.uniform1f(uT, t / 1000); gl.uniform3f(uCol, col[0], col[1], col[2]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // só anima o que está na tela, e em ~20 quadros por segundo: poupa o celular
    setTimeout(() => { if (el.__onscreen) requestAnimationFrame(draw); else { el.__loop = false; } }, 50);
  };
  el.__onscreen = true;
  new IntersectionObserver(([e]) => { el.__onscreen = e.isIntersecting; if (e.isIntersecting && !el.__loop) { el.__loop = true; requestAnimationFrame(draw); } }).observe(el);
  new ResizeObserver(size).observe(el); size(); el.__loop = true; requestAnimationFrame(draw);
  el.__liquid = true;
}
function attachPair(el) {
  if (el.__liquid) return;
  const btns = el.querySelectorAll('button');
  if (btns.length !== 2) return;
  const cv = document.createElement('canvas'); cv.className = 'liquid-cv'; cv.setAttribute('aria-hidden', 'true');
  el.prepend(cv);
  const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true });
  if (!gl) { cv.remove(); return; }
  const pr = program(gl, PAIR_FS);
  const uRes = gl.getUniformLocation(pr, 'uRes'), uA = gl.getUniformLocation(pr, 'uA'), uB = gl.getUniformLocation(pr, 'uB'), uNeck = gl.getUniformLocation(pr, 'uNeck'), uT = gl.getUniformLocation(pr, 'uT');
  let neck = 0, target = 0, raf = 0;
  const size = () => { const dpr = Math.min(devicePixelRatio || 1, 3); cv.width = Math.round(el.clientWidth * dpr); cv.height = Math.round(el.clientHeight * dpr); cv.style.width = el.clientWidth + 'px'; cv.style.height = el.clientHeight + 'px'; };
  const centers = () => {
    const r0 = el.getBoundingClientRect(), dpr = cv.width / Math.max(el.clientWidth, 1), out = [];
    for (const b of btns) { const r = b.getBoundingClientRect(); out.push([(r.left + r.width / 2 - r0.left) * dpr, cv.height - (r.top + r.height / 2 - r0.top) * dpr, Math.min(r.width, r.height) * .5 * dpr]); }
    return out;
  };
  const draw = (t) => {
    neck += (target - neck) * .16;
    const [a, b] = centers();
    gl.viewport(0, 0, cv.width, cv.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform2f(uRes, cv.width, cv.height); gl.uniform4f(uA, ...a, 0); gl.uniform4f(uB, ...b, 0);
    gl.uniform1f(uNeck, neck); gl.uniform1f(uT, t / 1000);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    raf = (Math.abs(target - neck) > .002 || target > 0) ? requestAnimationFrame(draw) : 0;
  };
  const kick = () => { if (!raf) raf = requestAnimationFrame(draw); };
  for (const b of btns) { b.addEventListener('pointerdown', () => { target = 1; kick(); }); }
  el.addEventListener('pointerup', () => { target = 0; kick(); });
  el.addEventListener('pointerleave', () => { target = 0; kick(); });
  new ResizeObserver(() => { size(); kick(); }).observe(el); size(); kick();
  el.__liquid = true;
}
export function initLiquid() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const scan = () => {
    document.querySelectorAll(SEL).forEach(attach);
    document.querySelectorAll('html[data-visual="relevo"] .bar').forEach(attachBar);
    document.querySelectorAll('html[data-visual="relevo"] .qty').forEach(attachPair);
  };
  scan();
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
}
