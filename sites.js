// Shared detection logic (classic script: loaded by the content script and the popup).

// Sites where auto-tracking is on by default. Users can toggle any other site from the popup.
const DEFAULT_SITES = ["chikari.moe", "freewebnovel.com", "novelping.com", "novelarrow.com"];

// Exact rules for supported sites (structure taken from the LNReader plugins).
//   pattern: regex on location.pathname with named groups `slug` and (optional) `chapter`.
//            Must match only chapter pages, so series index pages are ignored.
//   titleMeta: selector of a <meta content="Series Name">
//   title(match): async function returning the series title (e.g. from the site's API)
const NOVELPING = {
  // /book/<slug>/chapter-1602-1600-ghost  (some chapters have no number: /book/<slug>/day-one-...)
  pattern: /^\/book\/(?<slug>[^/]+)\/(?:chapter-(?<chapter>\d+(?:\.\d+)?))?[^/]*\/?$/i,
};
const SITE_RULES = {
  "chikari.moe": {
    // Single-page app: /novels/<slug>/<n>  or  /series/<slug>/<n>
    pattern: /^\/(?<section>novels|series)\/(?<slug>[^/]+)\/(?<chapter>\d+(?:\.\d+)?)\/?$/i,
    async title(m) {
      const res = await fetch(`/api/${m.groups.section}/${encodeURIComponent(m.groups.slug)}`);
      return res.ok ? (await res.json()).title || null : null;
    },
  },
  "freewebnovel.com": {
    // /novel/<slug>/chapter-1116   (older: /novel/<slug>.html/chapter-1116.html)
    pattern: /^\/novel\/(?<slug>[^/]+?)(?:\.html)?\/(?:chapter-(?<chapter>\d+(?:\.\d+)?))?[^/]*\/?$/i,
    titleMeta: 'meta[property="og:novel:novel_name"]',
  },
  "novelping.com": NOVELPING,
  "novelarrow.com": NOVELPING, // novelarrow.com redirects to novelping.com
};

// ---------- generic fallback for user-added sites ----------

const CHAPTER_WORDS = new Set(["chapter", "chapters", "chap", "ch", "episode", "ep", "c"]);
const GENERIC_SEGMENTS = new Set([
  "series", "manga", "manhwa", "manhua", "comic", "comics", "novel", "novels", "read",
  "reader", "webtoon", "webtoons", "title", "titles", "book", "books", "viewer", "fiction",
  "en", "list", "chapter", "chapters", "episode", "episodes", "watch", "view",
]);
const QUERY_KEYS = ["chapter", "ch", "chapter_no", "episode", "ep", "episode_no"];
const SEG_RE = /^(?:(.*?)[-_])?(?:chapter|chap|ch|episode|ep|c)[-_.]?(\d+(?:\.\d+)?)(?:[-_].*)?$/i;
const TEXT_RE = /\b(?:chapter|chap\.?|ch\.?|episode|ep\.?)\s*#?\s*(\d+(?:\.\d+)?)/i;

function bareHost(host) {
  return host.toLowerCase().replace(/^www\./, "");
}
function hostMatches(host, site) {
  host = bareHost(host);
  return host === site || host.endsWith("." + site);
}
function siteFor(host, sites) {
  return sites.find((s) => hostMatches(host, s)) || null;
}
function ruleFor(host) {
  const key = Object.keys(SITE_RULES).find((s) => hostMatches(host, s));
  return key ? SITE_RULES[key] : {};
}

function normalizeSlug(s) {
  return s
    .toLowerCase()
    .replace(/\.(html?|php)$/, "")
    .replace(/[-_](?:[0-9a-f]{6,}|\d{4,})$/, "") // drop rotating id suffixes like -a1b2c3d4
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
function humanize(slug) {
  return slug.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function meaningfulBefore(segs, i) {
  for (let j = i - 1; j >= 0; j--) {
    const s = segs[j];
    if (GENERIC_SEGMENTS.has(s.toLowerCase()) || s.length < 2) continue;
    if (/^\d+$/.test(s) || /^[0-9a-f-]{8,}$/i.test(s)) continue; // numeric ids / uuids
    return s;
  }
  return null;
}

// Generic: chapter number + series slug from any URL.
function parseUrlGeneric(href) {
  const u = new URL(href);
  const segs = u.pathname
    .split("/")
    .filter(Boolean)
    .map((s) => {
      try { return decodeURIComponent(s); } catch { return s; }
    });
  let chapter = null;
  let slug = null;
  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i].replace(/\.(html?|php)$/i, "");
    const m = seg.match(SEG_RE);
    if (m) {
      chapter = parseFloat(m[2]);
      slug = m[1] || meaningfulBefore(segs, i);
      break;
    }
    // .../chapter/142
    if (/^\d+(\.\d+)?$/.test(seg) && i > 0 && CHAPTER_WORDS.has(segs[i - 1].toLowerCase())) {
      chapter = parseFloat(seg);
      slug = meaningfulBefore(segs, i - 1);
      break;
    }
  }
  if (chapter == null) {
    for (const k of QUERY_KEYS) {
      const v = u.searchParams.get(k);
      if (v && /^\d+(\.\d+)?$/.test(v)) {
        chapter = parseFloat(v);
        slug = meaningfulBefore(segs, segs.length);
        break;
      }
    }
  }
  return { chapter, slug: slug ? normalizeSlug(slug) || null : null };
}

// "Solo Leveling Chapter 142 - Site"  or  "Ch. 5 - Series Name - Site"
function parseTitleText(text) {
  const m = text.match(TEXT_RE);
  if (!m) return null;
  const before = text.slice(0, m.index).replace(/[\s\-–—|:•,]+$/, "").trim();
  const after = text.slice(m.index + m[0].length).replace(/^[\s\-–—|:•,]+/, "").trim();
  const title = before || after.split(/\s+[-–—|]\s+/)[0] || null;
  return { chapter: parseFloat(m[1]), title: title && title.length <= 200 ? title : null };
}

// Chapter number + series title from the page's HTML.
function parsePage() {
  const pick = (sel, attr) => {
    const el = document.querySelector(sel);
    return el ? (attr ? el.getAttribute(attr) : el.textContent)?.trim() : null;
  };
  const texts = [pick('meta[property="og:title"]', "content"), document.title, pick("h1")];
  const res = { chapter: null, title: null };
  for (const t of texts) {
    if (!t) continue;
    const p = parseTitleText(t);
    if (!p) continue;
    res.chapter ??= p.chapter;
    res.title ??= p.title;
    if (res.chapter != null && res.title) break;
  }
  if (res.chapter == null) {
    // Chapter dropdown: <select><option selected>Chapter 142</option>
    for (const opt of document.querySelectorAll("select option:checked")) {
      const m = opt.textContent.match(TEXT_RE);
      if (m) { res.chapter = parseFloat(m[1]); break; }
    }
  }
  return res;
}

// Full detection: URL first, then the page, else chapter = null (→ manual).
//   key: stable id of the series on this site (used to remember the user's answer)
async function detect(href, host, sites) {
  const rule = ruleFor(host);
  const page = parsePage();
  let chapter = null;
  let key = null;
  let title = null;

  if (rule.pattern) {
    const m = new URL(href).pathname.match(rule.pattern);
    if (m) {
      key = m.groups.slug.toLowerCase();
      if (m.groups.chapter != null) chapter = parseFloat(m.groups.chapter);
      if (rule.title) {
        try { title = await rule.title(m); } catch {}
      }
      if (!title && rule.titleMeta) {
        title = document.querySelector(rule.titleMeta)?.getAttribute("content")?.trim() || null;
      }
    }
  } else {
    const g = parseUrlGeneric(href);
    chapter = g.chapter;
    key = g.slug || (page.title ? normalizeSlug(page.title) || null : null);
  }

  const source = chapter != null ? "url" : page.chapter != null && key ? "page" : null;
  if (chapter == null && key) chapter = page.chapter;
  title ||= page.title || (key ? humanize(key) : null);

  const matched = siteFor(host, sites);
  return {
    site: matched || bareHost(host),
    recognized: !!matched,
    chapter,
    source,
    title,
    key,
    url: href,
  };
}

async function getSites() {
  const { sites } = await chrome.storage.local.get("sites");
  return sites ?? DEFAULT_SITES;
}
