/* global Event, Image, console, dispatchEvent, document, getComputedStyle, innerHeight, innerWidth, process, requestAnimationFrame, scrollTo, scrollY, setTimeout, window */
import { build } from 'esbuild';
import { checkBrowser } from './ui/check-browser.mjs';
import assert from 'node:assert/strict';
import { readFileSync,writeFileSync,mkdtempSync,rmSync,mkdirSync,existsSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { mobileLink } from './mobile.integration.mjs';
const app=path.resolve(import.meta.dirname,'..');
const artifact=JSON.parse(readFileSync(path.join(mobileLink().mobileRoot,'apps/mobile/generated/chat-renderer.json'),'utf8'));
const scratch=mkdtempSync(path.join(tmpdir(),'bimax-render-parity-'));
const output=process.env.BIMAX_PARITY_EVIDENCE || path.join(scratch,'evidence');mkdirSync(output,{recursive:true});
const result=await build({entryPoints:[path.join(import.meta.dirname,'fixtures/mobile-renderer.tsx')],outfile:path.join(scratch,'desktop.js'),bundle:true,format:'iife',platform:'browser',loader:{'.woff2':'dataurl','.woff':'dataurl','.ttf':'dataurl'},define:{'process.env.NODE_ENV':'"production"'}});
const builtHtml=path.join(app,'out/renderer/index.html');
let compiledStyles='';
if(existsSync(builtHtml)){
 const href=readFileSync(builtHtml,'utf8').match(/href="\.\/(assets\/index-[^"]+\.css)"/);
 if(href)compiledStyles=readFileSync(path.join(app,'out/renderer',href[1]),'utf8').replace(/@font-face\s*\{[^}]*\}/g,'');
}
// Source-only linked copies have no built renderer. Compile the same
// stylesheet in memory so the virtual list has its real scroll viewport.
if (!compiledStyles) {
  const [{build: viteBuild}, {default: tailwind}] = await Promise.all([import('vite'),import('@tailwindcss/vite')]);
  const styles = path.join(app,'src/renderer/src/styles.css');
  const bundle = await viteBuild({
    root: path.dirname(styles), configFile:false, envFile:false, publicDir:false,
    plugins:[tailwind()], logLevel:'error',
    build:{write:false,rollupOptions:{input:styles}},
  });
  compiledStyles = [bundle].flat().flatMap(b=>b.output)
    .filter(asset=>asset.type==='asset' && asset.fileName.endsWith('.css'))
    .map(asset=>asset.source).join('\n').replace(/@font-face\s*\{[^}]*\}/g,'');
  assert.ok(compiledStyles, 'Desktop renderer CSS was not built');
}
writeFileSync(path.join(scratch,'desktop-compiled.css'),compiledStyles);
const theme=artifact.html.match(/<style>([\s\S]*?)<\/style>/)[1];
writeFileSync(path.join(scratch,'index.html'),`<!doctype html><html class="theme-moonlight"><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${theme}</style><link rel="stylesheet" href="desktop.css"><link rel="stylesheet" href="desktop-compiled.css"></head><body><div id="root"></div><script src="desktop.js"></script></body></html>`);
const server=createServer((req,res)=>{try{const file=path.join(scratch,req.url==='/'?'index.html':req.url.slice(1));res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(readFileSync(file));}catch{res.writeHead(404).end();}});await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;const report={compiledDesktopStyles:!!compiledStyles,checks:[],errors:[],requests:[],blocked:[],hash:artifact.hash};
const check=(name,value)=>{assert.ok(value,name);report.checks.push(name);console.log("PASS "+name);};
try {
 browser=await checkBrowser(scratch);
 const phone=await browser.newPage();await phone.setViewport({width:390,height:844,deviceScaleFactor:2});
 phone.on('pageerror',e=>report.errors.push(e.message));phone.on('requestfailed',r=>report.blocked.push({url:r.url(),error:r.failure()?.errorText}));phone.on('request',r=>{if(/^https?:/.test(r.url()) && !r.failure()) report.requests.push(r.url());});
 const bridge=[];
 await phone.exposeFunction('nativeMessage',async raw=>{
  const m=JSON.parse(raw);bridge.push(m);
  if(m.type==='plugin'){
   const p=artifact.plugins[m.name];await phone.evaluate(({p,nonce})=>{const s=document.createElement('style');s.textContent=p.css;document.head.appendChild(s);const j=document.createElement('script');j.nonce=nonce;j.textContent=p.js;document.body.appendChild(j);},{p,nonce:artifact.nonce});
  } else if(m.type==='copy') await phone.evaluate(id=>window.BimaxTranscript.copyResult(id,true),m.id);
 });
 await phone.evaluate(()=>{window.ReactNativeWebView={postMessage:raw=>window.nativeMessage(raw)};});
 await phone.setContent(artifact.html);await phone.waitForFunction(()=>window.BimaxTranscript);
 const text='# Shared answer\n\n**Bold**, *italic*, ~~removed~~ and `inline`.\n\n- [x] Done\n- Nested **list**\n\n> A quotation\n\n| Item | Value |\n| --- | --- |\n| Exact | α |\n\n$$x^2+1$$\n\n```ts\nconst exact = "α 📱";\n```\n\n```mermaid\ngraph TD\n A-->B\n```\n\n<script>window.compromised=true</script>\n\n![tracking](https://tracking.invalid/pixel)\n\n[unsafe](javascript:alert(1)) [safe](https://example.com)';
 const render=async(t,streaming=false)=>phone.evaluate(({t,streaming})=>window.BimaxTranscript.update({key:'selected',messages:[{id:'m',role:'assistant',content:t,streaming}]}),{t,streaming});
 await render(text);await phone.waitForSelector('.katex');await phone.waitForSelector('pre code .hljs-keyword');await phone.waitForSelector('svg .node',{timeout:20000});
 report.structure=await phone.evaluate(()=>({table:!!document.querySelector('table'),strong:!!document.querySelector('strong'),del:!!document.querySelector('del'),li:!!document.querySelector('li'),html:document.querySelector('article').innerHTML.slice(0,2800)}));
 check('phone renders classic GFM, Highlight.js, KaTeX and Mermaid offline',await phone.evaluate(()=>!!document.querySelector('table')&&!!document.querySelector('strong')&&!!document.querySelector('del')&&!!document.querySelector('li')));
 check('raw HTML remains literal and remote images do not load',await phone.evaluate(()=>!window.compromised&&!document.querySelector('img')&&document.body.textContent.includes('<script>'))&&report.requests.length===0);
 check('unsafe links have no navigation target',await phone.evaluate(()=>![...document.querySelectorAll('a')].some(a=>/^javascript:/i.test(a.href))));
 check('phone cannot access Desktop bridge or keep-output actions',await phone.evaluate(()=>!window.bimax&&![...document.querySelectorAll('button')].some(b=>b.textContent==='Keep output')));
 await phone.click('button[title="Copy code"]');await phone.waitForSelector('button[aria-label="Copy code"][title="Copied"]');
 check('native Copy receives exact code bytes',bridge.some(m=>m.type==='copy'&&m.text==='const exact = "α 📱";'));
 await phone.click('a[href="https://example.com"]');
 check('HTTP links require native bridge confirmation and never navigate',bridge.some(m=>m.type==='link'&&m.url==='https://example.com/')&&phone.url()==='about:blank');
 const desktop=await browser.newPage();await desktop.setViewport({width:390,height:844});await desktop.goto(browser.fixtureURL ?? `http://127.0.0.1:${server.address().port}`);await desktop.evaluate(t=>window.renderMarkdown(t),text);await desktop.waitForSelector('.katex');await desktop.waitForSelector('pre code .hljs-keyword');
 const snapshot=page=>page.evaluate(()=>['h3','strong','table','td','pre code'].map(s=>{const n=document.querySelector(s),c=getComputedStyle(n);return {tag:n.tagName,text:n.textContent,font:c.fontSize,lineHeight:c.lineHeight,color:c.color,fontFamily:c.fontFamily};}));
 assert.deepEqual(await snapshot(phone),await snapshot(desktop));check('phone and actual Desktop Markdown match structure, bytes, font, size, line spacing and colors',true);
 await desktop.evaluate(()=>{window.kept=[];window.bimax={clipboard:{writeText:async text=>{window.desktopCopied=text;return true;}}};window.addEventListener('bimax:keep-output',event=>{const d=event.detail;window.kept.push({key:d.key,content:d.content,language:d.language});d.complete();});});
 await desktop.evaluate(()=>document.querySelector('button[title="Copy code"]').click());await desktop.waitForFunction(()=>window.desktopCopied==='const exact = "α 📱";');
 await desktop.evaluate(()=>document.querySelector('.classic-keep-output').click());await desktop.waitForFunction(()=>document.querySelector('.classic-keep-output').textContent==='Saved');
 check('classic Desktop code Copy and Keep output preserve exact code/language, with duplicate save disabled',await desktop.evaluate(()=>window.kept.length===1&&window.kept[0].content==='const exact = "α 📱";'&&window.kept[0].language==='ts'&&document.querySelector('.classic-keep-output').disabled));
 await phone.screenshot({path:path.join(output,'phone-rich-chat.png'),fullPage:true});
 await phone.bringToFront();
 await render('Completed **block**.\n\nGrowing ',true);await phone.waitForFunction(()=>document.querySelector('p')?.textContent==='Completed block.');
 const stable=await phone.evaluate(async()=>{const node=document.querySelector('p');for(let i=1;i<=4;i++){window.BimaxTranscript.update({key:'selected',messages:[{id:'m',role:'assistant',content:'Completed **block**.\n\nGrowing '+('α '.repeat(i)),streaming:true}]});await new Promise(requestAnimationFrame);}return node===document.querySelector('p');});check('completed blocks retain DOM identity during streaming',stable);
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'selected',index:0,id:'m',content:{append:'Pushed live delta'},streaming:true}));
 await phone.waitForFunction(()=>document.body.textContent.includes('Pushed live delta'));check('actual shared renderer applies incremental streaming patches',true);
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'selected',from:0,tail:[{id:'retry-message',role:'assistant',content:'Failed reply'}],failedId:'retry-message'}));
 await phone.waitForSelector('article[data-message-id="retry-message"]');await phone.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent==='Retry').click());
 check('changed-tail patch exposes Retry through the narrow bridge',bridge.some(m=>m.type==='retry'));
 await render('```mermaid\ngraph TD\n A-->B',true);await new Promise(r=>setTimeout(r,200));check('incomplete diagram remains readable without speculative SVG',!await phone.$('svg .node'));
 await phone.evaluate(()=>{window.csp=[];document.addEventListener('securitypolicyviolation',e=>window.csp.push({directive:e.violatedDirective,blocked:e.blockedURI}));});
 await phone.evaluate(()=>new Promise(resolve=>{const i=new Image();i.onerror=()=>resolve(null);i.src='https://tracking.invalid/csp';document.body.appendChild(i);const s=document.createElement('script');s.textContent='window.badScript=true';document.body.appendChild(s);}));
 check('CSP blocks non-nonce scripts and network requests',await phone.evaluate(()=>!window.badScript)&&await phone.evaluate(()=>window.csp.some(e=>e.directive==='img-src')&&window.csp.some(e=>e.directive==='script-src-elem')));
 const row={id:'parity-user',role:'user',content:'**Shared bubble** with `code`.'};
 await phone.evaluate(row=>window.BimaxTranscript.update({key:'row-parity',messages:[row]}),row);await desktop.evaluate(row=>window.renderMessage(row),row);await phone.waitForSelector('.conversation-user-bubble');await desktop.waitForSelector('.conversation-user-bubble');
 const bubble=page=>page.evaluate(()=>{const n=document.querySelector('.conversation-user-bubble'),c=getComputedStyle(n);return {html:n.innerHTML,padding:c.padding,borderRadius:c.borderRadius,background:c.backgroundColor,maxWidth:c.maxWidth};});
 assert.deepEqual(await bubble(phone),await bubble(desktop));check('phone and Desktop use the same message component and user bubble structure/styles',true);
 console.log('Reasoning stage: updating views');const thought={id:'thought-parity',role:'assistant',content:'Answer',reasoning:'Actual reasoning only.'};await phone.evaluate(row=>window.BimaxTranscript.update({key:'row-parity',messages:[row]}),thought);await desktop.evaluate(row=>window.renderMessage(row),thought);console.log('Reasoning stage: awaiting phone');await phone.waitForSelector('.conversation-thought-toggle',{timeout:5000});console.log('Reasoning stage: awaiting Desktop');await desktop.waitForSelector('.conversation-thought-toggle',{timeout:5000});console.log('Opening shared reasoning controls');await phone.evaluate(()=>document.querySelector('.conversation-thought-toggle').click());await desktop.evaluate(()=>document.querySelector('.conversation-thought-toggle').click());await phone.waitForSelector('.conversation-thought-content');await desktop.waitForSelector('.conversation-thought-content');
 const reasoning=page=>page.$eval('.conversation-thought-content',n=>({text:n.textContent,font:getComputedStyle(n).fontSize,whiteSpace:getComputedStyle(n).whiteSpace,border:getComputedStyle(n).borderRadius}));assert.deepEqual(await reasoning(phone),await reasoning(desktop));check('reasoning disclosure and text layout use one shared Desktop/phone implementation',true);
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'thinking-test',messages:[{id:'busy',role:'assistant',content:'',reasoning:'Real streamed reasoning',streaming:true,status:'Waiting for your decision'}]}));await desktop.evaluate(()=>window.renderThinking({thinking:'Real streamed reasoning',status:'Waiting for your decision'}));await phone.waitForSelector('.thinking-verb');await desktop.waitForSelector('.thinking-verb');
 const indicator=page=>page.evaluate(()=>({reasoning:document.querySelector('.thinking-tail').textContent,status:document.querySelector('.thinking-status').textContent,animation:getComputedStyle(document.querySelector('.thinking-verb')).animationName}));assert.deepEqual(await indicator(phone),await indicator(desktop));check('phone uses actual Desktop generation words, reasoning tail, status and shimmer',true);
 await phone.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Hide thinking').click());await phone.waitForFunction(()=>!document.querySelector('.thinking-tail'));await phone.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Show thinking').click());await phone.waitForSelector('.thinking-tail');check('live reasoning can be hidden and shown with the same Desktop control',true);
 const verbs=await desktop.evaluate(()=>window.thinkingVerbs);await phone.waitForFunction(words=>words.includes(document.querySelector('.thinking-verb').textContent.replace(/…$/,'')),{},verbs);const word=await phone.$eval('.thinking-verb',n=>n.textContent);await phone.waitForFunction(({word,verbs})=>{const t=document.querySelector('.thinking-verb').textContent;return t!==word&&verbs.includes(t.replace(/…$/,''));},{timeout:5000},{word,verbs});check('Desktop generation words rotate on the phone while waiting for an answer',true);
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'thinking-test',messages:[{id:'busy',role:'assistant',content:'',reasoning:'loop'.repeat(70),streaming:true}]}));await phone.waitForFunction(()=>document.body.textContent.includes('reasoning started repeating'));check('same Desktop guard hides degenerate reasoning rather than printing token loops',true);
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'thinking-test',messages:[{id:'busy',role:'assistant',content:'The real answer',streaming:true}]}));await phone.waitForFunction(()=>!document.querySelector('.thinking-verb'));check('generation indicator gives way to streamed answer text',true);
 await phone.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);await phone.evaluate(()=>window.BimaxTranscript.update({key:'quiet-thinking',messages:[{id:'new-busy',role:'assistant',content:'',streaming:true}]}));await phone.waitForSelector('.thinking-verb');check('phone thinking display honors system Reduce Motion',await phone.$eval('.thinking-verb',n=>getComputedStyle(n).animationName)==='none');
 await phone.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'no-preference'}]);
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'preferences',preferences:{reduceMotion:true,showThinking:false,followReplies:false},messages:[{id:'pref-busy',role:'assistant',content:'',reasoning:'Available private thought',streaming:true}]}));
 await phone.waitForSelector('.thinking-verb');await phone.waitForFunction(()=>document.documentElement.hasAttribute('data-reduce-motion'));
 const steady=await phone.$eval('.thinking-verb',n=>n.textContent);await new Promise(r=>setTimeout(r,2850));
 check('app Reduce motion stops generation-word rotation and shimmer even with system motion enabled',await phone.$eval('.thinking-verb',n=>n.textContent)===steady&&await phone.$eval('.thinking-verb',n=>getComputedStyle(n).animationName)==='none');
 check('thinking-detail setting hides live reasoning while preserving the working indicator',!await phone.$('.thinking-tail')&&!!await phone.$('[role=status]'));
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'preferences',from:1,tail:[],preferences:{reduceMotion:false,showThinking:true,followReplies:false}}));
 await phone.waitForSelector('.thinking-tail');check('preference-only patches restore available reasoning and re-enable motion live',await phone.$eval('.thinking-tail',n=>n.textContent)==='Available private thought'&&await phone.evaluate(()=>!document.documentElement.hasAttribute('data-reduce-motion')));
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'preferences',preferences:{reduceMotion:false,showThinking:false,followReplies:false},messages:[{id:'done',role:'assistant',content:'Saved answer',reasoning:'Available private thought'}]}));
 await phone.waitForFunction(()=>document.body.textContent.includes('Saved answer'));check('hidden thinking does not remove completed answers or expose reasoning disclosures',!await phone.$('.conversation-thought-toggle'));
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'scroll-test',preferences:{reduceMotion:true,showThinking:true,followReplies:false},messages:Array.from({length:70},(_,i)=>({id:'long-'+i,role:'assistant',content:'A full saved reply '+i+'\n\n'+'Details '.repeat(30)}))}));
 await phone.waitForFunction(()=>document.documentElement.scrollHeight>innerHeight*3);
 await phone.evaluate(()=>scrollTo(0,0));await phone.waitForFunction(()=>scrollY===0);
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'scroll-test',index:69,id:'long-69',content:{append:'A newly streamed reply'},preferences:{reduceMotion:true,showThinking:true,followReplies:false}}));
 await phone.waitForFunction(()=>document.body.textContent.includes('A newly streamed reply'));await new Promise(r=>setTimeout(r,80));
 check('Follow new replies off preserves reading position during a long live conversation',await phone.evaluate(()=>scrollY===0));
 await phone.evaluate(()=>{scrollTo(0,document.documentElement.scrollHeight);dispatchEvent(new Event('scroll'));window.BimaxTranscript.patch({key:'scroll-test',index:69,id:'long-69',content:{append:'\n\n'+ 'New content '.repeat(100)},preferences:{reduceMotion:true,showThinking:true,followReplies:true}});});
 await phone.waitForFunction(()=>scrollY+innerHeight>=document.documentElement.scrollHeight-3);check('Follow new replies on tracks the bottom after the reader returns there',true);
 await phone.evaluate(()=>document.querySelectorAll('img').forEach(n=>n.remove()));
 await phone.setViewport({width:390,height:844});
 const canvasText='Readable **shared canvas**.\n\nA response with room to read.\n\n| Project | State |\n| --- | --- |\n| Bimax | Ready |\n\n```ts\nconst fullWidth = "A long code line stays inside its own horizontal scroller";\n```';
 await phone.evaluate(text=>window.BimaxTranscript.update({key:'canvas-sizes',preferences:{reduceMotion:true,showThinking:true,followReplies:false,textSize:'comfortable'},messages:[{id:'canvas',role:'assistant',content:text}]}),canvasText);
 await phone.waitForSelector('.md p');
 check('classic code keeps one compact Copy control and a single scrolling frame',await phone.evaluate(()=>document.querySelectorAll('[aria-label="Copy code"]').length===1&&getComputedStyle(document.querySelector('pre')).overflowX==='auto'&&document.querySelectorAll('pre').length===1));
 const comfortable=await phone.$eval('.md',n=>parseFloat(getComputedStyle(n).fontSize));assert.equal(comfortable,17);
 await phone.screenshot({path:path.join(output,'phone-canvas-comfortable.png'),fullPage:true});
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'canvas-sizes',from:1,tail:[],preferences:{reduceMotion:true,showThinking:true,followReplies:false,textSize:'large'}}));
 await phone.waitForFunction(()=>getComputedStyle(document.querySelector('.md')).fontSize==='19px');
 check('phone canvas supports actual comfortable 17px and large 19px reading sizes through preference-only patches',true);
 await phone.setViewport({width:320,height:740});await phone.evaluate(()=>new Promise(requestAnimationFrame));
 check('larger phone canvas keeps long code and tables inside the viewport at 320px',await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 await phone.screenshot({path:path.join(output,'phone-canvas-large-narrow.png'),fullPage:true});
 await desktop.bringToFront();await desktop.setViewport({width:1280,height:900});await desktop.addStyleTag({content:'.canvas-fixture>[data-chat-transcript]{flex:1;min-height:0}.canvas-fixture .h-full{height:100%}.canvas-fixture .px-4{padding-inline:16px}'});
 await desktop.evaluate(text=>window.renderDesktopCanvas(text),canvasText);await desktop.waitForSelector('[data-message-id="live-response"]');
 const geometry=()=>{const n=document.querySelector('.conversation-message'),rect=n.getBoundingClientRect();return{x:rect.x,width:rect.width,font:getComputedStyle(n.querySelector('.md')).fontSize};};
 const during=await desktop.evaluate(geometry);report.canvasState=await desktop.evaluate(()=>window.finishDesktopCanvas());await desktop.screenshot({path:path.join(output,'desktop-canvas-finishing.png'),fullPage:true});await desktop.waitForSelector('[data-message-id="finished-canvas"]',{timeout:5000});const after=await desktop.evaluate(geometry);
 assert.deepEqual(after,during);assert.equal(after.width,720);assert.equal(after.font,'13.5px');
 check('actual Desktop Transcript keeps the 720px chat column and 13.5px message layout while streaming and after completion',true);
 await desktop.screenshot({path:path.join(output,'desktop-canvas.png'),fullPage:true});
 await phone.bringToFront();
 await render('A [reference][later].',true);await phone.waitForFunction(()=>document.body.textContent.includes('[reference]'));
 await render('A [reference][later].\n\n[later]: https://example.com/reference',true);await phone.waitForSelector('a[href="https://example.com/reference"]');check('appending a reference definition re-parses earlier inline tokens correctly',true);
 await phone.evaluate(()=>window.BimaxTranscript.update({key:'bounded-history',messages:Array.from({length:2000},(_,i)=>({id:'bounded-'+i,role:'assistant',content:'Canonical message '+i}))}));
 await phone.waitForSelector('article[data-message-id="bounded-1999"]');
 // Count in the page so Puppeteer does not resolve eighty remote handles at once.
 check('two thousand saved messages mount at most eighty renderer trees',await phone.evaluate(()=>document.querySelectorAll('article').length)===80);
 await phone.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Earlier messages').click());await phone.waitForSelector('article[data-message-id="bounded-1840"]');
 await phone.evaluate(()=>window.BimaxTranscript.patch({key:'bounded-history',index:1999,id:'bounded-1999',content:{append:' exact streamed tail'}}));
 check('earlier page remains mounted during a live tail update',!!await phone.$('article[data-message-id="bounded-1840"]'));
 await phone.evaluate(()=>[...document.querySelectorAll('button')].find(n=>n.textContent==='Latest messages').click());await phone.waitForFunction(()=>document.body.textContent.includes('Canonical message 1999 exact streamed tail'));
 check('paging retains the exact canonical streamed tail without another history request',await phone.evaluate(()=>document.querySelectorAll('article').length)===80);
 check('no browser exceptions',report.errors.length===0);
} catch(e){report.failure=String(e);process.exitCode=1;} finally {writeFileSync(path.join(output,'renderer.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));await browser?.close();await new Promise(r=>server.close(r));rmSync(scratch,{recursive:true,force:true});}
