const THEME_HREF = '/css/liquid-glass.css?v=4';
const MOTION_HREF = '/css/reading-motion.css?v=3';
const MOTION_JS = '/js/reading-motion.js?v=3';
const FAVICON_HREF = '/favicon.svg?v=1';
const SITE_NAME = 'Insight Forge';

const STATS_PREFIX = 'insight:v1:article:';
const TRACKABLE_ARTICLE = /\.html$/i;

function statsKey(pathname) {
  return STATS_PREFIX + encodeURIComponent(pathname.replace(/^\//, ''));
}

function looksLikeBot(request) {
  const ua = request.headers.get('user-agent') || '';
  return /bot|crawler|spider|slurp|headless|lighthouse|pagespeed|preview/i.test(ua);
}

async function incrementStat(env, pathname, field) {
  if (!env.INSIGHT_STATS || !pathname || !TRACKABLE_ARTICLE.test(pathname)) return false;
  try {
    const key = statsKey(pathname);
    const current = await env.INSIGHT_STATS.get(key, { type: 'json' }) || {};
    current.views = Number(current.views || 0);
    current.clicks = Number(current.clicks || 0);
    current.searchHits = Number(current.searchHits || 0);
    current.updatedAt = Date.now();
    if (field === 'views') current.views += 1;
    if (field === 'clicks') current.clicks += 1;
    if (field === 'searchHits') current.searchHits += 1;
    await env.INSIGHT_STATS.put(key, JSON.stringify(current), { expirationTtl: 60 * 60 * 24 * 400 });
    return true;
  } catch (error) {
    return false;
  }
}

async function trendingFromStats(env, feed) {
  if (!env.INSIGHT_STATS) return { source: 'fallback', items: [] };
  const rows = await Promise.all(feed.map(async item => {
    if (!item?.url) return null;
    const raw = await env.INSIGHT_STATS.get(statsKey('/' + item.url), { type: 'json' }).catch(() => null);
    const stats = raw || {};
    const published = new Date(String(item.date || '') + 'T23:59:59');
    const ageDays = Number.isNaN(published.getTime()) ? 30 : Math.max(0, (Date.now() - published.getTime()) / 86400000);
    const freshness = Math.max(0, 28 - ageDays) * 0.9;
    const views = Number(stats.views || 0);
    const clicks = Number(stats.clicks || 0);
    const searchHits = Number(stats.searchHits || 0);
    const score = views + clicks * 3 + searchHits * 2 + freshness;
    return { item, stats: { views, clicks, searchHits }, score };
  }));
  const usable = rows.filter(Boolean);
  const selected = [];
  const usedCategories = new Set();

  for (const row of usable.sort((a, b) => b.score - a.score || String(b.item.date).localeCompare(String(a.item.date)))) {
    if (row.score <= 0) continue;
    if (!usedCategories.has(row.item.category)) {
      selected.push(row);
      usedCategories.add(row.item.category);
    }
    if (selected.length === 5) break;
  }
  if (selected.length < 5) {
    for (const row of usable.sort((a, b) => b.score - a.score || String(b.item.date).localeCompare(String(a.item.date)))) {
      if (selected.some(x => x.item.url === row.item.url)) continue;
      selected.push(row);
      if (selected.length === 5) break;
    }
  }
  return {
    source: 'live',
    items: selected.map(row => ({...row.item, trendScore: Math.round(row.score * 10) / 10, stats: row.stats}))
  };
}

function escapeAttr(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeText(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function extractMeta(html, name) {
  const a = new RegExp("<meta\\s+[^>]*name=[\"']" + name + "[\"'][^>]*content=[\"']([^\"']*)[\"'][^>]*>", "i");
  const b = new RegExp("<meta\\s+[^>]*content=[\"']([^\"']*)[\"'][^>]*name=[\"']" + name + "[\"'][^>]*>", "i");
  return (html.match(a) || html.match(b) || [,''])[1].trim();
}

function normalize(value) {
  return String(value || '')
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function articlePath(pathname) {
  return pathname.replace(/^\/+|\/+$/g, '').replace(/\.html$/i, '');
}

// Related cards must stay cheap enough to render on the free Pages Worker.
  // Restrict matching to the article's editorial category first. Avoid parsing
  // hundreds of URLs and normalizing the whole archive on every reader visit.
function relatedStories(current, feed, keywords) {
  const currentPath = articlePath(new URL(current.url).pathname);
  const currentTitle = normalize(current.title);
  const terms = [...new Set(normalize((keywords || '') + ' ' + currentTitle)
    .split(/\s+/).filter(token => token.length > 3))].slice(0, 18);
  const candidates = feed.filter(item => typeof item?.url === 'string' &&
    /^\/?[a-z0-9][a-z0-9-]*(?:\.html)?$/i.test(item.url) &&
    articlePath(item.url) !== currentPath);
  const category = candidates.filter(item => item.category === current.category);
  const pool = category.length >= 4 ? category : candidates.filter(item => item.category !== current.category).slice(0,24).concat(category);
  return pool.map(item => {
    const title = String(item.title || '').toLowerCase();
    const details = (String(item.keywords || '') + ' ' + String(item.description || '')).toLowerCase();
    let score = item.category === current.category ? 12 : 0;
    for (const term of terms) {
      if (title.includes(term)) score += 5;
      else if (details.includes(term)) score += 2;
    }
    return {item, score};
  }).sort((a,b) => b.score - a.score || String(b.item.date).localeCompare(String(a.item.date)))
    .slice(0,4).map(entry => entry.item);
}

// A deployment replaces the underlying static feed. Keep parsed data for at
// most one minute per isolate; failed reads are never cached.
let editorialFeedCache = null;
let editorialFeedExpires = 0;
async function getEditorialFeed(env, requestUrl) {
  const now = Date.now();
  if (editorialFeedCache && now < editorialFeedExpires) return editorialFeedCache;
  const response = await env.ASSETS.fetch(new Request(new URL('/latest-news.json', requestUrl)));
  if (!response.ok) return null;
  const feed = await response.json();
  if (!Array.isArray(feed)) return null;
  editorialFeedCache = feed;
  editorialFeedExpires = now + 60000;
  return feed;
}

function relatedMarkup(items, url) {
  if (!items.length) return '';

  const cards = items.map(item => {
    const image = item.image
      ? new URL(item.image.replace(/^\//, ''), url.origin + '/').href
      : new URL('/social-share.jpg', url.origin).href;

    return `
      <article class="if-related-card">
        <a href="/${escapeAttr(item.url)}">
          <img src="${escapeAttr(image)}" alt="${escapeAttr(item.alt || item.title)}" loading="lazy" decoding="async">
          <div class="if-related-body">
            <span class="if-related-cat">${escapeText(item.category || 'Insight Forge')}</span>
            <h3>${escapeText(item.title || 'Related story')}</h3>
            <span class="if-related-link">Read story →</span>
          </div>
        </a>
      </article>`;
  }).join('');

  return `
    <section class="if-related" aria-labelledby="if-related-title">
      <div class="if-related-head">
        <div>
          <span class="if-related-eyebrow">✦ Continue Reading</span>
          <h2 id="if-related-title">You might also like</h2>
          <p>More stories connected to this article.</p>
        </div>
        <a class="if-related-all" href="/latest-news.html">See all stories →</a>
      </div>
      <div class="if-related-grid">${cards}</div>
    </section>`;
}

const RSS_SITE = 'https://insight-forge-site.pages.dev';
const RSS_LIMIT = 40;

function rssXml(value) {
  const validXml = Array.from(String(value ?? '')).filter(ch => {
    const code = ch.codePointAt(0);
    return code === 9 || code === 10 || code === 13 ||
      (code >= 32 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff);
  }).join('');
  return escapeAttr(validXml);
}

function buildRss(feed) {
  if (!Array.isArray(feed)) throw new Error('Invalid news feed');
  const seen = new Set();
  const newest = feed.filter(item => typeof item?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date))
    .sort((a, b) => b.date.localeCompare(a.date));
  const entries = [];
  for (const item of newest) {
    if (typeof item.url !== 'string' || typeof item.title !== 'string' ||
        typeof item.description !== 'string' || !item.title.trim() || !item.description.trim()) continue;
    const match = /^\/?([a-z0-9][a-z0-9-]*)(?:\.html)?$/.exec(item.url);
    if (!match || seen.has(match[1])) continue;
    seen.add(match[1]);
    const link = RSS_SITE + '/' + match[1];
    // RSS readers may render descriptions as HTML. Publish only the text.
    const description = rssXml(escapeText(item.description));
    const category = typeof item.category === 'string' && item.category.trim() ? '<category>' + rssXml(item.category) + '</category>' : '';
    entries.push('    <item><title>' + rssXml(item.title) + '</title><link>' + link + '</link><guid isPermaLink="true">' + link + '</guid><description>' + description + '</description>' + category + '</item>');
    if (entries.length >= RSS_LIMIT) break;
  }
  if (!entries.length) throw new Error('No RSS entries');
  // Source dates have no clock time; keep stable order without inventing pubDates.
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>Insight Forge</title>',
    '    <link>' + RSS_SITE + '/</link>',
    '    <description>New articles and explainers from Insight Forge.</description>',
    '    <language>en</language>',
    '    <atom:link href="' + RSS_SITE + '/rss.xml" rel="self" type="application/rss+xml"/>',
    ...entries,
    '  </channel>',
    '</rss>',
    ''
  ].join('\n');
}

async function handleRss(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  try {
    const source = await env.ASSETS.fetch(new Request(new URL('/latest-news.json', request.url)));
    if (!source.ok) throw new Error('News feed unavailable');
    const xml = buildRss(await source.json());
    return new Response(request.method === 'HEAD' ? null : xml, {
      headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=300' }
    });
  } catch {
    return new Response(request.method === 'HEAD' ? null : 'Insight Forge RSS is temporarily unavailable.\n', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '300' }
    });
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Preserve links that were previously published with the wrong article slug.
    if ((request.method === 'GET' || request.method === 'HEAD') &&
        /^\/steam-hide-game-vs-mark-private-mode(?:\.html)?\/?$/.test(url.pathname)) {
      url.pathname = '/ps5-game-presets-performance-resolution-mode';
      return Response.redirect(url.href, 301);
    }

    if (url.pathname === '/rss.xml') return handleRss(request, env);

    if (url.pathname === '/api/track' && request.method === 'POST') {
      try {
        const payload = await request.json();
        const target = String(payload?.url || '');
        if (!target.startsWith('/')) return new Response(JSON.stringify({ok:false}), {status:400, headers:{'content-type':'application/json'}});
        const event = String(payload?.event || '');
        const field = event === 'view' ? 'views' : event === 'search' ? 'searchHits' : 'clicks';
        await incrementStat(env, target, field);
      } catch (error) {}
      return new Response(JSON.stringify({ok:true}), {headers:{'content-type':'application/json','cache-control':'no-store'}});
    }

    if (url.pathname === '/api/trending' && request.method === 'GET') {
      try {
        const feedResponse = await env.ASSETS.fetch(new Request(new URL('/latest-news.json', request.url)));
        if (!feedResponse.ok) throw new Error('feed unavailable');
        const feed = await feedResponse.json();
        const live = await trendingFromStats(env, Array.isArray(feed) ? feed : []);
        if (live.items.length) {
          return new Response(JSON.stringify(live), {headers:{'content-type':'application/json','cache-control':'public, max-age=60, stale-while-revalidate=300'}});
        }
        const fallback = (Array.isArray(feed) ? feed.slice() : []).sort((a,b) => String(b.date).localeCompare(String(a.date))).slice(0,5);
        return new Response(JSON.stringify({source:'fallback',items:fallback}), {headers:{'content-type':'application/json','cache-control':'public, max-age=60'}});
      } catch (error) {
        return new Response(JSON.stringify({source:'fallback',items:[]}), {status:200, headers:{'content-type':'application/json','cache-control':'no-store'}});
      }
    }

    const response = await env.ASSETS.fetch(request);
    const contentType = response.headers.get('content-type') || '';

    if (!contentType.toLowerCase().includes('text/html')) {
      return response;
    }

    const pathname = url.pathname;
    const rawCanonicalPath = pathname.replace(/\/+$/, '').replace(/\.html$/i, '');
    const pageCanonicalPath = !rawCanonicalPath || /^\/index$/i.test(rawCanonicalPath) ? '/' : rawCanonicalPath;
    const pageCanonicalUrl = url.origin + pageCanonicalPath;
    const routePath = pathname.replace(/^\/+|\/+$/g, '').replace(/\.html$/i, '').toLowerCase();
    const nonArticleRoutes = new Set(['', 'index', 'search', 'anime', 'movies', 'tech', 'gaming', 'space-science', 'latest-news', 'about', 'contact', 'privacy-policy', 'faq', 'sports', 'automobile']);
    const isLikelyArticle = Boolean(routePath) && !nonArticleRoutes.has(routePath) &&
      !routePath.includes('/') && /^[a-z0-9][a-z0-9-]*$/.test(routePath);

    let articleMeta = null;
    let relatedHtml = '';
    let articleHtml = '';

    if (isLikelyArticle) {
      try {
        const feed = await getEditorialFeed(env, request.url);
        if (feed) {
          const normalizedPath = articlePath(pathname);
          const item = Array.isArray(feed) ? feed.find(entry =>
            entry && articlePath(String(entry.url || '')) === normalizedPath
          ) : null;

          if (item) {
            articleHtml = await response.clone().text();
            const description = extractMeta(articleHtml, 'description') ||
              item.description ||
              item.alt ||
              `Read the latest ${item.category || 'Insight Forge'} story: ${item.title || ''}`;

            const keywords = extractMeta(articleHtml, 'keywords') || item.keywords || '';

            const image = item.image
              ? new URL(item.image.replace(/^\//, ''), url.origin + '/').href
              : new URL('/social-share.jpg', url.origin).href;

            const canonicalUrl = new URL(String(item.url).replace(/^\/+/, '').replace(/\.html$/i, ''), url.origin + '/').href;

            articleMeta = {
              title: item.title || SITE_NAME,
              description,
              image,
              url: canonicalUrl,
              datePublished: item.date || '',
              category: item.category || '',
              keywords
            };

            const related = relatedStories(articleMeta, Array.isArray(feed) ? feed : [], keywords);
            relatedHtml = relatedMarkup(related, url);

            if (!looksLikeBot(request)) {
              await incrementStat(env, '/' + String(item.url).replace(/^\/+/, ''), 'views');
            }
          }
        }
      } catch (error) {
        articleMeta = null;
        relatedHtml = '';
      }
    }


    function detectTopic(meta) {
      const text = normalize((meta?.title || '') + ' ' + (meta?.description || '') + ' ' + (meta?.keywords || ''));
      const topics = [
        {name:'Marvel', patterns:['marvel','avengers','mcu','endgame','doomsday'], url:'/movies.html'},
        {name:'Dragon Ball', patterns:['dragon ball','beerus','goku','vegeta'], url:'/anime.html'},
        {name:'NASA', patterns:['nasa','space station','artemis','perseverance','hubble'], url:'/space-science.html'},
        {name:'Apple', patterns:['iphone','ipad','macbook','apple'], url:'/tech.html'},
        {name:'AI & Machine Learning', patterns:['artificial intelligence','machine learning','generative ai','ai model','ai compute','gemini','copilot'], url:'/tech.html'},
        {name:'PC & Gaming', patterns:['playstation','xbox','nintendo','pc gaming','steam'], url:'/gaming.html'}
      ];
      return topics.find(function(topic) {
        return topic.patterns.some(function(pattern) { return text.includes(pattern); });
      }) || null;
    }

    function buildBreadcrumbData(meta, topic, pageUrl) {
      const categoryMap = {Anime:'anime.html',Movies:'movies.html',Technology:'tech.html',Space:'space-science.html',Gaming:'gaming.html',Automobile:'automobile.html',Sports:'sports.html'};
      const list = [
        {'@type':'ListItem',position:1,name:'Home',item:new URL('/',pageUrl.origin).href},
        {'@type':'ListItem',position:2,name:meta.category || 'Stories',item:new URL(categoryMap[meta.category] || 'latest-news.html',pageUrl.origin + '/').href}
      ];
      if (topic) list.push({'@type':'ListItem',position:list.length + 1,name:topic.name,item:new URL(topic.url.replace(/^\//,''),pageUrl.origin + '/').href});
      list.push({'@type':'ListItem',position:list.length + 1,name:meta.title});
      return {'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:list};
    }

    const breadcrumbTopic = articleMeta ? detectTopic(articleMeta) : null;
    const breadcrumbData = articleMeta ? buildBreadcrumbData(articleMeta, breadcrumbTopic, url) : null;
    const breadcrumbStyles = articleMeta ? [
      '<style>',
      '.if-breadcrumb{max-width:1180px;margin:0 auto 18px;padding:11px 15px;border-radius:16px;background:rgba(255,255,255,.58);border:1px solid rgba(255,255,255,.74);box-shadow:0 8px 26px rgba(40,55,80,.07);backdrop-filter:blur(18px) saturate(140%);-webkit-backdrop-filter:blur(18px) saturate(140%);color:#667085;font-size:.78rem;line-height:1.4;overflow-x:auto;white-space:nowrap}',
      '.if-breadcrumb a{color:#245dc9 !important;font-weight:800}',
      '.if-breadcrumb .if-sep{margin:0 7px;color:#9aa4b5}',
      '.if-breadcrumb .if-current{color:#475467;font-weight:800}',
      '@media(max-width:720px){.if-breadcrumb{margin:0 0 14px;border-radius:14px;font-size:.75rem}}',
      '</style>'
    ].join('') : '';

    const breadcrumbMarkup = articleMeta ? [
      '<div class="if-breadcrumb" aria-label="Breadcrumb">',
      '<a href="/">Home</a><span class="if-sep" aria-hidden="true">→</span>',
      '<a href="/', escapeAttr(({'Anime':'anime.html','Movies':'movies.html','Technology':'tech.html','Space':'space-science.html','Gaming':'gaming.html','Automobile':'automobile.html','Sports':'sports.html'})[articleMeta.category] || 'latest-news.html'), '">',
      escapeText(articleMeta.category || 'Stories'), '</a>',
      breadcrumbTopic ? '<span class="if-sep" aria-hidden="true">→</span><a href="' + escapeAttr(breadcrumbTopic.url) + '">' + escapeText(breadcrumbTopic.name) + '</a>' : '',
      '<span class="if-sep" aria-hidden="true">→</span><span class="if-current">',
      escapeText(articleMeta.title), '</span></div>'
    ].join('') : '';

    const relatedStyles = relatedHtml ? `
<style>
.if-related{
  margin:48px 0 38px;
  padding:26px;
  border-radius:28px;
  background:linear-gradient(145deg,rgba(255,255,255,.78),rgba(255,255,255,.50));
  border:1px solid rgba(255,255,255,.84);
  box-shadow:0 18px 55px rgba(35,50,75,.10);
  backdrop-filter:blur(22px) saturate(140%);
  -webkit-backdrop-filter:blur(22px) saturate(140%);
}
.if-related-head{
  display:flex;
  justify-content:space-between;
  align-items:end;
  gap:16px;
  margin-bottom:18px;
}
.if-related-eyebrow{
  display:inline-flex;
  margin-bottom:7px;
  color:#245dc9;
  font-size:.72rem;
  font-weight:900;
  letter-spacing:.08em;
  text-transform:uppercase;
}
.if-related-head h2{
  margin:0;
  color:#172033;
  font-size:1.6rem;
  line-height:1.1;
  letter-spacing:-.03em;
}
.if-related-head p{
  margin:5px 0 0;
  color:#667085;
  font-size:.88rem;
}
.if-related-all{
  color:#2563eb !important;
  font-size:.84rem;
  font-weight:900;
  white-space:nowrap;
}
.if-related-grid{
  display:grid;
  grid-template-columns:repeat(4,minmax(0,1fr));
  gap:14px;
}
.if-related-card{
  overflow:hidden;
  border-radius:21px;
  background:rgba(255,255,255,.70);
  border:1px solid rgba(255,255,255,.82);
  box-shadow:0 11px 32px rgba(15,23,42,.07);
  transition:transform .22s ease,box-shadow .22s ease,border-color .22s ease;
}
.if-related-card:hover{
  transform:translateY(-4px);
  box-shadow:0 19px 42px rgba(15,23,42,.12);
  border-color:rgba(37,99,235,.24);
}
.if-related-card img{
  width:100%;
  aspect-ratio:16/9;
  display:block;
  object-fit:cover;
  background:#dbeafe;
  border-radius:0 !important;
  box-shadow:none !important;
}
.if-related-body{padding:14px 15px 16px}
.if-related-cat{
  display:inline-flex;
  margin-bottom:8px;
  padding:5px 8px;
  border-radius:999px;
  background:rgba(37,99,235,.09);
  color:#1d4ed8;
  font-size:.67rem;
  font-weight:900;
}
.if-related-card h3{
  margin:0;
  color:#1b2942;
  font-size:.98rem;
  line-height:1.3;
  letter-spacing:-.015em;
}
.if-related-link{
  display:inline-flex;
  margin-top:10px;
  color:#2563eb;
  font-size:.78rem;
  font-weight:900;
}
@media(max-width:950px){
  .if-related-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(max-width:560px){
  .if-related{padding:19px;border-radius:23px;margin-top:38px}
  .if-related-head{align-items:flex-start;flex-direction:column}
  .if-related-grid{grid-template-columns:1fr}
}
@media(prefers-reduced-motion:reduce){
  .if-related-card{transition:none}
  .if-related-card:hover{transform:none}
}
</style>` : '';

    const themed = new HTMLRewriter()
      .on('head', {
        element(element) {
          element.append(`<link rel="canonical" href="${escapeAttr(articleMeta ? articleMeta.url : pageCanonicalUrl)}"><link rel="stylesheet" href="${THEME_HREF}"><link rel="stylesheet" href="${MOTION_HREF}"><script defer src="${MOTION_JS}"></script><link rel="icon" href="${FAVICON_HREF}" type="image/svg+xml" sizes="any"><meta name="google-adsense-account" content="ca-pub-3756147512527882"><script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3756147512527882" crossorigin="anonymous"></script><meta property="og:url" content="${escapeAttr(articleMeta ? articleMeta.url : pageCanonicalUrl)}">`, { html: true });

          if (articleMeta) {
            element.append(
              `<meta property="og:title" content="${escapeAttr(articleMeta.title)}">
<meta property="og:description" content="${escapeAttr(articleMeta.description)}">
<meta property="og:image" content="${escapeAttr(articleMeta.image)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="${SITE_NAME}">
${articleMeta.datePublished ? `<meta property="article:published_time" content="${escapeAttr(articleMeta.datePublished)}">` : ''}
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeAttr(articleMeta.title)}">
<meta name="twitter:description" content="${escapeAttr(articleMeta.description)}">
<meta name="twitter:image" content="${escapeAttr(articleMeta.image)}">
<meta name="twitter:url" content="${escapeAttr(articleMeta.url)}">${breadcrumbStyles}${relatedStyles}${breadcrumbData ? '<script type="application/ld+json">' + JSON.stringify(breadcrumbData) + '</script>' : ''}`,
              { html: true }
            );
          }
        }
      })
      // The head handler injects the one site-wide AdSense bootstrap. Remove
      // duplicate copies in static templates, not article ad slots or comments.
      .on('script[src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-3756147512527882"],meta[name="google-adsense-account"][content="ca-pub-3756147512527882"]', {
        element(element) {
          element.remove();
        }
      })
      .on('link[rel="canonical"]', {
        element(element) {
          element.remove();
        }
      })
      .on('meta[property="og:url"]', {
        element(element) {
          element.remove();
        }
      })
      .on('meta[property="og:title"],meta[property="og:description"],meta[property="og:image"],meta[property="og:type"],meta[property="og:site_name"],meta[property="article:published_time"],meta[name="twitter:card"],meta[name="twitter:title"],meta[name="twitter:description"],meta[name="twitter:image"],meta[name="twitter:url"]', {
        element(element) {
          if (articleMeta) element.remove();
        }
      })
      .on('html', {
        element(element) {
          element.setAttribute('data-insight-forge-theme', 'liquid-glass');
          // Distinguish reading pages from indexes without changing source articles.
          const layout = isLikelyArticle ? 'article' :
            (!routePath || routePath === 'index') ? 'home' :
            ['anime','movies','tech','gaming','space-science','sports','automobile'].includes(routePath) ? 'category' :
            routePath === 'latest-news' ? 'archive' : routePath === 'search' ? 'search' : 'info';
          element.setAttribute('data-if-layout', layout);
        }
      })
      .on('nav a[href]', {
        element(element) {
          try {
            const target = new URL(element.getAttribute('href'), url);
            if (target.origin !== url.origin || target.hash) return;
            const linkedRoute = articlePath(target.pathname).toLowerCase().replace(/^index$/, '');
            const currentRoute = routePath.replace(/^index$/, '');
            if (linkedRoute === currentRoute) element.setAttribute('aria-current', 'page');
            else if (articleMeta) {
              const categoryRoutes = {Anime:'anime',Movies:'movies',Technology:'tech',Space:'space-science',Gaming:'gaming',Automobile:'automobile',Sports:'sports'};
              if (linkedRoute === categoryRoutes[articleMeta.category]) element.setAttribute('data-if-section', 'true');
            }
          } catch {}
        }
      })
      .on('main img', {
        element(element) {
          if (articleMeta && !element.getAttribute('data-if-article-image')) {
            element.setAttribute('src', articleMeta.image);
            element.setAttribute('alt', articleMeta.title);
            element.setAttribute('loading', 'eager');
            element.setAttribute('decoding', 'async');
            element.setAttribute('data-if-article-image', 'true');
          }
        }
      })
      .on('main', {
        element(element) {
          if (breadcrumbMarkup) element.prepend(breadcrumbMarkup, { html: true });
        }
      })
      .on('div#disqus_thread', {
        element(element) {
          if (relatedHtml) {
            element.before(relatedHtml, { html: true });
          }
        }
      })
      .on('body', {
        element(element) {
          element.append(`<script>(function(){var navs=document.querySelectorAll('nav');navs.forEach(function(nav){var wrap=nav.querySelector('.nav-container')||nav;if(!wrap.querySelector('a[data-search-link],a[href="search.html"],a[href="/search.html"],a[href="search"],a[href="/search"]')){var s=document.createElement('a');s.href='search.html';s.textContent='🔍 Search';s.setAttribute('data-search-link','true');s.setAttribute('aria-label','Search Insight Forge');wrap.appendChild(s)}if(!wrap.querySelector('a[href*="faq.html"]')){var f=document.createElement('a');f.href='faq.html';f.textContent='FAQ';wrap.appendChild(f)}});document.addEventListener('click',function(ev){var a=ev.target.closest&&ev.target.closest('a[href]');if(!a||a.target==='_blank')return;try{var u=new URL(a.href,location.href);if(u.origin!==location.origin||!u.pathname.endsWith('.html'))return;if(u.pathname==='/latest-news.html'||u.pathname==='/search.html')return;var eventType=a.hasAttribute('data-search-result')?'search':'click';var body=JSON.stringify({event:eventType,url:u.pathname});if(navigator.sendBeacon){navigator.sendBeacon('/api/track',new Blob([body],{type:'application/json'}));}}catch(e){}});})();</script>`, { html: true });
        }
      })
      .transform(response);

    const headers = new Headers(themed.headers);
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
    return new Response(themed.body, {
      status: themed.status,
      statusText: themed.statusText,
      headers
    });
  }
};
