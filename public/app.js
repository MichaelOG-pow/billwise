import * as pdfjsLib from "/vendor/pdfjs/pdf.mjs";
pdfjsLib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.mjs";

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = (n) => (typeof n === "number" ? (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
const val = (x) => (x && typeof x === "object" && "value" in x ? x.value : x);
const fmtN = (n) => (typeof n === "number" ? n.toLocaleString("en-US", { maximumFractionDigits: 3 }) : "—");

let samples = [];
const chosen = new Set();
let uploads = [];
let result = null;
let currentDoc = 0;

async function loadSamples() {
  samples = await (await fetch("/api/samples")).json();
  $("#samples").innerHTML = samples.map((s) =>
    '<button class="sample" data-id="' + s.id + '" type="button">' +
      '<img src="/samples/' + esc(s.thumb) + '" alt="">' +
      '<span><span class="t">' + esc(s.label) + '</span><br><span class="n">' + esc(s.provider) + '<br>' + esc(s.note) + '</span></span>' +
    '</button>').join("");
  $("#samples").addEventListener("click", (e) => {
    const b = e.target.closest(".sample");
    if (!b) return;
    const id = b.dataset.id;
    if (chosen.has(id)) chosen.delete(id); else if (chosen.size + uploads.length < 4) chosen.add(id);
    b.classList.toggle("on", chosen.has(id));
    updateButton();
  });
}

function updateButton() {
  const n = chosen.size + uploads.length;
  $("#analyze").disabled = n === 0;
  $("#analyze").textContent = n ? "Analyze " + n + " bill" + (n > 1 ? "s" : "") : "Analyze bills";
}

function renderFiles() {
  $("#filelist").innerHTML = uploads.map((f, i) => '<li><span>' + esc(f.name) + ' <span class="muted">(' + (f.size / 1024).toFixed(0) + ' KB)</span></span><button type="button" data-i="' + i + '">remove</button></li>').join("");
  updateButton();
}
$("#filelist").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  uploads.splice(Number(b.dataset.i), 1);
  renderFiles();
});
$("#files").addEventListener("change", (e) => addFiles(e.target.files));
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
function addFiles(list) {
  for (const f of list) if (chosen.size + uploads.length < 4) uploads.push(f);
  renderFiles();
}

function showError(msg) {
  const el = $("#error");
  el.hidden = !msg;
  el.textContent = msg || "";
}

let timer = null;
function startProgress() {
  $("#start").hidden = true;
  $("#results").hidden = true;
  $("#progress").hidden = false;
  const steps = [...document.querySelectorAll(".steps li")];
  steps.forEach((s) => s.classList.remove("active", "done"));
  steps[0].classList.add("active");
  const t0 = Date.now();
  timer = setInterval(() => {
    const s = Math.round((Date.now() - t0) / 1000);
    $("#elapsed").textContent = s + "s elapsed · usually takes 1–2 minutes for four bills";
    // The server runs the pipeline in one request; advance the visual steps on typical timings.
    const marks = [0, 45, 48, 80];
    let idx = 0;
    marks.forEach((m, i) => { if (s >= m) idx = i; });
    steps.forEach((st, i) => { st.classList.toggle("done", i < idx); st.classList.toggle("active", i === idx); });
  }, 500);
}
function stopProgress() { clearInterval(timer); $("#progress").hidden = true; }

$("#analyze").addEventListener("click", async () => {
  showError("");
  const fd = new FormData();
  fd.append("samples", [...chosen].join(","));
  uploads.forEach((f) => fd.append("files", f));
  startProgress();
  try {
    const res = await fetch("/api/analyze", { method: "POST", body: fd });
    const data = await res.json().catch(() => ({ error: "Unexpected response from the server." }));
    if (!res.ok) throw new Error(data.error || "Analysis failed.");
    result = data;
    stopProgress();
    renderResults();
  } catch (err) {
    stopProgress();
    $("#start").hidden = false;
    showError(err.message);
  }
});

$("#restart").addEventListener("click", () => {
  $("#results").hidden = true;
  $("#start").hidden = false;
  window.scrollTo({ top: 0, behavior: "smooth" });
});

// ---------- citations ----------
let citeSeq = 0;
const citeMap = new Map();
function cite(c, docIndex, label) {
  if (!c || !c.quote) return "";
  const key = "c" + (++citeSeq);
  citeMap.set(key, { ...c, docIndex });
  const flat = String(c.quote).replace(/\s+/g, " ").trim();
  const q = flat.length > 70 ? flat.slice(0, 68) + "…" : flat;
  return '<button type="button" class="cite" data-cite="' + key + '" title="Show on the bill">' + (label ? esc(label) + ": " : "") + esc(q) + '</button>';
}
const docOf = (billId) => result.bills.find((b) => b.id === billId)?.doc_index ?? 0;

document.addEventListener("click", async (e) => {
  const b = e.target.closest(".cite");
  if (!b) return;
  document.querySelectorAll(".cite.on").forEach((x) => x.classList.remove("on"));
  b.classList.add("on");
  const c = citeMap.get(b.dataset.cite);
  if (!c) return;
  if (c.docIndex !== currentDoc) await showDoc(c.docIndex);
  highlight(c);
});

function highlight(c) {
  const boxes = $("#boxes");
  boxes.innerHTML = "";
  if (!Array.isArray(c.box_2d) || c.box_2d.length !== 4) return;
  const [ymin, xmin, ymax, xmax] = c.box_2d;
  const d = document.createElement("div");
  d.className = "box show";
  d.style.top = ymin / 10 + "%";
  d.style.left = xmin / 10 + "%";
  d.style.height = Math.max(1, (ymax - ymin) / 10) + "%";
  d.style.width = Math.max(1, (xmax - xmin) / 10) + "%";
  d.innerHTML = '<span class="tag">cited</span>';
  boxes.appendChild(d);
  const viewer = $("#viewer");
  const top = (ymin / 1000) * $("#pagewrap").clientHeight - viewer.clientHeight / 3;
  viewer.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  if (window.innerWidth <= 960) viewer.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function showDoc(i) {
  currentDoc = i;
  document.querySelectorAll(".doc-tab").forEach((t) => t.classList.toggle("on", Number(t.dataset.i) === i));
  $("#boxes").innerHTML = "";
  const doc = result.documents[i];
  const url = "/api/document/" + result.id + "/" + i;
  const canvas = $("#pagecanvas");
  const img = $("#pageimg");
  if (doc.mime === "application/pdf") {
    img.hidden = true;
    canvas.hidden = false;
    const pdf = await pdfjsLib.getDocument({ url }).promise;
    const page = await pdf.getPage(1);
    const wrapWidth = $("#pagewrap").clientWidth || 600;
    const base = page.getViewport({ scale: 1 });
    const scale = (wrapWidth / base.width) * Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale });
    canvas.width = vp.width;
    canvas.height = vp.height;
    await page.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
  } else {
    canvas.hidden = true;
    img.hidden = false;
    img.src = url;
    await img.decode().catch(() => {});
  }
}

// ---------- results ----------
function renderResults() {
  citeSeq = 0;
  citeMap.clear();
  $("#results").hidden = false;
  $("#headline").textContent = result.plan.headline || "Your monthly savings plan";
  $("#summary").textContent = result.plan.summary || "";
  $("#download").href = "/api/plan/" + result.id + ".pdf";

  const totalDue = result.bills.reduce((s, b) => s + (Number(val(b.total_due)) || 0), 0);
  const billChecks = result.checks.reduce((a, c) => ({ p: a.p + c.passed, f: a.f + c.failed }), { p: 0, f: 0 });
  const flagged = result.anomalies.filter((a) => a.flagged).length;
  const pc = result.plan_checks;
  const bad = billChecks.f + pc.failed;
  $("#stats").innerHTML = [
    '<div class="stat good"><div class="k">Verified savings</div><div class="v">' + usd(pc.verified_monthly_savings) + '<span style="font-size:14px">/mo</span></div><div class="s">' + usd(pc.verified_annual_savings) + ' per year if kept up</div></div>',
    '<div class="stat"><div class="k">Bills this month</div><div class="v">' + usd(totalDue) + '</div><div class="s">' + result.bills.length + ' document' + (result.bills.length > 1 ? "s" : "") + ' analyzed</div></div>',
    '<div class="stat"><div class="k">Anomalies flagged</div><div class="v">' + flagged + '</div><div class="s">of ' + result.anomalies.length + ' bills with history</div></div>',
    '<div class="stat"><div class="k">Math checks</div><div class="v">' + (billChecks.p + pc.passed) + '/' + (billChecks.p + billChecks.f + pc.passed + pc.failed) + '</div><div class="s">' + bad + ' disagreement' + (bad === 1 ? "" : "s") + ' found</div></div>',
  ].join("");

  $("#doctabs").innerHTML = result.documents.map((d, i) => '<button class="doc-tab" data-i="' + i + '">' + esc(val(result.bills[i]?.provider) || d.name) + '</button>').join("");
  $("#doctabs").onclick = (e) => { const t = e.target.closest(".doc-tab"); if (t) showDoc(Number(t.dataset.i)); };

  renderPlan();
  renderBills();
  renderChecks();
  renderTrace();
  showDoc(0);
  $("#results").scrollIntoView({ behavior: "smooth", block: "start" });
}

function statusPill(s) {
  const cls = s === "pass" ? "pass" : s === "info" ? "info" : "fail";
  const label = s === "pass" ? "✓ verified" : s === "info" ? "info" : "✗ mismatch";
  return '<span class="pill ' + cls + '">' + label + '</span>';
}

function renderPlan() {
  const pc = result.plan_checks;
  const anomalies = result.anomalies.map((a) => {
    const max = Math.max(...(a.history || []).map((h) => h.value), a.current || 0) || 1;
    const bars = (a.history || []).map((h, i, arr) => '<div class="' + (i === arr.length - 1 ? "cur" + (a.flagged ? " flag" : "") : "") + '" style="height:' + Math.max(4, (h.value / max) * 50) + 'px" title="' + esc(h.label) + ": " + fmtN(h.value) + '"></div>').join("");
    const unit = a.unit === "USD" ? "" : " " + esc(a.unit || "");
    const f = (n) => (n == null ? "—" : a.unit === "USD" ? usd(n) : fmtN(n) + unit);
    return '<div class="card anom"><div style="flex:1">' +
      '<div><strong>' + esc(a.provider) + '</strong> ' + (a.flagged ? '<span class="pill warn">anomaly</span>' : '<span class="pill pass">normal</span>') + '</div>' +
      '<div class="small">This period: <strong>' + f(a.current) + '</strong> · previous: ' + f(a.previous) + (a.median_prior != null ? " · median of earlier periods: " + f(a.median_prior) : "") + '</div>' +
      '<div class="small muted">' + (a.change_vs_previous_pct != null ? (a.change_vs_previous_pct > 0 ? "+" : "") + a.change_vs_previous_pct + "% vs previous period" : "") + (a.change_vs_median_pct != null ? " · " + (a.change_vs_median_pct > 0 ? "+" : "") + a.change_vs_median_pct + "% vs median" : "") + '</div>' +
      '<div>' + cite(a.citation, docOf(a.bill_id)) + '</div>' +
    '</div>' + (bars ? '<div class="bars">' + bars + '</div>' : "") + '</div>';
  }).join("");

  const actions = (result.plan.actions || []).map((a, i) => {
    const c = pc.actions[i] || {};
    const bill = result.bills.find((b) => b.id === a.bill_id);
    const docIndex = bill?.doc_index ?? 0;
    const cites = (c.calc?.citations || []).map((x) => cite(x, docIndex)).join("");
    const steps = (c.calc?.steps || []).map((s) => '<li>' + esc(s) + '</li>').join("");
    const amt = c.recomputed ?? a.claimed_monthly_savings;
    return '<div class="card">' +
      '<div class="action">' +
        '<div><h3>' + (i + 1) + '. ' + esc(a.title) + '</h3><div class="small muted">' + esc(val(bill?.provider) || a.bill_id) + ' ' + (a.effort ? '<span class="pill effort">' + esc(a.effort) + '</span>' : "") + '</div></div>' +
        '<div class="save"><div class="amt">' + usd(amt) + '</div><div class="per">per month · ' + usd(amt * 12) + '/yr</div></div>' +
      '</div>' +
      '<p class="small"><strong>Why:</strong> ' + esc(a.why) + '</p>' +
      '<p class="small"><strong>How:</strong> ' + esc(a.how) + '</p>' +
      '<div>' + cites + '</div>' +
      '<details class="math"' + (i === 0 ? " open" : "") + '><summary>Show the math ' + statusPill(c.status) + '</summary>' +
        '<ol>' + (steps || "<li>No calculator steps recorded.</li>") + '</ol>' +
        '<div class="small muted">Gemini\'s plan says ' + usd(a.claimed_monthly_savings) + '/month · recomputed in code: ' + usd(c.recomputed) + '/month. ' + esc(c.note || "") + '</div>' +
      '</details>' +
    '</div>';
  }).join("");

  $("#tab-plan").innerHTML = '<h3 style="margin:4px 0 8px">Month-over-month check</h3>' + (anomalies || '<p class="muted small">No usage history found.</p>') +
    '<h3 style="margin:16px 0 8px">Savings actions</h3>' + (actions || '<p class="muted small">No actions returned.</p>');
}

function field(label, f, docIndex) {
  if (f == null || val(f) == null || val(f) === "") return "";
  const c = f && typeof f === "object" ? f.citation : null;
  return '<div class="k">' + esc(label) + '</div><div>' + esc(val(f)) + ' ' + cite(c, docIndex) + '</div>';
}

function renderBills() {
  $("#tab-bills").innerHTML = result.bills.map((b) => {
    const d = b.doc_index;
    const rows = (b.line_items || []).map((li) => '<tr>' +
      '<td>' + esc(li.description) + '<br><span class="pill info">' + esc(li.kind) + '</span></td>' +
      '<td class="n">' + (li.quantity != null ? fmtN(li.quantity) + (li.quantity_unit ? " " + esc(li.quantity_unit) : "") : "") + '</td>' +
      '<td class="n">' + esc(li.rate_unit || (li.rate != null ? li.rate : "")) + '</td>' +
      '<td class="n">' + usd(li.amount) + '</td>' +
      '<td>' + cite(li.citation, d) + '</td></tr>').join("");
    return '<div class="card">' +
      '<div class="bill-title"><h3>' + esc(val(b.provider)) + '</h3><span class="pill info">' + esc(b.utility_type) + '</span></div>' +
      '<div class="kv">' +
        field("Customer", b.customer_name, d) +
        field("Service address", b.service_address, d) +
        field("Account", b.account_number, d) +
        field("Statement date", b.statement_date, d) +
        (b.period_start ? '<div class="k">Billing period</div><div>' + esc(val(b.period_start)) + " – " + esc(val(b.period_end)) + ' ' + cite(b.period_start?.citation, d) + '</div>' : "") +
        (b.usage ? '<div class="k">Usage</div><div>' + fmtN(b.usage.value) + " " + esc(b.usage.unit) + ' ' + cite(b.usage.citation, d) + '</div>' : "") +
        field("Subtotal", b.subtotal, d) +
        field("Tax", b.tax_amount, d) +
        field("Total due", b.total_due, d) +
        field("Due date", b.due_date, d) +
      '</div>' +
      '<table class="data" style="margin-top:10px"><tr><th>Line item</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Amount</th><th>Source</th></tr>' + rows + '</table>' +
      ((b.notices || []).length ? '<div class="small" style="margin-top:8px"><strong>Notices:</strong> ' + b.notices.map((n) => esc(n.text) + " " + cite(n.citation, d)).join("<br>") + '</div>' : "") +
    '</div>';
  }).join("");
}

function renderChecks() {
  const bills = result.checks.map((bc) => '<div class="card"><div class="bill-title"><h3>' + esc(bc.provider) + '</h3><span>' + (bc.failed ? '<span class="pill fail">' + bc.failed + ' mismatch</span>' : "") + '<span class="pill pass">' + bc.passed + ' passed</span></span></div>' +
    '<table class="data"><tr><th>Check</th><th>Recomputed</th><th class="n">Printed</th><th>Status</th></tr>' +
    bc.checks.map((c) => '<tr><td>' + esc(c.label) + '<br><span class="muted small">' + esc(c.formula) + '</span><br>' + cite(c.citation, docOf(c.bill_id)) + '</td><td class="n">' + (typeof c.expected === "number" ? (c.kind === "meter" ? fmtN(c.expected) : usd(c.expected)) : "—") + '</td><td class="n">' + (typeof c.printed === "number" ? (c.kind === "meter" ? fmtN(c.printed) : usd(c.printed)) : "—") + '</td><td>' + statusPill(c.status) + '</td></tr>').join("") +
    '</table></div>').join("");
  const pc = result.plan_checks;
  const plan = '<div class="card"><div class="bill-title"><h3>Savings plan figures</h3><span>' + (pc.failed ? '<span class="pill fail">' + pc.failed + ' mismatch</span>' : "") + '<span class="pill pass">' + pc.passed + ' passed</span></span></div>' +
    '<p class="small muted">Each action\'s savings is recomputed independently from the extracted bill data and compared with the figure Gemini put in the plan.</p>' +
    '<table class="data"><tr><th>Action</th><th class="n">Gemini\'s figure</th><th class="n">Recomputed</th><th>Status</th></tr>' +
    pc.actions.map((a) => '<tr><td>' + esc(a.title) + '<br><span class="muted small">' + esc(a.calc_id || "no calc") + ' · ' + esc(a.note) + '</span></td><td class="n">' + usd(a.claimed) + '</td><td class="n">' + usd(a.recomputed) + '</td><td>' + statusPill(a.status) + '</td></tr>').join("") + '</table></div>';
  const nar = (pc.narrative || []).map((n) => '<tr><td>' + esc(n.field) + '</td><td class="n">' + usd(n.stated) + '</td><td class="n">' + (n.corrected_to != null ? usd(n.corrected_to) : usd(n.stated)) + '</td><td>' + (n.status === "pass" ? statusPill("pass") : '<span class="pill warn">corrected</span>') + '<br><span class="muted small">' + esc(n.note) + '</span></td></tr>').join("");
  const narrative = nar ? '<div class="card"><h3 style="margin-top:0">Headline and summary figures</h3><table class="data"><tr><th>Text</th><th class="n">Gemini wrote</th><th class="n">Shown</th><th>Status</th></tr>' + nar + '</table></div>' : "";
  $("#tab-checks").innerHTML = plan + narrative + bills;
}

function renderTrace() {
  const rows = (result.trace || []).map((t) => '<tr><td>' + esc(t.step) + '</td><td>' + esc(t.model_version || t.requested_model) + '</td><td class="n">' + (t.ms / 1000).toFixed(1) + 's</td><td class="n">' + (t.prompt_tokens ?? "") + '</td><td class="n">' + (t.output_tokens ?? "") + '</td><td>' + (t.error ? '<span class="pill fail">' + esc(t.error) + '</span>' : '<span class="pill pass">ok</span>') + '</td></tr>').join("");
  $("#tab-trace").innerHTML = '<div class="card"><h3 style="margin-top:0">Gemini API calls for this analysis</h3>' +
    '<p class="small muted">Every call below was made at runtime by the server with the official Google GenAI SDK. Total time: ' + (result.elapsed_ms / 1000).toFixed(1) + 's.</p>' +
    '<table class="data"><tr><th>Step</th><th>Model</th><th class="n">Time</th><th class="n">Prompt tokens</th><th class="n">Output tokens</th><th>Status</th></tr>' + rows + '</table></div>';
}

document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
  document.querySelectorAll(".tabpane").forEach((p) => { p.hidden = p.id !== "tab-" + t.dataset.tab; });
}));

loadSamples();
updateButton();
