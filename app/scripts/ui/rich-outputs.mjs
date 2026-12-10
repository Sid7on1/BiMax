import {build} from 'esbuild';
import puppeteer from 'puppeteer-core';
import {mkdtempSync,writeFileSync,readFileSync,mkdirSync,rmSync,readdirSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {chromeExecutable} from './harness.mjs';
const root=path.resolve(import.meta.dirname,'../../..'),scratch=mkdtempSync(path.join(tmpdir(),'bimax-rich-ui-')),evidence=process.env.BIMAX_OUTPUT_UI_EVIDENCE_DIR || path.join(root,'docs/product-reset/evidence/2026-10-19-rich-outputs');mkdirSync(evidence,{recursive:true});
await build({entryPoints:[path.join(import.meta.dirname,'rich-outputs-probe.tsx')],bundle:true,outfile:path.join(scratch,'probe.js'),format:'iife',platform:'browser',loader:{'.woff2':'file','.woff':'file','.ttf':'file'},define:{'process.env.NODE_ENV':'"production"'}});
const css=readdirSync(path.join(root,'app/out/renderer/assets')).find(n=>n.startsWith('index-')&&n.endsWith('.css'));
writeFileSync(path.join(scratch,'app.css'),readFileSync(path.join(root,'app/out/renderer/assets',css)));
writeFileSync(path.join(scratch,'index.html'),`<!doctype html><html class="theme-starlight"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'self';script-src 'self';style-src 'self' 'unsafe-inline';img-src 'self' data:;font-src 'self' data:;connect-src 'none'"><link rel="stylesheet" href="app.css"><link rel="stylesheet" href="probe.css"><style>body{background:#f7f7f5;color:#282823;font:13px system-ui}#root{display:grid;grid-template-columns:1fr 1fr;gap:24px;padding:24px}#workspace{height:850px;min-width:0}#answer{min-width:0}</style><div id="root"></div><script src="probe.js"></script>`);
const server=createServer((req,res)=>{try{const p=path.join(scratch,req.url==='/'?'index.html':decodeURIComponent(req.url).split('?')[0]);res.setHeader('Content-Type',p.endsWith('.js')?'text/javascript':p.endsWith('.css')?'text/css':p.endsWith('.woff2')?'font/woff2':'text/html');res.end(readFileSync(p));}catch{res.writeHead(404).end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;const report={checks:[],errors:[],requests:[]};const check=(name,value)=>{assert.equal(value,true,name);report.checks.push(name);};
try{
 browser=await puppeteer.launch({executablePath:chromeExecutable(),headless:true,args:['--force-prefers-reduced-motion']});const page=await browser.newPage();await page.setViewport({width:1440,height:1000});page.on('pageerror',e=>report.errors.push(e.message));page.on('request',r=>{if(r.url().includes('tracking.invalid'))report.requests.push(r.url());});
 const openOutput=async title=>{
   if(await page.$('.output-back')) await page.click('.output-back');
   await page.waitForSelector('.output-catalog button');
   await page.evaluate(title=>[...document.querySelectorAll('.output-catalog button')].find(button=>button.textContent.includes(title)).click(),title);
 };
 const url=`http://127.0.0.1:${server.address().port}`;await page.goto(url);await page.waitForSelector('#answer .katex');
 check('GFM table and footnotes render',await page.evaluate(()=>!!document.querySelector('#answer table')&&!!document.querySelector('#answer a[href*="fn-"]')));
 check('math renders',await page.$('#answer .katex')!==null);
 check('raw HTML is literal; tracking image never loads',await page.evaluate(()=>!window.compromised&&!document.querySelector('#answer img')&&document.querySelector('#answer').textContent.includes('<script>'))&&report.requests.length===0);
 await page.click('#answer button.md-path');check('file links retain host action',await page.evaluate(()=>window.pathOpened===true));
 await page.waitForSelector('#answer [data-streamdown=code-block-body] span[style]',{timeout:10000});check('code highlighting resolves under the trusted renderer CSP',true);
 await page.waitForSelector('#answer .classic-keep-output');await page.evaluate(()=>[...document.querySelectorAll('#answer .classic-keep-output')].find(n=>n.textContent==='Save as artifact').click());check('kept code uses exact parser bytes',await page.evaluate(()=>window.kept.at(-1).content==='const exact = "α 👋";\n'));
 report.copyButtons=await page.$$eval('#answer button',nodes=>nodes.map(n=>({title:n.title,label:n.getAttribute('aria-label'),text:n.textContent})));
 const copySelector='#answer button[title="Copy Code"]';if(await page.$(copySelector)){await page.click(copySelector);await new Promise(r=>setTimeout(r,50));report.copied=await page.evaluate(()=>window.copied);check('Copy preserves code bytes',await page.evaluate(()=>window.copied.at(-1)==='const exact = "α 👋";\n'));}
 const stable=await page.evaluate(async()=>{window.probe.render('Completed **block**.\n\nGrowing ',true);const node=document.querySelector('#answer p');const range=document.createRange();range.selectNodeContents(node);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);for(let i=1;i<=20;i++){window.probe.render('Completed **block**.\n\nGrowing '+('α 👋 '.repeat(i)),true);await new Promise(requestAnimationFrame);}return {same:node===document.querySelector('#answer p'),selection:selection.toString()};});check('completed DOM and selection remain stable during streaming',stable.same&&stable.selection==='Completed block.');
 await page.evaluate(()=>window.probe.render('```mermaid\ngraph TD\n A-->B',true));await new Promise(r=>setTimeout(r,300));check('unfinished Mermaid fence does not render a diagram',await page.$('#answer svg .node')===null);
 await page.evaluate(()=>window.probe.render('**partial',true));check('partial markdown remains readable',await page.$eval('#answer',n=>n.textContent.includes('partial')));
 await page.evaluate(()=>window.probe.render('```mermaid\ngraph TD\n A-->B\n```'));await page.waitForSelector('#answer svg .node',{timeout:20000});check('completed Mermaid renders',true);
 await page.evaluate(()=>window.probe.render('```mermaid\nthis is broken :::\n```'));await new Promise(r=>setTimeout(r,1000));check('malformed diagram retains fallback',await page.$eval('#answer',n=>n.textContent.length>0));
 await page.click('.output-catalog button');await page.waitForSelector('.output-table');await page.click('.output-table th:nth-child(2) button');check('table sorts without model call',await page.$eval('.output-table tbody tr:first-child td:nth-child(2)',n=>n.textContent==='Alpha'));
 await page.click('.output-table tbody tr:first-child input');await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Ask about selected rows').click());check('selected row goes to draft with exact output version',await page.evaluate(()=>window.followups.at(-1).includes('table-v1')&&window.followups.at(-1).includes('Alpha')));
 await openOutput('Revenue');await page.waitForSelector('.output-chart svg',{timeout:20000});check('chart runs under CSP without unsafe-eval',true);
 const before=await page.$eval('.output-chart svg',n=>n.outerHTML);await page.$eval('.output-chart input[type=range]',el=>{el.value='4';el.dispatchEvent(new Event('input',{bubbles:true}));});await new Promise(r=>setTimeout(r,100));check('Vega slider changes chart locally',await page.$eval('.output-chart svg',n=>n.outerHTML)!==before);
 const linkedBefore=await page.$eval('.output-chart svg',n=>n.outerHTML);await page.click('.output-table tbody input');await new Promise(r=>setTimeout(r,100));check('linked table selection filters the chart',await page.$eval('.output-chart svg',n=>n.outerHTML)!==linkedBefore);
 await openOutput('Editable');await page.waitForSelector('.tiptap');check('document editor drops scripts/media',await page.evaluate(()=>!window.compromised&&!document.querySelector('.tiptap img')&&!document.querySelector('.tiptap script')));
 await page.focus('.tiptap');await page.keyboard.press('End');await page.keyboard.type(' Edited.');await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Save version').click());await page.waitForFunction(()=>document.querySelector('select[aria-label="Saved version"]').options.length===2);check('document edit commits a new version',true);
 await page.click('.output-options summary');await page.click('.output-options button::-p-text(Compare)');await page.waitForSelector('.output-compare pre');check('comparison retains original and edited bytes',await page.$eval('.output-compare',n=>n.textContent.includes('Original report.')&&n.textContent.includes('Edited.')));
 await page.reload();await openOutput('Editable');await page.waitForSelector('.tiptap');check('saved exact version reopens after renderer reload',await page.$eval('.tiptap',n=>n.textContent.includes('Edited.')));
 await page.screenshot({path:path.join(evidence,'workspace.png'),fullPage:true});
 await openOutput('Quarterly');await page.waitForSelector('.output-table');await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Source').click());await page.waitForSelector('.cm-content');await page.focus('.cm-content');await page.keyboard.down('Meta');await page.keyboard.press('KeyA');await page.keyboard.up('Meta');await page.keyboard.type('{invalid');await page.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Preview').click());check('malformed JSON draft has a readable fallback',await page.$eval('.output-preview',n=>n.textContent.includes('Source remains available')));
 check('no unhandled browser exceptions',report.errors.length===0);
}catch(error){report.failure=String(error);process.exitCode=1;}finally{writeFileSync(path.join(evidence,'renderer.json'),JSON.stringify(report,null,2));await browser?.close();await new Promise(r=>server.close(r));rmSync(scratch,{recursive:true,force:true});console.log(JSON.stringify(report));}
