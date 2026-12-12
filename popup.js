const $ = (id) => document.getElementById(id);

async function send(type, payload) {
  const res = await chrome.runtime.sendMessage({ type, payload });
  if (!res) throw new Error("No response from extension");
  if (!res.ok) throw new Error(res.error);
  return res.data;
}

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? "" : v);
  }
  for (const c of [].concat(children)) if (c != null) node.append(c);
  return node;
}

function setStatus(node, text, isError = false) {
  node.textContent = text;
  node.className = `status${isError ? " err" : ""}`;
}

function timeAgo(iso) {
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// ---------- auth ----------

function showAuth() {
  $("main").hidden = true;
  $("auth").hidden = false;
  $("username").focus();
}

$("auth-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const action = e.submitter?.dataset.action || "login";
  const status = $("auth-status");
  const buttons = $("auth-form").querySelectorAll("button");
  buttons.forEach((b) => (b.disabled = true));
  setStatus(status, action === "login" ? "Logging in…" : "Creating account…");
  try {
    const { user } = await send(`auth:${action}`, {
      username: $("username").value,
      password: $("password").value,
    });
    $("password").value = "";
    setStatus(status, "");
    showMain(user);
  } catch (err) {
    setStatus(status, err.message, true);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
});

$("logout").addEventListener("click", async () => {
  await send("auth:logout");
  showAuth();
});

// ---------- tabs ----------

const loaders = { page: loadPageTab, mine: loadMineTab, friends: loadFriendsTab };

document.querySelectorAll("nav button").forEach((btn) =>
  btn.addEventListener("click", () => openTab(btn.dataset.tab))
);

function openTab(name) {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  for (const key of Object.keys(loaders)) $(`tab-${key}`).hidden = key !== name;
  loaders[name]().catch((err) => {
    $(`tab-${name}`).replaceChildren(el("p", { class: "status err", text: err.message }));
  });
}

function showMain(user) {
  $("auth").hidden = true;
  $("main").hidden = false;
  $("me").textContent = user.username;
  openTab("page");
}

// ---------- "This page": detection + manual tracking ----------

async function loadPageTab() {
  const root = $("tab-page");
  root.replaceChildren(el("p", { class: "muted", text: "Checking this page…" }));

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let info = null;
  try {
    info = await chrome.tabs.sendMessage(tab.id, { type: "detect" });
  } catch {}
  const entries = await send("entries:list");

  root.replaceChildren();
  if (info) root.append(siteCard(tab, info.detection));
  root.append(trackForm(tab, info, entries));
}

function siteCard(tab, d) {
  const box = el("input", { type: "checkbox", checked: d.recognized });
  box.addEventListener("change", async () => {
    let sites = await getSites();
    if (box.checked) sites = [...new Set([...sites, bareHost(new URL(tab.url).hostname)])];
    else sites = sites.filter((s) => !hostMatches(new URL(tab.url).hostname, s));
    await chrome.storage.local.set({ sites });
  });

  let detected;
  if (d.chapter != null) {
    detected = `Detected: ${d.title || "?"} · Ch ${d.chapter} (from ${d.source === "url" ? "URL" : "page"})`;
  } else {
    detected = "No chapter detected on this page — use the form below.";
  }
  return el("div", { class: "card" }, [
    el("label", { class: "toggle" }, [box, `Auto-track on ${d.site}`]),
    el("p", { class: "muted", text: detected, style: "margin:6px 0 0" }),
  ]);
}

function trackForm(tab, info, entries) {
  const d = info?.detection || null;
  const link = info?.link || null;
  const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

  const select = el("select", {}, el("option", { value: "", text: "+ New entry" }));
  for (const e of entries) select.append(el("option", { value: e.id, text: `${e.title} (ch ${e.chapter})` }));
  const guess =
    link?.entry_id ||
    entries.find((e) => d && d.title && norm(e.title) === norm(d.title))?.id ||
    "";
  select.value = guess;

  const titleInput = el("input", { value: d?.title || "", placeholder: "Series name" });
  const titleLabel = el("label", {}, ["Title", titleInput]);
  const chapterInput = el("input", { type: "number", step: "any", min: "0", value: d?.chapter ?? "" });
  const saveBtn = el("button", { class: "primary", type: "submit", text: "Save progress" });
  const status = el("p", { class: "status" });

  const sync = () => (titleLabel.hidden = !!select.value);
  select.addEventListener("change", sync);
  sync();

  const pageUrl = d ? tab.url : null;
  const form = el("form", { class: "card" }, [
    el("b", { text: link ? `Linked to “${link.entries.title}”` : "Track manually" }),
    el("label", {}, ["Series", select]),
    titleLabel,
    el("label", {}, ["Chapter", chapterInput]),
    el("div", { class: "row" }, saveBtn),
    status,
  ]);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const chapter = parseFloat(chapterInput.value);
    if (Number.isNaN(chapter) || chapter < 0) return setStatus(status, "Enter a valid chapter", true);
    saveBtn.disabled = true;
    setStatus(status, "Saving…");
    try {
      let id = select.value;
      if (!id) {
        const title = titleInput.value.trim();
        if (!title) throw new Error("Enter a title");
        id = (await send("entries:create", { title, chapter, url: pageUrl, site: d?.site })).id;
      } else {
        await send("entries:set", { id, chapter, url: pageUrl, site: d?.site });
      }
      // Remember this series on this site so future chapters save automatically.
      if (d?.key) {
        await send("links:set", { site: d.site, slug: d.key, entry_id: id });
        chrome.tabs.sendMessage(tab.id, { type: "recheck" }).catch(() => {});
      }
      setStatus(status, "Saved ✓");
      setTimeout(() => loadPageTab(), 700);
    } catch (err) {
      setStatus(status, err.message, true);
      saveBtn.disabled = false;
    }
  });
  return form;
}

// ---------- "My list" ----------

async function loadMineTab() {
  const root = $("tab-mine");
  root.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
  const entries = await send("entries:list");
  if (!entries.length) {
    root.replaceChildren(el("p", { class: "muted", text: "Nothing tracked yet. Open a chapter on a supported site." }));
    return;
  }

  const list = el("ul", { class: "list" });
  for (const e of entries) {
    const ch = el("span", { class: "ch", text: `Ch ${e.chapter}` });
    const bump = async (delta) => {
      const next = Math.max(0, Number(e.chapter) + delta);
      try {
        await send("entries:set", { id: e.id, chapter: next });
        e.chapter = next;
        ch.textContent = `Ch ${next}`;
      } catch (err) {
        alert(err.message);
      }
    };
    const titleNode = e.last_url
      ? el("a", { href: e.last_url, target: "_blank", text: e.title, title: e.title })
      : el("span", { text: e.title, title: e.title });

    list.append(
      el("li", {}, [
        el("span", { class: "title" }, titleNode),
        el("button", { class: "small", text: "−", title: "Previous chapter", onclick: () => bump(-1) }),
        ch,
        el("button", { class: "small", text: "+", title: "Next chapter", onclick: () => bump(1) }),
        el("button", {
          class: "small",
          text: "✕",
          title: "Delete",
          onclick: async () => {
            if (!confirm(`Delete “${e.title}”?`)) return;
            await send("entries:delete", { id: e.id });
            loadMineTab();
          },
        }),
      ])
    );
  }
  root.replaceChildren(list);
}

// ---------- "Friends" ----------

async function loadFriendsTab() {
  const root = $("tab-friends");
  root.replaceChildren(el("p", { class: "muted", text: "Loading…" }));
  const rows = await send("friends:list");
  if (!rows.length) {
    root.replaceChildren(el("p", { class: "muted", text: "Your friends haven't tracked anything yet." }));
    return;
  }

  const byUser = new Map();
  for (const r of rows) {
    const name = r.profiles?.username || "unknown";
    if (!byUser.has(name)) byUser.set(name, []);
    byUser.get(name).push(r);
  }

  const container = el("div", { style: "max-height:400px;overflow-y:auto" });
  for (const [name, items] of [...byUser].sort((a, b) => a[0].localeCompare(b[0]))) {
    const list = el("ul", { class: "list" });
    for (const r of items) {
      list.append(
        el("li", {}, [
          el("span", { class: "title" },
            r.last_url
              ? el("a", { href: r.last_url, target: "_blank", text: r.title, title: r.title })
              : el("span", { text: r.title, title: r.title })),
          el("span", { class: "ch", text: `Ch ${r.chapter}` }),
          el("span", { class: "muted", text: timeAgo(r.updated_at) }),
        ])
      );
    }
    container.append(el("h4", { text: name }), list);
  }
  root.replaceChildren(container);
}

// ---------- start ----------

send("auth:session")
  .then(({ user }) => (user ? showMain(user) : showAuth()))
  .catch(() => showAuth());
