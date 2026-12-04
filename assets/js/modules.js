// Modular Event Management definitions, configuration, and operational panels.
import { esc, fmtTime, fmtWhen, plural, toast, download, I } from "./core.js";
import { toCsv } from "./csv.js";

const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

export const MODULES = [
  {
    key: "registration",
    name: "Participant Registration",
    desc: "Register individuals & teams, manage status and registration limits.",
    icon: icon('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/>'),
  },
  {
    key: "checkin",
    name: "QR Entry & Check-in",
    desc: "Generate unique QR passes, scan at entry, prevent duplicates & track arrivals.",
    icon: I.qr,
  },
  {
    key: "food",
    name: "Food Distribution",
    desc: "Configure breakfast, lunch & dinner, track collection and prevent duplicates.",
    icon: icon('<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>'),
  },
  {
    key: "refreshments",
    name: "Refreshment Management",
    desc: "Configure snacks, tea, coffee & water with distribution limits.",
    icon: icon('<path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><path d="M6 2v3M10 2v3M14 2v3"/>'),
  },
  {
    key: "volunteers",
    name: "Volunteer Management",
    desc: "Add volunteers and assign roles across registration, entry & food counters.",
    icon: icon('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
  },
  {
    key: "sessions",
    name: "Event Sessions",
    desc: "Create sessions with timings & locations and track per-session attendance.",
    icon: icon('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/>'),
  },
];

export const DEFAULT_MODULES = ["registration", "checkin"];

export const DEFAULT_CONFIG = {
  registration: { limit: 0, allow_teams: true },
  food: {
    items: [
      { key: "breakfast", label: "Breakfast", window: "8:00 AM – 10:00 AM", limit: 1, allow_multiple: false },
      { key: "lunch", label: "Lunch", window: "12:30 PM – 2:30 PM", limit: 1, allow_multiple: false },
      { key: "dinner", label: "Dinner", window: "7:30 PM – 9:30 PM", limit: 1, allow_multiple: false },
    ],
  },
  refreshments: {
    items: [
      { key: "snacks", label: "Snacks", window: "All day", limit: 1, allow_multiple: false },
      { key: "tea_coffee", label: "Tea & Coffee", window: "All day", limit: 2, allow_multiple: true },
      { key: "water", label: "Water", window: "All day", limit: 3, allow_multiple: true },
    ],
  },
};

export function normalizeModules(ev) {
  const raw = Array.isArray(ev?.enabled_modules) && ev.enabled_modules.length ? ev.enabled_modules : DEFAULT_MODULES;
  const valid = new Set(MODULES.map((m) => m.key));
  const out = raw.filter((k) => valid.has(k));
  return out.length ? out : [...DEFAULT_MODULES];
}

export function normalizeConfig(ev) {
  const c = ev?.module_config && typeof ev.module_config === "object" ? ev.module_config : {};
  return {
    registration: {
      limit: Number(c.registration?.limit || 0),
      allow_teams: c.registration?.allow_teams !== false,
    },
    food: {
      items: Array.isArray(c.food?.items) && c.food.items.length
        ? c.food.items
        : DEFAULT_CONFIG.food.items.map((x) => ({ ...x })),
    },
    refreshments: {
      items: Array.isArray(c.refreshments?.items) && c.refreshments.items.length
        ? c.refreshments.items
        : DEFAULT_CONFIG.refreshments.items.map((x) => ({ ...x })),
    },
  };
}

export function renderModuleSelector(selected = DEFAULT_MODULES) {
  const set = new Set(selected);
  return MODULES.map((m) => `
    <label class="mod-card">
      <input type="checkbox" name="modules" value="${m.key}" ${set.has(m.key) ? "checked" : ""}>
      <span class="mod-box">
        <span class="mod-top">
          <span class="mod-ico">${m.icon}</span>
          <span class="mod-check" aria-hidden="true">${I.check}</span>
        </span>
        <strong class="mod-name">${esc(m.name)}</strong>
        <span class="mod-desc">${esc(m.desc)}</span>
      </span>
    </label>`).join("");
}

export function renderOverviewPanel(state, el) {
  const enabled = new Set(state.enabledModules);
  const activePasses = state.passes.filter((p) => !p.revoked);
  const foodClaims = state.claims.filter((c) => c.module === "food");
  const refClaims = state.claims.filter((c) => c.module === "refreshments");
  const cards = [];

  if (enabled.has("registration")) {
    const limit = state.moduleConfig.registration.limit;
    cards.push({ label: "Registered", value: `${activePasses.length}${limit ? ` / ${limit}` : ""}`, note: limit ? "Capacity limit active" : "Active participants" });
  }
  if (enabled.has("checkin")) {
    cards.push({ label: "Checked in", value: `${state.first.size} / ${activePasses.length}`, note: state.bounced ? `${plural(state.bounced, "repeat")} blocked` : "Entry scans" });
  }
  if (enabled.has("food")) {
    cards.push({ label: "Meals distributed", value: String(foodClaims.length), note: `${state.moduleConfig.food.items.length} meal categories` });
  }
  if (enabled.has("refreshments")) {
    cards.push({ label: "Refreshments", value: String(refClaims.length), note: `${state.moduleConfig.refreshments.items.length} items configured` });
  }
  if (enabled.has("volunteers")) {
    cards.push({ label: "Volunteers", value: String(state.volunteers.length), note: "Assigned team members" });
  }
  if (enabled.has("sessions")) {
    cards.push({ label: "Session check-ins", value: String(state.sessionAtt.length), note: `${plural(state.sessions.length, "session")} scheduled` });
  }

  el.innerHTML = `
    <div class="mod-panel stack">
      <div class="head-row"><h2 class="head">Event Overview</h2><span class="fine">${plural(enabled.size, "module")} enabled</span></div>
      <div class="kpi-grid">
        ${cards.map((c) => `
          <div class="kpi-card">
            <span class="kpi-label">${esc(c.label)}</span>
            <strong class="kpi-val">${esc(c.value)}</strong>
            <span class="kpi-note">${esc(c.note)}</span>
          </div>`).join("")}
      </div>
      <div class="mod-active-list">
        ${state.enabledModules.map((k) => {
          const m = MODULES.find((x) => x.key === k);
          return m ? `<span class="badge badge-in">${esc(m.name)}</span>` : "";
        }).join("")}
      </div>
    </div>`;
}

export function renderDistributionPanel(state, kind, el, sb, saveConfig) {
  const isFood = kind === "food";
  const title = isFood ? "Food Distribution" : "Refreshment Management";
  const items = state.moduleConfig[kind].items;
  const claims = state.claims.filter((c) => c.module === kind);
  const counts = new Map();
  for (const c of claims) counts.set(c.item_key, (counts.get(c.item_key) || 0) + (c.quantity || 1));

  el.innerHTML = `
    <div class="mod-panel stack">
      <div class="head-row"><h2 class="head">${title}</h2><span class="fine">${plural(claims.length, "collection")}</span></div>
      <p class="sub">Configure ${isFood ? "meal categories, timings, and claim rules" : "refreshment items and collection limits"}. Volunteers scan each participant's existing QR pass to record claims.</p>
      <div class="mod-items">
        ${items.map((it, idx) => `
          <div class="mod-item-row">
            <div class="mod-item-info">
              <strong>${esc(it.label)}</strong>
              <span class="fine">${esc(it.window || "Any time")} · ${it.allow_multiple ? `Up to ${it.limit} per pass` : "Single collection only"}</span>
            </div>
            <div class="mod-item-right">
              <span class="badge badge-active">${counts.get(it.key) || 0} served</span>
              <button class="icon-btn" type="button" data-del-item="${idx}" title="Remove ${esc(it.label)}" aria-label="Remove ${esc(it.label)}">${I.trash}</button>
            </div>
          </div>`).join("")}
      </div>
      <form id="addItemForm" class="mod-form stack">
        <div class="two">
          <label class="field"><span>${isFood ? "Meal name" : "Refreshment"}</span><input class="input" name="label" required maxlength="40" placeholder="${isFood ? "e.g. High Tea" : "e.g. Energy Drink"}"></label>
          <label class="field"><span>Time / Window</span><input class="input" name="window" maxlength="50" placeholder="e.g. 4:00 PM – 5:30 PM"></label>
        </div>
        <div class="two">
          <label class="field"><span>Limit per pass</span><input class="input" type="number" name="limit" min="1" max="20" value="1"></label>
          <label class="field"><span>Collection rule</span>
            <select class="select" name="allow_multiple">
              <option value="false">Single collection (block duplicates)</option>
              <option value="true">Multiple collections (up to limit)</option>
            </select>
          </label>
        </div>
        <button class="btn small" type="submit">${I.plus}Add ${isFood ? "meal" : "item"}</button>
      </form>
    </div>`;

  el.querySelectorAll("[data-del-item]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (items.length <= 1) return toast("Keep at least one item configured", "x");
      const idx = Number(btn.dataset.delItem);
      const next = items.filter((_, i) => i !== idx);
      state.moduleConfig[kind].items = next;
      await saveConfig();
      renderDistributionPanel(state, kind, el, sb, saveConfig);
    });
  });

  el.querySelector("#addItemForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const label = String(f.get("label") || "").trim();
    if (!label) return;
    const key = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || `item_${Date.now()}`;
    if (items.some((x) => x.key === key)) return toast("That item already exists", "x");
    const allow_multiple = f.get("allow_multiple") === "true";
    const limit = Math.max(1, Math.min(20, Number(f.get("limit") || 1)));
    items.push({ key, label, window: String(f.get("window") || "").trim() || "All day", limit: allow_multiple ? limit : 1, allow_multiple });
    await saveConfig();
    renderDistributionPanel(state, kind, el, sb, saveConfig);
    toast(`${label} added`);
  });
}

export function renderVolunteersPanel(state, el, sb) {
  const roles = [
    ["registration", "Registration"],
    ["entry", "Entry & Check-in"],
    ["food", "Food Counter"],
    ["refreshments", "Refreshments"],
    ["sessions", "Session Attendance"],
    ["coordinator", "Coordinator"],
  ];
  el.innerHTML = `
    <div class="mod-panel stack">
      <div class="head-row"><h2 class="head">Volunteer Management</h2><span class="fine">${plural(state.volunteers.length, "volunteer")}</span></div>
      <p class="sub">Assign volunteers to operational counters. Share the event check-in code in the left panel for scanner access.</p>
      <div class="mod-items">
        ${state.volunteers.length ? state.volunteers.map((v) => `
          <div class="mod-item-row">
            <div class="mod-item-info">
              <strong>${esc(v.name)}</strong>
              <span class="fine">${esc(roles.find((r) => r[0] === v.role)?.[1] || v.role)}${v.counter ? ` · ${esc(v.counter)}` : ""}${v.contact ? ` · ${esc(v.contact)}` : ""}</span>
            </div>
            <button class="icon-btn" type="button" data-del-vol="${v.id}" title="Remove volunteer" aria-label="Remove ${esc(v.name)}">${I.trash}</button>
          </div>`).join("") : `<div class="empty"><p class="sub">No volunteers added yet.</p></div>`}
      </div>
      <form id="addVolForm" class="mod-form stack">
        <div class="two">
          <label class="field"><span>Volunteer name</span><input class="input" name="name" required maxlength="120" placeholder="Enter name"></label>
          <label class="field"><span>Email or phone</span><input class="input" name="contact" maxlength="160" placeholder="Optional contact"></label>
        </div>
        <div class="two">
          <label class="field"><span>Role</span>
            <select class="select" name="role">
              ${roles.map(([val, lbl]) => `<option value="${val}">${lbl}</option>`).join("")}
            </select>
          </label>
          <label class="field"><span>Assigned counter</span><input class="input" name="counter" maxlength="80" placeholder="e.g. Lunch Counter 2"></label>
        </div>
        <button class="btn small" type="submit">${I.plus}Add volunteer</button>
      </form>
    </div>`;

  el.querySelectorAll("[data-del-vol]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.delVol;
      const { error } = await sb.from("gp_volunteers").delete().eq("id", id);
      if (error) return toast(error.message, "x");
      state.volunteers = state.volunteers.filter((v) => v.id !== id);
      renderVolunteersPanel(state, el, sb);
      toast("Volunteer removed");
    });
  });

  el.querySelector("#addVolForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const name = String(f.get("name") || "").trim();
    if (!name) return;
    const row = {
      event_id: state.ev.id,
      name,
      contact: String(f.get("contact") || "").trim(),
      role: String(f.get("role") || "entry"),
      counter: String(f.get("counter") || "").trim(),
    };
    const { data, error } = await sb.from("gp_volunteers").insert(row).select("*").single();
    if (error) return toast(error.message, "x");
    state.volunteers.push(data);
    renderVolunteersPanel(state, el, sb);
    toast(`${name} added`);
  });
}

export function renderSessionsPanel(state, el, sb) {
  const attCounts = new Map();
  for (const a of state.sessionAtt) attCounts.set(a.session_id, (attCounts.get(a.session_id) || 0) + 1);

  el.innerHTML = `
    <div class="mod-panel stack">
      <div class="head-row"><h2 class="head">Event Sessions</h2><span class="fine">${plural(state.sessions.length, "session")}</span></div>
      <p class="sub">Schedule workshops, talks or tracks and check participants in using their existing QR pass.</p>
      <div class="mod-items">
        ${state.sessions.length ? state.sessions.map((s) => `
          <div class="mod-item-row">
            <div class="mod-item-info">
              <strong>${esc(s.title)}</strong>
              <span class="fine">${s.starts_at ? esc(fmtWhen(s.starts_at)) : "Time TBD"}${s.ends_at ? ` – ${esc(fmtTime(s.ends_at))}` : ""}${s.location ? ` · ${esc(s.location)}` : ""}</span>
            </div>
            <div class="mod-item-right">
              <span class="badge badge-in">${attCounts.get(s.id) || 0} attended</span>
              <button class="icon-btn" type="button" data-del-sess="${s.id}" title="Delete session" aria-label="Delete ${esc(s.title)}">${I.trash}</button>
            </div>
          </div>`).join("") : `<div class="empty"><p class="sub">No sessions scheduled yet.</p></div>`}
      </div>
      <form id="addSessForm" class="mod-form stack">
        <div class="two">
          <label class="field"><span>Session name</span><input class="input" name="title" required maxlength="120" placeholder="e.g. AI Workshop"></label>
          <label class="field"><span>Location</span><input class="input" name="location" maxlength="120" placeholder="e.g. Seminar Hall B"></label>
        </div>
        <div class="two">
          <label class="field"><span>Start time</span><input class="input" type="datetime-local" name="starts_at"></label>
          <label class="field"><span>End time</span><input class="input" type="datetime-local" name="ends_at"></label>
        </div>
        <button class="btn small" type="submit">${I.plus}Add session</button>
      </form>
    </div>`;

  el.querySelectorAll("[data-del-sess]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const id = btn.dataset.delSess;
      const { error } = await sb.from("gp_sessions").delete().eq("id", id);
      if (error) return toast(error.message, "x");
      state.sessions = state.sessions.filter((s) => s.id !== id);
      state.sessionAtt = state.sessionAtt.filter((a) => a.session_id !== id);
      renderSessionsPanel(state, el, sb);
      toast("Session removed");
    });
  });

  el.querySelector("#addSessForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const title = String(f.get("title") || "").trim();
    if (!title) return;
    const sAt = f.get("starts_at") ? new Date(String(f.get("starts_at"))).toISOString() : null;
    const eAt = f.get("ends_at") ? new Date(String(f.get("ends_at"))).toISOString() : null;
    const { data, error } = await sb.from("gp_sessions").insert({
      event_id: state.ev.id,
      title,
      location: String(f.get("location") || "").trim(),
      starts_at: sAt,
      ends_at: eAt,
    }).select("*").single();
    if (error) return toast(error.message, "x");
    state.sessions.push(data);
    renderSessionsPanel(state, el, sb);
    toast(`${title} added`);
  });
}

export function renderReportsPanel(state, el) {
  const active = state.passes.filter((p) => !p.revoked).length;
  const revoked = state.passes.length - active;
  const food = state.claims.filter((c) => c.module === "food").length;
  const ref = state.claims.filter((c) => c.module === "refreshments").length;

  el.innerHTML = `
    <div class="mod-panel stack">
      <div class="head-row"><h2 class="head">Reports &amp; Analytics</h2></div>
      <div class="kpi-grid">
        <div class="kpi-card"><span class="kpi-label">Active passes</span><strong class="kpi-val">${active}</strong><span class="kpi-note">${revoked} revoked</span></div>
        <div class="kpi-card"><span class="kpi-label">Entry rate</span><strong class="kpi-val">${active ? Math.round((state.first.size / active) * 100) : 0}%</strong><span class="kpi-note">${state.first.size} checked in</span></div>
        <div class="kpi-card"><span class="kpi-label">Meals served</span><strong class="kpi-val">${food}</strong><span class="kpi-note">Total food claims</span></div>
        <div class="kpi-card"><span class="kpi-label">Refreshments</span><strong class="kpi-val">${ref}</strong><span class="kpi-note">Total refreshment claims</span></div>
      </div>
      <div class="tools">
        <button class="btn small" type="button" id="expClaims">${I.download}Export module claims CSV</button>
      </div>
    </div>`;

  el.querySelector("#expClaims").addEventListener("click", () => {
    const byPass = new Map(state.passes.map((p) => [p.id, p]));
    const rows = [["participant", "contact", "module", "item", "quantity", "operator", "claimed_at"]].concat(
      state.claims.map((c) => {
        const p = byPass.get(c.pass_id);
        return [p?.name || "", p?.contact || "", c.module, c.item_key, c.quantity, c.operator || "", new Date(c.claimed_at).toISOString()];
      })
    );
    const slug = state.ev.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "event";
    download(`${slug}-module-claims.csv`, toCsv(rows));
  });
}
