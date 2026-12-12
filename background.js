import { SUPABASE_URL, SUPABASE_ANON_KEY, EMAIL_DOMAIN } from "./config.js";

const AUTH = `${SUPABASE_URL}/auth/v1`;
const REST = `${SUPABASE_URL}/rest/v1`;
const USERNAME_RE = /^[a-z0-9_]{3,24}$/;
const enc = encodeURIComponent;

// ---------- session ----------

async function getSession() {
  const { session } = await chrome.storage.local.get("session");
  return session || null;
}

async function saveSession(data) {
  const session = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at || Math.floor(Date.now() / 1000) + data.expires_in,
    user: { id: data.user.id, username: data.user.user_metadata?.username },
  };
  await chrome.storage.local.set({ session });
  return session;
}

async function authPost(path, body, token) {
  const headers = { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(AUTH + path, { method: "POST", headers, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.msg || json.error_description || json.message || `Auth error (${res.status})`);
  }
  return json;
}

let refreshing = null;
async function validSession() {
  const s = await getSession();
  if (!s) throw new Error("Not logged in");
  if (s.expires_at - 60 > Date.now() / 1000) return s;
  refreshing ??= (async () => {
    try {
      return await saveSession(
        await authPost("/token?grant_type=refresh_token", { refresh_token: s.refresh_token })
      );
    } catch {
      await chrome.storage.local.remove("session");
      throw new Error("Session expired, please log in again");
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

// ---------- REST ----------

async function rest(path, { method = "GET", body, prefer } = {}) {
  const s = await validSession();
  const headers = { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${s.access_token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (prefer) headers.Prefer = prefer;
  const res = await fetch(REST + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    if (json?.code === "23505") throw new Error("You already have an entry with that title");
    throw new Error(json?.message || `Request failed (${res.status})`);
  }
  return json;
}

function credentials({ username, password }) {
  username = (username || "").trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    throw new Error("Username: 3–24 characters, letters, numbers or _");
  }
  if (!password || password.length < 6) throw new Error("Password must be at least 6 characters");
  return { username, email: `${username}@${EMAIL_DOMAIN}`, password };
}

// ---------- message handlers ----------

const handlers = {
  async "auth:session"() {
    const s = await getSession();
    return { user: s ? s.user : null };
  },

  async "auth:signup"(p) {
    const { username, email, password } = credentials(p);
    const data = await authPost("/signup", { email, password, data: { username } }).catch((e) => {
      if (/already registered|already exists/i.test(e.message)) throw new Error("Username is taken");
      throw e;
    });
    if (!data.access_token) {
      throw new Error('Account created, but "Confirm email" is ON in Supabase. Turn it off, then log in.');
    }
    return { user: (await saveSession(data)).user };
  },

  async "auth:login"(p) {
    const { email, password } = credentials(p);
    const data = await authPost("/token?grant_type=password", { email, password }).catch((e) => {
      if (/invalid login/i.test(e.message)) throw new Error("Wrong username or password");
      throw e;
    });
    return { user: (await saveSession(data)).user };
  },

  async "auth:logout"() {
    const s = await getSession();
    if (s) authPost("/logout", {}, s.access_token).catch(() => {});
    await chrome.storage.local.remove("session");
    return {};
  },

  async "entries:list"() {
    const s = await validSession();
    return rest(`/entries?user_id=eq.${s.user.id}&order=updated_at.desc`);
  },

  async "entries:create"({ title, chapter, url, site }) {
    const rows = await rest("/entries", {
      method: "POST",
      body: { title: title.trim(), chapter, last_url: url || null, last_site: site || null },
      prefer: "return=representation",
    });
    return rows[0];
  },

  // Explicit set (manual): may move the chapter backwards.
  async "entries:set"({ id, chapter, url, site }) {
    const body = { chapter };
    if (url) Object.assign(body, { last_url: url, last_site: site || null });
    const rows = await rest(`/entries?id=eq.${enc(id)}`, {
      method: "PATCH",
      body,
      prefer: "return=representation",
    });
    return rows[0];
  },

  // Automatic: only moves forward (the filter makes it atomic).
  async "entries:advance"({ id, chapter, url, site }) {
    const rows = await rest(`/entries?id=eq.${enc(id)}&chapter=lt.${enc(chapter)}`, {
      method: "PATCH",
      body: { chapter, last_url: url, last_site: site },
      prefer: "return=representation",
    });
    return { updated: rows.length > 0, entry: rows[0] || null };
  },

  async "entries:delete"({ id }) {
    await rest(`/entries?id=eq.${enc(id)}`, { method: "DELETE" });
    return {};
  },

  async "links:get"({ site, slug }) {
    const s = await validSession();
    const rows = await rest(
      `/entry_links?user_id=eq.${s.user.id}&site=eq.${enc(site)}&slug=eq.${enc(slug)}` +
        `&select=entry_id,entries(id,title,chapter)`
    );
    return rows[0] || null;
  },

  async "links:set"({ site, slug, entry_id }) {
    const s = await validSession();
    await rest("/entry_links?on_conflict=user_id,site,slug", {
      method: "POST",
      body: { user_id: s.user.id, site, slug, entry_id },
      prefer: "resolution=merge-duplicates,return=minimal",
    });
    return {};
  },

  async "friends:list"() {
    const s = await validSession();
    return rest(
      `/entries?user_id=neq.${s.user.id}` +
        `&select=title,chapter,updated_at,last_url,profiles(username)&order=updated_at.desc&limit=300`
    );
  },
};

// ---------- keep-alive ----------
// Backup for the GitHub Actions job: ping once a day while the browser is open,
// so the free-tier Supabase project isn't paused for inactivity.

const KEEPALIVE = "supabase-keepalive";

async function ping() {
  await fetch(`${REST}/rpc/ping`, {
    method: "POST",
    headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: "{}",
  }).catch(() => {});
}

async function ensureKeepalive() {
  if (!(await chrome.alarms.get(KEEPALIVE))) {
    chrome.alarms.create(KEEPALIVE, { delayInMinutes: 1, periodInMinutes: 24 * 60 });
  }
}

chrome.runtime.onInstalled.addListener(ensureKeepalive);
chrome.runtime.onStartup.addListener(ensureKeepalive);
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === KEEPALIVE) ping();
});

// ---------- messaging ----------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  const handler = handlers[msg?.type];
  if (!handler) return false;
  handler(msg.payload || {}).then(
    (data) => sendResponse({ ok: true, data }),
    (err) => sendResponse({ ok: false, error: err.message || String(err) })
  );
  return true; // async response
});
