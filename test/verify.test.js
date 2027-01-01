import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { verifyBills, detectAnomalies, computeAction, verifyPlan, checkPlanNarrative } from "../src/verify.js";

// Uses a saved Gemini extraction of the four sample bills when present; otherwise a minimal fixture.
const saved = new URL("./fixtures/sample-extraction.json", import.meta.url);
const data = fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, "utf8")) : null;

test("bill checks pass on the sample extraction", { skip: !data }, () => {
  const checks = verifyBills(data.bills);
  for (const c of checks) assert.equal(c.failed, 0, c.provider + " has failing checks");
  assert.ok(checks.reduce((s, c) => s + c.passed, 0) >= 15);
});

test("a tampered line amount is flagged", { skip: !data }, () => {
  const bills = structuredClone(data.bills);
  bills[0].line_items[1].amount += 10;
  const checks = verifyBills(bills);
  assert.ok(checks[0].failed >= 1);
});

test("usage spikes are flagged", { skip: !data }, () => {
  const a = detectAnomalies(data.bills);
  assert.equal(a.filter((x) => x.flagged).length, 4);
});

test("calculator: electric reduction to 1,210 kWh saves $121.27 with tax", { skip: !data }, () => {
  const r = computeAction(data.bills, { bill_id: "bill-0", action_type: "reduce_usage_to", target_usage: 1210 });
  assert.equal(r.monthly_savings, 121.27);
});

test("calculator: tiered water reduction to 6,200 gallons saves $38.40", { skip: !data }, () => {
  const r = computeAction(data.bills, { bill_id: "bill-2", action_type: "reduce_usage_to", target_usage: 6200 });
  assert.equal(r.monthly_savings, 38.4);
});

test("calculator: removing the paper statement fee saves $2.50", { skip: !data }, () => {
  const r = computeAction(data.bills, { bill_id: "bill-3", action_type: "remove_line_item", line_item_id: "bill-3-li-3" });
  assert.equal(r.monthly_savings, 2.5);
});

test("plan verifier flags a wrong model figure", { skip: !data }, () => {
  const plan = structuredClone(data.plan);
  plan.actions[0].claimed_monthly_savings += 5;
  const pc = verifyPlan(data.bills, plan);
  assert.equal(pc.actions[0].status, "fail");
  assert.equal(pc.failed, 1);
});

test("narrative check corrects an unverified monthly total", () => {
  const plan = { headline: "Save up to $228.56 next month.", summary: "" };
  const out = checkPlanNarrative(plan, { verified_monthly_savings: 228.36, actions: [] });
  assert.equal(out[0].status, "corrected");
  assert.match(plan.headline, /\$228\.36/);
});
