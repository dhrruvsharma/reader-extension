// Runs on every page; only acts on recognized sites when logged in.
(() => {
  const DWELL_MS = 15000; // stay this long on a chapter before it counts as read
  const SETTLE_MS = 1200; // let SPA pages render their title first

  let lastHref = null;
  let dwellTimer = null;
  let uiHost = null;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");

  async function send(type, payload) {
    const res = await chrome.runtime.sendMessage({ type, payload });
    if (!res) throw new Error("No response from extension");
    if (!res.ok) throw new Error(res.error);
    return res.data;
  }

  // "Not now" is remembered for this tab session only.
  const DISMISS_KEY = "reader-tracker-dismissed";
  const dismissed = () => JSON.parse(sessionStorage.getItem(DISMISS_KEY) || "[]");
  const dismiss = (key) =>
    sessionStorage.setItem(DISMISS_KEY, JSON.stringify([...new Set([...dismissed(), key])]));

  async function check(force = false) {
    if (!force && location.href === lastHref) return;
    lastHref = location.href;
    clearTimeout(dwellTimer);
    removeUI();

    const sites = await getSites();
    if (!siteFor(location.hostname, sites)) return;
    await sleep(SETTLE_MS);
    if (location.href !== lastHref) return;

    const { user } = await send("auth:session");
    if (!user) return;

    const d = await detect(location.href, location.hostname, sites);
    if (location.href !== lastHref) return;
    if (!d.key || d.chapter == null) return; // not a chapter page; popup handles manual

    const link = await send("links:get", { site: d.site, slug: d.key });
    if (link) {
      const href = location.href;
      dwellTimer = setTimeout(async () => {
        if (location.href !== href) return;
        try {
          const r = await send("entries:advance", {
            id: link.entry_id, chapter: d.chapter, url: href, site: d.site,
          });
          if (r.updated) toast(`Saved · ${link.entries.title} — Ch ${d.chapter}`);
        } catch (e) {
          toast(`Couldn't save: ${e.message}`, true);
        }
      }, DWELL_MS);
    } else if (!dismissed().includes(d.key)) {
      showPrompt(d);
    }
  }

  // ---------- UI (shadow DOM so site CSS can't break it) ----------

  const CSS = `
    :host { all: initial; }
    .box { font: 13px/1.4 system-ui, sans-serif; color: #e8e8ea; background: #1c1c21;
      border: 1px solid #33333b; border-radius: 10px; padding: 14px; width: 280px;
      box-shadow: 0 8px 30px rgba(0,0,0,.35); }
    .toast { width: auto; max-width: 320px; padding: 10px 14px; }
    .toast.err { border-color: #a33; }
    h3 { margin: 0 0 4px; font-size: 14px; }
    .sub { color: #9a9aa5; margin-bottom: 10px; }
    label { display: block; color: #9a9aa5; font-size: 11px; margin: 8px 0 3px; }
    select, input { width: 100%; box-sizing: border-box; background: #121216; color: #e8e8ea;
      border: 1px solid #33333b; border-radius: 6px; padding: 6px 8px; font: inherit; }
    .row { display: flex; gap: 8px; margin-top: 12px; }
    button { flex: 1; font: inherit; border-radius: 6px; padding: 7px; cursor: pointer;
      border: 1px solid #33333b; background: #26262d; color: #e8e8ea; }
    button.primary { background: #6d5dfc; border-color: #6d5dfc; color: #fff; }
    button:disabled { opacity: .6; cursor: default; }
    .status { margin-top: 8px; min-height: 1em; color: #9a9aa5; }
    .status.err { color: #ff7b7b; }
  `;

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "class") node.className = v;
      else if (k === "text") node.textContent = v;
      else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) node.append(c);
    return node;
  }

  function mount(child) {
    removeUI();
    uiHost = document.createElement("div");
    uiHost.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;";
    const shadow = uiHost.attachShadow({ mode: "closed" });
    shadow.append(el("style", { text: CSS }), child);
    document.documentElement.append(uiHost);
  }

  function removeUI() {
    uiHost?.remove();
    uiHost = null;
  }

  function toast(msg, isError = false) {
    const box = el("div", { class: `box toast${isError ? " err" : ""}`, text: msg });
    mount(box);
    const mine = uiHost;
    setTimeout(() => { if (uiHost === mine) removeUI(); }, 3500);
  }

  async function showPrompt(d) {
    let entries = [];
    try { entries = await send("entries:list"); } catch {}
    if (location.href !== d.url) return;

    const select = el("select", {}, el("option", { value: "", text: "+ New entry" }));
    let guessed = "";
    for (const e of entries) {
      select.append(el("option", { value: e.id, text: `${e.title} (ch ${e.chapter})` }));
      if (!guessed && (norm(e.title) === norm(d.title) || normalizeSlug(e.title) === d.key)) {
        guessed = e.id;
      }
    }
    select.value = guessed;

    const titleInput = el("input", { value: d.title || "", placeholder: "Series name" });
    const titleWrap = el("div", {}, [el("label", { text: "Title" }), titleInput]);
    const chapterInput = el("input", { type: "number", step: "any", min: "0", value: String(d.chapter) });
    const status = el("div", { class: "status" });
    const syncTitle = () => (titleWrap.style.display = select.value ? "none" : "block");
    select.addEventListener("change", syncTitle);
    syncTitle();

    const trackBtn = el("button", { class: "primary", text: "Track" });
    const laterBtn = el("button", { text: "Not now" });

    laterBtn.addEventListener("click", () => { dismiss(d.key); removeUI(); });
    trackBtn.addEventListener("click", async () => {
      const chapter = parseFloat(chapterInput.value);
      if (Number.isNaN(chapter) || chapter < 0) return setStatus("Enter a valid chapter", true);
      trackBtn.disabled = true;
      setStatus("Saving…");
      try {
        let id = select.value;
        if (!id) {
          const title = titleInput.value.trim();
          if (!title) throw new Error("Enter a title");
          id = (await send("entries:create", { title, chapter, url: d.url, site: d.site })).id;
        } else {
          await send("entries:set", { id, chapter, url: d.url, site: d.site });
        }
        await send("links:set", { site: d.site, slug: d.key, entry_id: id });
        setStatus("Tracking! Next chapters on this site save automatically.");
        setTimeout(removeUI, 2200);
      } catch (e) {
        setStatus(e.message, true);
        trackBtn.disabled = false;
      }
    });

    function setStatus(text, isError = false) {
      status.textContent = text;
      status.className = `status${isError ? " err" : ""}`;
    }

    mount(
      el("div", { class: "box" }, [
        el("h3", { text: "What are you reading?" }),
        el("div", { class: "sub", text: `Chapter ${d.chapter} detected on ${d.site}` }),
        el("label", { text: "Series" }),
        select,
        titleWrap,
        el("label", { text: "Chapter" }),
        chapterInput,
        el("div", { class: "row" }, [laterBtn, trackBtn]),
        status,
      ])
    );
  }

  // ---------- wiring ----------

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "detect") {
      (async () => {
        const sites = await getSites();
        const detection = await detect(location.href, location.hostname, sites);
        let link = null;
        if (detection.key) {
          try { link = await send("links:get", { site: detection.site, slug: detection.key }); } catch {}
        }
        sendResponse({ detection, link });
      })();
      return true;
    }
    if (msg?.type === "recheck") {
      check(true).catch(() => {});
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.sites || changes.session) check(true).catch(() => {});
  });

  // SPA sites change the URL without reloading.
  setInterval(() => check().catch(() => {}), 1000);
  check().catch(() => {});
})();
