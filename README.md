# BillWise

**Know exactly why your bills went up, and what to do about it.**

BillWise is a Gemini-powered bill analyst for US households. Upload utility bills and receipts as PDFs or photos, and BillWise turns them into a monthly savings plan where **every number links back to the exact line on the bill it came from** and **every calculation is redone in code**.

Built by Michael J for *Build the future with the Gemini API: New Year Virtual Hackathon* (Google DeepMind + Cerebral Valley), January 2027.

- **Live app:** https://billwise-l07x.onrender.com
- **Code:** https://github.com/MichaelOG-pow/billwise

![BillWise savings plan with the source bill beside it](docs/screens/02-results-plan.png)

## Why

Household bills are hard to audit: tiered water rates, fuel adjustments, taxes, equipment rentals, paper-statement fees, and promo prices that quietly expire. Most "AI bill" tools give a summary you have to trust. BillWise is built so you don't have to: each extracted value carries a citation (the printed quote plus a bounding box on the page), and a deterministic verifier recomputes the arithmetic and flags anything that doesn't match.

## What it does

1. **Reads bills with Gemini (multimodal + structured output).** Each PDF or photo is sent to Gemini with a JSON schema. Gemini returns the provider, customer, service address, billing period, meter readings, usage (kWh, therms, gallons), every charge line with quantity, rate and amount, subtotal, tax, total due, the usage-history chart, and printed notices. For every field and line item it also returns a **citation**: the exact printed quote and a bounding box `[ymin, xmin, ymax, xmax]` normalized to 0–1000.
2. **Shows the source.** Click any citation chip and the bill viewer (PDF.js for PDFs, the image itself for photos) highlights the cited region on the original document.
3. **Checks the bill's math in code.** The verifier recomputes quantity × rate for each line, subtotal × tax rate, the sum of line items against the printed total, and meter readings (current − previous = usage), and compares each result with what is printed.
4. **Detects month-over-month anomalies.** From the usage history, code compares this period with the previous period and with the median of earlier periods, and flags jumps (usage up 25%+ vs the previous period or 30%+ vs the median; a recurring bill amount up 10%+).
5. **Plans savings with Gemini function calling.** Gemini acts as the planner and calls a deterministic `calculate_savings` function for each candidate action:
   - `reduce_usage_to`: savings if metered usage came down to a target (for example last period's usage), using the printed rates, tiers, and tax.
   - `remove_line_item`: savings from dropping a flat fee such as a paper-statement fee or an equipment rental.
   The function returns a calc_id, the monthly savings, and the step-by-step math. The model is told never to compute savings itself.
6. **"Check my math" pass.** After planning, code independently recomputes every action from its calculator arguments and compares the result with the figure Gemini wrote in the plan. Dollar totals in the headline or summary are checked too, and an unverified monthly total is replaced with the verified figure.
7. **Downloadable plan.** A PDF with the bills analyzed, each action, its math, its source quotes, and the check results.

## Sample bills

Four fictional bills for one fictional household (Jordan Harper, 1842 Maple Ridge Drive, Austin, TX; all amounts in USD) are included so you can try the app in one click:

| Sample | Provider (fictional) | Format | What it shows |
|---|---|---|---|
| Electric | Lone Star Electric Cooperative | PDF | 1,842 kWh vs 1,210 kWh last period (+52%) |
| Natural gas | Pecan Valley Gas | PDF | 78 therms vs 44 therms last period, heating season |
| Water | Colorado Bend Water Utility | Phone photo (JPEG) | 9,400 gallons vs 6,200, tiered rates |
| Internet | Bluebonnet Fiber | PDF | Promo price ended, $12 equipment rental, $2.50 paper statement fee |

Each sample is labeled "SAMPLE — FICTIONAL BILL FOR DEMO PURPOSES". The generator sources are in [`samples/src`](samples/src).

## How Gemini is used at runtime

Every analysis calls the Gemini API live from the server through the official Google GenAI SDK (`@google/genai`). Nothing is precomputed or mocked. The **Gemini calls** tab in the app lists each runtime call with the model version, latency, and token counts.

| Step | Gemini feature | Model |
|---|---|---|
| Extract each bill (PDF or photo) | Multimodal input + structured output (`responseJsonSchema`), with citations and bounding boxes | `gemini-3.1-flash-lite` |
| Plan savings | Function calling: Gemini calls `calculate_savings` one or more times | `gemini-3.1-flash-lite` |
| Final plan | Structured output (`responseJsonSchema`) with headline, summary, and actions tied to calc_ids | `gemini-3.1-flash-lite` |

A four-bill analysis takes about 7 Gemini calls and about 30 seconds. If the primary model is rate-limited or unavailable, the server retries and then falls back to `gemini-3-flash-preview` (configurable with `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`).

The API key stays on the server and is never sent to the browser.

## Architecture

```
Browser (public/)                     Server (src/)                         Gemini API
─────────────────                     ─────────────                         ──────────
sample picker / upload  ──POST /api/analyze──▶  validate files, rate limits
                                               extract each document  ─────▶  multimodal + JSON schema
                                               verifyBills()      (code)
                                               detectAnomalies()  (code)
                                               planner loop       ─────────▶  function calling
                                                 └─ calculate_savings() (code)
                                               structured plan    ─────────▶  JSON schema
                                               verifyPlan() + narrative check (code)
results view ◀──────── JSON ─────────────────  in-memory result (expires in 2 h)
PDF.js / image viewer + citation highlights ◀── /api/document/:id/:i
Download plan (PDF) ◀──────────────────────────  /api/plan/:id.pdf (pdfkit)
```

- `src/server.js`: Express routes, upload validation, rate limiting, in-memory result store.
- `src/gemini.js`: Gemini extraction, planner with function calling, structured plan, retries and fallback.
- `src/verify.js`: deterministic bill checks, anomaly detection, savings calculator, plan verification.
- `src/plan-pdf.js`: downloadable PDF plan.
- `public/`: the web UI (no build step).

## Run locally

Requirements: Node.js 20+ and a Gemini API key from [Google AI Studio](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/MichaelOG-pow/billwise.git
cd billwise
npm install
export GEMINI_API_KEY=your_key_here
npm start
# open http://localhost:3000
```

Run the verifier tests (no API key needed):

```bash
npm test
```

### Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | none | Required. Gemini API key, read only on the server. |
| `GEMINI_MODEL` | `gemini-3.1-flash-lite` | Primary model. |
| `GEMINI_FALLBACK_MODEL` | `gemini-3-flash-preview` | Used when the primary model is rate-limited or unavailable. |
| `PER_IP_HOURLY_LIMIT` | `6` | Analyses per visitor IP per hour. |
| `DAILY_ANALYSIS_CAP` | `150` | Analyses per day across all visitors, to protect the API quota. |
| `PORT` | `3000` | HTTP port. |

## Deploy

The repo includes a [`render.yaml`](render.yaml) for Render. Create a web service from the repo (Node runtime, build `npm install --omit=dev`, start `npm start`, health check `/health`) and set `GEMINI_API_KEY` as an environment variable in the Render dashboard.

## Limits and notes

- Estimates only, not financial advice. Savings assume the rates printed on the bill and that the household reaches the target usage, which can depend on weather.
- Results are kept in memory for up to 2 hours so the viewer and PDF download work, then dropped. Uploaded documents are not written to disk.
- Multi-page PDFs are supported by Gemini, but the viewer shows page 1 and citation boxes are drawn on page 1.
- Bounding boxes come from Gemini and can be slightly off on skewed photos.

## Screenshots

| Citation highlight | Check my math |
|---|---|
| ![Citation highlighted on the gas bill](docs/screens/03-citation-highlight.png) | ![Check my math tab](docs/screens/04-check-my-math.png) |

| Home | Extracted bills |
|---|---|
| ![Home page with sample bills](docs/screens/01-home.png) | ![Extracted bill fields with citations](docs/screens/05-extracted-bills.png) |

## License

[MIT](LICENSE) © 2027 Michael J
