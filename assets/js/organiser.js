// Organiser app: sign in, events, registrations → passes, links, gate code, live counter.
import {
  cfg, configured, artUrl, posterSrc, POSTER_BUCKET, POSTER_MAX_BYTES, POSTER_MIME_TYPES,
  passUrl, gateUrl, fmtCode, fmtWhen, fmtTime, fmtDay, esc, plural,
  store, copyText, toast, download, qrSvg, I, paintIcons, PAUSED_MSG, escT, typo,
} from "./core.js";
import { parseTable, analyse, toPasses, toCsv, isEmail, isPhone } from "./csv.js";
import {
  DEFAULT_MODULES, normalizeModules, normalizeConfig, renderModuleSelector,
  renderOverviewPanel, renderDistributionPanel, renderVolunteersPanel, renderSessionsPanel, renderReportsPanel,
} from "./modules.js";

const view = document.getElementById("view");
const roleEl = document.getElementById("role");
let sb = null;
let session = null;
let live = null;          // realtime channel for the open event
let pollTimer = null;

const MAX_ROWS = 5000;

// ─────────────────────────────────────────────── boot

function notConfigured() {
  view.innerHTML = `
    <section class="stack narrow">
      <div class="poster hero-poster" id="art"><h1 class="poster-title ink">Almost there</h1><p class="poster-club">Connect your Supabase project</p></div>
      <ol class="sub" style="padding-left:20px;margin:6px 0 0;display:grid;gap:6px">
        <li>Create a free project at supabase.com.</li>
        <li>Run <b>schema.sql</b> in its SQL editor.</li>
        <li>Put the project URL and anon key in <b>config.js</b>.</li>
      </ol>
      <a class="btn" href="https://github.com/punithkumar-060308/gatepass#host-your-own-copy-free-5-steps" rel="noopener">Read the 5-step guide ${I.open}</a>
    </section>`;
  view.querySelector("#art").style.backgroundImage = `url("${artUrl(0)}")`;
}

async function boot() {
  if (!configured || !window.supabase) return notConfigured();
  sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { flowType: "implicit", detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
  });
  const hashErr = new URLSearchParams((location.hash || "").replace(/^#/, "")).get("error_description");
  const { data } = await sb.auth.getSession();
  session = data.session;
  sb.auth.onAuthStateChange((evt, s) => {
    const was = !!session;
    session = s;
    if (evt === "SIGNED_OUT" || (!was && s)) route();
  });
  window.addEventListener("hashchange", route);
  if (hashErr && !session) {
    history.replaceState(null, "", location.pathname);
    return signInView(/expired|invalid/i.test(hashErr) ? "That sign-in link expired or was already used. Send a new one." : hashErr);
  }
  route();
}

function route() {
  stopLive();
  const h = location.hash || "";
  if (/access_token|error_description|refresh_token/.test(h)) return; // the SDK is still reading a sign-in link
  if (route.last !== undefined && route.last !== h) window.scrollTo(0, 0);
  route.last = h;
  if (!session) return signInView();
  roleEl.innerHTML = `Organiser <button class="icon-btn" type="button" id="signout" title="Sign out (${esc(session.user.email || "")})" aria-label="Sign out" style="width:36px;height:36px;margin-left:4px">${I.out}</button>`;
  roleEl.querySelector("#signout").addEventListener("click", async () => { await sb.auth.signOut(); location.hash = ""; });
  const m = h.match(/^#\/e\/([0-9a-f-]{36})(\/edit)?$/);
  if (h === "#/new") return eventForm();
  if (m) return m[2] ? eventForm(m[1]) : eventView(m[1]);
  return listView();
}

function fail(e) {
  const msg = e?.message || String(e);
  const paused = /fetch|network|Failed to fetch|5\d\d/.test(msg) ? PAUSED_MSG + " Or check your connection." : msg;
  view.innerHTML = `<section class="empty"><h3>Something broke</h3><p class="sub">${esc(paused)}</p><p style="margin-top:14px"><button class="btn small" type="button" onclick="location.reload()">${I.refresh}Try again</button></p></section>`;
}

// ─────────────────────────────────────────────── sign in

function signInView(errMsg = "") {
  roleEl.textContent = "Organiser";
  document.title = "EntryPass · QR entry passes for events";
  view.innerHTML = `
    <section class="signin">
      <img class="hero-poster-img" src="assets/art/hero.jpg" alt="Free entry passes for your next event">
      <div class="stack" style="margin-top:14px">
      <p class="sub" style="font-size:17px;color:var(--blue)">Upload your registrations sheet and everyone gets their own QR pass. At the gate, any phone becomes the scanner. A screenshot of a pass works once.</p>

      ${cfg.emailSignIn === false ? `
      <p class="err" id="sErr" role="alert" ${errMsg ? "" : "hidden"}>${esc(errMsg)}</p>
      <button class="btn-primary compact" type="button" id="google"><span class="gdisc">${I.google}</span><span class="label">Continue with Google</span><span class="arrow">${I.arrow}</span></button>
      <p class="fine" style="margin:0">Organisers sign in with Google. Gate staff and attendees never need an account.</p>` : `
      <form id="signin" class="stack" novalidate style="margin-top:6px">
        <label class="field"><span>Organiser email</span>
          <input class="input" type="email" id="email" autocomplete="email" inputmode="email" placeholder="you@college.edu" required value="${esc(store.get("gp.email", ""))}">
        </label>
        <p class="err" id="sErr" role="alert" ${errMsg ? "" : "hidden"}>${esc(errMsg)}</p>
        <button class="btn-primary compact" type="submit" id="sendBtn"><span class="label">Send me a sign-in link</span><span class="arrow">${I.arrow}</span></button>
      </form>
      ${cfg.googleSignIn ? `<div class="or">or</div>
      <button class="row" type="button" id="google" style="min-height:62px;justify-content:center">${I.google}<span>Continue with Google</span></button>` : ""}`}
      <div class="links" style="margin-top:8px">
        <a href="gate/">${I.qr} Gate staff? Join with a code</a>
      </div>
      </div>
    </section>`;
  view.querySelectorAll(".links svg").forEach((s) => { s.style.width = "18px"; s.style.height = "18px"; });
  const form = view.querySelector("#signin"), err = view.querySelector("#sErr"), btn = view.querySelector("#sendBtn");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = view.querySelector("#email").value.trim();
    if (!isEmail(email)) { err.textContent = "That email doesn't look right."; err.hidden = false; return; }
    store.set("gp.email", email);
    btn.disabled = true; btn.querySelector(".label").textContent = "Sending…";
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
    btn.disabled = false; btn.querySelector(".label").textContent = "Send me a sign-in link";
    if (error) {
      err.textContent = /rate|too many|seconds/i.test(error.message)
        ? `Too many sign-in emails right now. ${cfg.googleSignIn ? "Use Google, or wait" : "Wait"} a few minutes and try again.`
        : error.message;
      err.hidden = false;
      return;
    }
    checkInbox(email);
  });
  view.querySelector("#google")?.addEventListener("click", () => {
    sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo: location.origin + location.pathname } });
  });
}

function checkInbox(email) {
  view.innerHTML = `
    <section class="stack narrow">
      <div class="empty">
        <h3>Check your inbox</h3>
        <p class="sub" style="color:var(--blue)">We sent a sign-in link to <b>${esc(email)}</b>. Open it on this device. It works once and expires in an hour.</p>
        <p class="fine" style="margin:10px 0 0">Nothing after a minute? Look in spam, or go back and try again.</p>
      </div>
      <button class="btn" type="button" id="again">${I.back} Use a different email</button>
    </section>`;
  view.querySelector("#again").addEventListener("click", () => signInView());
}

// ─────────────────────────────────────────────── events list

async function listView() {
  document.title = "Your events · EntryPass";
  view.innerHTML = `<div class="skeleton" style="height:220px"></div>`;
  const { data, error } = await sb.from("gp_events")
    .select("id,name,club,starts_at,venue,art,poster_url,gp_passes(count),gp_scans(count)")
    .eq("gp_scans.is_first", true)
    .order("starts_at", { ascending: false });
  if (error) return fail(error);
  const now = Date.now();
  const stubs = data.map((e) => {
    const total = e.gp_passes?.[0]?.count ?? 0, checked = e.gp_scans?.[0]?.count ?? 0;
    const past = new Date(e.starts_at).getTime() < now - 12 * 3600e3;
    return `
      <a class="stub" href="#/e/${e.id}" style="${past ? "opacity:.72" : ""}">
        <span class="stub-art" style="background-image:url('${esc(posterSrc(e, true))}')"></span>
        <span class="stub-body">
          <span class="stub-name ink">${escT(e.name)}</span>
          <span class="stub-meta">${esc(fmtWhen(e.starts_at))}${e.venue ? ` · ${esc(e.venue)}` : ""}</span>
        </span>
        <span class="stub-count">${checked} / ${total}<small>${total ? "checked in" : "no passes yet"}</small></span>
      </a>`;
  }).join("");
  view.innerHTML = `
    <section class="stack narrow">
      <div class="head-row"><h1 class="head">Your events</h1></div>
      ${data.length ? stubs : `
        <div class="empty">
          <h3>No events yet</h3>
          <p class="sub" style="color:var(--blue)">Make one, drop in your registrations sheet, and every row gets a pass.</p>
        </div>`}
      <a class="btn-primary compact" href="#/new" style="margin-top:6px"><span class="tix">${I.ticket}</span><span class="label">New event</span><span class="arrow">${I.arrow}</span></a>
    </section>`;
}

// ─────────────────────────────────────────────── create / edit event

function nextSaturday() {
  const d = new Date();
  d.setDate(d.getDate() + ((6 - d.getDay() + 7) % 7 || 7));
  return d;
}
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hm = (d) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;

function imageInfo(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve({ width: img.naturalWidth, height: img.naturalHeight }); };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    img.src = url;
  });
}

function posterExt(file) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  if (file.type === "image/jpeg") return "jpg";
  const m = String(file.name || "").toLowerCase().match(/\.(png|jpe?g|webp)$/);
  return m ? (m[1] === "jpeg" ? "jpg" : m[1]) : "";
}

async function eventForm(id = null) {
  let ev = { name: "", club: "", venue: "", art: 0, poster_url: "", enabled_modules: DEFAULT_MODULES, module_config: {}, starts_at: null };
  if (id) {
    const { data, error } = await sb.from("gp_events").select("*").eq("id", id).maybeSingle();
    if (error) return fail(error);
    if (!data) { location.hash = ""; return; }
    ev = data;
  }
  const selectedModules = normalizeModules(ev);
  const when = ev.starts_at ? new Date(ev.starts_at) : (() => { const d = nextSaturday(); d.setHours(18, 0, 0, 0); return d; })();
  document.title = `${id ? "Edit" : "New"} event · EntryPass`;
  view.innerHTML = `
    <div class="narrow">
    <a class="backlink" href="${id ? `#/e/${id}` : "#"}">${I.back}${id ? "Back to the event" : "Your events"}</a>
    <form id="evForm" class="stack" novalidate>
      <h1 class="head">${id ? "Edit event" : "New event"}</h1>
      <label class="field"><span>Event name</span><input class="input" name="name" maxlength="80" required placeholder="Enter event name" value="${esc(ev.name)}"></label>
      <label class="field"><span>Club</span><input class="input" name="club" maxlength="80" placeholder="Enter club or organiser" value="${esc(ev.club)}"></label>
      <div class="two">
        <label class="field"><span>Date</span><input class="input" type="date" name="date" required value="${ymd(when)}"></label>
        <label class="field"><span>Time</span><input class="input" type="time" name="time" required value="${hm(when)}"></label>
      </div>
      <label class="field"><span>Venue</span><input class="input" name="venue" maxlength="120" placeholder="Enter venue" value="${esc(ev.venue)}"></label>
      <section class="field mod-section">
        <span>Event type &amp; management modules</span>
        <p class="sub poster-sub">Choose the features you want to enable for this event. You can select multiple modules.</p>
        <div class="mod-grid" id="modGrid">${renderModuleSelector(selectedModules)}</div>
      </section>
      <section class="field poster-section">
        <span>Event poster</span>
        <p class="sub poster-sub">Upload your event poster to make your event stand out.</p>
        <input type="file" id="posterFile" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" hidden>
        <div id="posterDrop" class="poster-drop" tabindex="0" role="button" aria-label="Upload event poster"></div>
        <p class="err" id="pErr" role="alert" hidden></p>
      </section>
      <p class="err" id="fErr" role="alert" hidden></p>
      <button class="btn-primary compact" type="submit" id="saveBtn"><span class="label">${id ? "Save changes" : "Create event"}</span><span class="arrow">${I.arrow}</span></button>
    </form>
    </div>`;

  const form = view.querySelector("#evForm"), err = view.querySelector("#fErr"), saveBtn = view.querySelector("#saveBtn");
  const fileIn = view.querySelector("#posterFile"), drop = view.querySelector("#posterDrop"), pErr = view.querySelector("#pErr");

  let posterUrl = ev.poster_url || "";
  let posterMeta = posterUrl ? "Saved event poster" : "";
  let uploading = false;

  function showPosterError(msg) {
    pErr.textContent = msg;
    pErr.hidden = !msg;
  }

  function renderDrop(state = "idle", pct = 0) {
    drop.classList.toggle("uploading", state === "uploading");
    drop.classList.toggle("has-poster", !!posterUrl && state !== "uploading");
    if (state === "uploading") {
      drop.innerHTML = `
        <div class="poster-uploading">
          <div class="spinner" aria-hidden="true"></div>
          <strong>Uploading poster…</strong>
          <div class="poster-progress" aria-hidden="true"><i style="width:${pct}%"></i></div>
          <span class="fine">${pct}%</span>
        </div>`;
      return;
    }
    if (posterUrl) {
      drop.innerHTML = `
        <div class="poster-preview">
          <img class="poster-preview-img" src="${esc(posterUrl)}" alt="Event poster preview">
          <div class="poster-preview-bar">
            <span class="poster-meta">${esc(posterMeta)}</span>
            <div class="poster-actions">
              <button class="btn small" type="button" id="replacePoster">Replace image</button>
              <button class="btn small danger" type="button" id="removePoster">${I.trash}Remove</button>
            </div>
          </div>
        </div>`;
      drop.querySelector("#replacePoster").addEventListener("click", (e) => { e.stopPropagation(); fileIn.click(); });
      drop.querySelector("#removePoster").addEventListener("click", (e) => {
        e.stopPropagation();
        posterUrl = "";
        posterMeta = "";
        fileIn.value = "";
        showPosterError("");
        renderDrop("idle");
      });
      return;
    }
    drop.innerHTML = `
      <div class="poster-empty">
        <span class="poster-ico">${I.upload}</span>
        <strong>Drag &amp; drop your poster here</strong>
        <span class="fine">PNG, JPG, JPEG or WEBP · max 5 MB</span>
        <button class="btn small" type="button" id="browsePoster">Browse files</button>
      </div>`;
    drop.querySelector("#browsePoster").addEventListener("click", (e) => { e.stopPropagation(); fileIn.click(); });
  }

  async function handlePosterFile(file) {
    if (!file || uploading) return;
    showPosterError("");
    const ext = posterExt(file);
    if (!ext || (file.type && !POSTER_MIME_TYPES.has(file.type))) {
      showPosterError("Unsupported file type. Please upload a PNG, JPG, JPEG, or WEBP image.");
      return;
    }
    if (file.size > POSTER_MAX_BYTES) {
      showPosterError("Image is too large. Maximum file size is 5 MB.");
      return;
    }

    const userId = session?.user?.id || (await sb.auth.getUser()).data?.user?.id;
    if (!userId) {
      showPosterError("Please sign in again before uploading a poster.");
      return;
    }

    uploading = true;
    saveBtn.disabled = true;
    let pct = 18;
    renderDrop("uploading", pct);
    const timer = setInterval(() => { pct = Math.min(pct + 14, 88); renderDrop("uploading", pct); }, 180);

    try {
      const dims = await imageInfo(file);
      const unique = (crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
      const path = `${userId}/${unique}.${ext}`;
      const { error: upErr } = await sb.storage.from(POSTER_BUCKET).upload(path, file, {
        cacheControl: "3600",
        contentType: file.type || `image/${ext === "jpg" ? "jpeg" : ext}`,
        upsert: false,
      });
      if (upErr) throw upErr;

      const { data: pub } = sb.storage.from(POSTER_BUCKET).getPublicUrl(path);
      if (!pub?.publicUrl) throw new Error("Could not generate public poster URL.");

      clearInterval(timer);
      renderDrop("uploading", 100);
      posterUrl = pub.publicUrl;
      posterMeta = dims ? `${file.name} · ${dims.width} × ${dims.height} px` : file.name;
      renderDrop("ready");
      toast("Poster uploaded");
    } catch (upFailure) {
      clearInterval(timer);
      renderDrop("idle");
      showPosterError(upFailure?.message || "Poster upload failed. Please try again.");
    } finally {
      uploading = false;
      saveBtn.disabled = false;
      fileIn.value = "";
    }
  }

  renderDrop("idle");
  drop.addEventListener("click", (e) => { if (!posterUrl && !uploading && !e.target.closest("button")) fileIn.click(); });
  drop.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && !posterUrl && !uploading) { e.preventDefault(); fileIn.click(); } });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); if (!uploading) drop.classList.add("dragover"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("dragover"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("dragover");
    const file = e.dataTransfer?.files?.[0];
    if (file) handlePosterFile(file);
  });
  fileIn.addEventListener("change", () => {
    const file = fileIn.files?.[0];
    if (file) handlePosterFile(file);
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (uploading) return;
    const f = new FormData(form);
    const name = String(f.get("name")).trim();
    const starts = new Date(`${f.get("date")}T${f.get("time") || "18:00"}`);
    if (!name) { err.textContent = "Give the event a name."; err.hidden = false; return form.name.focus(); }
    if (isNaN(starts)) { err.textContent = "Pick a date and time."; err.hidden = false; return; }
    const chosenModules = f.getAll("modules").map(String);
    if (!chosenModules.length) { err.textContent = "Select at least one management module."; err.hidden = false; return; }
    const row = {
      name,
      club: String(f.get("club")).trim(),
      venue: String(f.get("venue")).trim(),
      art: ev.art || 0,
      poster_url: posterUrl,
      enabled_modules: chosenModules,
      module_config: ev.module_config && Object.keys(ev.module_config).length ? ev.module_config : normalizeConfig(ev),
      starts_at: starts.toISOString(),
    };
    saveBtn.disabled = true;
    const q = id ? sb.from("gp_events").update(row).eq("id", id).select("id").single() : sb.from("gp_events").insert(row).select("id").single();
    const { data, error } = await q;
    saveBtn.disabled = false;
    if (error) { err.textContent = error.message; err.hidden = false; return; }
    location.hash = `#/e/${data.id}`;
  });
}

// ─────────────────────────────────────────────── one event

async function fetchAll(table, cols, eventId, extra = (q) => q) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await extra(sb.from(table).select(cols).eq("event_id", eventId)).order("id").range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}

async function fetchAllOptional(table, cols, eventId) {
  try { return await fetchAll(table, cols, eventId); } catch { return []; }
}

async function eventView(id) {
  view.innerHTML = `<div class="skeleton" style="height:520px"></div>`;
  let ev, passes, scans, claims, volunteers, sessions, sessionAtt;
  try {
    const r = await sb.from("gp_events").select("*").eq("id", id).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) { toast("That event isn't yours or was deleted", "x"); location.hash = ""; return; }
    ev = r.data;
    [passes, scans, claims, volunteers, sessions, sessionAtt] = await Promise.all([
      fetchAll("gp_passes", "id,name,contact,token,revoked,revoked_at,created_at", id),
      fetchAll("gp_scans", "id,pass_id,is_first,gate,scanned_at", id),
      fetchAllOptional("gp_module_claims", "id,pass_id,module,item_key,quantity,operator,claimed_at", id),
      fetchAllOptional("gp_volunteers", "id,name,contact,role,counter,created_at", id),
      fetchAllOptional("gp_sessions", "id,title,location,starts_at,ends_at,created_at", id),
      fetchAllOptional("gp_session_attendance", "id,session_id,pass_id,operator,checked_at", id),
    ]);
  } catch (e) { return fail(e); }

  passes.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.name.localeCompare(b.name));
  const enabledModules = normalizeModules(ev);
  const moduleConfig = normalizeConfig(ev);
  const state = {
    ev, passes, claims, volunteers, sessions, sessionAtt,
    enabledModules, moduleConfig,
    first: new Map(), bounced: 0, upload: null, filter: "", statusFilter: "all", shown: 120,
    activeTab: "participants",
  };
  for (const s of scans) s.is_first ? state.first.set(s.pass_id, s) : state.bounced++;

  const enabledSet = new Set(enabledModules);
  const tabs = [{ key: "overview", label: "Overview" }];
  if (enabledSet.has("registration") || enabledSet.has("checkin")) tabs.push({ key: "participants", label: "Participants & QR" });
  if (enabledSet.has("food")) tabs.push({ key: "food", label: "Food" });
  if (enabledSet.has("refreshments")) tabs.push({ key: "refreshments", label: "Refreshments" });
  if (enabledSet.has("volunteers")) tabs.push({ key: "volunteers", label: "Volunteers" });
  if (enabledSet.has("sessions")) tabs.push({ key: "sessions", label: "Sessions" });
  tabs.push({ key: "reports", label: "Reports" });
  if (!tabs.some((t) => t.key === state.activeTab)) state.activeTab = tabs[0].key;

  const saveConfig = async () => {
    const { error } = await sb.from("gp_events").update({ module_config: state.moduleConfig }).eq("id", ev.id);
    if (error) toast(error.message, "x");
  };

  document.title = `${typo(ev.name)} · EntryPass`;
  view.innerHTML = `
    <a class="backlink" href="#">${I.back}Your events</a>
    <div class="dash">
      <div class="left stack">
        ${ev.poster_url ? `
        <div class="poster-custom">
          <img class="poster-custom-img" src="${esc(ev.poster_url)}" alt="${esc(ev.name)} poster">
          <div class="poster-custom-cap">
            <h1 class="poster-custom-title">${escT(ev.name)}</h1>
            ${ev.club ? `<p class="poster-custom-club">${esc(ev.club)}</p>` : ""}
            <span class="poster-when">${esc(fmtWhen(ev.starts_at))}${ev.venue ? ` · ${esc(ev.venue)}` : ""}</span>
          </div>
        </div>` : `
        <div class="poster" id="poster">
          <h1 class="poster-title ink">${escT(ev.name)}</h1>
          ${ev.club ? `<p class="poster-club">${esc(ev.club)}</p>` : ""}
          <span class="poster-when">${esc(fmtWhen(ev.starts_at))}${ev.venue ? ` · ${esc(ev.venue)}` : ""}</span>
        </div>`}
        <div id="regSlot" class="stack"></div>
        <div class="stat grain" id="stat"></div>
        <div class="gatebox" id="gatebox"></div>
      </div>
      <div class="right stack">
        <nav class="mod-tabs" id="modTabs" aria-label="Event modules">
          ${tabs.map((t) => `<button type="button" class="mod-tab ${t.key === state.activeTab ? "is-active" : ""}" data-tab="${t.key}">${esc(t.label)}</button>`).join("")}
        </nav>
        <div id="tabPanel" class="stack" hidden></div>
        <div id="participantsView" class="stack">
          <div class="head-row section-gap-m"><h2 class="head">Manage Participants</h2><span class="fine" id="pcount"></span></div>
          <div id="passTools" class="stack"></div>
          <ul class="passlist" id="plist"></ul>
          <div class="more-row" id="more"></div>
        </div>
        <div class="danger-zone">
          <a class="btn small" href="#/e/${id}/edit">Edit event &amp; modules</a>
          <button class="btn small danger" type="button" id="del">${I.trash}Delete event</button>
        </div>
      </div>
    </div>`;
  const posterEl = view.querySelector("#poster");
  if (posterEl) posterEl.style.backgroundImage = `url("${artUrl(ev.art)}")`;

  const renderTab = () => {
    const pView = view.querySelector("#participantsView");
    const mPanel = view.querySelector("#tabPanel");
    view.querySelectorAll("#modTabs .mod-tab").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === state.activeTab));
    if (state.activeTab === "participants") {
      pView.hidden = false; mPanel.hidden = true;
      return;
    }
    pView.hidden = true; mPanel.hidden = false;
    if (state.activeTab === "overview") renderOverviewPanel(state, mPanel);
    else if (state.activeTab === "food") renderDistributionPanel(state, "food", mPanel, sb, saveConfig);
    else if (state.activeTab === "refreshments") renderDistributionPanel(state, "refreshments", mPanel, sb, saveConfig);
    else if (state.activeTab === "volunteers") renderVolunteersPanel(state, mPanel, sb);
    else if (state.activeTab === "sessions") renderSessionsPanel(state, mPanel, sb);
    else if (state.activeTab === "reports") renderReportsPanel(state, mPanel);
  };
  view.querySelector("#modTabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    state.activeTab = b.dataset.tab;
    renderTab();
  });

  renderReg(state);
  renderStat(state);
  renderGate(state);
  renderPassTools(state);
  renderList(state);
  renderTab();

  const del = view.querySelector("#del");
  let armed = 0;
  del.addEventListener("click", async () => {
    if (Date.now() - armed > 4000) { armed = Date.now(); del.innerHTML = `${I.trash}Tap again to delete ${plural(state.passes.length, "pass", "passes")}`; setTimeout(() => { if (del.isConnected) del.innerHTML = `${I.trash}Delete event`; }, 4000); return; }
    del.disabled = true;
    const { error } = await sb.from("gp_events").delete().eq("id", id);
    if (error) { del.disabled = false; return toast(error.message, "x"); }
    toast("Event deleted");
    location.hash = "";
  });

  startLive(state);
}

// ── registrations: file / paste → preview → generate ──
function renderReg(state) {
  const slot = view.querySelector("#regSlot");
  const has = state.passes.length;
  const up = state.upload;
  if (!up) {
    slot.innerHTML = `
      <label class="row" id="pick">
        <input type="file" id="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" class="sr">
        <span style="width:30px;height:36px;display:block">${I.doc}</span>
        <span class="grow">${has ? "Add more registrations" : "Upload registrations.csv"}<small>Google Form export, or any sheet with a name column</small></span>
        <span class="chev">${I.chev}</span>
      </label>
      <button class="btn small" type="button" id="pasteBtn" style="align-self:flex-start">${I.copy}Or paste rows from your sheet</button>
      <div id="pasteBox" class="stack" hidden>
        <textarea class="textarea" id="pasteTa" placeholder="Copy the cells in Google Sheets (with the header row) and paste here.&#10;Name, Email or Phone, …"></textarea>
        <button class="btn" type="button" id="pasteUse">Use these rows</button>
      </div>`;
    slot.querySelector("#file").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      if (f.size > 4e6) return toast("That file is over 4 MB. Export just the responses sheet.", "x");
      loadRows(state, await f.text(), f.name);
    });
    slot.querySelector("#pasteBtn").addEventListener("click", () => {
      const box = slot.querySelector("#pasteBox");
      box.hidden = !box.hidden;
      if (!box.hidden) slot.querySelector("#pasteTa").focus();
    });
    slot.querySelector("#pasteUse").addEventListener("click", () => loadRows(state, slot.querySelector("#pasteTa").value, "pasted rows"));
    return;
  }

  const { a, fileName, nameCol, contactCol, open } = up;
  const res = toPasses(a, nameCol, contactCol, state.passes);
  up.res = res;
  const n = res.passes.length;
  const skipped = [res.blank && `${plural(res.blank, "row")} without a name`, res.dup && `${plural(res.dup, "duplicate")}`].filter(Boolean).join(", ");
  const opt = (sel, none) => `${none ? `<option value="-1" ${sel === -1 ? "selected" : ""}>None</option>` : ""}${a.cols.map((c) => `<option value="${c.i}" ${c.i === sel ? "selected" : ""}>${esc(c.label)}</option>`).join("")}`;
  slot.innerHTML = `
    <button class="row" type="button" id="toggle" aria-expanded="${open ? "true" : "false"}">
      <span style="width:30px;height:36px;display:block">${I.doc}</span>
      <span class="grow"><span class="fname">${esc(fileName)} · ${plural(a.body.length, "row")}</span>${skipped ? `<small>${n} new · skipping ${skipped}</small>` : ""}</span>
      <span class="chev" style="transition:rotate .2s;${open ? "rotate:90deg" : ""}">${I.chev}</span>
    </button>
    <div class="upload-preview" ${open ? "" : "hidden"}>
      <div class="two">
        <label class="field"><span>Name column</span><select class="select" id="nameCol">${opt(nameCol)}</select></label>
        <label class="field"><span>Contact column</span><select class="select" id="contactCol">${opt(contactCol, true)}</select></label>
      </div>
      <table class="preview-table">
        <thead><tr><th>Name</th><th>Contact</th></tr></thead>
        <tbody>${res.passes.slice(0, 5).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.contact || "—")}</td></tr>`).join("") || `<tr><td colspan="2">No usable rows. Pick the column that has names.</td></tr>`}</tbody>
      </table>
      ${n > 5 ? `<p class="fine" style="margin:0">…and ${n - 5} more.</p>` : ""}
      <button class="btn small pinkline" type="button" id="cancelUp" style="align-self:flex-start">${I.x}Cancel</button>
    </div>
    <button class="btn-primary" type="button" id="gen" ${n ? "" : "disabled"}>
      <span class="tix">${I.ticket}</span>
      <span class="label">Generate ${n} ${n === 1 ? "pass" : "passes"}</span>
      <span class="arrow">${I.arrow}</span>
    </button>`;
  slot.querySelector("#toggle").addEventListener("click", () => { up.open = !up.open; renderReg(state); });
  slot.querySelector("#nameCol")?.addEventListener("change", (e) => { up.nameCol = +e.target.value; renderReg(state); });
  slot.querySelector("#contactCol")?.addEventListener("change", (e) => { up.contactCol = +e.target.value; renderReg(state); });
  slot.querySelector("#cancelUp")?.addEventListener("click", () => { state.upload = null; renderReg(state); });
  slot.querySelector("#gen").addEventListener("click", () => generate(state));
}

function loadRows(state, text, fileName) {
  const rows = parseTable(text);
  if (!rows.length) return toast("That sheet is empty", "x");
  const a = analyse(rows);
  if (a.body.length > MAX_ROWS) return toast(`That's ${a.body.length} rows. EntryPass takes up to ${MAX_ROWS} at a time.`, "x");
  state.upload = { a, fileName, nameCol: a.name, contactCol: a.contact, open: !a.hasHeader };
  renderReg(state);
}

async function generate(state) {
  const up = state.upload;
  const list = up.res.passes;
  const slot = view.querySelector("#regSlot");
  const total = list.length;
  slot.innerHTML = `
    <div class="row" style="min-height:60px"><span style="width:30px;height:36px;display:block">${I.doc}</span><span class="grow">${esc(up.fileName)} · ${plural(total, "pass", "passes")}</span></div>
    <div class="btn-primary" aria-live="polite" style="cursor:progress">
      <span class="tix">${I.ticket}</span>
      <span class="label"><span class="gen-count" id="gc" style="color:#fff;font-size:inherit">0</span> / ${total} passes<small>Making unguessable links…</small></span>
      <span class="spinner"></span>
    </div>`;
  const gc = slot.querySelector("#gc");
  let done = 0, shown = 0, failed = null;
  const tick = () => {
    if (shown < done) { shown += Math.max(1, Math.ceil((done - shown) / 6)); gc.textContent = Math.min(shown, done); }
    if (shown < total && !failed) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  for (let i = 0; i < total; i += 100) {
    const batch = list.slice(i, i + 100).map((p) => ({ event_id: state.ev.id, name: p.name, contact: p.contact }));
    const { data, error } = await sb.from("gp_passes").insert(batch).select("id,name,contact,token,created_at");
    if (error) { failed = error; break; }
    state.passes.push(...data);
    done += data.length;
  }
  await new Promise((r) => setTimeout(r, 450));
  gc.textContent = done;
  state.upload = null;
  if (failed) toast(`Stopped after ${done}: ${failed.message}`, "x");
  else toast(`${plural(done, "pass", "passes")} ready`);
  renderReg(state); renderStat(state); renderPassTools(state); renderList(state);
}

// ── checked-in counter ──
function renderStat(state, bump = false) {
  const total = state.passes.filter((p) => !p.revoked).length, checked = state.first.size;
  const el = view.querySelector("#stat");
  el.innerHTML = `
    <span class="dot">${I.dotCheck}</span>
    <p class="stat-label">Checked in</p>
    <div class="stat-line"><p class="stat-num ink" id="snum">${checked} / ${total}</p><div class="bar" aria-hidden="true"><i style="--p:${total ? Math.min(1, checked / total) : 0}"></i></div></div>
    ${state.bounced ? `<p class="stat-note">${plural(state.bounced, "repeat scan")} bounced at the gate</p>` : ""}`;
  el.setAttribute("aria-label", `Checked in ${checked} of ${total}`);
  if (bump) { const n = el.querySelector("#snum"); n.animate([{ transform: "scale(1.08)", color: "#FF2FA2" }, { transform: "scale(1)" }], { duration: 520, easing: "cubic-bezier(.16,1,.3,1)" }); }
}

// ── gate code ──
function renderGate(state, showQr = false) {
  const ev = state.ev, el = view.querySelector("#gatebox");
  el.innerHTML = `
    <p class="kicker-free">Gate code</p>
    <p class="gate-code ink" aria-label="Gate code ${fmtCode(ev.gate_code).split("").join(" ")}">${fmtCode(ev.gate_code)}</p>
    <p class="fine">Staff open <b>${esc(gateUrl("").replace(/#$/, "").replace(/^https?:\/\//, ""))}</b> and type this. Anyone with the code can scan, so share it only with your team.</p>
    <div class="btns">
      <button class="btn small" type="button" id="cpGate">${I.link}Copy gate link</button>
      <button class="btn small" type="button" id="qrGate" aria-expanded="${showQr}">${I.qr}${showQr ? "Hide QR" : "Show QR"}</button>
      <button class="btn small" type="button" id="rot">${I.refresh}New code</button>
    </div>
    ${showQr ? `<div class="gate-qr">${qrSvg(gateUrl(ev.gate_code), { label: "QR to join the gate" })}<p class="fine" style="color:var(--blue);margin:0">Staff scan this with their phone camera to open the scanner with the code filled in.</p></div>` : ""}`;
  el.querySelector("#cpGate").addEventListener("click", async () => { (await copyText(gateUrl(ev.gate_code))) ? toast("Gate link copied") : toast("Couldn't copy", "x"); });
  el.querySelector("#qrGate").addEventListener("click", () => renderGate(state, !showQr));
  let armed = 0;
  el.querySelector("#rot").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    if (Date.now() - armed > 4000) { armed = Date.now(); b.innerHTML = `${I.refresh}Tap again: old code stops working`; return; }
    b.disabled = true;
    const { data, error } = await sb.rpc("gp_rotate_code", { p_event: ev.id });
    if (error || !data) { b.disabled = false; return toast(error?.message || "Couldn't change the code", "x"); }
    ev.gate_code = data;
    renderGate(state, showQr);
    toast("New gate code. Staff need to re-join.");
  });
}

// ── passes: tools + list ──
function msgFor(state, p) {
  const ev = state.ev;
  const first = p.name.split(" ")[0];
  return `Hi ${first}! Your pass for ${ev.name} (${fmtWhen(ev.starts_at)}${ev.venue ? `, ${ev.venue}` : ""}):\n${passUrl(p.token)}\nShow the QR at entry. It works once, so don't share it.`;
}
function sendHref(state, p) {
  const c = p.contact || "";
  if (isEmail(c)) return { href: `mailto:${encodeURIComponent(c)}?subject=${encodeURIComponent(`Your pass for ${state.ev.name}`)}&body=${encodeURIComponent(msgFor(state, p))}`, icon: I.mail, label: "Email" };
  if (isPhone(c)) {
    let d = c.replace(/\D/g, "");
    if (d.length === 10) d = "91" + d;          // assume India for bare 10-digit numbers
    if (d.length === 11 && d.startsWith("0")) d = "91" + d.slice(1);
    return { href: `https://wa.me/${d}?text=${encodeURIComponent(msgFor(state, p))}`, icon: I.chat, label: "WhatsApp" };
  }
  return null;
}

function passIdLabel(p) {
  return String(p.token || p.id || "").slice(0, 8).toUpperCase();
}

function renderPassTools(state) {
  const el = view.querySelector("#passTools");
  const activeCount = state.passes.filter((p) => !p.revoked).length;
  const revokedCount = state.passes.length - activeCount;
  view.querySelector("#pcount").textContent = state.passes.length
    ? `${plural(activeCount, "active pass", "active passes")}${revokedCount ? ` · ${revokedCount} revoked` : ""}`
    : "";
  if (!state.passes.length) {
    el.innerHTML = `<div class="empty"><h3>No passes yet</h3><p class="sub" style="color:var(--blue)">Upload the registrations sheet and each row becomes a pass with its own link.</p></div>`;
    return;
  }
  const filters = [
    ["all", "All"],
    ["active", "Active"],
    ["revoked", "Revoked"],
    ["checked", "Checked in"],
    ["pending", "Not checked in"],
  ];
  el.innerHTML = `
    <div class="tools">
      <button class="btn small" type="button" id="cpAll">${I.copy}Copy active links</button>
      <button class="btn small" type="button" id="csv">${I.download}Export CSV</button>
    </div>
    <p class="fine" style="margin:0">EntryPass sends nothing. Send each link yourself on WhatsApp or email; every link opens that person's pass.</p>
    <div class="search"><span>${I.search}</span><input class="input" id="filter" placeholder="Search name, email, or pass ID" autocomplete="off" value="${esc(state.filter)}"></div>
    <div class="chips" id="statusChips" role="group" aria-label="Filter passes by status">
      ${filters.map(([val, lbl]) => `<label class="chip chip-sm"><input type="radio" name="pstatus" value="${val}" ${state.statusFilter === val ? "checked" : ""}><span>${lbl}</span></label>`).join("")}
    </div>`;
  el.querySelector("#cpAll").addEventListener("click", async () => {
    const active = state.passes.filter((p) => !p.revoked);
    if (!active.length) return toast("No active passes to copy", "x");
    const text = active.map((p) => `${p.name}: ${passUrl(p.token)}`).join("\n");
    (await copyText(text)) ? toast(`${plural(active.length, "active link")} copied`) : toast("Couldn't copy. Use Export CSV.", "x");
  });
  el.querySelector("#csv").addEventListener("click", () => {
    const rows = [["name", "contact", "pass_id", "status", "pass_link", "checked_in_at", "gate", "revoked_at"]].concat(state.passes.map((p) => {
      const s = state.first.get(p.id);
      return [p.name, p.contact, passIdLabel(p), p.revoked ? "revoked" : "active", passUrl(p.token), s ? new Date(s.scanned_at).toISOString() : "", s ? s.gate : "", p.revoked_at ? new Date(p.revoked_at).toISOString() : ""];
    }));
    const slug = state.ev.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "event";
    download(`${slug}-passes.csv`, toCsv(rows));
  });
  let t;
  el.querySelector("#filter").addEventListener("input", (e) => { clearTimeout(t); t = setTimeout(() => { state.filter = e.target.value; state.shown = 120; renderList(state); }, 120); });
  el.querySelector("#statusChips").addEventListener("change", (e) => {
    if (e.target.name !== "pstatus") return;
    state.statusFilter = e.target.value;
    state.shown = 120;
    renderList(state);
  });
}

function rowHtml(state, p) {
  const s = state.first.get(p.id);
  const send = !p.revoked ? sendHref(state, p) : null;
  const pid = passIdLabel(p);
  return `
    <li class="pl-item ${p.revoked ? "is-revoked" : ""}" data-id="${p.id}">
      <div class="pl-main">
        <div class="pl-top">
          <p class="pl-name">${esc(p.name)}</p>
          <span class="badge ${p.revoked ? "badge-revoked" : "badge-active"}">${p.revoked ? "Revoked" : "Active"}</span>
          <span class="badge ${s ? "badge-in" : "badge-pending"}">${s ? `Checked in · ${esc(fmtTime(s.scanned_at))} · ${esc(s.gate)}` : "Not checked in"}</span>
        </div>
        <p class="pl-meta">${esc(p.contact || "no email / contact")} · <span class="pl-id">Pass ID: ${esc(pid)}</span></p>
        <div class="pl-manage">
          ${p.revoked
            ? `<button class="btn small" type="button" data-restore="${p.id}">Restore QR</button>`
            : `<button class="btn small danger" type="button" data-revoke="${p.id}">Revoke QR</button>`}
          <button class="btn small danger" type="button" data-delete="${p.id}">${I.trash}Delete Pass</button>
        </div>
      </div>
      <div class="pl-actions">
        ${send ? `<a class="icon-btn" href="${esc(send.href)}" target="_blank" rel="noopener" aria-label="${send.label} ${esc(p.name)} their pass" title="${send.label}">${send.icon}</a>` : ""}
        ${!p.revoked ? `<button class="icon-btn" type="button" data-copy="${esc(p.token)}" aria-label="Copy ${esc(p.name)}'s pass link" title="Copy link">${I.copy}</button>` : ""}
        <a class="icon-btn" href="${esc(passUrl(p.token))}" target="_blank" rel="noopener" aria-label="Open ${esc(p.name)}'s pass" title="Open pass">${I.open}</a>
      </div>
    </li>`;
}

function matchesStatus(state, p) {
  const checked = state.first.has(p.id);
  switch (state.statusFilter) {
    case "active": return !p.revoked;
    case "revoked": return !!p.revoked;
    case "checked": return checked;
    case "pending": return !checked;
    default: return true;
  }
}

function confirmDeletePass(state, p) {
  const scan = state.first.get(p.id);
  const bg = document.createElement("div");
  bg.className = "sheet-bg confirm-bg";
  bg.innerHTML = `
    <div class="sheet confirm-dialog" role="dialog" aria-modal="true" aria-labelledby="delPassTitle">
      <div class="sheet-top">
        <h2 class="head" id="delPassTitle" style="font-size:24px">${scan ? "Delete checked-in pass?" : "Delete QR pass?"}</h2>
        <button class="icon-btn" type="button" id="closeDel" aria-label="Close">${I.x}</button>
      </div>
      <p class="sub">${scan
        ? `<strong>${esc(p.name)}</strong> already checked in at ${esc(fmtTime(scan.scanned_at))} (${esc(scan.gate)}). Deleting this pass will permanently remove their QR pass and check-in record. Consider revoking it instead if you want to preserve check-in history.`
        : `Permanently delete the QR pass for <strong>${esc(p.name)}</strong> (${esc(passIdLabel(p))})? Once deleted, this QR code can never be scanned.`}</p>
      ${scan ? `
      <label class="confirm-check">
        <input type="checkbox" id="confirmCheckedIn">
        <span>I understand this pass is already checked in and want to permanently delete it.</span>
      </label>` : ""}
      <p class="err" id="delErr" role="alert" hidden></p>
      <div class="confirm-actions">
        <button class="btn small" type="button" id="cancelDel">Cancel</button>
        <button class="btn small danger" type="button" id="confirmDel" ${scan ? "disabled" : ""}>${I.trash}Delete Pass</button>
      </div>
    </div>`;
  document.body.append(bg);

  const close = () => { bg.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });
  bg.querySelector("#closeDel").addEventListener("click", close);
  bg.querySelector("#cancelDel").addEventListener("click", close);

  const confirmBtn = bg.querySelector("#confirmDel");
  const check = bg.querySelector("#confirmCheckedIn");
  const errEl = bg.querySelector("#delErr");
  if (check) check.addEventListener("change", () => { confirmBtn.disabled = !check.checked; });

  confirmBtn.addEventListener("click", async () => {
    confirmBtn.disabled = true;
    errEl.hidden = true;
    const { error } = await sb.from("gp_passes").delete().eq("id", p.id);
    if (error) {
      confirmBtn.disabled = check ? !check.checked : false;
      errEl.textContent = error.message;
      errEl.hidden = false;
      return;
    }
    state.passes = state.passes.filter((x) => x.id !== p.id);
    state.first.delete(p.id);
    close();
    renderStat(state); renderPassTools(state); renderList(state);
    toast("Pass deleted");
  });
}

async function setPassRevoked(state, p, btn, revoked) {
  btn.disabled = true;
  const revoked_at = revoked ? new Date().toISOString() : null;
  const { data, error } = await sb.from("gp_passes")
    .update({ revoked, revoked_at })
    .eq("id", p.id)
    .select("revoked,revoked_at")
    .single();
  if (error) {
    btn.disabled = false;
    return toast(error.message, "x");
  }
  p.revoked = !!data?.revoked;
  p.revoked_at = data?.revoked_at ?? revoked_at;
  renderStat(state); renderPassTools(state); renderList(state);
  toast(`QR pass ${p.revoked ? "revoked" : "restored"} for ${p.name}`);
}

function renderList(state) {
  const ul = view.querySelector("#plist"), more = view.querySelector("#more");
  const f = state.filter.trim().toLowerCase();
  const list = state.passes.filter((p) => {
    if (!matchesStatus(state, p)) return false;
    if (!f) return true;
    return p.name.toLowerCase().includes(f)
      || (p.contact || "").toLowerCase().includes(f)
      || passIdLabel(p).toLowerCase().includes(f)
      || (p.token || "").toLowerCase().includes(f);
  });
  ul.innerHTML = list.slice(0, state.shown).map((p) => rowHtml(state, p)).join("") || (state.passes.length ? `<li><p class="pl-meta">Nobody matches the current search or filter.</p></li>` : "");
  ul.style.borderTop = ul.innerHTML ? "" : "0";
  more.innerHTML = list.length > state.shown ? `<button class="btn small" type="button" id="moreBtn">Show ${Math.min(240, list.length - state.shown)} more of ${list.length - state.shown}</button>` : "";
  more.querySelector("#moreBtn")?.addEventListener("click", () => { state.shown += 240; renderList(state); });
  ul.onclick = async (e) => {
    const cp = e.target.closest("[data-copy]");
    if (cp) { (await copyText(passUrl(cp.dataset.copy))) ? toast("Pass link copied") : toast("Couldn't copy", "x"); return; }
    const rv = e.target.closest("[data-revoke]");
    if (rv) {
      const p = state.passes.find((x) => x.id === rv.dataset.revoke);
      if (p && !p.revoked) await setPassRevoked(state, p, rv, true);
      return;
    }
    const rs = e.target.closest("[data-restore]");
    if (rs) {
      const p = state.passes.find((x) => x.id === rs.dataset.restore);
      if (p && p.revoked) await setPassRevoked(state, p, rs, false);
      return;
    }
    const dl = e.target.closest("[data-delete]");
    if (dl) {
      const p = state.passes.find((x) => x.id === dl.dataset.delete);
      if (p) confirmDeletePass(state, p);
    }
  };
}

// ── live updates ──
function startLive(state) {
  stopLive();
  const id = state.ev.id;
  const apply = (s) => {
    if (s.is_first) {
      if (state.first.has(s.pass_id)) return;
      state.first.set(s.pass_id, s);
      const li = view.querySelector(`#plist li[data-id="${s.pass_id}"]`);
      const p = state.passes.find((x) => x.id === s.pass_id);
      if (li && p) li.outerHTML = rowHtml(state, p);
    } else state.bounced++;
    renderStat(state, true);
  };
  live = sb.channel(`gp-scans-${id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "gp_scans", filter: `event_id=eq.${id}` }, (msg) => apply(msg.new))
    .subscribe();
  // Belt and braces: re-sync every 20 s in case the socket sleeps (phones do that).
  pollTimer = setInterval(async () => {
    if (document.visibilityState !== "visible") return;
    try {
      const scans = await fetchAll("gp_scans", "id,pass_id,is_first,gate,scanned_at", id);
      const before = state.first.size + state.bounced;
      state.first = new Map(); state.bounced = 0;
      for (const s of scans) s.is_first ? state.first.set(s.pass_id, s) : state.bounced++;
      if (state.first.size + state.bounced !== before) { renderStat(state, true); renderList(state); }
    } catch {}
  }, 20000);
}
function stopLive() {
  if (live) { sb.removeChannel(live); live = null; }
  clearInterval(pollTimer);
}

paintIcons();
boot().catch(fail);
