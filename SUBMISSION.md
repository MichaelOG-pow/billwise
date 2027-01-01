# BillWise: submission draft

Event: Build the future with the Gemini API: New Year Virtual Hackathon (Google DeepMind + Cerebral Valley)
Deadline: Sunday, January 10, 2027, 11:59 PM PT (Monday, January 11, 2027, 8:59 AM WAT)
Status: DRAFT. Nothing has been submitted. The demo video has not been recorded yet.

## Links

- Live app: https://billwise-l07x.onrender.com
- Public repo: https://github.com/MichaelOG-pow/billwise
- Demo video: not recorded yet (needs 60–120 s, English, YouTube/Vimeo/Loom)

## Project title and pitch (max 160 characters)

BillWise: Gemini reads your household bills, cites every number on the page, checks the math in code, and builds a monthly savings plan.

(Character count: 147)

## Project description

US household bills are hard to audit. Tiered water rates, fuel adjustments, taxes, equipment rentals, paper-statement fees, and promo prices that quietly expire all hide in dense tables, and most AI bill summaries ask you to trust them.

BillWise turns a household's bills into a monthly savings plan you can check. You upload bills as PDFs or photos, or click one of four fictional sample bills for a household in Austin, Texas (electric, gas, water, and internet). Gemini reads each document and returns structured data: provider, billing period, usage, rates, fees, totals, and usage history. Every extracted value comes with a citation, meaning the exact printed quote and a bounding box, and clicking a citation highlights that spot on the original bill.

Code then checks the bill itself: it recomputes quantity × rate for each line, taxes, totals, and meter readings, and compares them with what is printed. It also compares this month's usage with last month and with earlier months to flag unusual jumps. Next, Gemini plans savings actions, but it does not do the arithmetic. It calls a calculator function that prices each action from the printed rates and returns the step-by-step math. A final "check my math" pass recomputes every action and flags any figure in Gemini's plan that disagrees. The plan can be downloaded as a PDF.

BillWise helps renters and homeowners see why a bill went up and which changes are worth making, with the source for every number one click away.

## Gemini API write-up (runtime use and disclosures)

BillWise calls the Gemini API at runtime on every analysis, from a Node/Express server using the official Google GenAI SDK (@google/genai). Nothing is precomputed or mocked, and the API key stays on the server.

First, each uploaded PDF or photo is sent to Gemini as multimodal input with a JSON schema (structured output). Gemini returns the provider, billing period, meter readings, usage, each charge line with quantity, rate and amount, subtotal, tax, total due, the usage history, and printed notices. For every field and line item it also returns a citation: the exact printed quote and a bounding box on the page. The web viewer draws that box on the original document when a citation is clicked.

Next, Gemini acts as a savings planner using function calling. It receives the extracted bills, the code-based checks, and the detected anomalies, and it calls a calculate_savings function for each candidate action, either lowering usage to a target or removing a flat fee. The function computes the savings deterministically from the printed rates, tiers, and tax, and returns a calc_id and the step-by-step math. A final structured-output call turns the planner's draft into the plan JSON, where each action references its calc_id.

Gemini does not verify itself. Code recomputes the bill arithmetic and every savings figure, and flags disagreements with the printed bill or with the figures in Gemini's plan.

In local testing on the four sample bills, one analysis made 7 Gemini calls (4 extractions, 2 planner turns, 1 structured plan) and took about 30 seconds.

Disclosures: no starter templates were used. Open-source packages: Express, Multer, express-rate-limit, PDFKit, and PDF.js. Hosting: Render. The four sample bills are fictional and were generated for this demo. No local Gemma features and no other third-party APIs are used.

## Team and focus area

- Team: Michael J (solo)
- Focus area suggestion: open build / everyday household money management

## Models and tools used

- gemini-3.1-flash-lite (primary, runtime)
- gemini-3-flash-preview (fallback when the primary model is rate-limited or unavailable)
- Google GenAI SDK for JavaScript (@google/genai)

## Before submitting (checklist)

- [ ] Confirm the Gemini API key is set on the Render service and the live app completes a sample analysis.
- [ ] Record the 60–120 s English demo video showing the working app within 20 seconds, with voiceover and a visible moving cursor.
- [ ] Check the live URL, repo, and video in an incognito window.
- [ ] Submit only after approval.
