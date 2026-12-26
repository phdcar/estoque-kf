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
  if (!gl) { cv.remove(); el.__liquid = true; return; }   // sem WebGL: fica o desenho de CSS, e não tenta de novo
  const rec = { el, cv, gl }; live.add(rec);
  // o navegador tomou o contexto de volta: sai o canvas e fica o botão de CSS (nunca um retângulo vazio)
  cv.addEventListener('webglcontextlost', () => { live.delete(rec); cv.remove(); });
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
    if (!live.has(rec)) { raf = 0; return; }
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
// Cada botão líquido usa um contexto WebGL, e o navegador só mantém alguns por página (o Safari do iPhone, 16).
// Por isso o líquido fica só nos botões principais, com teto, e o contexto é devolvido quando o botão sai da tela.
// A barra de nível e a quantidade das listas são de CSS puro: funcionam em qualquer lista, no claro e no escuro.
const MAX_LIVE = 6;
const live = new Set();
function release(rec) {
  live.delete(rec);
  try { rec.gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* já perdido */ }
  rec.cv.remove();
}
export function initLiquid() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const scan = () => {
    for (const rec of [...live]) if (!rec.el.isConnected) release(rec);
    for (const el of document.querySelectorAll(SEL)) { if (live.size >= MAX_LIVE) break; attach(el); }
  };
  scan();
  new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
}
