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

module.exports = async (req, res) => {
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
