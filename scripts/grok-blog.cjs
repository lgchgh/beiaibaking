'use strict';
const MODEL = 'grok-4.7';
const ENDPOINT = 'https://api.x.ai/v1/chat/completions';
const schema = {type:'object', properties: {title:{type:'string'}, excerpt:{type:'string'}, content:{type:'string'}, type:{type:'string'}, published_date:{type:'string'}}, required:['title','excerpt','content','type','published_date'], additionalProperties:false};
function issue(code, retryable=false, blocked=false) { const e=new Error(code); e.code=code; e.retryable=retryable; e.blocked=blocked; return e; }
function validate(post,date) {return post && typeof post==='object' && !Array.isArray(post) && ['title','excerpt','content'].every(k=>typeof post[k]==='string' && post[k].trim()) && post.type==='blog' && post.published_date===date;}
async function requestGrok({apiKey,system,user,date,maxTokens=4000,fetchImpl=globalThis.fetch}) {
  if (!apiKey) throw issue('missing_grok_key');
  let res;
  const started=Date.now();
  try { res=await fetchImpl(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${apiKey}`},signal:AbortSignal.timeout(120000),body:JSON.stringify({model:MODEL,messages:[{role:'system',content:system},{role:'user',content:user+'\nReturn exactly one JSON object, no tools or markdown.'}],max_tokens:maxTokens,response_format:{type:'json_schema',json_schema:{name:'baking_blog',strict:true,schema}}})}); }
  catch(e){
    const name=String(e?.name||'UnknownError').slice(0,40);
    const timedOut=name==='TimeoutError'||name==='AbortError';
    const ex=issue(timedOut?'timeout_120s':'network_failure',true);
    ex.elapsed_ms=Date.now()-started;ex.error_name=name;throw ex;
  }
  if (!res.ok) throw issue(`http_${res.status}`,[408,429,500,502,503,504].includes(res.status));
  let data;
  try {data=await res.json();} catch(e) {if(['TimeoutError','AbortError'].includes(e?.name)){const ex=issue('timeout_120s',true);ex.elapsed_ms=Date.now()-started;ex.error_name=e.name;throw ex;}throw issue('invalid_response_json',true);}
  const choice=data?.choices?.[0], message=choice?.message, finish=choice?.finish_reason||'unknown';
  if(message?.refusal || finish==='content_filter') throw issue('refused_or_filtered',false,true);
  if(finish!=='stop'||message?.tool_calls?.length||message?.function_call||typeof message?.content!=='string'||!message.content.trim()) throw issue('unusable_response_'+(['length','tool_calls','stop','unknown'].includes(finish)?finish:'other'),true);
  let post; try {post=JSON.parse(message.content);} catch {throw issue('invalid_article_json',true);}
  if(!validate(post,date)) throw issue('invalid_article_fields',true);
  return {post,model:typeof data.model==='string'?data.model:MODEL,usage:{prompt_tokens:data?.usage?.prompt_tokens??null,completion_tokens:data?.usage?.completion_tokens??null}};
}
async function generateGrokOrFallback({apiKey,system,user,date,fallbackModel,report,fallback,fetchImpl,validatePost=()=>true,sleep=(ms)=>new Promise(r=>setTimeout(r,ms))}) {
 const previouslyTimedOut=(report.model_routing||[]).some(r=>r.type==='blog'&&r.date===date&&r.attempts?.some(a=>a.issue==='timeout_120s'));
 const route={type:'blog',date,primary:MODEL,attempts:[],used_model:null,status:'running'}; (report.model_routing ||= []).push(route);
 if(previouslyTimedOut) route.attempts.push({model:MODEL,issue:'skipped_after_timeout_for_slot'});
 for(let n=1;!previouslyTimedOut&&n<=2;n++) {
   try {const r=await requestGrok({apiKey,system,user,date,maxTokens:n===1?4000:6000,fetchImpl}); if(!validatePost(r.post))throw issue('invalid_article_fields',true); route.attempts.push({attempt:n,model:MODEL,result:'ok',usage:r.usage}); route.used_model=r.model;route.status='generated'; console.log('[blog-model] Grok generated JSON');return r.post;}
   catch(e) {const why=e.code||'request_error';route.attempts.push({attempt:n,model:MODEL,issue:why,...(e.elapsed_ms?{elapsed_ms:e.elapsed_ms}:{}),...(e.error_name?{error_name:e.error_name}:{})});console.warn(`[blog-model] ${MODEL} attempt ${n}: ${why}${e.error_name?' ('+e.error_name+')':''}${e.elapsed_ms?' after '+e.elapsed_ms+'ms':''}`);if(e.blocked){route.status='failed';throw e;}if(why==='timeout_120s'||!e.retryable||n===2)break;await sleep(1500);}
 }
 console.warn(`[blog-model] fallback ${MODEL} -> ${fallbackModel}`);route.fallback_model=fallbackModel;
 try { const post=await fallback(); if(!validate(post,date))throw issue('invalid_fallback_fields');route.used_model=fallbackModel;route.status='generated';return post;}
 catch {route.status='failed';throw issue('blog_primary_and_fallback_failed');}
}
module.exports={requestGrok,generateGrokOrFallback};
if(require.main===module){
 if(process.argv[2]!=='--smoke'){console.error('Only --smoke is supported.');process.exitCode=1;} else {
  const date='2026-11-15';
  requestGrok({apiKey:process.env.GROK_API_KEY,system:'Write clear, practical baking advice. No invented personal anecdotes.',user:`Return a test blog object about avoiding cracked macaron shells. Include a title under 80 characters, excerpt under 180 characters, and two short HTML paragraphs in content. type must be blog and published_date must be ${date}.`,date,maxTokens:4000})
  .then(r=>console.log(JSON.stringify({status:'PASS',requested_model:MODEL,returned_model:r.model,usage:r.usage,sample:r.post},null,2)))
  .catch(e=>{console.error('GROK API TEST FAILED: '+(e.code||'unknown_error'));process.exitCode=1;});
 }
}
