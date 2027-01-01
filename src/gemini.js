// Gemini calls for BillWise, using the official Google GenAI SDK.
// Step 1: multimodal extraction with structured output (JSON schema) and citations + bounding boxes.
// Step 2: savings-plan agent that calls deterministic calculator functions (function calling),
//         then returns the plan as structured JSON.
import { GoogleGenAI } from "@google/genai";
import { computeAction, billFactsForModel, verifyBills, detectAnomalies } from "./verify.js";

export const MODEL = process.env.GEMINI_MODEL || "gemini-3.1-flash-lite";
export const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3-flash-preview";

let client;
function ai() {
  if (!client) client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, apiVersion: "v1beta" });
  return client;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callWithRetry(params, trace, label) {
  const models = [MODEL, MODEL, FALLBACK_MODEL];
  let lastErr;
  for (let attempt = 0; attempt < models.length; attempt++) {
    const model = models[attempt];
    const t = Date.now();
    try {
      const res = await ai().models.generateContent({ ...params, model });
      trace.push({
        step: label,
        requested_model: model,
        model_version: res.modelVersion || model,
        ms: Date.now() - t,
        prompt_tokens: res.usageMetadata?.promptTokenCount ?? null,
        output_tokens: res.usageMetadata?.candidatesTokenCount ?? null,
        thought_tokens: res.usageMetadata?.thoughtsTokenCount ?? null,
      });
      return res;
    } catch (err) {
      lastErr = err;
      const status = err?.status;
      trace.push({ step: label, requested_model: model, ms: Date.now() - t, error: status || "network" });
      if (status && status < 500 && status !== 429) break;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw lastErr;
}

const citation = {
  type: "object",
  description: "Where this value is printed on the document.",
  properties: {
    quote: { type: "string", description: "Exact text as printed, copied verbatim." },
    box_2d: { type: "array", items: { type: "integer" }, description: "[ymin, xmin, ymax, xmax] normalized 0-1000 on the page" },
    page: { type: "integer", description: "1-based page number" },
  },
  required: ["quote", "box_2d"],
};
const cited = (type, description) => ({
  type: "object",
  properties: { value: { type }, citation },
  required: ["value"],
  description,
});

export const EXTRACTION_SCHEMA = {
  type: "object",
  properties: {
    utility_type: { type: "string", enum: ["electric", "gas", "water", "internet", "other"] },
    provider: cited("string"),
    customer_name: cited("string"),
    service_address: cited("string"),
    account_number: cited("string"),
    statement_date: cited("string"),
    period_start: cited("string"),
    period_end: cited("string"),
    billing_days: cited("integer"),
    usage: {
      type: "object",
      description: "Total metered usage for the current period. Omit for services without metered usage, such as internet.",
      properties: { value: { type: "number" }, unit: { type: "string", description: "kWh, therms, gallons, CCF, etc." }, citation },
      required: ["value", "unit"],
    },
    previous_usage: {
      type: "object",
      properties: { value: { type: "number" }, unit: { type: "string" }, citation },
      required: ["value"],
    },
    meter_previous_reading: cited("number"),
    meter_current_reading: cited("number"),
    line_items: {
      type: "array",
      description: "Every charge row in the charges table, in printed order. Do not include subtotal or total rows.",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          quantity: { type: ["number", "null"] },
          quantity_unit: { type: ["string", "null"] },
          rate: { type: ["number", "null"], description: "Price per unit as a decimal, e.g. 0.1184" },
          rate_unit: { type: ["string", "null"], description: "The rate exactly as printed, e.g. '$0.11840/kWh' or '$4.10 per 1,000 gal'" },
          rate_per: { type: ["number", "null"], description: "How many units the rate covers: 1 for per kWh/therm/gallon, 1000 for 'per 1,000 gal'" },
          amount: { type: "number" },
          kind: { type: "string", enum: ["fixed", "usage", "tax", "fee", "credit", "other"] },
          citation,
        },
        required: ["description", "amount", "kind", "citation"],
      },
    },
    subtotal: cited("number"),
    tax_amount: cited("number"),
    tax_rate_percent: cited("number"),
    total_due: cited("number"),
    previous_bill_total: cited("number"),
    due_date: cited("string"),
    history: {
      type: "array",
      description: "Usage (or amount) history chart/table, oldest first, including the current period as the last entry.",
      items: {
        type: "object",
        properties: { label: { type: "string" }, value: { type: "number" }, unit: { type: "string" } },
        required: ["label", "value"],
      },
    },
    history_citation: citation,
    notices: { type: "array", items: { type: "object", properties: { text: { type: "string" }, citation }, required: ["text"] } },
  },
  required: ["utility_type", "provider", "line_items", "total_due"],
};

const EXTRACT_PROMPT = [
  "You are BillWise's document reader. Read the attached US household bill (a PDF or a photo) and extract it into JSON that matches the schema.",
  "",
  "Rules:",
  "- Copy numbers exactly as printed. Do not calculate or correct anything; if the bill's own arithmetic is wrong, still report what is printed.",
  "- For every field and every line item, add a citation: \"quote\" is the exact printed text (for a table row, the whole row), and \"box_2d\" is the bounding box of that text as [ymin, xmin, ymax, xmax] normalized to 0-1000 relative to the page.",
  "- line_items: one entry per charge row. Classify kind: \"fixed\" (customer/base charges), \"usage\" (charges that scale with metered usage, including tiers and fuel adjustments), \"tax\", \"fee\" (flat fees such as paper statement, equipment rental, stormwater), \"credit\".",
  "- rate_per: 1000 when the rate is printed \"per 1,000\" units, otherwise 1.",
  "- usage: the total current-period metered usage with its unit (kWh, therms, gallons). Leave it out for internet bills.",
  "- history: read the usage history chart or table, oldest first.",
  "- notices: short printed notes or messages to the customer (price changes, promo endings, comparisons with last period).",
  "Return only JSON.",
].join("\n");

function parseJson(res) {
  let text = (res.text || "").trim();
  if (text.startsWith("\`\`\`")) text = text.replace(/^\`\`\`(?:json)?/i, "").replace(/\`\`\`$/, "").trim();
  return JSON.parse(text);
}

async function extractOne(doc, index, trace) {
  const res = await callWithRetry({
    contents: [{
      role: "user",
      parts: [
        { inlineData: { mimeType: doc.mime, data: doc.buffer.toString("base64") } },
        { text: EXTRACT_PROMPT },
      ],
    }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: EXTRACTION_SCHEMA,
      temperature: 0,
      thinkingConfig: { thinkingLevel: "LOW" },
    },
  }, trace, "extract:" + doc.name);
  const bill = parseJson(res);
  bill.id = "bill-" + index;
  bill.doc_index = index;
  bill.source_name = doc.name;
  bill.line_items = (bill.line_items || []).map((li, i) => ({ ...li, id: "bill-" + index + "-li-" + i }));
  return bill;
}

const PLAN_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string", description: "One sentence summary of the plan." },
    summary: { type: "string", description: "2-3 sentences on what drives this household's bills this month." },
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          bill_id: { type: "string" },
          calc_id: { type: "string", description: "The calc_id returned by the calculator function for this action." },
          why: { type: "string", description: "Why this action applies, referring to what the bill shows." },
          how: { type: "string", description: "Concrete next step the household can take." },
          effort: { type: "string", enum: ["easy", "medium", "involved"] },
          claimed_monthly_savings: { type: "number", description: "The monthly savings in USD that the calculator returned for this action." },
          evidence: { type: "array", items: { type: "string" }, description: "Short quotes from the bill that support this action." },
        },
        required: ["title", "bill_id", "calc_id", "why", "how", "claimed_monthly_savings"],
      },
    },
  },
  required: ["headline", "summary", "actions"],
};

const calculatorDecl = {
  name: "calculate_savings",
  description: "Deterministically compute the monthly dollar savings of one candidate action from the verified bill data. Returns calc_id, the computed monthly savings, and the step-by-step math. Use it for every action before reporting a savings figure.",
  parametersJsonSchema: {
    type: "object",
    properties: {
      bill_id: { type: "string", description: "bill-0, bill-1, ..." },
      action_type: { type: "string", enum: ["reduce_usage_to", "remove_line_item"], description: "reduce_usage_to: lower metered usage to a target. remove_line_item: stop paying a flat fee or rental." },
      target_usage: { type: "number", description: "For reduce_usage_to: the target usage in the bill's usage unit." },
      line_item_id: { type: "string", description: "For remove_line_item: the id of the line item to remove." },
    },
    required: ["bill_id", "action_type"],
  },
};

async function planSavings(bills, checks, anomalies, trace) {
  const facts = billFactsForModel(bills, checks, anomalies);
  const prompt = [
    "You are BillWise's savings planner for a US household. Below are the bills Gemini extracted, the deterministic checks on them, and detected usage or price anomalies.",
    "",
    JSON.stringify(facts, null, 1),
    "",
    "Your job: propose 3 to 6 concrete, practical savings actions for next month.",
    "- Every dollar figure must come from the calculate_savings function. Call it for each candidate action, and use the calc_id and monthly_savings it returns. Never invent or recompute savings yourself.",
    "- For usage spikes, use reduce_usage_to with a sensible target, such as the previous period's usage or the median of earlier periods (both are in the facts). Say what the household would need to do, and be honest that returning to a prior level may depend on weather.",
    "- For flat fees (paper statement fees, equipment rentals), use remove_line_item with the line item id.",
    "- Prefer actions grounded in something printed on the bills, and quote that text in \"evidence\".",
    "- Do not give medical, legal, or investment advice. Do not recommend unsafe electrical or gas work; suggest a licensed professional or the utility for those.",
    "- Order actions from largest to smallest savings.\n- For each action give 'why' (what on the bill motivates it) and 'how' (the concrete step to take) as separate fields, plus a one-sentence 'summary' and a 'headline'.",
    "When finished, reply with only the JSON plan.",
  ].join("\n");

  const contents = [{ role: "user", parts: [{ text: prompt }] }];
  const calcs = [];
  let final = null;
  for (let turn = 0; turn < 7; turn++) {
    const res = await callWithRetry({
      contents,
      config: {
        tools: [{ functionDeclarations: [calculatorDecl] }],
        temperature: 0.2,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    }, trace, "plan:turn" + (turn + 1));
    const calls = res.functionCalls || [];
    if (calls.length) {
      contents.push(res.candidates[0].content);
      const parts = calls.map((c) => {
        const calc = computeAction(bills, c.args || {});
        const calc_id = "calc-" + (calcs.length + 1);
        calcs.push({ calc_id, args: c.args || {}, ...calc });
        return { functionResponse: { id: c.id, name: c.name, response: { calc_id, ...calc } } };
      });
      contents.push({ role: "user", parts });
      continue;
    }
    final = res;
    break;
  }
  if (!final) throw Object.assign(new Error("planner did not finish"), { publicMessage: "The savings planner did not finish. Please try again." });

  let plan;
  try { plan = parseJson(final); } catch {
    contents.push(final.candidates[0].content);
    contents.push({ role: "user", parts: [{ text: "Return the final plan as JSON matching the schema. Use only calc_ids returned by calculate_savings." }] });
    const res = await callWithRetry({
      contents,
      config: { responseMimeType: "application/json", responseJsonSchema: PLAN_SCHEMA, temperature: 0, thinkingConfig: { thinkingLevel: "LOW" } },
    }, trace, "plan:structured");
    plan = parseJson(res);
  }
  plan.calculations = calcs;
  // Always finish with a structured-output call so the plan follows PLAN_SCHEMA.
  contents.push(final.candidates[0].content);
  contents.push({ role: "user", parts: [{ text: "Return the final plan as JSON matching the schema: an object with headline, summary, and actions. Each action needs title, bill_id, calc_id, why, how, effort, claimed_monthly_savings, and evidence. Use only calc_ids returned by calculate_savings, and copy each calculator's monthly_savings into claimed_monthly_savings. Draft plan so far: " + JSON.stringify(plan).slice(0, 6000) }] });
  const structured = await callWithRetry({
    contents,
    config: { responseMimeType: "application/json", responseJsonSchema: PLAN_SCHEMA, temperature: 0, thinkingConfig: { thinkingLevel: "LOW" } },
  }, trace, "plan:structured");
  let sp = parseJson(structured);
  if (Array.isArray(sp)) sp = { actions: sp };
  if (!Array.isArray(sp.actions) || !sp.actions.length) {
    const draft = Array.isArray(plan) ? plan : plan.actions || [];
    sp = { ...(Array.isArray(plan) ? {} : plan), actions: draft };
  }
  sp.calculations = calcs;
  return normalizePlan(sp, calcs, bills);
}

export async function analyzeDocuments(docs) {
  const trace = [];
  const bills = new Array(docs.length);
  let next = 0;
  async function worker() {
    while (next < docs.length) {
      const i = next++;
      bills[i] = await extractOne(docs[i], i, trace);
    }
  }
  await worker();
  const checks = verifyBills(bills);
  const anomalies = detectAnomalies(bills);
  const plan = await planSavings(bills, checks, anomalies, trace);
  return { bills, plan, trace };
}

// The planner sometimes answers with its own field names; map them onto the ones the app uses.
export function normalizePlan(plan, calcs = plan.calculations || [], bills = []) {
  if (!plan.headline) {
    const n = (plan.actions || []).length;
    plan.headline = n + " ways to lower next month's bills";
  }
  if (!plan.summary) {
    const total = (plan.actions || []).reduce((s, a) => {
      const c = calcs.find((x) => x.calc_id === a.calc_id);
      return s + (c && !c.error ? c.monthly_savings : 0);
    }, 0);
    plan.summary = "BillWise compared this month's bills with earlier periods and priced " + (plan.actions || []).length + " savings actions with its calculator, worth about $" + total.toFixed(2) + " per month combined if each target is reached.";
  }
  plan.actions = (plan.actions || []).map((a) => {
    const claimed = a.claimed_monthly_savings ?? a.monthly_savings ?? a.estimated_monthly_savings ?? a.savings;
    const why = a.why ?? a.description ?? a.reason ?? "";
    let how = a.how ?? a.next_step ?? a.action ?? "";
    const calc = calcs.find((c) => c.calc_id === a.calc_id);
    const bill_id = a.bill_id ?? calc?.args?.bill_id ?? calc?.bill_id;
    if (!how && calc && !calc.error) {
      const b = bills.find((x) => x.id === bill_id);
      const provider = b?.provider?.value || "the provider";
      if (calc.action_type === "reduce_usage_to") {
        how = "Aim to bring " + (b?.utility_type || "") + " usage down from " + calc.current_usage.toLocaleString("en-US") + " to about " + calc.target_usage.toLocaleString("en-US") + " " + calc.unit + " next month; the math below shows what that would save at the rates printed on the bill.";
      } else if (calc.action_type === "remove_line_item") {
        how = "Ask " + provider + " to remove the " + calc.description + " charge, for example by switching to paperless billing or using your own equipment where that applies.";
      }
    }
    if (!how) how = a.description ?? "";
    const evidence = Array.isArray(a.evidence) ? a.evidence : a.evidence ? [String(a.evidence)] : [];
    const title = a.title ?? a.headline ?? a.name ?? 'Savings action';
    return { ...a, title, bill_id, claimed_monthly_savings: typeof claimed === "string" ? Number(claimed.replace(/[$,]/g, "")) : claimed, why, how, evidence };
  });
  return plan;
}
