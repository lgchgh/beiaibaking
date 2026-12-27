'use strict';
// Fetch only publisher hosts already configured by the editor. Never send API keys or cookies.
const https=require('node:https');
const DAY=86400000;
function safe(value,domains,base){
  try{
    const u=new URL(value,base);
    if(u.protocol!=='https:'||u.username||u.password||u.port||u.href.length>1200||
       !domains.includes(u.hostname.replace(/^www\./,'')))return null;
    u.hash='';return u.href;
  }catch{return null;}
}
function request(url){
  return new Promise((resolve,reject)=>{
    const fail=()=>reject(Error('transport'));
    const req=https.get(url,{signal:AbortSignal.timeout(8500),headers:{Accept:'text/html,application/xhtml+xml','User-Agent':'BeiaiBaking/1.0 (editorial source lookup)'}},res=>{
      res.on('error',fail);
      if([301,302,303,307,308].includes(res.statusCode)){resolve({location:res.headers.location});res.destroy();return;}
      if(res.statusCode!==200||!/html/i.test(res.headers['content-type']||'')){reject(Error(res.statusCode===200?'unsupported_content_type':'http_'+res.statusCode));res.destroy();return;}
      let size=0;const chunks=[];
      res.on('data',b=>{size+=b.length;if(size>2500000){reject(Error('too_large'));res.destroy();}else chunks.push(b);});
      res.on('end',()=>resolve({html:Buffer.concat(chunks).toString('utf8')}));
    });req.on('error',fail);
  });
}
const clean=s=>String(s||'').replace(/<[^>]{1,3000}>/g,' ').replace(/&(?:nbsp|#160);/gi,' ').replace(/&amp;/gi,'&').replace(/&#39;|&apos;/gi,"'").replace(/&quot;/gi,'"').replace(/&deg;/gi,'°').replace(/\s+/g,' ').trim();
const attr=(s,k)=>s.match(new RegExp('(?:^|\\s)'+k+'\\s*=\\s*(["\'])(.*?)\\1','i'))?.[2]||'';
function nodes(html){
  const out=[];
  function visit(x,d=0){
    if(!x||typeof x!=='object'||d>8||out.length>200)return;
    if(Array.isArray(x)){x.forEach(t=>visit(t,d+1));return;}
    out.push(x);for(const key of ['@graph','mainEntity','mainEntityOfPage'])visit(x[key],d+1);
  }
  for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)){
    if(/ld\+json/i.test(m[1]))try{visit(JSON.parse(m[2]));}catch{}
  }
  return out;
}
function steps(x,d=0){
  if(!x||d>8)return [];
  if(Array.isArray(x))return x.flatMap(t=>steps(t,d+1));
  if(typeof x==='string')return [clean(x)];
  return [...(x.itemListElement&&x.name?[clean(x.name)+':']:[]),...steps(x.itemListElement||x.text||x.item,d+1)];
}
function complete(method,title=""){
  if(!method||/\.\.\.|…|read more|continue reading/i.test(method))return false;
  const heat=/\b(?:bake|baking for|roast)\b/i.exec(method);
  if(!heat&&/tiramisu|no[- ]bake/i.test(title)){
    return /\b(?:whisk|beat|fold|combine|mix)\b/i.test(method)&&/\b(?:layer|spread|assemble|pour)\b/i.test(method)&&
      /\b(?:chill|refrigerate|freeze)\b.{0,90}(?:overnight|\d+\s*(?:minutes?|hours?))/i.test(method);
  }
  if(!heat||!/(?:\d{3}\s*°?\s*(?:[FC]\b|degrees)|\d{3}\s*°)/i.test(method))return false;
  const tail=method.slice(heat.index);
  return /\d+\s*(?:min(?:ute)?s?|hours?|hrs?)\b/i.test(tail)&&
    /\b(cool|cooling|serve|transfer|invert|unmold|remove|rack|golden|set|done|toothpick)\b/i.test(tail)&&
    /\b(mix|whisk|fold|beat|knead|combine|stir|cream|add|rub|melt)\b/i.test(method);
}
function day(x){
  const s=String(x||'').match(/^\d{4}-\d\d-\d\d/)?.[0];
  return s&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s?s:null;
}
function extract(html,url,type,asOf,options={}){
  const data=nodes(html);
  const main=html.replace(/<(script|style|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
  const article=main.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1];
  const heading=clean(main.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
  if(type==='recipe'){
    const recipes=data.filter(x=>[].concat(x['@type']).includes('Recipe'));
    if(recipes.length>1)return null;
    const r=recipes[0];
    if(r){
      const list=steps(r.recipeIngredient),method=steps(r.recipeInstructions).join('\n');
      if(list.length>=3&&complete(method,r.name||heading)){
        const content='Ingredients:\n'+list.join('\n')+'\nMethod:\n'+method;
        if(content.length<=15000)return {url,title:clean(r.name)||heading,content,format:'Recipe JSON-LD',published_date:day(r.datePublished)};
      }
    }
    if((main.match(/<article\b/gi)||[]).length>1)return null;
    const text=clean((article||main.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]||'').replace(/<\/(?:h[3-6]|li)>/gi,' | '));
    const body=text.match(/\bIngredients\b(.{30,5000}?)\b(?:Method|Instructions|Directions|Preparation)\b(.{150,10000})/i);
    if(body&&body[0].length<10000&&heading){
      const method=body[2].split(/\b(?:reviews|comments|related recipes|nutrition facts|more recipes)\b/i)[0];
      if(complete(method,heading))return {url,title:heading,content:'Ingredients '+body[1]+' Method '+method,format:'HTML recipe',published_date:null};
    }
    return null;
  }
  return newsExtract(html,url,asOf,options,data);
}
// Parse the document tree once so nested content and sidebar cards are not
// mistaken for independent main articles. No external runtime dependencies.
function newsTree(html){
  const root={tag:'root',attrs:'',children:[],parent:null},stack=[root];
  const input=html.replace(/<!--[^]*?-->|<(script|style|template|noscript)\b[^>]*>[^]*?<\/\1\s*>/gi,' ');
  const tokens=/<\/?[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'">])*?>|<![^>]*>|[^<]+|</gi;
  const voids=new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
  let count=0;
  for(const m of input.matchAll(tokens)){
    if(++count>120000)return null;
    const token=m[0],tag=token.match(/^<(\/?)([\w:-]+)/);
    if(!tag){if(!/^<!/.test(token))stack.at(-1).children.push(token);continue;}
    const name=tag[2].toLowerCase();
    if(tag[1]){
      for(let i=stack.length-1;i>0;i--)if(stack[i].tag===name){stack.length=i;break;}
      continue;
    }
    // Common optional closing tags.
    if(['p','li','dt','dd'].includes(name)&&stack.at(-1).tag===name)stack.pop();
    if(stack.at(-1).tag==='p'&&/^(div|section|article|h[1-6]|ul|ol|p)$/.test(name))stack.pop();
    const node={tag:name,attrs:token.slice(tag[0].length,-1),children:[],parent:stack.at(-1)};
    node.parent.children.push(node);
    if(!voids.has(name)&&!token.endsWith('/>')){
      if(stack.length>180)return null;
      stack.push(node);
    }
  }
  return root;
}
const marker=n=>[attr(n.attrs,'class'),attr(n.attrs,'id'),attr(n.attrs,'role'),attr(n.attrs,'aria-label')].join(' ').toLowerCase();
const excluded=n=>/^(aside|nav|footer|form|button)$/.test(n.tag)||/(?:^|[\s_-])(?:related|recommended|recommendations|sidebar|comments|newsletter|social-share|share-buttons|advertisement|breadcrumb|more-stories|read-next|post-navigation|article-list|news-list|teaser|promo|cookie|menu)(?:[\s_-]|$)/.test(marker(n));
function walk(n,fn,skip=true){
  if(typeof n==='string')return;
  if(skip&&excluded(n))return;
  fn(n);
  for(const ch of n.children)walk(ch,fn,skip);
}
function select(n,test,skip=true){const out=[];walk(n,x=>{if(test(x))out.push(x)},skip);return out;}
function nodeText(n,skip=true){
  if(typeof n==='string')return n;
  if(skip&&excluded(n))return '';
  return n.children.map(ch=>nodeText(ch,skip)).join(' ');
}
const txt=n=>clean(nodeText(n)).replace(/&#(x[0-9a-f]+|[0-9]+);/gi,(m,v)=>{const c=v[0].toLowerCase()==='x'?parseInt(v.slice(1),16):Number(v);return c>0&&c<=0x10ffff?String.fromCodePoint(c):m;}).replace(/&(eacute|egrave|ecirc|agrave|ucirc|ocirc|ccedil|iuml);/gi,(m,v)=>({eacute:'é',egrave:'è',ecirc:'ê',agrave:'à',ucirc:'û',ocirc:'ô',ccedil:'ç',iuml:'ï'}[v.toLowerCase()]));
const normalizedTitle=s=>clean(s).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
function sameTitle(a,b){
  const x=normalizedTitle(a),y=normalizedTitle(b);
  return !!x&&!!y&&(x===y||Math.min(x.length,y.length)>=16&&(x.startsWith(y)||y.startsWith(x)));
}
function samePage(a,b){
  try{const x=new URL(a,b),y=new URL(b);return x.hostname.replace(/^www\./,'')===y.hostname.replace(/^www\./,'')&&x.pathname.replace(/\/$/,'')===y.pathname.replace(/\/$/,'')&&x.search===y.search;}catch{return false;}
}
const listingTitle=s=>/^(news|latest news|press releases?|actualités|media cent(er|re)|newsroom|blog|articles|news and events|toutes les actualités)$/i.test(clean(s));
const explicitBody=n=>/\barticlebody\b/i.test(attr(n.attrs,'itemprop'))||/(?:^|\s)(?:article[-_]?(?:body|content|text)|entry-content|post-content|post-body|story-body|story-content|news-content|field--name-body|field-name-body|body-content|article__body|content-article|node__content)(?:\s|$)/.test(marker(n));
const dateValue=v=>day(v)||localDate(v);
function newsExtract(html,url,asOf,options,data){
  const reject=reason=>{options.reason=reason;return null;};
  const root=newsTree(html);
  if(!root)return reject('document_structure_limit');
  const metas=select(root,n=>n.tag==='meta',false);
  const metaValue=keys=>metas.filter(n=>keys.includes((attr(n.attrs,'property')||attr(n.attrs,'itemprop')||attr(n.attrs,'name')).toLowerCase())).map(n=>attr(n.attrs,'content')).filter(Boolean);
  const h1s=select(root,n=>n.tag==='h1').map(n=>({n,title:txt(n)})).filter(x=>x.title&&!listingTitle(x.title));
  const generic=select(root,n=>n.tag==='h1').some(n=>listingTitle(txt(n)));
  const og=metaValue(['og:title'])[0]||'';
  const rows=data.filter(x=>[].concat(x['@type']).some(t=>['Article','NewsArticle','BlogPosting','ReportageNewsArticle'].includes(t)));
  const identity=x=>[x.url,x['@id'],typeof x.mainEntityOfPage==='string'?x.mainEntityOfPage:x.mainEntityOfPage?.['@id']].filter(a=>typeof a==='string');
  const byUrl=rows.filter(x=>identity(x).some(a=>samePage(a,url)));
  const byTitle=rows.filter(x=>h1s.some(h=>sameTitle(h.title,x.headline||x.name))&&(!identity(x).length||identity(x).some(a=>samePage(a,url))));
  const matching=byUrl.length?byUrl:byTitle;
  // Several schema objects for one headline are common. Distinct same-page
  // headlines or conflicting publication dates are not resolved by guessing.
  if(matching.some(x=>!sameTitle(x.headline||x.name,matching[0].headline||matching[0].name)))return reject('ambiguous_primary_metadata');
  const unique=matching.length?matching:(!h1s.length&&!generic&&rows.length===1&&(!identity(rows[0]).length||identity(rows[0]).some(a=>samePage(a,url)))?rows:[]);
  const story=unique.find(x=>clean(x.articleBody).length>=500)||unique[0]||{};
  const matchHeading=h1s.filter(h=>sameTitle(h.title,story.headline||story.name||og));
  const chosen=matchHeading.length===1?matchHeading[0]:h1s.length===1?h1s[0]:null;
  const title=chosen?.title||clean(story.headline||story.name);
  if(!title||listingTitle(title)||generic&&!chosen)return reject('listing_or_no_title');
  if(h1s.length>1&&!chosen)return reject('multiple_stories');
  if(chosen&&story.headline&&!sameTitle(chosen.title,story.headline))return reject('primary_title_conflict');
  let scope=null;
  if(chosen){
    for(let n=chosen.n.parent;n;n=n.parent){
      if(n.tag==='article'||/\b(?:article|newsarticle|blogposting)\b/i.test(attr(n.attrs,'itemtype'))){scope=n;break;}
      if(n.tag==='main'||attr(n.attrs,'role')==='main'){scope=n;break;}
    }
  }
  const articles=select(root,n=>n.tag==='article');
  if(!scope&&articles.length===1&&(!chosen||select(articles[0],n=>n.tag==='h1').some(n=>sameTitle(txt(n),title))))scope=articles[0];
  // Use a body explicitly marked by the publisher if the title is outside it.
  const bodies=select(scope||root,explicitBody).filter(n=>!select(n,x=>x!==n&&explicitBody(x)).length);
  const paragraphs=n=>select(n,x=>x.tag==='p').filter(p=>!select(p,x=>x.tag==='a').length||txt(p).length>txt({children:select(p,x=>x.tag==='a'),tag:'div',attrs:''}).length+20).map(txt).filter(Boolean);
  let body=null;
  if(bodies.length===1)body=bodies[0];
  else if(bodies.length>1)return reject('ambiguous_article_body');
  else if(scope){
    const nested=select(scope,x=>x.tag==='article'&&x!==scope);
    if(nested.length)return reject('multiple_stories');
    body=scope;
  }
  if(body&&select(body,n=>n.tag==='article'&&n!==body).length)return reject('multiple_stories');
  // A body containing multiple distinct article headlines is a listing.
  if(body&&select(body,n=>n.tag==='h1').some(n=>!sameTitle(txt(n),title)))return reject('multiple_stories');
  if(body&&!explicitBody(body)&&select(body,n=>/^h[2-4]$/.test(n.tag)&&select(n,x=>x.tag==='a').length>0).length>=3)return reject('listing_link_headlines');
  if(!body&&!story.articleBody)return reject('missing_primary_body');
  if(!chosen&&!unique.length)return reject('missing_primary_identity');
  const paras=body?paragraphs(body):[];
  const bodyText=paras.join('\n'),structured=clean(story.articleBody);
  const min=/[ぁ-んァ-ン一-龯가-힣]/.test(title+bodyText+structured)?180:500;
  const content=structured.length>=min?structured:bodyText;
  if(content.length<min||content.length>18000||/showing \d+|\d+ of \d+ results|read more|lire la suite|leggi tutto|continue reading|(?:\.\.\.|…)\s*$/im.test(content))return reject('incomplete_or_mixed_body');
  // Prefer publisher publication metadata, never modified dates or a URL date.
  const structuredDates=unique.map(x=>dateValue(x.datePublished)).filter(Boolean);
  const publishedMeta=metaValue(['article:published_time','datepublished','pubdate','parsely-pub-date','dc.date.issued','citation_publication_date','date_published']).map(dateValue).filter(Boolean);
  const high=[...new Set([...structuredDates,...publishedMeta])];
  if(high.length>1)return reject('conflicting_publication_date');
  let date=high[0],dateSource=structuredDates.length?'schema_datePublished':'publication_metadata';
  if(!date){
    // Only inspect scoped publication fields, not arbitrary dates in article text.
    let area=scope||body;
    if(!scope&&body&&chosen){
      for(let n=body.parent;n&&n.tag!=='root'&&n.tag!=='body';n=n.parent){
        if(select(n,x=>x===chosen.n).length&&select(n,x=>x.tag==='h1').length===1&&select(n,x=>x.tag==='article').length<=1){area=n;break;}
      }
    }
    const candidates=area?select(area,n=>/(?:^|[\s_-])(?:published|date-published|publish-date|publication-date|datepublished|pubdate|entry-date|post-date|article-date|article__date|news-date|date-display-single|field--name-created|field-name-created|field--name-field-date|posted-on)(?:[\s_-]|$)/i.test(marker(n)+' '+attr(n.attrs,'itemprop'))&&!/updated|modified/i.test(marker(n)+' '+attr(n.attrs,'itemprop'))):[];
    const dates=candidates.map(n=>dateValue(attr(n.attrs,'datetime')||attr(n.attrs,'content')||txt(n))||select(n,x=>x.tag==='time').map(x=>dateValue(attr(x.attrs,'datetime')||txt(x))).find(Boolean)).filter(Boolean);
    if(!dates.length&&area){
      // Plain <time> immediately before the正文 is common on news sites.
      // Accept only a single date before the first paragraph, outside excluded blocks.
      for(const n of select(area,x=>x.tag==='time'||x.tag==='p'||(/^(span|div)$/.test(x.tag)&&/(?:^|\s)(?:date|article__date|article-date|post-date)(?:\s|$)/.test(marker(x))))){
        if(n.tag==='p')break;
        if(!/updated|modified|event/i.test(marker(n)+' '+attr(n.attrs,'itemprop'))){const d=dateValue(attr(n.attrs,'datetime')||txt(n));if(d)dates.push(d);}
      }
    }
    if(new Set(dates).size>1)return reject('conflicting_publication_date');
    date=dates[0];dateSource='scoped_visible_publication_date';
  }
  if(!date)return reject('missing_publication_date');
  const age=(Date.parse(asOf)-Date.parse(date))/DAY;
  if(!Number.isFinite(age)||age<0||age>(options.allowOlder?60:30))return reject('outside_publication_window');
  if(!baking.test(title+' '+content))return reject('off_topic');
  if(age>30&&!upcoming(content,options.scheduled||asOf))return reject('older_without_upcoming_event');
  return {title,url,content,published_date:date,date_source:dateSource,format:structured.length>=min?'dated article JSON-LD':'dated article HTML',extended:age>30};
}
const baking=/bak(?:e|ing)|pastr|bread|chocolate|p[âa]tiss|croissant|confection|dough|cake|boulang|galette|chocolat|pasticcer|panific|cioccolat|gelato|sigep|製菓|製パン|パン職人|洋菓子|ケーキ|제빵|제과|베이커리/i;
const months='jan january janvier gennaio|feb february fevrier febbraio|mar march mars marzo|apr april avril aprile|may mai maggio|jun june juin giugno|jul july juillet luglio|aug august aout agosto|sep september septembre settembre|oct october octobre ottobre|nov november novembre novembre|dec december decembre dicembre'.split('|');
function localDate(value){
  const s=String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  const iso=s.normalize('NFC').match(/(20\d\d)[年년./-]\s*(\d{1,2})[月월./-]\s*(\d{1,2})(?!\d)/);
  const m=s.match(/\b(?:(\d{1,2})\s+([a-z]+)|([a-z]+)\s+(\d{1,2})),?\s+(20\d\d)\b/);
  if(!iso&&!m)return null;
  const [y,mo,d]=iso?iso.slice(1):[m[5],months.findIndex(x=>x.split(' ').includes(m[2]||m[3]))+1,m[1]||m[4]];
  return day([y,String(mo).padStart(2,'0'),String(d).padStart(2,'0')].join('-'));
}
function upcoming(text,planned){
  return text.split(/[.!?\n。]/).some(line=>{
    if(!/will (?:take place|be held|run|host)|scheduled for|se tiendra|aura lieu|si terrà|開催予定|개최 예정/i.test(line))return false;
    const date=localDate(line);
    return date&&date>=planned;
  });
}
const trade=/^https:\/\/(?:www\.)?(?:bakingbusiness.com|bakemag.com|britishbaker.co.uk|pastryartsmag.com|lejournaldupatissier.com)\//i;
const navigation=/\/(?:tag|category|page|search|take-action|sponsorships-and-exhibits|membership|contact|privacy|jobs|careers|landings)(?:[/?]|$)/i;
const words=t=>[...new Set(String(t||'').toLowerCase().match(/[\p{L}\d]{4,}/gu)||[])].filter(w=>!['news','press','release','official','with','from','media','center','latest','page','association','announcement','industry','baking'].includes(w));
function overlap(a,b){
  const tokens=new Set(words(b));
  return words(a).filter(k=>tokens.has(k)).length;
}
function matches(a,b,direct=false){
  const years=t=>String(t).match(/\b20\d\d\b/g)||[];
  if(years(a).length&&years(b).length&&!years(a).some(y=>years(b).includes(y)))return false;
  const common=overlap(a,b);
  return common>=Math.min(2,words(a).length)||(direct&&!years(a).length&&words(b).length===1&&common===1);
}
function links(html,url,domains,type,focus){
  const found=[];
  const body=html.replace(/<(script|style|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1>/gi,' ');
  for(const m of body.matchAll(/<a\b([^>]{1,2000})>([\s\S]{1,1500}?)<\/a>/gi)){
    const href=attr(m[1],'href').replace(/&amp;/g,'&');
    const next=href&&safe(href,domains,url),label=clean(m[2])||attr(m[1],'title');
    if(!next||next===url||navigation.test(next)||new URL(next).pathname==='/'||label.length<6)continue;
    if(type==='recipe'?!/recipe|instructions/i.test(label):!baking.test(label)&&!/convention|registration|awards|championship|competition|concours|concorso|press release/i.test(label))continue;
    if(focus&&!matches(focus,label)&&!/^press release$/i.test(label))continue;
    found.push({url:next,title:label.slice(0,160),focus:focus||label});
    if(found.length>=40)break;
  }
  return found;
}
async function recover({type,leads,domains,asOf,scheduled,query='',allowOlder=false,report,accept=()=>true,search,read=request,budget=6}){
  const seen=new Set(),trace=report.original_sources ||= [];
  const sorted=items=>[...items].sort((a,b)=>Number(trade.test(a.url))-Number(trade.test(b.url))||overlap(query,b.title)-overlap(query,a.title));
  const queue=sorted(leads);
  let best=null,hint,researched=false,n=0,hops=0;
  while(n<budget&&hops++<48){
    if(type==='news'&&search&&!researched&&(n>=3||!queue.length)&&hint){
      researched=true;
      try{
        const hits=await search(hint.slice(0,150)+' official press release');
        queue.unshift(...sorted(hits?.sources||[]).map(x=>({...x,focus:hint})));
      }catch{trace.push({type,status:'followup_search_failed'});}
    }
    if(!queue.length)break;
    const item=queue.shift();
    let url=safe(String(item.url).replace(/^http:/i,'https:'),domains);
    if(!url||seen.has(url)||navigation.test(url))continue;
    if(!hint&&item.title)hint=item.title;
    const specific=item.content?.split(/[|\n]|\.{3}|…/).map(x=>x.trim()).find(x=>x.length<140&&/opens registration|announces|remporte|wins|registration opens/i.test(x));
    const focus=item.focus||(type==='news'&&words(item.title).length>=3?item.title:type==='news'&&specific?specific:'');
    if(focus&&words(hint).length<2)hint=focus;
    let log;
    try{
      for(let redirects=0;;redirects++){
        if(seen.has(url)){if(log)log.status='redirect_loop_or_duplicate';break;}
        seen.add(url);
        const cached=read.cached?.(url);
        log={type,url:url.split('?')[0]};
        if(!cached){trace.push(log);if(!redirects)n++;}
        else {report.source_cache_hits=(report.source_cache_hits||0)+1;if(type==='news'){log.cached=true;trace.push(log);}}
        if(/\.pdf(?:\?|$)/i.test(url)){log.status='unsupported_content_type';break;}
        const page=await read(url);
        if(page.location){
          let dest=safe(page.location,domains,url);
          if(!dest&&/^http:\/\//i.test(page.location)){
            const upgraded=safe(page.location.replace(/^http:/i,'https:'),domains);
            if(upgraded&&new URL(upgraded).hostname.replace(/^www\./,'')===new URL(url).hostname.replace(/^www\./,''))dest=upgraded;
          }
          if(!dest||navigation.test(dest)){log.status='unsafe_redirect';break;}
          if(redirects>=3){log.status='redirect_limit';break;}
          log.status='redirect';url=dest;continue;
        }
        const opts={scheduled,allowOlder};
        const src=extract(page.html,url,type,asOf,opts);
        const related=type!=='news'||!focus||matches(focus,src?.title||'',item.linked);
        if(src&&src.title&&related&&accept(src)){
          log.status='eligible';log.format=src.format;if(src.date_source){log.date_source=src.date_source;log.published_date=src.published_date;}
          if(cached&&type!=='news')trace.push({...log,cached:true});
          if(type==='recipe'||!src.extended&&!trade.test(url))return src;
          if(!best||best.extended&&!src.extended||best.extended===src.extended&&trade.test(best.url)&&!trade.test(url))best=src;
          hint=src.title;
        }else log.status=opts.reason||(src?'topic_or_formula_mismatch':'missing_complete_recipe');
        if(!item.linked){
          const next=links(page.html,url,domains,type,src?.title||focus).filter(x=>!seen.has(x.url));
          next.sort((a,b)=>overlap(query+' '+item.title,b.title)-overlap(query+' '+item.title,a.title));
          if(next.length&&(!hint||words(hint).length<2))hint=next[0].title;
          const more=next.slice(0,2).map(x=>({...x,linked:true}));
          if(type==='recipe')queue.push(...more);else queue.unshift(...more);
        }
        break;
      }
    }catch(e){if(log)log.status=/^(http_\d+|unsupported_content_type|too_large)$/.test(e.message)?e.message:'read_failed';}
  }
  return best;
}
function reader(fetchPage=request){
  const cache=new Map();
  const read=url=>{
    if(!cache.has(url)){
      if(cache.size>=48)cache.delete(cache.keys().next().value);
      cache.set(url,Promise.resolve().then(()=>fetchPage(url)));
    }
    return cache.get(url);
  };
  read.cached=url=>cache.has(url);
  return read;
}
module.exports={reader,recover,extract,safe,complete};
