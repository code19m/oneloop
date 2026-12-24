// @ts-check

/**
 * How attachments and Knowledge show a file's text: rendered Markdown, an
 * HTML page in a frame of its own (html-page.js), or plain text. Originals
 * stay unchanged. Task and epic descriptions use the same Markdown renderer.
 */

import { linkAddress } from '../../app/address.js';
import { UIMotion } from '../../app/motion.js';
import { TASK_KEYS } from '../../app/text-links.js';
import { setTrustedHTML } from '../../app/trusted-types.js';

/** The browser libraries that Markdown previews load on demand, as globals. */
const vendor = /** @type {any} */ (globalThis);

const remote=value=>{try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password;}catch{return false;}};
const embedded=value=>/^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(value||'');
/** The most characters of a page's source that show. */
const SOURCE_LIMIT=200_000;
/** The Preview and Source modes of a `kind` of file. `cut` is what the note says when a part of the file doesn't show. */
function shell(host,kind,cut){
  setTrustedHTML(host,`<div class="html-preview-tools"><div class="seg" role="group" aria-label="${kind} preview mode"><button class="on" aria-pressed="true" data-view-preview>Preview</button><button aria-pressed="false" data-view-source>Source</button></div></div><p class="access-note" data-truncated hidden>${cut} Download the full file.</p><div class="document-preview"></div><pre class="html-source" tabindex="0" hidden></pre>`);
  const tools=host.querySelector('.html-preview-tools');host.closest('.file-dialog')?.querySelector('.file-tools')?.append(tools);
  const view=host.querySelector('.document-preview'),source=host.querySelector('.html-source'),note=host.querySelector('[data-truncated]');
  let onMode=(/** @type {boolean} */ _rendered)=>{};
  const mode=rendered=>{if(view.hidden===!rendered)return;view.hidden=!rendered;source.hidden=rendered;onMode(rendered);UIMotion.fade(rendered?view:source);for(const [key,on]of [['preview',rendered],['source',!rendered]]){const button=tools.querySelector('[data-view-'+key+']');button.classList.toggle('on',on);button.setAttribute('aria-pressed',String(on));}};
  tools.querySelector('[data-view-preview]').onclick=()=>mode(true);tools.querySelector('[data-view-source]').onclick=()=>mode(false);
  return {view,source,note,tools,onMode(callback){onMode=callback;}};
}
// The app's files, as this module's address names them: `/v/<version>/` in a
// release, so the libraries come from the same version.
const assetBase=new URL('../../../',import.meta.url);
const rendererURL=new URL('views/diagram-renderer.html',assetBase);
const markdownAssets=new Map();
let markdownLoad=null;
// Whether Markdown renders at once: the page had its libraries when the first
// file showed, or they have loaded since.
let markdownReady=null;
const ready=()=>markdownReady??=['marked','DOMPurify','markedFootnote','markedAlert'].every(name=>!!vendor[name]);
let mathLoad=null;
// A fence or HTML code that names a language. A run of backticks or tildes is
// read from its first character only, so a long run stays quick.
const needsHighlight=text=>/(?<![`~])[`~]{3,}[^\S\n]*[\w+-]+|<code\b[^<>]*\blanguage-/i.test(text);
// Math is a $$ pair, a math fence, a line of $ that opens or closes a block,
// GitHub's $`…`$, or $…$ on one line between two $ that no backslash escapes,
// closed before a space, punctuation or the end of a run of text, as the math
// extension reads it, also in quotes, lists and tables. Prices and shell
// variables, such as "$5 and $10" or "$HOME", don't load KaTeX. Each check is
// a plain pass over the text or one of its lines, as marked splits them, so
// the time grows with the length of the text, also when it is full of
// escaped dollars.
function needsMath(text){
  const pair=text.indexOf('$$');
  if(pair>=0&&text.indexOf('$$',pair+2)>=0)return true;
  for(const line of text.split(/\r\n?|\n/)){
    if(/(?<!`)`{3,}\s*math\b|(?<!~)~{3,}\s*math\b|^[>*+\-.)\d \t]*\$[ \t]*$/.test(line))return true;
    const tick=line.indexOf('$`');
    if(tick>=0&&line.indexOf('`$',tick+3)>=0)return true;
    for(let at=0,open=-1;at<line.length;at++){
      if(line[at]==='\\'){at++;continue;}
      if(line[at]!=='$')continue;
      if(open>=0&&at>open+1&&(at+1===line.length||/[\s?!.,:？！。，：*_~)\]|]/.test(line[at+1])))return true;
      open=at;
    }
  }
  return false;
}
const readyFor=text=>ready()&&(!needsHighlight(text)||!!vendor.hljs)&&(!needsMath(text)||!!vendor.katex&&!!vendor.markedKatex);

function loadMarkdownAsset(path,globalName){
  if(globalName&&vendor[globalName])return Promise.resolve();
  if(markdownAssets.has(path))return markdownAssets.get(path);
  const promise=new Promise((resolve,reject)=>{
    const style=path.endsWith('.css'),element=/** @type {any} */ (document.createElement(style?'link':'script'));
    const url=new URL(path,assetBase).href;
    if(style){element.rel='stylesheet';element.href=url;}else{element.src=url;element.async=false;}
    const fail=()=>{clearTimeout(timer);element.onload=element.onerror=null;element.remove();reject(new Error('Markdown renderer unavailable'));};
    const timer=setTimeout(fail,30_000);
    element.onload=()=>{
      if(globalName&&!vendor[globalName]){fail();return;}
      clearTimeout(timer);element.onload=element.onerror=null;resolve();
    };
    element.onerror=fail;document.head.append(element);
  });
  markdownAssets.set(path,promise);
  promise.catch(()=>markdownAssets.delete(path));
  return promise;
}

function loadMarkdown(text){
  if(!ready()&&!markdownLoad)markdownLoad=Promise.all([
    loadMarkdownAsset('vendor/marked/marked.js','marked'),
    loadMarkdownAsset('vendor/dompurify/purify.js','DOMPurify'),
    loadMarkdownAsset('styles/markdown-preview.css'),
  ]).then(()=>Promise.all([
    loadMarkdownAsset('vendor/marked-footnote/index.js','markedFootnote'),
    loadMarkdownAsset('vendor/marked-alert/index.js','markedAlert'),
  ])).then(()=>{markdownReady=true;}).catch(error=>{markdownLoad=null;throw error;});
  const groups=[markdownLoad];
  if(needsHighlight(text))groups.push(loadMarkdownAsset('vendor/cdn-assets/highlight.js','hljs'));
  if(needsMath(text)){
    if(!mathLoad)mathLoad=Promise.all([
      markdownLoad,
      loadMarkdownAsset('vendor/katex/katex.min.js','katex'),
      loadMarkdownAsset('vendor/katex/katex.min.css'),
    ]).then(()=>loadMarkdownAsset('vendor/marked-katex-extension/index.js','markedKatex')).catch(error=>{mathLoad=null;throw error;});
    groups.push(mathLoad);
  }
  return Promise.all(groups);
}
// Mermaid draws in its own off-screen document: it writes inline styles and
// HTML strings that this page's security policy refuses.
let renderer=null,diagramSequence=0,diagramQueue=Promise.resolve();
function diagramRenderer(){
  if(!renderer)renderer=new Promise((resolve,reject)=>{
    const frame=document.createElement('iframe');frame.className='diagram-renderer';frame.title='Diagram renderer';frame.tabIndex=-1;frame.inert=true;frame.setAttribute('aria-hidden','true');
    const fail=()=>{clearTimeout(timer);frame.remove();renderer=null;reject(new Error('Diagram renderer unavailable'));};
    // Mermaid is large, so a slow connection gets as long as an upload. A
    // frame whose scripts did not load still fires load, without the renderer.
    const timer=setTimeout(fail,300_000);
    frame.addEventListener('load',()=>{const render=/** @type {any} */ (frame.contentWindow)?.renderDiagram;if(typeof render!=='function'){fail();return;}clearTimeout(timer);resolve(render);},{once:true});
    frame.addEventListener('error',fail,{once:true});
    frame.src=rendererURL.href;document.body.append(frame);
  });
  return renderer;
}
/**
 * A theme token as an opaque color, since a diagram is an image, which can't
 * read the page's tokens. A see-through token shows over `over`.
 * @param {string} name @param {string} [over] @returns {string}
 */
function tokenColor(name,over='--surface-canvas'){
  const probe=document.createElement('i');probe.style.color=`var(${name})`;document.body.append(probe);
  const [r,g,b,a=1]=(getComputedStyle(probe).color.match(/[\d.]+/g)??['0','0','0']).map(Number);probe.remove();
  const base=a<1?(tokenColor(over).match(/[0-9a-f]{2}/g)??['00','00','00']).map(hex=>parseInt(hex,16)):[r,g,b];
  return '#'+[r,g,b].map((channel,index)=>Math.round(channel*a+base[index]*(1-a)).toString(16).padStart(2,'0')).join('');
}
/** Mermaid's settings for the app's colors in the theme that shows. */
function diagramTheme(){
  const raised=tokenColor('--surface-raised'),canvas=tokenColor('--surface-canvas'),border=tokenColor('--line-strong','--surface-raised'),ink=tokenColor('--ink');
  return {theme:'base',themeVariables:{darkMode:document.documentElement.dataset.theme==='dark',background:canvas,primaryColor:raised,secondaryColor:raised,tertiaryColor:canvas,primaryBorderColor:border,secondaryBorderColor:border,tertiaryBorderColor:border,lineColor:tokenColor('--ink-faint'),primaryTextColor:ink,secondaryTextColor:ink,tertiaryTextColor:ink,textColor:ink,edgeLabelBackground:canvas,clusterBkg:raised,clusterBorder:border,dropShadow:'none',useGradient:false}};
}
// What each drawn diagram was drawn from, so a new theme can draw it again.
const diagramSources=new WeakMap();
/**
 * Draw one diagram into its figure, in the app's colors of the current theme.
 * A first drawing that fails shows the source; a new drawing that fails
 * keeps the old one.
 */
function drawDiagram(figure,source,fallback=null){
  diagramQueue=diagramQueue.then(async()=>{
    if(!figure.isConnected)return;
    try{
      const render=await diagramRenderer().catch(()=>null);if(!figure.isConnected)return;
      if(!render){fallback?.('Diagrams could not load. Check your connection.');return;}
      const drawn=await render('attachment-diagram-'+(++diagramSequence),source,{startOnLoad:false,securityLevel:'strict',suppressErrorRendering:true,maxTextSize:50000,maxEdges:500,...diagramTheme(),flowchart:{htmlLabels:false},htmlLabels:false,
        secure:['secure','securityLevel','startOnLoad','maxTextSize','maxEdges','suppressErrorRendering','theme','themeCSS','themeVariables','htmlLabels','flowchart','fontFamily','dompurifyConfig']});
      if(!figure.isConnected)return;
      // The renderer returns sanitized SVG, shown as an image.
      const picture=document.createElement('img');picture.alt='Mermaid diagram';if(drawn.width&&drawn.height){picture.width=drawn.width;picture.height=drawn.height;}picture.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(drawn.svg);figure.replaceChildren(picture);figure.removeAttribute('aria-busy');
      if(fallback)UIMotion.fade(figure);
      diagramSources.set(figure,source);
    }catch{if(figure.isConnected&&fallback)fallback('This diagram could not be rendered. Check its Mermaid syntax.');}
  });
}
// Diagram colors are part of the image, so a theme change, also one that
// follows the device under System, draws the diagrams on the page again.
let followingTheme=false;
function followTheme(){
  if(followingTheme)return;
  followingTheme=true;
  new MutationObserver((records)=>{
    if(records.every(record=>record.oldValue===document.documentElement.dataset.theme))return;
    for(const figure of document.querySelectorAll('figure.markdown-diagram')){const source=diagramSources.get(figure);if(source!==undefined)drawDiagram(figure,source);}
  }).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme'],attributeOldValue:true});
}
function renderDiagrams(article){
  for(const code of article.querySelectorAll('pre code.language-mermaid')){
    const source=code.textContent,pre=code.parentElement,figure=document.createElement('figure');figure.className='markdown-diagram';figure.setAttribute('aria-busy','true');
    const status=document.createElement('span');status.className='markdown-diagram-status';status.textContent='Rendering diagram…';figure.append(status);pre.replaceWith(figure);
    const fallback=message=>{figure.removeAttribute('aria-busy');status.textContent=message;figure.replaceChildren(status,pre);};
    if(source.length>50000){fallback('Diagram is too large to render. Source is shown below.');continue;}
    followTheme();drawDiagram(figure,source,fallback);
  }
}
// Heading anchors follow src/knowledge/markdown.rs (inline_text, slug and
// the headings of sections), so search hits and MCP sections name the
// headings shown here. tests/support/fixtures/heading-anchors.json checks
// both sides; change them together.
const isSpace=c=>/^\p{White_Space}$/u.test(c),isPunctuation=c=>/^[\p{P}\p{S}]$/u.test(c);
const trimSpace=value=>value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu,''),trimEndSpace=value=>value.replace(/\p{White_Space}+$/u,'');
const slug=text=>text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc}\p{White_Space}-]/gu,'').replace(/\p{White_Space}/gu,'-');
/** The start of a heading's source, as the server reads it: the characters that fit in 1 KiB of UTF-8. */
function headingSource(text){
  let bytes=0,end=0;
  for(const c of text){const code=c.codePointAt(0)??0,size=code<0x80?1:code<0x800?2:code<0x10000?3:4;if(bytes+size>1024)break;bytes+=size;end+=c.length;}
  return text.slice(0,end);
}
const ENTITIES={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:'\u00a0'};
/** A character reference at `start`, and its length. */
function entity(chars,start){
  let end=-1;for(let at=start;at<Math.min(chars.length,start+34);at++)if(chars[at]===';'){end=at;break;}
  if(end<0)return null;
  const body=chars.slice(start+1,end).join('');let decoded;
  if(body.startsWith('#')){
    const hex=/^#[xX]/.test(body),digits=body.slice(hex?2:1);
    if(!(hex?/^[0-9a-fA-F]{1,6}$/:/^[0-9]{1,7}$/).test(digits))return null;
    const code=parseInt(digits,hex?16:10);decoded=code===0||code>0x10ffff||(code>=0xd800&&code<=0xdfff)?'\ufffd':String.fromCodePoint(code);
  }else if(Object.hasOwn(ENTITIES,body))decoded=ENTITIES[body];
  else return null;
  return [decoded,end-start+1];
}
const flanking=(next,previous)=>next!==null&&!isSpace(next)&&(!isPunctuation(next)||previous===null||isSpace(previous)||isPunctuation(previous));
/** The text a reader sees in one line of inline Markdown. */
function inlineText(value){
  const chars=Array.from(value),n=chars.length,memo=new Map();
  const next=(from,target)=>{const known=memo.get(target);if(known&&known.start<=from&&(known.found<0||known.found>=from))return known.found;let found=-1;for(let at=from;at<n;at++)if(chars[at]===target){found=at;break;}memo.set(target,{start:from,found});return found;};
  const pieces=[],linkEnds=new Map();let index=0;
  while(index<n){
    if(linkEnds.has(index)){const resume=linkEnds.get(index);linkEnds.delete(index);index=resume;continue;}
    const c=chars[index];
    if(c==='!'&&chars[index+1]==='['){index++;}
    else if(c==='['){const close=next(index+1,']');if(close>=0){let resume=close+1;if(chars[close+1]==='('||chars[close+1]==='['){const end=next(close+2,chars[close+1]==='('?')':']');resume=end<0?n:end+1;}linkEnds.set(close,resume);}else pieces.push(c);index++;}
    else if(c==='<'){const end=next(index+1,'>');if(end>=0&&/^[A-Za-z/]$/.test(chars[index+1]||'')){const inner=chars.slice(index+1,end).join('');if(inner.includes('@')||inner.includes('://'))pieces.push(...Array.from(inner));index=end+1;}else{pieces.push(c);index++;}}
    else if(c==='`')index++;
    else if(c==='~'&&chars[index+1]==='~')index+=2;
    else if(c==='\\'&&/^[!-/:-@[-`{-~]$/.test(chars[index+1]||'')){pieces.push(chars[index+1]);index+=2;}
    else if(c==='&'){const found=entity(chars,index);if(found){pieces.push(found[0]);index+=found[1];}else{pieces.push(c);index++;}}
    else if(c==='*'||c==='_'){
      let length=0;while(chars[index+length]===c)length++;
      const before=index>0?chars[index-1]:null,after=index+length<n?chars[index+length]:null,left=flanking(after,before),right=flanking(before,after);
      pieces.push({mark:c,left:length,open:c==='*'?left:left&&(!right||(before!==null&&isPunctuation(before))),close:c==='*'?right:right&&(!left||(after!==null&&isPunctuation(after)))});index+=length;
    }else{pieces.push(c);index++;}
  }
  // Emphasis marks go when they pair up, nearest opener first; others stay text.
  const openers={'*':[],'_':[]};
  pieces.forEach((piece,at)=>{
    if(typeof piece==='string')return;
    const same=openers[piece.mark],other=openers[piece.mark==='*'?'_':'*'];
    while(piece.close&&same.length){const opener=same[same.length-1],used=Math.min(pieces[opener].left,piece.left);if(!used)break;pieces[opener].left-=used;piece.left-=used;while(other.length&&other[other.length-1]>opener)other.pop();if(!pieces[opener].left)same.pop();}
    if(piece.open&&piece.left)same.push(at);
  });
  return pieces.map(piece=>typeof piece==='string'?piece:piece.mark.repeat(piece.left)).join('').split(/\p{White_Space}+/u).filter(Boolean).join(' ');
}
const indent=line=>{const trimmed=line.replace(/^ +/,'');return line.length-trimmed.length<=3?trimmed:null;};
function opensFence(line){const trimmed=indent(line),marker=trimmed?.[0];if(marker!=='`'&&marker!=='~')return null;let length=0;while(trimmed[length]===marker)length++;return length>=3&&!(marker==='`'&&trimmed.slice(length).includes('`'))?{marker,length}:null;}
function closesFence(line,fence){const trimmed=indent(line);if(trimmed===null)return false;let run=0;while(trimmed[run]===fence.marker)run++;return run>=fence.length&&!trimSpace(trimmed.slice(run));}
function atxHeading(line){
  const trimmed=indent(line);if(trimmed===null)return null;
  let level=0;while(trimmed[level]==='#')level++;
  const rest=trimmed.slice(level);if(level<1||level>6||(rest&&!/^[ \t]/.test(rest)))return null;
  let text=trimSpace(rest);const withoutClosing=text.replace(/#+$/,'');
  if(withoutClosing.length!==text.length&&(!withoutClosing||/[ \t]$/.test(withoutClosing)))text=trimEndSpace(withoutClosing);
  return {level,text:inlineText(headingSource(text))};
}
function setextLevel(line,nextLine){
  const text=indent(line);if(text===null||!trimSpace(text)||/^[#>\-*+|`~<]/.test(text)||(/^[0-9]/.test(text)&&text.includes('. ')))return 0;
  const underline=indent(nextLine);if(underline===null)return 0;const mark=trimEndSpace(underline);
  return /^=+$/.test(mark)?1:/^-+$/.test(mark)?2:0;
}
/** The headings the server indexes, each with its line and anchor. */
function headingAnchors(source){
  /** @type {{level:number,text:string,line:number,anchor?:string,named?:boolean}[]} */
  const headings=[];
  const lines=source.replace(/^\uFEFF/,'').split('\n').map(line=>line.replace(/[\r\n]+$/,''));let fence=null;
  for(let index=0;index<lines.length;){
    const line=lines[index];
    if(fence){if(closesFence(line,fence))fence=null;index++;continue;}
    const opened=opensFence(line);if(opened){fence=opened;index++;continue;}
    const atx=atxHeading(line),setext=atx||index+1>=lines.length?0:setextLevel(line,lines[index+1]);
    const heading=atx||(setext?{level:setext,text:inlineText(headingSource(trimSpace(line)))}:null);
    if(heading)headings.push({...heading,line:index});
    index+=setext?2:1;
  }
  const occurrences=new Map(),used=new Set();
  for(const heading of headings){const base=slug(heading.text);let count=occurrences.get(base)||0,anchor;do{anchor=count?base+'-'+count:base;count++;}while(used.has(anchor));occurrences.set(base,count);used.add(anchor);heading.anchor=anchor;}
  return headings;
}
/**
 * Give rendered headings the server's anchors: top-level headings by their
 * line, headings the renderer nested by their text. Other headings get
 * anchors the server's never use.
 */
function nameHeadings(fragment,source,tokens,nonce){
  const anchors=headingAnchors(source),byLine=new Map(anchors.map(anchor=>[anchor.line,anchor])),taken=new Set(anchors.map(anchor=>anchor.anchor));
  const tokenOf=new Map(),named=new Set();
  fragment.querySelectorAll('[data-md-heading]').forEach(el=>{const [mark,index]=el.getAttribute('data-md-heading').split('-');el.removeAttribute('data-md-heading');if(mark===nonce&&/^H[1-6]$/.test(el.tagName)&&tokens[Number(index)])tokenOf.set(el,tokens[Number(index)]);});
  const headings=[...fragment.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(heading=>!heading.id);
  const name=(heading,anchor)=>{heading.id='md-'+anchor.anchor;anchor.named=true;named.add(heading);};
  for(const heading of headings){const token=tokenOf.get(heading),anchor=token&&byLine.get(token.mdLine);if(anchor&&!anchor.named&&anchor.level===token.depth)name(heading,anchor);}
  const waiting=new Map();
  for(const heading of headings){const token=tokenOf.get(heading);if(named.has(heading)||!token)continue;const key=token.depth+'\n'+inlineText(token.text);if(!waiting.has(key))waiting.set(key,[]);waiting.get(key).push(heading);}
  for(const anchor of anchors){const heading=anchor.named?null:waiting.get(anchor.level+'\n'+anchor.text)?.shift();if(heading)name(heading,anchor);}
  const counts=new Map();
  for(const heading of headings){
    if(named.has(heading))continue;
    const token=tokenOf.get(heading),base=slug(token?inlineText(token.text):heading.textContent||'');
    let count=counts.get(base)||0,id;do{id=count?base+'-'+count:base;count++;}while(taken.has(id));counts.set(base,count);taken.add(id);heading.id='md-'+id;
  }
}
/**
 * What a page adds to the Markdown it shows. Knowledge resolves relative links
 * and images inside its folder. Descriptions break lines where their text
 * does, as GitHub shows an issue, and give the app route of the task keys
 * they link. Attachments add nothing.
 * @typedef {{resolveLink?:(href:string)=>unknown,resolveImage?:(src:string)=>unknown,breaks?:boolean,taskLink?:(key:string)=>unknown}} MarkdownContext
 */

/**
 * Render Markdown with its Preview and Source modes.
 * @param {Element} host @param {{name:string}} file @param {string} text @param {boolean} truncated @param {MarkdownContext} [context]
 */
export function markdownView(host,file,text,truncated,context={}){
  const ui=shell(host,'Markdown','Preview truncated to 200 KB.');ui.source.textContent=text;ui.note.hidden=!truncated;ui.view.classList.add('markdown-scroll');ui.view.tabIndex=0;ui.view.setAttribute('aria-label','Rendered Markdown');
  if(!text.trim()){setTrustedHTML(ui.view,'<p class="preview-unavailable">This file is empty.</p>');return;}
  const show=()=>{if(!renderMarkdown(ui.view,text,context))setTrustedHTML(ui.view,'<p class="preview-unavailable">This Markdown could not be rendered. Use Source or download the file.</p>');};
  if(readyFor(text)){show();return;}
  const load=()=>{
    setTrustedHTML(ui.view,'<p class="preview-unavailable" role="status">Loading Markdown preview…</p>');
    const active=()=>ui.view.isConnected&&!ui.view.closest('[inert],[data-motion-exiting]');
    loadMarkdown(text).then(()=>{if(active())show();}).catch(()=>{
      if(!active())return;
      const notice=document.createElement('div');notice.className='preview-unavailable';notice.setAttribute('role','alert');
      const copy=document.createElement('p');copy.textContent='Markdown preview could not load. Use Source or download the file.';
      const retry=document.createElement('button');retry.type='button';retry.className='btn quiet';retry.textContent='Retry';retry.onclick=load;
      notice.append(copy,retry);ui.view.replaceChildren(notice);
    });
  };
  load();
}

/**
 * Show `text` as rendered Markdown in `view`, without the Preview and Source
 * modes, as descriptions do: at once when the renderer is loaded, otherwise
 * once it loads. Until then, and when it can't load, `view` keeps what it
 * shows. `onLater` runs when the Markdown shows only after that wait.
 * @param {Element} view @param {string} text @param {MarkdownContext} [context] @param {()=>void} [onLater]
 */
export function markdownInto(view,text,context={},onLater=()=>{}){
  if(readyFor(text)){renderMarkdown(view,text,context);return;}
  loadMarkdown(text).then(()=>{if(view.isConnected&&renderMarkdown(view,text,context))onLater();},()=>{});
}

// Text the renderer adds where the source has none: KaTeX's hidden copy of
// each formula, alert titles and the footnotes' heading.
const ADDED_TEXT='.katex-mathml,.markdown-alert-title,.footnotes > .sr-only';
/**
 * Where a spot in Markdown that `root` shows falls in its `source`: `offset`
 * into the text node `node`. The text before it is found in the source piece
 * by piece, in order, so a link's address or a word shown again further on
 * doesn't take its place. Null when the source has the text otherwise, as
 * with a character reference such as `&amp;`.
 * @param {Element} root @param {Node} node @param {number} offset @param {string} source
 */
export function sourcePosition(root,node,offset,source){
  if(node.nodeType!==Node.TEXT_NODE||!root.contains(node)||node.parentElement?.closest(ADDED_TEXT))return null;
  let cursor=0;
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  for(let current=walker.nextNode();current&&current!==node;current=walker.nextNode()){
    if(!current.nodeValue.trim()||current.parentElement?.closest(ADDED_TEXT))continue;
    const found=source.indexOf(current.nodeValue,cursor);
    if(found>=0)cursor=found+current.nodeValue.length;
  }
  const at=source.indexOf(node.nodeValue,cursor);
  return at<0?null:at+offset;
}

/** Link the task keys in the text of `root`, outside links and code, that `taskLink` gives an app route. */
function linkTaskKeys(root,taskLink){
  const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),texts=/** @type {Text[]} */ ([]);
  for(let node=walker.nextNode();node;node=walker.nextNode())if(!node.parentElement?.closest('a,code,pre,kbd,samp'))texts.push(/** @type {Text} */ (node));
  for(const node of texts){
    const text=node.nodeValue,parts=[];let end=0;
    for(const match of text.matchAll(TASK_KEYS)){
      const route=taskLink(match[0]);if(typeof route!=='string'||!route.startsWith('#/'))continue;
      const link=document.createElement('a');link.setAttribute('href',route);link.className='task-key-link';link.textContent=match[0];
      parts.push(text.slice(end,match.index),link);end=match.index+match[0].length;
    }
    if(parts.length)node.replaceWith(...parts,text.slice(end));
  }
}

/**
 * Show `text` as Markdown in `view`, sanitized, and say whether it could: it
 * can't without the renderer, or when the text doesn't parse.
 * @param {Element} view @param {string} text @param {MarkdownContext} context
 */
function renderMarkdown(view,text,context){
  if(!vendor.marked||!vendor.DOMPurify)return false;
  const maths=[];
  const mathPlaceholder=token=>{const index=maths.push({text:token.text,display:!!token.displayMode})-1;return `<${token.displayMode?'div':'span'} data-md-math="${index}"></${token.displayMode?'div':'span'}>`;};
  const breaks=!!context.breaks,parser=new vendor.marked.Marked({gfm:true,breaks,async:false});
  // Mark rendered headings with an unguessable value, so the ids can follow
  // the source's headings and uploaded HTML can't claim one.
  const nonce=Array.from(crypto.getRandomValues(new Uint32Array(2)),part=>part.toString(36)).join(''),headings=[];
  parser.use({
    hooks:{processAllTokens(tokens){let line=0;for(const token of tokens){if(token.type==='heading')token.mdLine=/^ {0,3}#{1,6}(?:[ \t\n]|$)/.test(token.raw)?line:line+token.raw.replace(/\n+$/,'').split('\n').length-2;line+=token.raw.split('\n').length-1;}return tokens;}},
    renderer:{heading(token){const index=headings.push(token)-1;return `<h${token.depth} data-md-heading="${nonce}-${index}">${this.parser.parseInline(token.tokens)}</h${token.depth}>\n`;}},
  });
  if(vendor.markedFootnote)parser.use(vendor.markedFootnote());
  if(vendor.markedAlert)parser.use(vendor.markedAlert());
  if(vendor.markedKatex&&vendor.katex){
    const math=vendor.markedKatex();math.extensions.forEach(extension=>extension.renderer=mathPlaceholder);parser.use(math);
    parser.use({extensions:[{name:'githubInlineMath',level:'inline',start:src=>src.indexOf('$`'),tokenizer(src){const match=/^\$`([^\n]+?)`\$/.exec(src);if(match)return {type:'githubInlineMath',raw:match[0],text:match[1],displayMode:false};},renderer:mathPlaceholder}],renderer:{code(token){if(token.lang?.trim()==='math')return mathPlaceholder({text:token.text,displayMode:true});return false;}}});
  }
  let parsed;
  const source=text.replace(/^\uFEFF/,'');
  try{parsed=parser.parse(source,{gfm:true,breaks,async:false});}catch{return false;}
  const scroll=view.scrollTop;
  const fragment=vendor.DOMPurify.sanitize(parsed,{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{html:true},ADD_TAGS:['svg','path'],ALLOW_DATA_ATTR:false,ADD_ATTR:['viewBox','d','data-md-math','data-md-heading','data-footnote-ref','data-footnote-backref','data-footnotes'],FORBID_TAGS:['style','form','button','textarea','select','audio','video','source','picture','iframe','object','embed'],FORBID_ATTR:['tabindex','style','name','srcset','autofocus','form','formaction','popover','for','popovertarget','popovertargetaction','commandfor','command'],SANITIZE_NAMED_PROPS:true});
  fragment.querySelectorAll('*').forEach(el=>[...el.attributes].forEach(attr=>{if(/^data-(?:action|args)\b/.test(attr.name))el.removeAttribute(attr.name);}));
  // Keep renderer classes, never application chrome supplied by an upload.
  fragment.querySelectorAll('[class]').forEach(el=>{
    const classes=[...el.classList].filter(name=>/^(?:language-[\w-]+|hljs[\w-]*|markdown-alert[\w-]*|task-list-[\w-]+|footnotes|sr-only|octicon[\w-]*)$/.test(name));
    if(classes.length)el.setAttribute('class',classes.join(' '));else el.removeAttribute('class');
  });
  fragment.querySelectorAll('[id]').forEach(el=>{const id=el.id.replace(/^user-content-/,'');if(id.startsWith('footnote-'))el.id='md-'+id;else el.removeAttribute('id');});
  fragment.querySelectorAll('[aria-describedby]').forEach(el=>{const ids=el.getAttribute('aria-describedby').split(/\s+/).filter(id=>id.startsWith('footnote-')).map(id=>'md-'+id);if(ids.length)el.setAttribute('aria-describedby',ids.join(' '));else el.removeAttribute('aria-describedby');});
  nameHeadings(fragment,source,headings,nonce);
  fragment.querySelectorAll('input').forEach(el=>{if(el.type!=='checkbox'){el.remove();return;}el.disabled=true;el.classList.add('task-list-item-checkbox');el.closest('li')?.classList.add('task-list-item');});
  fragment.querySelectorAll('a').forEach(link=>{
    if(link.namespaceURI!=='http://www.w3.org/1999/xhtml'){link.replaceWith(...link.childNodes);return;}
    const href=link.getAttribute('href')||'',route=linkAddress(href);
    if(route){link.setAttribute('href',route);link.removeAttribute('target');}
    else if(href.startsWith('#')){let name=href.slice(1);try{name=decodeURIComponent(name);}catch{}link.setAttribute('href','#md-'+name);link.removeAttribute('target');}
    else if(/^(https?:\/\/|mailto:)/i.test(href)){link.setAttribute('target','_blank');link.setAttribute('rel','noopener noreferrer');}
    else{const resolved=context.resolveLink?.(href);if(typeof resolved==='string'&&resolved.startsWith('#/')){link.setAttribute('href',resolved);link.removeAttribute('target');}else{link.removeAttribute('href');link.title='Relative links need the original project files.';}}
  });
  if(context.taskLink)linkTaskKeys(fragment,context.taskLink);
  fragment.querySelectorAll('img').forEach(img=>{const src=img.getAttribute('src')||'',local=context.resolveImage?.(src);if(typeof local==='string'&&local.startsWith('/api/')){img.setAttribute('src',local);img.loading='lazy';img.onerror=()=>{const label=document.createElement('span');label.className='markdown-image-placeholder';label.textContent=img.alt||'Image unavailable';img.replaceWith(label);};}else if(embedded(src)||remote(src)){img.referrerPolicy='no-referrer';img.loading='lazy';img.onerror=()=>{const label=document.createElement('span');label.className='markdown-image-placeholder';label.textContent=img.alt||'Image unavailable';img.replaceWith(label);};}else{const label=document.createElement('span');label.className='markdown-image-placeholder';label.textContent='Image: '+(img.alt||'attachment')+' (unavailable)';img.replaceWith(label);}});
  fragment.querySelectorAll('pre code').forEach(code=>{const lang=[...code.classList].find(c=>c.startsWith('language-'))?.slice(9);if(vendor.hljs&&lang&&vendor.hljs.getLanguage(lang)){try{setTrustedHTML(code,vendor.hljs.highlight(code.textContent,{language:lang,ignoreIllegals:true}).value);code.classList.add('hljs');}catch{}}});
  // Each block takes its direction, and so its alignment, from its own
  // first letter, as descriptions and comments do. A list or table takes
  // one direction for all of its items, which sets the side its bullets
  // and columns start from. A direction the file sets stays.
  fragment.querySelectorAll('p,h1,h2,h3,h4,h5,h6,summary,ul,ol,dl,table').forEach(el=>{if(!el.hasAttribute('dir')&&!el.parentElement?.closest('ul,ol,dl,table'))el.setAttribute('dir','auto');});
  const article=document.createElement('article');article.className='markdown-body';article.append(fragment);
  // In-document links, such as a table of contents, footnotes and their back
  // links, bring their target to the top, as a page's anchors do: in the box
  // that shows the article, and in the page around it.
  article.addEventListener('click',event=>{const href=/** @type {Element} */ (event.target).closest('a')?.getAttribute('href');if(!href?.startsWith('#md-'))return;event.preventDefault();const target=/** @type {HTMLElement|undefined} */ ([...article.querySelectorAll('[id]')].find(el=>el.id===href.slice(1)));if(!target)return;target.scrollIntoView({block:'start',behavior:UIMotion.reduced()?'auto':'smooth'});target.tabIndex=-1;target.focus({preventScroll:true});});
  view.replaceChildren(article);view.scrollTop=scroll;
  article.querySelectorAll('[data-md-math]').forEach((/** @type {HTMLElement} */ el)=>{const expression=maths[Number(el.dataset.mdMath)];el.removeAttribute('data-md-math');if(!expression||!vendor.katex)return;el.className=expression.display?'markdown-math-block':'markdown-math-inline';if(expression.text.length>10000){el.textContent=expression.text;return;}try{vendor.katex.render(expression.text,el,{displayMode:expression.display,throwOnError:false,trust:false,maxExpand:1000,maxSize:20,strict:'ignore',output:'htmlAndMathml',macros:{}});}catch{el.textContent=expression.text;}});
  renderDiagrams(article);
  return true;
}
/**
 * Show an HTML page (html-page.js) with its Preview and Source modes. The page
 * runs on behind its source, so it comes back as it was left. `readSource`
 * reads the source once someone asks for it, and a `fresh` one after a reload.
 * @param {Element} host @param {{name:string,size:number,htmlPreviewUrl?:string|null}} file
 * @param {{readSource:(fresh:boolean)=>Promise<string>,takesFocus?:()=>boolean,onEscape?:()=>void,notify:(text:string)=>void}} app
 */
export function htmlView(host,file,{readSource,...app}){
  const {name,htmlPreviewUrl}=file,ui=shell(host,'HTML','Source truncated to 200,000 characters.');
  // Preserve existing selectors used by callers and checks.
  ui.tools.querySelector('[data-view-preview]').setAttribute('data-html-rendered','');ui.tools.querySelector('[data-view-source]').setAttribute('data-html-source','');
  const restart=document.createElement('button');restart.className='btn icon';restart.type='button';restart.title='Reload preview';restart.setAttribute('aria-label','Reload preview');setTrustedHTML(restart,'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7"/></svg>');restart.setAttribute('data-html-restart','');restart.hidden=!htmlPreviewUrl;ui.tools.append(restart);
  const unavailable=()=>setTrustedHTML(ui.view,'<p class="preview-unavailable">Preview unavailable. Download the original file.</p>');
  // Only the server's preview address shows the page, under its sandbox policy.
  // The browser keeps the page and checks it with the server when it opens
  // again; **Reload preview** asks for a new copy.
  const start=async(reload=false)=>{
    if(!htmlPreviewUrl){unavailable();return;}
    setTrustedHTML(ui.view,'<p class="preview-unavailable" role="status">Loading preview…</p>');
    try{
      const {showPage}=await import('./html-page.js');
      // Another Reload may have come first.
      if(ui.view.isConnected&&!ui.view.querySelector('iframe'))showPage(ui.view,{name,htmlPreviewUrl},{...app,restart:start},reload);
    }catch{if(ui.view.isConnected)unavailable();}
  };
  let fresh=false,cut=false,reading=/** @type {Promise<string>|null} */ (null);
  // The preview shows the whole page, so the note about a cut source shows only beside that.
  const showNote=()=>{ui.note.hidden=ui.source.hidden||!cut;};
  const showSource=async()=>{
    if(reading)return;
    const read=reading=readSource(fresh);ui.source.textContent='Loading source…';
    try{
      const text=await read;if(read!==reading)return;
      ui.source.textContent=text.slice(0,SOURCE_LIMIT);cut=Math.max(file.size,text.length)>SOURCE_LIMIT;showNote();
    }catch{if(read===reading){reading=null;ui.source.textContent='Source unavailable. Download the original file.';}}
  };
  ui.onMode(rendered=>{restart.hidden=!rendered||!htmlPreviewUrl;if(!rendered)showSource();showNote();});
  restart.onclick=()=>{fresh=true;reading=null;start(true);};start();
}

/** Plain text, with JSON indented when the whole file is present. */
export function textView(host,file,value,truncated){
  host.replaceChildren();let shown=value;
  if(String(file.name).toLowerCase().endsWith('.json')&&!truncated){try{shown=JSON.stringify(JSON.parse(value),null,2);}catch{}}
  const pre=document.createElement('pre');pre.className='file-source-text';pre.tabIndex=0;pre.textContent=shown;host.append(pre);
  if(truncated){const note=document.createElement('p');note.className='access-note';note.textContent='Preview truncated to 200 KB. Download the full file.';host.prepend(note);}
}
