// Self-check: a healthy fixture site must pass all seven checks, and one with all seven bugs must fail all seven.
// Run from a folder that has Playwright: node <skill>/scripts/test.mjs
import assert from 'node:assert';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const BG = { '/': '#ffffff', '/a': '#ffd84d', '/b': '#141414', '/c': '#cfe8ff' };
const page = (at, bad) => `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>t</title><style>
body{margin:0;font:20px sans-serif;background:${BG[at]};color:${at === '/b' ? '#fff' : '#111'}}
header{position:fixed;top:0;left:0;right:0;height:60px;z-index:5;color:#111} header[data-theme=night]{color:#fff} header a{color:inherit;margin:20px}
section{min-height:900px;padding:90px 20px} [data-theme=night]:not(header){background:#141414;color:#fff} [data-theme=day]:not(header){background:#fff;color:#111}
h1{font-size:60px;margin:0;overflow:hidden;height:70px} h1 span{display:block;transform:translateY(${bad ? '46px' : '110%'})}
#curtain{position:fixed;inset:0;z-index:9;visibility:hidden}
.late{opacity:0} .pill{position:relative;z-index:0;display:inline-block;padding:9px;color:#fff} .pill::before{content:'';position:absolute;inset:0;z-index:-1;background:#111}</style></head><body>
<div style="position:absolute;visibility:hidden"><a href="/a">closed menu copy</a></div><header data-theme="day">${Object.keys(BG).map((u) => `<a href="${u}">page ${u}</a>`).join('')}<a href="/#work">work</a></header><div id="curtain"></div>
<main><section data-theme="${at === '/b' ? 'night' : 'day'}" style="background:${BG[at]}"><h1><span>Big jumpy type</span></h1><p class="${bad ? 'late' : ''}" id="lead">${'The largest text on the first phone screen. '.repeat(12)}</p></section>
<section data-theme="night"><h2>Night</h2><div data-theme="day" style="width:200px">nested card</div></section>
<section data-theme="day" id="work"><h2>Work</h2><span class="pill">Filled by a pseudo-element</span><p class="late" id="reveal">Revealed on scroll</p></section><section data-theme="day"><p>End</p></section></main>
<script>
const bad=${bad}, BG=${JSON.stringify(BG)};
${bad ? "localStorage.getItem('x');" : "try{localStorage.getItem('x')}catch{}"}
const hd=document.querySelector('header');
const paint=()=>{ if(bad) return; hd.style.visibility='hidden'; const s=document.elementFromPoint(innerWidth/2,30)?.closest('section'); hd.style.visibility=''; if(s) hd.dataset.theme=s.dataset.theme; };
addEventListener('scroll',paint); paint();
if(!bad&&document.referrer){ document.documentElement.dataset.theme='leftover'; Promise.reject(new DOMException('The play() request was interrupted by a new load request.','AbortError')); }
setTimeout(()=>{document.querySelector('h1 span').animate([{transform:getComputedStyle(document.querySelector('h1 span')).transform},{transform:'none'}],{duration:500,fill:'forwards'})},900);
if(bad&&document.referrer&&location.pathname==='/c'){ document.querySelector('#work h2').style.opacity=0; document.title='stale'; setTimeout(()=>{throw new Error('only after click')},50); }
if(bad) setTimeout(()=>{lead.style.opacity=1},3500);
else new IntersectionObserver((e)=>e.forEach((x)=>{if(x.isIntersecting) x.target.style.opacity=1})).observe(reveal);
if(bad&&location.hash) addEventListener('load',()=>setTimeout(()=>scrollTo(0,0),300));
document.querySelectorAll('a').forEach((a)=>a.addEventListener('click',(e)=>{ const u=new URL(a.href);
 e.preventDefault(); curtain.style.background=BG[u.pathname]; curtain.style.visibility='visible'; if(bad&&u.pathname==='/a') return; setTimeout(()=>{ if(u.pathname===location.pathname) curtain.style.visibility='hidden'; location.href=a.href; },300); }));
addEventListener('pageshow',()=>{curtain.style.visibility='hidden'});
</script></body></html>`;

async function run(bad) {
  const srv = http.createServer((q, r) => { const u = q.url.split('?')[0]; r.writeHead(BG[u] ? 200 : 404, { 'content-type': 'text/html' }); r.end(BG[u] ? page(u, bad) : ''); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'audit.mjs'), `http://127.0.0.1:${srv.address().port}/`, '--out', path.join(os.tmpdir(), 'works-on-refresh-test')]);
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const code = await new Promise((ok) => child.on('close', ok)); srv.close();
  return { code, out, status: [...out.matchAll(/^(PASS|FAIL|SKIP)/gm)].map((m) => m[1]) };
}
const [good, broken] = await Promise.all([run(false), run(true)]);
assert.deepEqual(good.status, Array(7).fill('PASS'), `healthy site:\n${good.out}`); assert.equal(good.code, 0);
assert(!good.out.includes('could not click'), good.out); assert(good.out.includes('page theme "leftover"'), good.out);
assert.deepEqual(broken.status, Array(7).fill('FAIL'), `broken site:\n${broken.out}`); assert.equal(broken.code, 1);
for (const m of ['invisible after the click, but shows on refresh: "Work"', 'tab title is "stale"', 'errors only after the click: only after click']) assert(broken.out.includes(m), `missed: ${m}\n${broken.out}`);
console.log(broken.out + '\nok: healthy site passes 7/7, broken site fails 7/7');
