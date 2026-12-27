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
      if(res.statusCode!==200||!/html/i.test(res.headers['content-type']||'')){reject(Error('http_'+res.statusCode));res.destroy();return;}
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
  return steps(x.itemListElement||x.text||x.item,d+1);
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
function extract(html,url,type,asOf){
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
    const text=clean(article||main.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]);
    const body=text.match(/\bIngredients\b(.{30,5000}?)\b(?:Method|Instructions|Directions|Preparation)\b(.{150,10000})/i);
    if(body&&body[0].length<10000&&heading){
      const method=body[2].split(/\b(?:reviews|comments|related recipes|nutrition facts|more recipes)\b/i)[0];
      if(complete(method,heading))return {url,title:heading,content:'Ingredients '+body[1]+' Method '+method,format:'HTML recipe',published_date:null};
    }
    return null;
  }
  const stories=data.filter(x=>[].concat(x['@type']).some(t=>['Article','NewsArticle','BlogPosting'].includes(t)));
  if(stories.length>1||(main.match(/<article\b/gi)||[]).length>1)return null;
  const story=stories[0]||{};
  const meta=[...main.matchAll(/<meta\b[^>]+>/gi)].map(m=>m[0]).find(s=>/^(article:published_time|datePublished)$/i.test(attr(s,'property')||attr(s,'itemprop')||attr(s,'name')));
  const date=day(story.datePublished)||day(attr(meta||'','content'))||day(attr((article||main).match(/<time\b[^>]*(?:datePublished|published)[^>]*>/i)?.[0]||'','datetime'));
  const age=(Date.parse(asOf)-Date.parse(date))/DAY;
  if(!date||!Number.isFinite(age)||age<0||age>30)return null;
  const title=clean(story.headline)||heading;
  const section=article||main.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]||'';
  const paragraphs=[...section.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m=>clean(m[1])).join('\n');
  const content=clean(story.articleBody).length>=500?clean(story.articleBody):paragraphs;
  if(!title||content.length<500||content.length>18000||/showing \d+|\d+ of \d+ results|read more|\.\.\.$|…$/i.test(content)||! /bak(?:e|ing)|pastr|bread|chocolate|patisserie|croissant|confection|dough|cake/i.test(title+' '+content))return null;
  return {title,url,content,published_date:date,format:'dated article'};
}
function links(html,url,domains,type){
  const links=[];
  for(const m of html.matchAll(/<a\b([^>]{1,2000})>([\s\S]{1,1500}?)<\/a>/gi)){
    const href=attr(m[1],'href').replace(/&amp;/g,'&');
    const next=href&&safe(href,domains,url),label=clean(m[2]);
    if(!next||next===url||label.length<8||/\/(tag|category|page|search)\//i.test(next))continue;
    if(type==='recipe'?!/recipe|instructions/i.test(label):!/baker|pastr|bread|convention|registration|chocolate|announc|press release|awards|championship|competition|dough|cake|launch/i.test(label))continue;
    links.push({url:next,title:label.slice(0,160)});
    if(links.length===10)break;
  }
  return links;
}
const trade=/^https:\/\/(?:www\.)?(?:bakingbusiness.com|bakemag.com|britishbaker.co.uk|pastryartsmag.com|lejournaldupatissier.com)\//i;
async function recover({type,leads,domains,asOf,report,accept=()=>true,search,read=request,budget=6}){
  const seen=new Set(),queue=[...leads].sort((a,b)=>Number(trade.test(a.url))-Number(trade.test(b.url)));
  const trace=report.original_sources ||= [];
  let best=null,hint,researched=false;
  for(let n=0;n<budget;){
    if(type==='news'&&search&&!researched&&(n>=3||!queue.length)&&hint){
      researched=true;
      try{
        const hits=await search(hint.slice(0,150)+' official press release');
        queue.unshift(...(hits?.sources||[]).sort((a,b)=>Number(trade.test(a.url))-Number(trade.test(b.url))));
      }catch{trace.push({type,status:'followup_search_failed'});}
    }
    if(!queue.length)break;
    const item=queue.shift(),url=safe(item.url,domains);
    if(!url||seen.has(url))continue;
    seen.add(url);n++;
    const log={type,url:url.split('?')[0]};trace.push(log);
    try{
      const page=await read(url);
      if(page.location){
        const dest=safe(page.location,domains,url);
        if(dest)queue.unshift({...item,url:dest});
        log.status=dest?'redirect':'unsafe_redirect';continue;
      }
      const src=extract(page.html,url,type,asOf);
      if(src&&src.title&&accept(src)){
        log.status='eligible';log.format=src.format;
        if(type==='recipe'||!trade.test(url))return src;
        best ||= src;
      }else log.status=type==='news'?'missing_full_recent_article':'missing_complete_matching_recipe';
      const keys=String(item.title).toLowerCase().match(/[a-z0-9]{4,}/g)||[];
      const rank=x=>keys.filter(k=>x.title.toLowerCase().includes(k)).length;
      const next=links(page.html,url,domains,type).filter(x=>!seen.has(x.url)).sort((a,b)=>rank(b)-rank(a));
      if(src&&trade.test(url))hint=src.title;
      if(!hint||(!src&&next.length&&/news|press releases/i.test(hint)))hint=next[0]?.title||item.title;
      if(!item.linked)queue.unshift(...next.filter(x=>!src||rank(x)>=2).slice(0,2).map(x=>({...x,linked:true})));
    }catch(e){log.status=/^http_\d+$/.test(e.message)?e.message:'read_failed';}
  }
  return best;
}
function reader(){
  const cache=new Map();
  return async url=>{
    if(cache.has(url))return cache.get(url);
    if(cache.size>=8)cache.delete(cache.keys().next().value);
    const result=await request(url);
    cache.set(url,result);
    return result;
  };
}
module.exports={reader,recover,extract,safe,complete};
