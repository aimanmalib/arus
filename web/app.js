// Arus page: reads /api/state every few seconds, draws the replay day, the batches and the published data, and sends
// the run buttons. Text comes from /i18n/<lang>.json; nothing here is in English or Malay.
const EXPLORER = "https://explore.qore.network";
// QoreChain's post-quantum library (ML-DSA-87), loaded as a pinned ES module to check signatures in the browser.
const PQC_URL = "https://cdn.jsdelivr.net/npm/@qorechain/pqc@0.2.3/+esm";
const CHAIN_REST = "https://api-testnet.qore.host";

const hexBytes = (h) => Uint8Array.from(String(h).replace(/^0x/, "").match(/../g) ?? [], (x) => parseInt(x, 16));
const uintBytes = (v, n) => {
  const out = new Uint8Array(n);
  let x = BigInt(v);
  for (let i = n - 1; i >= 0; i--, x >>= 8n) out[i] = Number(x & 0xffn);
  return out;
};
/** The bytes a meter signs for one reading: encodePacked(domain, chain id, contract, meter, slot, Wh), as src/core/messages.ts. */
function readingMessage(chainId, settlement, meter, slot, wh) {
  const parts = [new TextEncoder().encode("Arus:reading:v1"), uintBytes(chainId, 32), hexBytes(settlement), hexBytes(meter), uintBytes(slot, 8), uintBytes(wh, 4)];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, (o += p.length) - p.length);
  return out;
}
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "");
const txUrl = (h) => `${EXPLORER}/tx/${h}?network=testnet`;
const addrUrl = (a) => `${EXPLORER}/address/${a}?network=testnet`;
const fmt = (n) => Number(n).toLocaleString(lang === "ms" ? "ms-MY" : "en-GB");

let lang = "en";
let T = {};
let state = null;
let skew = 0; // server clock minus local clock, seconds
let view = -1; // -1 = public, else house index
let showAll = false;
const opened = new Map();

function t(key, vars = {}) {
  let s = T[key] ?? key;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, v);
  return s;
}

async function loadLang(l) {
  lang = l;
  T = await (await fetch(`/i18n/${l}.json`)).json();
  document.documentElement.lang = l === "ms" ? "ms" : "en";
  document.title = T.title;
  document.querySelector('meta[name="description"]').content = T.description;
  for (const el of document.querySelectorAll("[data-t]")) el.textContent = t(el.dataset.t);
  for (const el of document.querySelectorAll("[data-t-label]")) el.setAttribute("aria-label", t(el.dataset.tLabel));
  try { localStorage.setItem("arus-lang", l); } catch {}
  render();
  renderDa();
}

function localTime(unix) {
  const offset = (state?.replay?.utcOffsetMinutes ?? 480) * 60;
  const d = new Date((unix + offset) * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function dateOf(period) {
  const offset = (state?.replay?.utcOffsetMinutes ?? 480) * 60;
  const d = new Date((period * state.contract.periodSeconds + offset) * 1000);
  return d.toLocaleDateString(lang === "ms" ? "ms-MY" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function hourOf(period) {
  const offset = (state?.replay?.utcOffsetMinutes ?? 480) * 60;
  return new Date((period * state.contract.periodSeconds + offset) * 1000).getUTCHours();
}

const now = () => Math.floor(Date.now() / 1000) + skew;

function renderViews() {
  const houses = state?.households ?? [];
  const items = [{ i: -1, label: t("day.viewPublic") }, ...houses.map((_, i) => ({ i, label: t("day.viewHouse", { n: i + 1 }) }))];
  $("#views").innerHTML = items
    .map((v) => `<button type="button" role="tab" aria-selected="${v.i === view}" data-view="${v.i}">${esc(v.label)}</button>`)
    .join("");
}

function renderDay() {
  if (!state) return;
  const day = state.day;
  const date = new Date(`${day.date}T00:00:00Z`).toLocaleDateString(lang === "ms" ? "ms-MY" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  $("#day-cap").textContent = t("day.caption", { date });
  const narrow = matchMedia("(max-width: 640px)").matches;
  let html = `<span></span>` + day.hours.map((h) => `<span class="hh">${String(h.localHour).padStart(2, "0")}</span>`).join("");
  html += `<span></span>` + day.hours.map((h) => `<span class="hs ${h.status}" title="${esc(t(`status.${h.status}`))}"></span>`).join("");
  const maxSlot = 1600;
  state.households.forEach((house, k) => {
    html += `<span class="rl">${narrow ? `R${k + 1}` : esc(t("chain.house", { n: k + 1 }))}</span>`;
    for (const h of day.hours) {
      const settledOrPending = h.status === "Finalized" || h.status === "Pending";
      const rejectedOnly = h.status === "Rejected";
      if (!settledOrPending && !rejectedOnly) {
        html += `<span class="cell" title="${esc(t("day.open"))}"></span>`;
        continue;
      }
      if (view === k && h.index !== null && settledOrPending) {
        const v = opened.get(`${h.index}:${k}`);
        if (v) {
          const bars = v.readings
            .map((r) => `<i class="bar${r.verified ? "" : " bad"}" style="height:${Math.max(3, Math.round((r.wh / maxSlot) * 100))}%" title="${esc(t("da.reading", { time: localTime(r.slot), wh: fmt(r.wh) }))}"></i>`)
            .join("");
          html += `<span class="cell${h.rejected.length ? " rejected" : ""}">${bars}</span>`;
          continue;
        }
      }
      const wh = h.houses[k];
      const label = wh === null ? t("day.sealed") : t("day.whHour", { wh: fmt(wh) });
      html += `<span class="cell sealed${h.rejected.length ? " rejected" : ""}" title="${esc(label)}">${wh !== null ? `<span class="tot">${fmt(wh)}</span>` : ""}</span>`;
    }
  });
  $("#strip").innerHTML = html;
  $("#day-note").textContent = view < 0 ? t("day.publicNote") : t("day.houseNote", { n: view + 1 });
}

async function openHouse(k) {
  if (!state || k < 0) return;
  const wanted = state.day.hours.filter((h) => h.index !== null && (h.status === "Finalized" || h.status === "Pending")).map((h) => h.index);
  await Promise.all(
    wanted.filter((i) => !opened.has(`${i}:${k}`)).map(async (i) => {
      const r = await fetch(`/api/open?index=${i}&house=${k}`);
      if (r.ok) opened.set(`${i}:${k}`, await r.json());
    }),
  );
  renderDay();
}

function step(cls, html) {
  return `<li class="${cls}"><div>${html}</div></li>`;
}

function txLink(h) {
  return h ? ` <a class="hex" href="${txUrl(h)}" rel="noopener">${esc(short(h))}</a>` : "";
}

function renderBatches() {
  if (!state) return;
  if (!state.batches.length) {
    $("#batches").innerHTML = `<li class="empty">${esc(t("batches.empty"))}</li>`;
    return;
  }
  const shown = showAll ? state.batches : state.batches.slice(0, 8);
  const more = state.batches.length > shown.length ? `<li><button class="btn ghost more" type="button" id="more">${esc(t("batches.more", { n: state.batches.length }))}</button></li>` : "";
  $("#batches").innerHTML = shown
    .map((b) => {
      const from = hourOf(b.period);
      const lie = b.tamper && b.tamper !== "none" ? `<span class="b-lie">${esc(t(`batch.lie.${b.tamper}`))}</span>` : "";
      const steps = [];
      steps.push(
        step(
          "ok",
          `${esc(t("step.signed"))}${txLink(b.submitTx)}<div class="sub">${esc(t("step.signed.detail", { leaves: b.leafCount, readings: b.readingCount, root: short(b.stateRoot) }))}</div>`,
        ),
      );
      const w = b.watchtower;
      const detail = w ? (w.code ? t(`why.${w.code}`, Object.fromEntries(Object.entries(w.vars ?? {}).map(([k, v]) => [k, typeof v === "number" ? fmt(v) : v]))) : w.detail) : "";
      if (!w) steps.push(step("wait", esc(t("step.tower.wait"))));
      else if (w.verdict === "sound") steps.push(step("ok", `${esc(t("step.tower.sound", { detail }))}${txLink(w.tx)}`));
      else if (w.verdict === "fraud") steps.push(step("bad", `${esc(t("step.tower.fraud", { detail }))}${txLink(w.tx)}`));
      else if (w.verdict === "alarm") steps.push(step("wait", esc(t("step.tower.alarm", { detail: w.detail }))));
      const c = b.challenge;
      if (c) {
        const n = c.leafIndex + 1;
        steps.splice(1, w && w.verdict !== "challenge" && w.verdict !== "alarm" ? 0 : 1);
        steps.splice(1, 0, step("bad", `${esc(t("step.challenge", { n, bond: state.contract.challengeBondQor }))}${txLink(c.tx)}<div class="sub">${esc(t(`why.challenge.${/open/.test(c.detail) ? "open" : "match"}`, { n }))}</div>`));
        if (c.answerTx) steps.splice(2, 0, step("ok", `${esc(t("step.answered", { n }))}${txLink(c.answerTx)}`));
        else if (c.open) steps.splice(2, 0, step("wait", `<span data-countdown2="${c.deadline}">${esc(t("step.answer.wait", { s: Math.max(0, c.deadline - now()) }))}</span>`));
      }
      if (b.status === "Pending") {
        const left = Math.max(0, b.challengeEnds - now());
        steps.push(step("wait", `<span data-countdown="${b.challengeEnds}">${esc(t("step.window.open", { s: left }))}</span>`));
      } else if (b.status === "Finalized") {
        steps.push(step("ok", esc(t("step.window.closed"))));
        steps.push(step("ok", `${esc(t("step.receipt", { id: short(b.receiptId) }))}${txLink(b.finalizeTx)}`));
        if (b.withdrawals.length) {
          const ws = b.withdrawals
            .map((x) => {
              const n = state.households.findIndex((h) => h.evm.toLowerCase() === x.household.toLowerCase()) + 1;
              return `<span>${esc(t("chain.house", { n }))}: ${fmt(x.wh)} Wh${txLink(x.tx)}</span>`;
            })
            .join("");
          steps.push(step("ok", `${esc(t("step.withdrawals"))}<div class="txs sub">${ws}</div>`));
        } else steps.push(step("wait", esc(t("step.withdrawals.none"))));
        const n = b.native;
        if (n && n.batchIndex !== null) {
          steps.push(step("ok", `${esc(t("step.native", { seq: n.sequence, batch: n.batchIndex, status: t(`native.status.${n.status}`) }))}${txLink(n.postTx)}${txLink(n.batchTx)}${n.receiptVerified ? `<div class="sub">${esc(t("step.native.receipt"))}</div>` : ""}`));
        } else if (n) {
          steps.push(step("wait", `${esc(t("step.native.posted", { seq: n.sequence }))}${txLink(n.postTx)}`));
        } else if (state.native) {
          steps.push(step("wait", esc(t("step.native.waiting"))));
        }
      } else if (b.status === "Rejected") {
        if (b.fraud === "Unanswered") steps.push(step("bad", `${esc(t("step.unanswered", { s: state.contract.responseSeconds, slash: state.contract.slashQor }))}${txLink(w?.tx)}`));
        else steps.push(step("bad", esc(t("step.rejected", { kind: t(`fraud.${b.fraud}`), slash: state.contract.slashQor }))));
      }
      return `<li class="batch ${b.status}">
        <div class="b-head"><h3>${esc(t("batch.label", { i: b.index }))}</h3>
          <span class="b-when">${esc(t("batch.hour", { date: dateOf(b.period), from: String(from).padStart(2, "0"), to: String((from + 1) % 24).padStart(2, "0") }))}</span>
          <span class="chip ${b.status}">${esc(t(`status.${b.status}`))}</span>${lie}</div>
        <ol class="steps">${steps.join("")}</ol></li>`;
    })
    .join("") + more;
}

async function renderDa() {
  if (!state) return;
  const b = state.batches.find((x) => x.status === "Finalized") ?? state.batches[0];
  if (!b) {
    $("#da-grid").innerHTML = "";
    return;
  }
  const k = view >= 0 ? view : 1;
  const key = `${b.index}:${k}:full`;
  if (!opened.has(key)) {
    const r = await fetch(`/api/open?index=${b.index}&house=${k}&full=1`);
    if (r.ok) opened.set(key, await r.json());
  }
  const v = opened.get(key);
  // Check every meter signature again here, in this browser, with QoreChain's own ML-DSA library: the meter's key is
  // read from the chain's x/pqc registry (not from this server), and each signed message is rebuilt here from the
  // reading's own time and Wh, the numbers this list shows.
  if (v && v.readings && !v.browserChecked) {
    try {
      const { mldsa87 } = await import(PQC_URL);
      const meter = state.households.find((h) => h.meter.evm.toLowerCase() === String(v.meter).toLowerCase())?.meter;
      const acct = await fetch(`${CHAIN_REST}/qorechain/pqc/v1/account/${meter.qor}`).then((x) => x.json());
      const pub = Uint8Array.from(atob(acct.account.public_key), (c) => c.charCodeAt(0));
      if (pub.length !== 2592) throw new Error("not an ML-DSA-87 key");
      for (const r of v.readings) r.browser = mldsa87.verify(pub, readingMessage(state.contract.chainId, state.contract.address, v.meter, r.slot, r.wh), hexBytes(r.sig));
      v.browserChecked = true;
    } catch {
      v.browserChecked = false;
    }
  }
  let sample = "";
  try {
    const r = await fetch(`/da/${b.dataHash}.json`);
    const text = await r.text();
    const blob = JSON.parse(text);
    sample = blob.leaves[k]?.envelope.slice(0, 1200) ?? "";
    b._kb = Math.round(text.length / 1024);
  } catch {}
  $("#da-grid").innerHTML = `
    <div class="pane pub">
      <h3>${esc(t("da.public", { i: b.index }))}</h3>
      <p>${esc(t("da.publicNote", { kb: fmt(b._kb ?? 0) }))} <a class="hex" href="/da/${b.dataHash}.json">${esc(short(b.dataHash))}</a></p>
      <p class="cipher" aria-hidden="true">${esc(sample)}</p>
    </div>
    <div class="pane own">
      <h3>${esc(t("da.house", { n: k + 1 }))}</h3>
      <p class="sub">${esc(t("da.demoKeys"))}</p>
      ${v && v.unreadable ? `<p>${esc(t("da.unreadable", { n: k + 1 }))}</p>` : ""}
      ${v && !v.unreadable ? `<ul class="readings">${v.readings
        .map((r) => {
          const ok = r.browser ?? r.verified;
          const label = r.browser === undefined ? (r.verified ? t("da.verified") : t("da.unverified")) : r.browser ? t("da.verifiedHere") : t("da.unverified");
          return `<li><span>${esc(t("da.reading", { time: localTime(r.slot), wh: fmt(r.wh) }))}</span><span class="${ok ? "ok" : "no"}">${esc(label)}</span></li>`;
        })
        .join("")}</ul>${v.browserChecked ? `<p class="sub">${esc(t("da.browserNote"))}</p>` : ""}` : ""}
    </div>`;
}

function renderNative() {
  const nv = state?.native;
  const el = $("#native-body");
  if (!el) return;
  if (!nv) {
    el.innerHTML = `<p class="empty">${esc(t("native.unavailable"))}</p>`;
    return;
  }
  const rows = nv.batches
    .map((b) => {
      const check = b.check
        ? b.check.verdict === "fraud"
          ? `<span class="bad-t">${esc(t(b.check.by && b.check.by !== state.accounts.watchtower.qor ? "native.check.upheldOther" : b.check.upheld ? "native.check.upheld" : "native.check.fraud", { by: b.check.by ? `${b.check.by.slice(0, 10)}…` : "" }))}</span>${txLink(b.check.tx)}`
          : `<span class="ok-t">${esc(t("native.check.sound"))}</span>`
        : `<span class="sub">${esc(t("native.check.waiting"))}</span>`;
      return `<li><b>${esc(t("native.batch", { i: b.batchIndex }))}</b> <span class="chip ${b.status === "rejected" ? "Rejected" : b.status === "finalized" ? "Finalized" : "Pending"}">${esc(t(`native.status.${b.status}`))}</span>${b.lie ? ` <span class="b-lie">${esc(t("native.drill"))}</span>` : ""}${b.reused ? ` <span class="sub">${esc(t("native.reused"))}</span>` : ""}
        <div class="sub">${b.postFrom ? esc(t("native.inbox", { from: b.postFrom, to: b.postTo })) : ""}${txLink(b.tx)}${b.receiptVerified ? ` · ${esc(t("step.native.receipt"))}` : ""}</div><div>${check}</div></li>`;
    })
    .join("");
  el.innerHTML = `
    <p>${esc(t("native.lede", { id: nv.rollupId, escrow: fmt(nv.escrowQor), window: Math.round((nv.challengeWindowSec ?? 3600) / 60) }))}${nv.createTx ? txLink(nv.createTx) : ""}</p>
    <p class="sub">${esc(t("native.inboxState", { head: nv.inboxHead, consumed: nv.inboxConsumed }))} ${esc(t(nv.bondQor >= nv.minBondQor ? "native.bond" : "native.bondShort", { bond: fmt(nv.bondQor), min: fmt(nv.minBondQor) }))}</p>
    ${rows ? `<ol class="native-list">${rows}</ol>` : `<p class="empty">${esc(t("native.none"))}</p>`}`;
}

let drillLast = null;
function renderDrill() {
  const el = $("#drill-list");
  if (!el) return;
  if (!drillLast) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML =
    drillLast.tries
      .map((x, i) => `<li class="${x.refused ? "bad-row" : ""}"><b>${esc(t(`drill.${i + 1}`))}</b><div class="${x.refused ? "ok-t" : "bad-t"}">${esc(t(x.refused ? "drill.refused" : "drill.accepted"))}</div><div class="hex sub">${esc(x.chainSaid)}</div></li>`)
      .join("") +
    `<li class="drill-sum">${esc(t("drill.balance", { before: drillLast.balanceBefore, after: drillLast.balanceAfter }))}${drillLast.closedWindow ? `<div class="sub">${esc(t("drill.closed"))}${txLink(drillLast.closedWindow)}</div>` : ""}</li>`;
}

function renderChain() {
  if (!state) return;
  const c = state.contract;
  const rows = [
    [t("chain.contract"), `<a class="hex" href="${addrUrl(c.address)}">${esc(c.address)}</a>`],
    [t("chain.sequencer"), `<a class="hex" href="${addrUrl(state.accounts.sequencer.qor)}">${esc(state.accounts.sequencer.qor)}</a>`],
    [t("chain.watchtower"), `<a class="hex" href="${addrUrl(state.accounts.watchtower.qor)}">${esc(state.accounts.watchtower.qor)}</a>`],
    ...state.households.map((h, i) => [
      t("chain.house", { n: i + 1 }),
      `<a class="hex" href="${addrUrl(h.address)}">${esc(h.address)}</a><br><span class="sub">${esc(h.label[lang] ?? h.label.en)}. ${esc(t("chain.meter"))} <a class="hex" href="${addrUrl(h.meter.qor)}">${esc(short(h.meter.qor))}</a>. ${esc(t("chain.credited", { wh: fmt(h.creditedWh) }))}</span>`,
    ]),
    [t("chain.bond"), `${esc(state.totals.bondQor)} QOR`],
    [t("chain.pool"), `${esc(state.totals.poolQor)} QOR`],
    [t("chain.paid"), `${esc(state.totals.paidQor)} QOR`],
    [t("chain.window"), esc(t("chain.windowValue", { s: c.challengeWindowSeconds }))],
  ];
  $("#chain-list").innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("");
}

function renderRun() {
  const r = state?.run;
  const el = $("#run-status");
  const busy = !!r?.busy;
  const cool = Math.max(0, (r?.cooldownUntil ?? 0) - now());
  for (const b of document.querySelectorAll("[data-run]")) b.disabled = busy || cool > 0;
  const d = $("#drill-run");
  if (d && busy) d.disabled = true;
  else if (d && d.dataset.waiting !== "1") d.disabled = false;
  el.classList.toggle("err", !!r?.error && !busy);
  el.textContent = busy ? t("run.busy") : r?.error ? t("run.error", { e: r.error }) : cool > 0 ? t("run.cooldown", { s: cool }) : "";
}

function render() {
  if (!state) return;
  renderViews();
  renderDay();
  renderBatches();
  renderNative();
  renderDrill();
  renderChain();
  renderRun();
}

async function poll() {
  try {
    const r = await fetch("/api/state", { cache: "no-store" });
    if (r.ok) {
      const before = state?.batches?.[0]?.status + (state?.batches?.length ?? 0);
      state = await r.json();
      skew = state.now - Math.floor(Date.now() / 1000);
      render();
      const after = state.batches?.[0]?.status + state.batches.length;
      if (before !== after) renderDa();
      if (view >= 0) openHouse(view);
    }
  } catch {}
}

document.addEventListener("click", async (e) => {
  const run = e.target.closest("[data-run]");
  if (run) {
    run.disabled = true;
    const r = await fetch(`/api/run?kind=${run.dataset.run}`, { method: "POST" });
    const body = await r.json().catch(() => ({}));
    $("#run-status").textContent = r.ok ? t("run.started") : t(`run.why.${body.why ?? "busy"}`);
    setTimeout(poll, 800);
    return;
  }
  const v = e.target.closest("[data-view]");
  if (v) {
    view = Number(v.dataset.view);
    renderViews();
    renderDay();
    renderDa();
    openHouse(view);
  }
  if (e.target.id === "lang") loadLang(lang === "en" ? "ms" : "en");
  if (e.target.id === "drill-run") {
    e.target.disabled = true;
    e.target.dataset.waiting = "1";
    $("#drill-list").innerHTML = `<li class="sub">${esc(t("drill.running"))}</li>`;
    const r = await fetch("/api/drill", { method: "POST" });
    const body = await r.json().catch(() => ({}));
    drillLast = body.last ?? drillLast;
    renderDrill();
    if (!r.ok && body.why === "busy") {
      // A run or the settlement loop is using the sequencer key: the drill waits its turn.
      $("#drill-list").insertAdjacentHTML("afterbegin", `<li class="sub">${esc(t("drill.busy"))}</li>`);
      e.target.dataset.waiting = "";
      e.target.disabled = Boolean(state?.run?.busy);
      return;
    }
    setTimeout(() => {
      e.target.dataset.waiting = "";
      e.target.disabled = Boolean(state?.run?.busy);
    }, 60_000);
    return;
  }
  if (e.target.id === "more") {
    showAll = true;
    renderBatches();
  }
});

setInterval(() => {
  for (const el of document.querySelectorAll("[data-countdown]")) el.textContent = t("step.window.open", { s: Math.max(0, Number(el.dataset.countdown) - now()) });
  for (const el of document.querySelectorAll("[data-countdown2]")) el.textContent = t("step.answer.wait", { s: Math.max(0, Number(el.dataset.countdown2) - now()) });
  renderRun();
}, 1000);
setInterval(poll, 4000);

let start = "en";
try {
  start = localStorage.getItem("arus-lang") ?? (navigator.language?.toLowerCase().startsWith("ms") ? "ms" : "en");
} catch {}
if (new URLSearchParams(location.search).get("lang") === "ms") start = "ms";
if (new URLSearchParams(location.search).get("lang") === "en") start = "en";
await loadLang(start);
await poll();
try {
  drillLast = (await (await fetch("/api/drill")).json()).last;
  renderDrill();
} catch {}
renderDa();
