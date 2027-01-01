// Deterministic "check my math" verifier and savings calculator.
// Nothing in this file calls a model: every number here is recomputed in code from the
// values Gemini extracted, so disagreements between the bill, the model, and the math show up.

export const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const TOL = 0.015; // half a cent, plus float slack
const num = (x) => (x && typeof x === "object" ? x.value : x);
const isNum = (x) => typeof x === "number" && Number.isFinite(x);

function median(arr) {
  const a = [...arr].sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

const fmt = (n, d = 2) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (n) => (n < 0 ? "-$" : "$") + fmt(Math.abs(n));
const fmtRate = (n) => { let t = Number(n).toFixed(5).replace(/0+$/, ""); if (t.endsWith(".")) t += "00"; else if (t.split(".")[1].length < 2) t += "0"; return t; };
const qty = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 3 });

// The rate as printed on the bill. Models sometimes return a "per 1,000 gal" rate already divided
// (0.0041 instead of 4.10), so when rate_unit quotes a dollar figure, that printed figure wins.
export function effectiveRate(li) {
  const m = String(li.rate_unit || "").match(/\$\s*(\d+(?:\.\d+)?)/);
  if (m) {
    const printed = Number(m[1]);
    if (Number.isFinite(printed) && printed > 0) return printed;
  }
  return li.rate;
}

function ratePer(li) {
  if (isNum(li.rate_per) && li.rate_per > 0) return li.rate_per;
  const t = String(li.rate_unit || "") + " " + String(li.citation?.quote || "");
  return /1,000|1000|per\s*1,?000/i.test(String(li.rate_unit || "")) ? 1000 : 1;
}

function isTier(li) {
  return /tier|first\s+[\d,]+|over\s+[\d,]+|next\s+[\d,]+|block/i.test(li.description || "");
}

// ---------- Bill checks ----------
export function verifyBills(bills) {
  return bills.map((b) => verifyBill(b));
}

export function verifyBill(b) {
  const checks = [];
  const items = b.line_items || [];
  const usage = num(b.usage);

  // 1. Each usage-priced line: quantity x rate = amount
  for (const li of items) {
    if (!isNum(li.quantity) || !(isNum(effectiveRate(li)) || isNum(effectiveRate(li))) || !isNum(li.amount)) continue;
    if (li.kind === "tax") continue;
    const per = ratePer(li);
    const expected = round2((li.quantity / per) * effectiveRate(li));
    const ok = Math.abs(expected - li.amount) <= TOL;
    checks.push({
      id: li.id + "-mult",
      bill_id: b.id,
      kind: "line_item",
      label: li.description + ": quantity × rate",
      formula: qty(li.quantity) + (li.quantity_unit ? " " + li.quantity_unit : "") + " ÷ " + qty(per) + " × " + fmtRate(effectiveRate(li)) + " = " + usd(expected),
      expected,
      printed: li.amount,
      status: ok ? "pass" : "fail",
      citation: li.citation || null,
      line_item_id: li.id,
    });
  }

  // 2. Tax line = subtotal x tax rate
  const subtotal = num(b.subtotal);
  const tax = num(b.tax_amount);
  const taxRate = num(b.tax_rate_percent);
  const taxItem = items.find((li) => li.kind === "tax");
  const printedTax = isNum(tax) ? tax : taxItem?.amount;
  if (isNum(subtotal) && isNum(printedTax) && isNum(taxRate)) {
    const expected = round2(subtotal * (taxRate / 100));
    checks.push({
      id: b.id + "-tax",
      bill_id: b.id,
      kind: "tax",
      label: "Sales tax: subtotal × " + taxRate + "%",
      formula: usd(subtotal) + " × " + taxRate + "% = " + usd(expected),
      expected,
      printed: printedTax,
      status: Math.abs(expected - printedTax) <= TOL ? "pass" : "fail",
      citation: b.tax_amount?.citation || taxItem?.citation || null,
    });
  }

  // 3. Line items add up to the total
  const total = num(b.total_due);
  const chargeItems = items.filter((li) => li.kind !== "tax" || !isNum(subtotal) || true);
  const sumAll = round2(items.reduce((s, li) => s + (isNum(li.amount) ? (li.kind === "credit" ? -Math.abs(li.amount) : li.amount) : 0), 0));
  if (isNum(total) && items.length) {
    let expected = sumAll;
    let formula = items.map((li) => fmt(li.kind === "credit" ? -Math.abs(li.amount) : li.amount)).join(" + ") + " = " + usd(sumAll);
    // If the tax is printed outside the line items, add it.
    if (!taxItem && isNum(tax)) {
      expected = round2(sumAll + tax);
      formula = items.map((li) => fmt(li.amount)).join(" + ") + " + tax " + fmt(tax) + " = " + usd(expected);
    }
    // Some bills repeat the subtotal as a row; guard by also trying sum without tax rows if mismatch.
    let ok = Math.abs(expected - total) <= TOL;
    if (!ok && isNum(subtotal) && isNum(printedTax) && Math.abs(round2(subtotal + printedTax) - total) <= TOL && Math.abs(round2(items.filter(li=>li.kind!=="tax").reduce((s, li) => s + li.amount, 0)) - subtotal) <= TOL) {
      expected = round2(subtotal + printedTax);
      formula = "subtotal " + usd(subtotal) + " + tax " + usd(printedTax) + " = " + usd(expected);
      ok = true;
    }
    checks.push({
      id: b.id + "-sum",
      bill_id: b.id,
      kind: "total",
      label: "Line items add up to the total due",
      formula,
      expected,
      printed: total,
      status: ok ? "pass" : "fail",
      citation: b.total_due?.citation || null,
    });
  }

  // 4. Subtotal = sum of non-tax charges
  if (isNum(subtotal)) {
    const nonTax = round2(items.filter((li) => li.kind !== "tax").reduce((s, li) => s + (isNum(li.amount) ? li.amount : 0), 0));
    checks.push({
      id: b.id + "-subtotal",
      bill_id: b.id,
      kind: "subtotal",
      label: "Charges add up to the subtotal",
      formula: items.filter((li) => li.kind !== "tax").map((li) => fmt(li.amount)).join(" + ") + " = " + usd(nonTax),
      expected: nonTax,
      printed: subtotal,
      status: Math.abs(nonTax - subtotal) <= TOL ? "pass" : "fail",
      citation: b.subtotal?.citation || null,
    });
  }

  // 5. Meter readings: current − previous = usage
  const prevR = num(b.meter_previous_reading);
  const curR = num(b.meter_current_reading);
  if (isNum(prevR) && isNum(curR) && isNum(usage)) {
    const diff = curR - prevR;
    const unit = b.usage?.unit || "";
    // Gas meters are often read in CCF and converted to therms, so only flag when the units match directly.
    const direct = Math.abs(diff - usage) <= Math.max(1, usage * 0.005);
    checks.push({
      id: b.id + "-meter",
      bill_id: b.id,
      kind: "meter",
      label: "Meter readings: current − previous = usage",
      formula: qty(curR) + " − " + qty(prevR) + " = " + qty(diff) + (direct ? "" : " (meter units differ from billed " + unit + ", e.g. CCF converted to therms)"),
      expected: diff,
      printed: usage,
      status: direct ? "pass" : "info",
      citation: b.usage?.citation || null,
    });
  }

  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail").length;
  return { bill_id: b.id, provider: num(b.provider), checks, passed, failed };
}

// ---------- Anomalies ----------
export function detectAnomalies(bills) {
  const out = [];
  for (const b of bills) {
    const hist = (b.history || []).filter((h) => isNum(h.value));
    const usage = num(b.usage);
    const unit = b.usage?.unit || hist[hist.length - 1]?.unit || "";
    if (hist.length >= 3) {
      const current = hist[hist.length - 1].value;
      const prev = hist[hist.length - 2].value;
      const prior = hist.slice(0, -1).map((h) => h.value);
      const med = median(prior);
      const vsPrev = prev ? (current - prev) / prev : null;
      const vsMed = med ? (current - med) / med : null;
      const isAmount = b.utility_type === "internet" || !b.usage;
      const metric = isAmount ? "bill amount" : "usage";
      // Usage swings of 25%+ are flagged; a recurring bill amount that rises 10%+ is flagged too.
      const flagged = isAmount
        ? (vsPrev !== null && vsPrev >= 0.10)
        : (vsPrev !== null && vsPrev >= 0.25) || (vsMed !== null && vsMed >= 0.3);
      out.push({
        bill_id: b.id,
        provider: num(b.provider),
        utility_type: b.utility_type,
        metric,
        unit: b.utility_type === "internet" ? "USD" : unit,
        current, previous: prev, median_prior: med,
        change_vs_previous_pct: vsPrev === null ? null : round2(vsPrev * 100),
        change_vs_median_pct: vsMed === null ? null : round2(vsMed * 100),
        history: hist,
        flagged,
        citation: b.history_citation || b.usage?.citation || null,
        explanation: flagged
          ? "This period's " + metric + " is " + (vsPrev !== null ? Math.round(vsPrev * 100) + "% vs the previous period" : "") + (vsMed !== null ? " and " + Math.round(vsMed * 100) + "% vs the median of earlier periods" : "") + "."
          : "This period's " + metric + " is in line with recent periods.",
      });
    } else if (isNum(usage) && isNum(num(b.previous_usage))) {
      const prev = num(b.previous_usage);
      const vsPrev = prev ? (usage - prev) / prev : null;
      out.push({
        bill_id: b.id, provider: num(b.provider), utility_type: b.utility_type, metric: "usage", unit,
        current: usage, previous: prev, median_prior: null,
        change_vs_previous_pct: vsPrev === null ? null : round2(vsPrev * 100), change_vs_median_pct: null,
        history: [], flagged: vsPrev !== null && vsPrev >= 0.25,
        citation: b.usage?.citation || null,
        explanation: "Usage vs the previous period.",
      });
    }
  }
  return out;
}

// ---------- Savings calculator (also exposed to Gemini as a function) ----------
function taxMultiplier(b) {
  const rate = num(b.tax_rate_percent);
  if (isNum(rate) && rate > 0) return 1 + rate / 100;
  const subtotal = num(b.subtotal);
  const tax = num(b.tax_amount);
  if (isNum(subtotal) && subtotal > 0 && isNum(tax) && tax > 0) return 1 + tax / subtotal;
  return 1;
}

function baselineInfo(b) {
  const hist = (b.history || []).filter((h) => isNum(h.value));
  const usage = num(b.usage);
  const previous = hist.length >= 2 ? hist[hist.length - 2].value : num(b.previous_usage);
  const med = hist.length >= 3 ? median(hist.slice(0, -1).map((h) => h.value)) : null;
  return { usage, previous: isNum(previous) ? previous : null, median_prior: med };
}

export function computeAction(bills, args) {
  const b = bills.find((x) => x.id === args.bill_id);
  if (!b) return { error: "Unknown bill_id. Use one of: " + bills.map((x) => x.id).join(", ") };
  if (args.action_type === "remove_line_item") return removeLineItem(b, args.line_item_id);
  if (args.action_type === "reduce_usage_to") return reduceUsage(b, Number(args.target_usage));
  return { error: "Unknown action_type. Use reduce_usage_to or remove_line_item." };
}

function removeLineItem(b, lineItemId) {
  const li = (b.line_items || []).find((x) => x.id === lineItemId);
  if (!li) return { error: "Unknown line_item_id for " + b.id + ". Use one of: " + (b.line_items || []).map((x) => x.id + " (" + x.description + ")").join("; ") };
  const steps = [];
  let savings = li.amount;
  steps.push("Remove \"" + li.description + "\": " + usd(li.amount) + " per month");
  const mult = taxMultiplier(b);
  if (mult > 1 && li.kind !== "tax") {
    const withTax = round2(li.amount * mult);
    steps.push("Sales tax also applies to this charge: " + usd(li.amount) + " × " + fmt(mult, 4) + " = " + usd(withTax));
    savings = withTax;
  }
  return {
    bill_id: b.id,
    action_type: "remove_line_item",
    line_item_id: li.id,
    description: li.description,
    monthly_savings: round2(savings),
    annual_savings: round2(savings * 12),
    steps,
    citations: [li.citation].filter(Boolean),
  };
}

function reduceUsage(b, target) {
  const usage = num(b.usage);
  if (!isNum(usage) || usage <= 0) return { error: b.id + " has no metered usage, so reduce_usage_to does not apply." };
  if (!isNum(target) || target < 0) return { error: "target_usage must be a non-negative number." };
  if (target >= usage) return { error: "target_usage (" + target + ") must be below current usage (" + usage + ")." };
  const unit = b.usage?.unit || "units";
  const items = (b.line_items || []).filter((li) => isNum(li.amount));
  const steps = [];
  const citations = [];
  steps.push("Reduce usage from " + qty(usage) + " to " + qty(target) + " " + unit + " (cut " + qty(usage - target) + " " + unit + ")");
  let saved = 0;

  const tierItems = items.filter((li) => isTier(li) && (isNum(effectiveRate(li)) || isNum(effectiveRate(li))) && isNum(li.quantity));
  const tierIds = new Set(tierItems.map((li) => li.id));

  if (tierItems.length) {
    // Rebuild tiers in printed order: each tier covers its printed quantity, the last tier is open-ended.
    const tiers = tierItems.map((li, i) => ({ li, size: i === tierItems.length - 1 ? Infinity : li.quantity, per: ratePer(li) }));
    const costAt = (u) => {
      let remaining = u, cost = 0;
      for (const t of tiers) {
        const take = Math.min(remaining, t.size);
        if (take <= 0) break;
        cost += (take / t.per) * effectiveRate(t.li);
        remaining -= take;
      }
      return cost;
    };
    const now = costAt(usage);
    const then = costAt(target);
    steps.push("Tiered charges now: " + usd(round2(now)) + "; at " + qty(target) + " " + unit + ": " + usd(round2(then)) + " (tiers fill in printed order)");
    steps.push("Tiered savings: " + usd(round2(now)) + " − " + usd(round2(then)) + " = " + usd(round2(now - then)));
    saved += now - then;
    tierItems.forEach((li) => li.citation && citations.push(li.citation));
  }

  for (const li of items) {
    if (tierIds.has(li.id) || li.kind === "tax" || li.kind === "fixed" || li.kind === "fee") continue;
    if (!isNum(li.quantity) || !(isNum(effectiveRate(li)) || isNum(effectiveRate(li)))) continue;
    // Proportional if the line's quantity matches total usage (within 1%).
    if (Math.abs(li.quantity - usage) > Math.max(1, usage * 0.01)) continue;
    const per = ratePer(li);
    const s = ((usage - target) / per) * effectiveRate(li);
    steps.push(li.description + ": " + qty(usage - target) + " ÷ " + qty(per) + " × $" + effectiveRate(li) + " = " + usd(round2(s)));
    saved += s;
    if (li.citation) citations.push(li.citation);
  }

  const beforeTax = saved;
  const mult = taxMultiplier(b);
  if (mult > 1) {
    saved = beforeTax * mult;
    steps.push("Add sales tax: " + usd(round2(beforeTax)) + " × " + fmt(mult, 4) + " = " + usd(round2(saved)));
  }
  steps.push("Estimated monthly savings: " + usd(round2(saved)));
  if (b.usage?.citation) citations.unshift(b.usage.citation);
  return {
    bill_id: b.id,
    action_type: "reduce_usage_to",
    target_usage: target,
    current_usage: usage,
    unit,
    monthly_savings: round2(saved),
    annual_savings: round2(saved * 12),
    steps,
    citations,
    baselines: baselineInfo(b),
  };
}

// ---------- Plan verification: recompute every action and compare with what the model claimed ----------
export function verifyPlan(bills, plan) {
  const calcs = plan.calculations || [];
  const actions = (plan.actions || []).map((a, i) => {
    const calc = calcs.find((c) => c.calc_id === a.calc_id);
    let recomputed = null;
    let status = "unverified";
    let note = "";
    if (!calc) {
      note = "No calculator result is linked to this action.";
    } else if (calc.error) {
      note = "Calculator error: " + calc.error;
      status = "fail";
    } else {
      const again = computeAction(bills, calc.args);
      recomputed = again.monthly_savings;
      const claimed = Number(a.claimed_monthly_savings);
      const same = isNum(recomputed) && isNum(claimed) && Math.abs(recomputed - claimed) <= TOL;
      const toolSame = Math.abs(recomputed - calc.monthly_savings) <= TOL;
      status = same && toolSame ? "pass" : "fail";
      note = same ? "Model's figure matches the independent recomputation." : "Model claimed " + usd(claimed) + " but the recomputation gives " + usd(recomputed) + ".";
    }
    return { index: i, title: a.title, calc_id: a.calc_id || null, claimed: a.claimed_monthly_savings, recomputed, status, note, calc: calc && !calc.error ? calc : null };
  });
  const verifiedTotal = round2(actions.filter((a) => a.status === "pass").reduce((s, a) => s + a.recomputed, 0));
  return {
    actions,
    passed: actions.filter((a) => a.status === "pass").length,
    failed: actions.filter((a) => a.status !== "pass").length,
    verified_monthly_savings: verifiedTotal,
    verified_annual_savings: round2(verifiedTotal * 12),
  };
}

// ---------- Compact facts for the planner prompt ----------
export function billFactsForModel(bills, checks, anomalies) {
  return {
    bills: bills.map((b) => ({
      bill_id: b.id,
      utility_type: b.utility_type,
      provider: num(b.provider),
      period: [num(b.period_start), num(b.period_end)],
      usage: b.usage ? { value: b.usage.value, unit: b.usage.unit } : null,
      baselines: baselineInfo(b),
      total_due: num(b.total_due),
      line_items: (b.line_items || []).map((li) => ({ id: li.id, description: li.description, kind: li.kind, quantity: li.quantity ?? null, rate: li.rate ?? null, rate_unit: li.rate_unit ?? null, amount: li.amount, quote: li.citation?.quote })),
      history: b.history || [],
      notices: (b.notices || []).map((n) => n.text),
    })),
    checks: checks.map((c) => ({ bill_id: c.bill_id, passed: c.passed, failed: c.failed, failures: c.checks.filter((x) => x.status === "fail").map((x) => x.label + ": computed " + x.expected + ", printed " + x.printed) })),
    anomalies: anomalies.map((a) => ({ bill_id: a.bill_id, metric: a.metric, current: a.current, previous: a.previous, median_prior: a.median_prior, change_vs_previous_pct: a.change_vs_previous_pct, flagged: a.flagged })),
  };
}

// Gemini writes the headline and summary itself, so any monthly total it states there is checked
// against the verified sum. A dollar figure followed by a monthly marker that matches no verified
// number is replaced with the verified monthly savings.
export function checkPlanNarrative(plan, planChecks) {
  const verified = planChecks.verified_monthly_savings;
  const known = new Set([verified, ...planChecks.actions.map((a) => a.recomputed).filter((x) => typeof x === "number")].map((x) => x.toFixed(2)));
  const out = [];
  for (const field of ["headline", "summary"]) {
    const text = String(plan[field] || "");
    const fixed = text.replace(/\$(\d[\d,]*\.\d{2})(?=\s*(?:per month|\/month|\/mo|a month|monthly|next month|each month))/gi, (m, amt) => {
      const v = Number(amt.replace(/,/g, "")).toFixed(2);
      if (known.has(v)) {
        out.push({ field, stated: Number(v), status: "pass", note: "Matches a verified figure." });
        return m;
      }
      out.push({ field, stated: Number(v), status: "corrected", corrected_to: verified, note: "Gemini wrote $" + v + " but the verified monthly savings is $" + verified.toFixed(2) + "; the displayed text uses the verified figure." });
      return "$" + verified.toFixed(2);
    });
    plan[field] = fixed;
  }
  return out;
}
