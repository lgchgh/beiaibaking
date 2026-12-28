const fs = require('fs');
const path = require('path');
const { sql } = require('../lib/db');
const { ensurePostsSchema } = require('../lib/ensurePostsSchema');

const ORIGIN = (process.env.SITE_URL || 'https://www.beiaibaking.net').replace(/\/$/, '');
const TEMPLATE_PATH = path.join(process.cwd(), 'templates', 'post.html');

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripHtml(value) {
  return String(value || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(value, max) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return text.slice(0, max - 3).trimEnd() + '...';
}

function repairMojibakeText(value) {
  return String(value || '')
    .replace(/\u9225\u650A/g, '-i')
    .replace(/\u9225\u6503/g, '-c');
}

function validType(value) {
  const type = String(value || '').toLowerCase();
  return ['news', 'recipe', 'blog'].includes(type) ? type : 'blog';
}

function absoluteUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return `${ORIGIN}/assets/images/logo.png`;
  try {
    return new URL(raw, `${ORIGIN}/`).href;
  } catch (e) {
    return `${ORIGIN}/assets/images/logo.png`;
  }
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function replaceMeta(html, post) {
  const type = validType(post.type);
  const slug = String(post.slug || '').trim();
  const selector = slug ? `slug=${encodeURIComponent(slug)}` : `id=${encodeURIComponent(post.id)}`;
  const pageUrl = `${ORIGIN}/post.html?${selector}&type=${encodeURIComponent(type)}`;
  const title = repairMojibakeText(post.title || 'Post').trim();
  const fullTitle = `${title} | Beiai Baking`;
  const content = repairMojibakeText(post.content || '');
  const excerpt = repairMojibakeText(post.excerpt || '');
  const description = truncateText(excerpt || stripHtml(content), 160) || `Read this post on Beiai Baking: ${title}.`;
  const image = absoluteUrl(post.cover_image);
  const published = post.published_at || post.created_at || '';
  const modified = post.updated_at || published;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': `${ORIGIN}/#organization`,
        name: 'Beiai Baking',
        url: `${ORIGIN}/`,
        logo: { '@type': 'ImageObject', url: `${ORIGIN}/assets/images/logo.png` },
      },
      {
        '@type': 'WebSite',
        '@id': `${ORIGIN}/#website`,
        name: 'Beiai Baking',
        url: `${ORIGIN}/`,
        inLanguage: 'en',
      },
      {
        '@type': 'WebPage',
        '@id': `${pageUrl}#webpage`,
        url: pageUrl,
        name: fullTitle,
        description,
        isPartOf: { '@id': `${ORIGIN}/#website` },
        about: { '@id': `${ORIGIN}/#organization` },
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${pageUrl}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${ORIGIN}/` },
          { '@type': 'ListItem', position: 2, name: 'Share', item: `${ORIGIN}/blog.html` },
          { '@type': 'ListItem', position: 3, name: title, item: pageUrl },
        ],
      },
      {
        '@type': 'Article',
        '@id': `${pageUrl}#article`,
        headline: title,
        description,
        datePublished: published || undefined,
        dateModified: modified || undefined,
        author: { '@type': 'Organization', name: 'Beiai Baking' },
        publisher: {
          '@type': 'Organization',
          name: 'Beiai Baking',
          logo: { '@type': 'ImageObject', url: `${ORIGIN}/assets/images/logo.png` },
        },
        mainEntityOfPage: { '@id': `${pageUrl}#webpage` },
        image,
      },
    ],
  };

  // Render once on the server. Do not leave a hidden error or loading message in a published article.
  let out = html
    .replace('data-post-state="template" data-post-type=""', () => `data-post-state="published" data-post-type="${type}"`)
    .replace(/<meta name="robots"[^>]*>/i, '<meta name="robots" content="index, follow, max-image-preview:large" />')
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${escapeHtml(fullTitle)}</title>`)
    .replace(/<meta name="description"[^>]*>/i, () => `<meta name="description" id="seo-meta-description" content="${escapeHtml(description)}" />`)
    .replace(/<link rel="canonical"[^>]*>/i, () => `<link rel="canonical" id="seo-canonical" href="${escapeHtml(pageUrl)}" />`)
    .replace(/<meta property="og:url"[^>]*>/i, () => `<meta property="og:url" content="${escapeHtml(pageUrl)}" />`)
    .replace(/<meta property="og:title"[^>]*>/i, () => `<meta property="og:title" content="${escapeHtml(fullTitle)}" />`)
    .replace(/<meta property="og:description"[^>]*>/i, () => `<meta property="og:description" content="${escapeHtml(description)}" />`)
    .replace(/<meta property="og:image"[^>]*>/i, () => `<meta property="og:image" content="${escapeHtml(image)}" />`)
    .replace(/<meta name="twitter:title"[^>]*>/i, () => `<meta name="twitter:title" content="${escapeHtml(fullTitle)}" />`)
    .replace(/<meta name="twitter:description"[^>]*>/i, () => `<meta name="twitter:description" content="${escapeHtml(description)}" />`)
    .replace(/<meta name="twitter:image"[^>]*>/i, () => `<meta name="twitter:image" content="${escapeHtml(image)}" />`)
    .replace(/<p id="postLoading">Loading\.\.\.<\/p>/i, '')
    .replace(/<p id="postError"[^>]*>[\s\S]*?<\/p>/i, '')
    .replace(/<div id="postContent" style="display:none">/i, '<div id="postContent">')
    .replace(/<h1 id="postTitle"><\/h1>/i, () => `<h1 id="postTitle">${escapeHtml(title)}</h1>`)
    .replace(/<p class="post-date" id="postDate"><\/p>/i, () => `<p class="post-date" id="postDate">${escapeHtml(formatDate(published))}</p>`);

  out = out.replace(
    /<script type="application\/ld\+json" id="seo-page-jsonld">[\s\S]*?<\/script>/i,
    () => `<script type="application/ld+json" id="seo-page-jsonld">${JSON.stringify(jsonLd).replace(/</g, '\\u003c')}</script>`
  );
  // Replace the body last, so article text cannot accidentally match template replacements.
  return out.replace(/<div class="post-body" id="postBody"><\/div>/i, () => `<div class="post-body" id="postBody">${content}</div>`);
}

function sendHtml(req, res, status, html, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': status === 200 ? 'public, max-age=0, must-revalidate' : 'private, no-store, max-age=0',
    ...extraHeaders,
  });
  return req.method === 'HEAD' ? res.end() : res.end(html);
}

function renderStatus(template, status, hasSelector = false) {
  const unavailable = status === 503;
  const label = unavailable ? 'Post temporarily unavailable' : 'Post not found';
  const state = unavailable ? 'unavailable' : hasSelector ? 'missing' : 'invalid';
  const message = unavailable ? 'This post is temporarily unavailable. Please try again later.' : 'Post not found.';
  return template
    .replace('data-post-state="template" data-post-type=""', () => `data-post-state="${state}" data-post-type=""`)
    .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${label} | Beiai Baking</title>`)
    .replace(/<meta name="description"[^>]*>/i, () => `<meta name="description" id="seo-meta-description" content="${message}" />`)
    .replace(/<meta name="robots"[^>]*>/i, unavailable ? '<meta name="robots" content="index, follow" />' : '<meta name="robots" content="noindex, follow" />')
    .replace(/<link rel="canonical"[^>]*>/i, '')
    .replace(/<meta property="og:[^"]+"[^>]*>/gi, '')
    .replace(/<meta name="twitter:[^"]+"[^>]*>/gi, '')
    .replace(/<script type="application\/ld\+json" id="seo-page-jsonld">[\s\S]*?<\/script>/i, '')
    .replace(/<p id="postLoading">Loading\.\.\.<\/p>/i, '<p id="postLoading" style="display:none">Loading...</p>')
    .replace(/<p id="postError"[^>]*>[\s\S]*?<\/p>/i, () => `<p id="postError" style="color: var(--text-muted);">${message}</p>`);
}

// Vercel may expose repeated query keys as arrays. Preserve the first value,
// as URLSearchParams.get does in the old browser-side renderer.
function selectorValue(value) {
  const first = Array.isArray(value) ? value[0] : value;
  return typeof first === 'string' || typeof first === 'number' ? String(first).trim() : '';
}

// Archive shares this existing Vercel function to preserve the function-count budget.
const renderArticleArchive = (() => {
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
return async (req,res)=>{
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

})();

module.exports = async (req, res) => {
  if (req.query?.__archive === '1') return renderArticleArchive(req, res);
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
    return res.end('Method not allowed');
  }

  let template;
  try {
    template = fs.readFileSync(TEMPLATE_PATH, 'utf8');
    const id = selectorValue(req.query?.id);
    const slug = selectorValue(req.query?.slug);
    if (!id && !slug) {
      return sendHtml(req, res, 404, renderStatus(template, 404));
    }

    await ensurePostsSchema();
    let result;
    // Match numeric legacy IDs exactly. Explicit slugs (even those starting
    // with a year) must be looked up as slugs, not partially parsed IDs.
    if (/^\d+$/.test(id) && Number.isSafeInteger(Number(id))) {
      result = await sql`SELECT * FROM posts WHERE id = ${Number(id)} AND published = true`;
    } else {
      result = await sql`SELECT * FROM posts WHERE slug = ${slug || id} AND published = true`;
    }
    const post = result.rows?.[0];
    if (!post) {
      return sendHtml(req, res, 404, renderStatus(template, 404, true));
    }
    return sendHtml(req, res, 200, replaceMeta(template, post));
  } catch (e) {
    console.error('post-page render failed', e);
    const fallback = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Post temporarily unavailable | Beiai Baking</title><h1>Post temporarily unavailable</h1><p>Please try again later.</p><a href="/blog.html">Back to Share</a></html>';
    return sendHtml(req, res, 503, template ? renderStatus(template, 503) : fallback, { 'Retry-After': '300' });
  }
};
