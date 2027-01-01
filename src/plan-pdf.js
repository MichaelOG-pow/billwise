// Downloadable savings plan as a PDF (pdfkit).
import PDFDocument from "pdfkit";

const usd = (n) => (typeof n === "number" ? (n < 0 ? "-$" : "$") + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—");
const val = (x) => (x && typeof x === "object" ? x.value : x);

export function renderPlanPdf(r, res) {
  const doc = new PDFDocument({ size: "LETTER", margin: 50 });
  doc.pipe(res);
  const green = "#0f6b4f";

  doc.fillColor(green).fontSize(22).font("Helvetica-Bold").text("BillWise monthly savings plan");
  doc.fillColor("#555").fontSize(9).font("Helvetica").text("Generated " + new Date(r.created_at).toLocaleString("en-US", { timeZone: "America/Chicago" }) + " CT · Every figure below was recomputed in code from the cited bill lines.");
  if (r.documents.every((d) => d.sample)) doc.fillColor("#8a5a00").text("Built from SAMPLE fictional bills for demo purposes.");
  doc.moveDown(0.8);

  doc.fillColor("#111").fontSize(14).font("Helvetica-Bold").text(r.plan.headline || "Savings plan");
  doc.fontSize(10).font("Helvetica").fillColor("#333").text(r.plan.summary || "");
  doc.moveDown(0.5);
  doc.font("Helvetica-Bold").fillColor(green).fontSize(12).text("Verified potential savings: " + usd(r.plan_checks.verified_monthly_savings) + "/month (" + usd(r.plan_checks.verified_annual_savings) + "/year)");
  doc.moveDown(0.8);

  doc.fillColor("#111").fontSize(13).font("Helvetica-Bold").text("Bills analyzed");
  doc.moveDown(0.3);
  for (const b of r.bills) {
    const usage = b.usage ? " · " + Number(b.usage.value).toLocaleString("en-US") + " " + b.usage.unit : "";
    doc.fontSize(10).font("Helvetica").fillColor("#222").text("• " + val(b.provider) + " (" + b.utility_type + ")" + usage + " · total due " + usd(val(b.total_due)) + " · " + b.source_name);
  }
  doc.moveDown(0.8);

  doc.fillColor("#111").fontSize(13).font("Helvetica-Bold").text("Actions");
  r.plan_checks.actions.forEach((pc, i) => {
    const a = r.plan.actions[i];
    doc.moveDown(0.4);
    doc.fontSize(11).font("Helvetica-Bold").fillColor("#111").text((i + 1) + ". " + a.title + "  —  " + usd(pc.recomputed ?? pc.claimed) + "/month");
    doc.fontSize(9.5).font("Helvetica").fillColor("#333").text("Why: " + a.why);
    doc.text("How: " + a.how);
    if (pc.calc?.steps?.length) {
      doc.fillColor("#444").text("Math:");
      pc.calc.steps.forEach((s) => doc.text("    " + String(s).replace(/−/g, "-").replace(/×/g, "x").replace(/÷/g, "/")));
    }
    if (pc.calc?.citations?.length) {
      doc.fillColor("#555").text("Source: " + pc.calc.citations.map((c) => "“" + c.quote + "”").join("; "));
    }
    doc.fillColor(pc.status === "pass" ? green : "#b91c1c").text("Check my math: " + pc.status.toUpperCase() + " — " + pc.note);
  });
  doc.moveDown(0.8);

  doc.fillColor("#111").fontSize(13).font("Helvetica-Bold").text("Bill checks");
  for (const bc of r.checks) {
    doc.moveDown(0.3);
    doc.fontSize(10).font("Helvetica-Bold").fillColor("#222").text(bc.provider + ": " + bc.passed + " passed, " + bc.failed + " failed");
    for (const c of bc.checks) {
      doc.fontSize(9).font("Helvetica").fillColor(c.status === "fail" ? "#b91c1c" : "#444").text("   [" + c.status.toUpperCase() + "] " + c.label + " — " + c.formula + " · printed " + c.printed);
    }
  }

  doc.moveDown(1);
  doc.fontSize(8).fillColor("#777").text("BillWise is a hackathon demo. Estimates assume the bill's printed rates and do not guarantee future charges. Not financial advice.");
  doc.end();
}
