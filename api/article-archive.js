'use strict';
const { sql } = require('../lib/db');
const { ensurePostsSchema } = require('../lib/ensurePostsSchema');
const ORIGIN = (process.env.SITE_URL || 'https://www.beiaibaking.net').replace(/\/$/, '');
const SIZE = 40;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const archive = page => '/article-archive.html' + (page > 1 ? '?page=' + page : '');
const article = row => '/post.html?slug=' + encodeURIComponent(row.slug) + '&type=' + encodeURIComponent(row.type);
const label = type => ({news:'News',recipe:'Recipe',blog:'Blog'}[type] || 'Article');
function render(page, total, rows) {
  const title = 'Baking Article Archive' + (page > 1 ? ' – Page ' + page : '');
  const list = rows.map(row => {
    const d = new Date(row.published_at || row.created_at || '');
    const date = Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0,10);
    return '<li><a href="' + esc(article(row)) + '">' + esc(row.title || row.slug) + '</a><span class="meta">' + label(row.type) + (date ? ' · <time datetime="' + date + '">' + date + '</time>' : '') + '</span></li>';
  }).join('');
  const prev = page > 1 ? '<a href="' + archive(page-1) + '">Previous page</a>' : '';
  const next = page < total ? '<a href="' + archive(page+1) + '">Next page</a>' : '';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+esc(title)+' | Beiai Baking</title><meta name="description" content="Browse published baking news, recipes and blog articles from Beiai Baking."><link rel="canonical" href="'+esc(ORIGIN+archive(page))+'"><meta name="robots" content="index,follow"><link rel="stylesheet" href="/assets/css/style.css"><style>body{background:#fff}.archive{max-width:850px;margin:0 auto;padding:2rem 1.25rem 4rem}.archive nav,.archive footer{display:flex;gap:1.2rem;flex-wrap:wrap;margin:1.5rem 0}.archive ul{list-style:none;padding:0}.archive li{padding:.8rem 0;border-bottom:1px solid #ddd;display:flex;flex-wrap:wrap;gap:.4rem 1rem;justify-content:space-between}.archive a{text-decoration:underline}.archive .meta{font-size:.85rem;color:#555}.archive img{max-width:100px}</style><!-- Google tag (gtag.js) -->  <script async src="https://www.googletagmanager.com/gtag/js?id=G-22P307DHW0"></script>  <script>    window.dataLayer = window.dataLayer || [];    function gtag(){dataLayer.push(arguments);}    gtag(\'js\', new Date());    gtag(\'config\', \'G-22P307DHW0\');  </script></head><body><main class="archive"><a href="/"><img src="/assets/images/logo.png" alt="Beiai Baking"></a><nav aria-label="Site"><a href="/">Home</a><a href="/blog.html">News, Recipes &amp; Blog</a><a href="/gallery.html">Gallery</a></nav><h1>'+esc(title)+'</h1><p>Browse published news, recipes and blog articles.</p>'+(list?'<ul>'+list+'</ul>':'<p>No articles have been published yet.</p>')+'<nav aria-label="Archive pages">'+prev+'<span>Page '+page+' of '+total+'</span>'+next+'</nav><footer><a href="/privacy-policy.html">Privacy Policy</a><a href="/copyright.html">Copyright</a></footer></main></body></html>';
}
function send(req,res,status,html) {
  res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':status===200?'public, max-age=0, s-maxage=120, stale-while-revalidate=60':'no-store',...(status===503?{'Retry-After':'120'}:{}),...(status!==200?{'X-Robots-Tag':'noindex'}:{})});
  return res.end(req.method==='HEAD'?undefined:html);
}
module.exports=async (req,res)=>{
  if (!['GET','HEAD'].includes(req.method)) return send(req,res,405,'Method not allowed');
  const q=req.query?.page;
  const page=q===undefined?1:(typeof q==='string' && /^\d{1,8}$/.test(q)?Number(q):0);
  if (page<1) return send(req,res,404,'Page not found');
  try {
    await ensurePostsSchema();
    const count = await sql`SELECT COUNT(*)::int AS c FROM posts WHERE published = true AND slug IS NOT NULL AND TRIM(BOTH FROM slug::text) <> '' AND type IN ('news','recipe','blog')`;
    const total=Math.max(1,Math.ceil(Number(count.rows[0].c)/SIZE));
    if (page>total) return send(req,res,404,'Page not found');
    const result=await sql`SELECT slug,type,title,published_at,created_at FROM posts WHERE published = true AND slug IS NOT NULL AND TRIM(BOTH FROM slug::text) <> '' AND type IN ('news','recipe','blog') ORDER BY COALESCE(published_at,created_at) DESC NULLS LAST,id DESC LIMIT ${SIZE} OFFSET ${(page-1)*SIZE}`;
    return send(req,res,200,render(page,total,result.rows));
  } catch(e) {
    console.error('Article archive unavailable:',e.message);
    return send(req,res,503,'Article archive temporarily unavailable. Please try again later.');
  }
};
