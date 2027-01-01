// BillWise server: serves the UI and runs the Gemini pipeline behind /api.
import express from "express";
import multer from "multer";
import { rateLimit } from "express-rate-limit";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeDocuments, MODEL, FALLBACK_MODEL } from "./gemini.js";
import { verifyBills, detectAnomalies, verifyPlan, checkPlanNarrative } from "./verify.js";
import { renderPlanPdf } from "./plan-pdf.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.set("trust proxy", 1);
app.disable("x-powered-by");

const PORT = process.env.PORT || 3000;
const MAX_DOCS = 4;
const MAX_BYTES = 8 * 1024 * 1024;
const DAILY_CAP = Number(process.env.DAILY_ANALYSIS_CAP || 150);

const SAMPLES = [
  { id: "electric", label: "Electric bill", provider: "Lone Star Electric Cooperative", file: "electric-bill.pdf", mime: "application/pdf", thumb: "electric-bill.png", note: "Texas co-op · Dec 2026 · PDF" },
  { id: "gas", label: "Natural gas bill", provider: "Pecan Valley Gas", file: "gas-bill.pdf", mime: "application/pdf", thumb: "gas-bill.png", note: "Austin, TX · Dec 2026 · PDF" },
  { id: "water", label: "Water bill (photo)", provider: "Colorado Bend Water Utility", file: "water-bill-photo.jpg", mime: "image/jpeg", thumb: "water-bill-photo.jpg", note: "Austin, TX · Dec 2026 · phone photo" },
  { id: "internet", label: "Internet bill", provider: "Bluebonnet Fiber", file: "internet-bill.pdf", mime: "application/pdf", thumb: "internet-bill.png", note: "Austin, TX · Dec 2026 · PDF" },
];

const ALLOWED = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: MAX_DOCS } });

// In-memory result store (results expire after 2 hours; nothing is written to disk).
const results = new Map();
const TTL_MS = 2 * 60 * 60 * 1000;
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of results) if (now - v.created > TTL_MS) results.delete(k);
}, 10 * 60 * 1000).unref();

// Global daily cap protects the Gemini quota even if many visitors arrive.
let dayKey = "";
let dayCount = 0;
function takeDailySlot() {
  const k = new Date().toISOString().slice(0, 10);
  if (k !== dayKey) { dayKey = k; dayCount = 0; }
  if (dayCount >= DAILY_CAP) return false;
  dayCount += 1;
  return true;
}

const analyzeLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.PER_IP_HOURLY_LIMIT || 6),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { error: "Rate limit reached: up to 6 analyses per hour per visitor. Please try again later." },
});

app.get("/health", (_req, res) => res.json({ ok: true, model: MODEL, gemini_configured: Boolean(process.env.GEMINI_API_KEY) }));
app.get("/api/samples", (_req, res) => res.json(SAMPLES.map(({ file, mime, ...s }) => s)));

function sniffMime(buf, declared) {
  if (buf.length > 4 && buf.subarray(0, 4).toString() === "%PDF") return "application/pdf";
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf.length > 12 && buf.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return ALLOWED.has(declared) ? null : null;
}

app.post("/api/analyze", analyzeLimiter, upload.array("files", MAX_DOCS), async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) return res.status(503).json({ error: "The server has no Gemini API key configured." });
    const docs = [];
    const sampleIds = String(req.body?.samples || "").split(",").map((s) => s.trim()).filter(Boolean);
    for (const id of sampleIds) {
      const s = SAMPLES.find((x) => x.id === id);
      if (!s) return res.status(400).json({ error: "Unknown sample: " + id });
      docs.push({ name: s.file, mime: s.mime, buffer: fs.readFileSync(path.join(__dirname, "..", "public", "samples", s.file)), sample: true });
    }
    for (const f of req.files || []) {
      const mime = sniffMime(f.buffer, f.mimetype);
      if (!mime) return res.status(400).json({ error: f.originalname + " is not a PDF, PNG, JPEG, or WebP file." });
      docs.push({ name: f.originalname, mime, buffer: f.buffer, sample: false });
    }
    if (!docs.length) return res.status(400).json({ error: "Choose at least one sample bill or upload a PDF or photo." });
    if (docs.length > MAX_DOCS) return res.status(400).json({ error: "Up to " + MAX_DOCS + " documents per analysis." });
    if (!takeDailySlot()) return res.status(429).json({ error: "The demo has reached its daily analysis limit. Please try again tomorrow." });

    const t0 = Date.now();
    const { bills, plan, trace } = await analyzeDocuments(docs);
    const checks = verifyBills(bills);
    const anomalies = detectAnomalies(bills);
    const planChecks = verifyPlan(bills, plan);
    planChecks.narrative = checkPlanNarrative(plan, planChecks);
    const id = crypto.randomBytes(9).toString("base64url");
    const result = {
      id,
      created_at: new Date().toISOString(),
      elapsed_ms: Date.now() - t0,
      documents: docs.map((d, i) => ({ index: i, name: d.name, mime: d.mime, sample: d.sample })),
      bills, checks, anomalies, plan, plan_checks: planChecks, trace,
    };
    results.set(id, { created: Date.now(), result, docs });
    res.json(result);
  } catch (err) {
    console.error("analyze failed:", err?.status || "", err?.message || err);
    const status = err?.status === 429 ? 429 : 502;
    res.status(status).json({ error: status === 429 ? "Gemini is rate-limiting requests right now. Please try again in a minute." : "The analysis failed: " + (err?.publicMessage || "Gemini did not return a usable answer. Please try again.") });
  }
});

app.get("/api/document/:id/:index", (req, res) => {
  const entry = results.get(req.params.id);
  const doc = entry?.docs[Number(req.params.index)];
  if (!doc) return res.status(404).send("Not found");
  res.set("Content-Type", doc.mime);
  res.set("Cache-Control", "private, max-age=600");
  res.send(doc.buffer);
});

app.get("/api/plan/:id.pdf", (req, res) => {
  const entry = results.get(req.params.id);
  if (!entry) return res.status(404).send("This plan has expired. Run the analysis again.");
  res.set("Content-Type", "application/pdf");
  res.set("Content-Disposition", 'attachment; filename="billwise-savings-plan.pdf"');
  renderPlanPdf(entry.result, res);
});

app.use(express.static(path.join(__dirname, "..", "public"), { extensions: ["html"] }));
app.use("/vendor/pdfjs", express.static(path.join(__dirname, "..", "node_modules", "pdfjs-dist", "build")));

app.use((err, _req, res, _next) => {
  if (err?.code === "LIMIT_FILE_SIZE") return res.status(413).json({ error: "Each file must be 8 MB or smaller." });
  if (err?.code === "LIMIT_FILE_COUNT" || err?.code === "LIMIT_UNEXPECTED_FILE") return res.status(400).json({ error: "Up to " + MAX_DOCS + " files per analysis." });
  console.error(err);
  res.status(500).json({ error: "Unexpected server error." });
});

app.listen(PORT, () => console.log("BillWise listening on :" + PORT + " (model " + MODEL + ", fallback " + FALLBACK_MODEL + ")"));
