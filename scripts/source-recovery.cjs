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
  const reject=reason=>{options.reason=reason;return null;};
  const stories=data.filter(x=>[].concat(x['@type']).some(t=>['Article','NewsArticle','BlogPosting'].includes(t)));
  const articles=[...main.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].map(m=>m[1]);
  const primary=articles.filter(a=>/<h1\b/i.test(a));
  if(stories.length>1||articles.length>1&&primary.length!==1||(main.match(/<h1\b/gi)||[]).length>1)return reject('multiple_stories');
  const story=stories[0]||{},title=clean(story.headline)||heading;
  const section=primary[0]||article||main.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]||main.match(/<div\b[^>]*class=["'][^"']*entry-content[^"']*["'][^>]*>([\s\S]*?)(?:<\/div>|$)/i)?.[1]||'';
  if(!title||/^(news|press releases?|actualités|media cent(er|re)|newsroom|blog)$/i.test(title))return reject('listing_or_no_title');
  const meta=[...main.matchAll(/<meta\b[^>]+>/gi)].map(m=>m[0]).find(s=>/^(article:published_time|datePublished|pubdate|parsely-pub-date)$/i.test(attr(s,'property')||attr(s,'itemprop')||attr(s,'name')));
  const time=section.match(/<time\b[^>]*(?:datePublished|published|entry-date)[^>]*>/i)?.[0]||'';
  const visible=clean(section.match(/<(?:span|div|p|time)\b[^>]*(?:published|entry-date|datePublished|post-date)[^>]*>([^<]{1,90})</i)?.[1]);
  const date=day(story.datePublished)||day(attr(meta||'','content'))||day(attr(time,'datetime'))||localDate(visible);
  if(!date)return reject('missing_publication_date');
  const age=(Date.parse(asOf)-Date.parse(date))/DAY;
  if(!Number.isFinite(age)||age<0||age>(options.allowOlder?60:30))return reject('outside_publication_window');
  const paragraphs=[...section.split(/<(?:div|section)\b[^>]*class=["'][^"']*(?:related-posts|sharedaddy|post-navigation|comments-area|related-articles)/i)[0].matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>clean(m[1])).filter(Boolean).join('\n');
  const min=/[ぁ-んァ-ン一-龯가-힣]/.test(title+paragraphs)?180:500;
  const content=clean(story.articleBody).length>=min?clean(story.articleBody):paragraphs;
  if(content.length<min||content.length>18000||/showing \d+|\d+ of \d+ results|read more|lire la suite|leggi tutto|continue reading|(?:\.\.\.|…)\s*$/im.test(content))return reject('incomplete_or_mixed_body');
  if(!baking.test(title+' '+content))return reject('off_topic');
  if(age>30&&!upcoming(content,options.scheduled||asOf))return reject('older_without_upcoming_event');
  return {title,url,content,published_date:date,format:'dated article',extended:age>30};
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
        else report.source_cache_hits=(report.source_cache_hits||0)+1;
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
          log.status='eligible';log.format=src.format;
          if(cached)trace.push({...log,cached:true});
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
