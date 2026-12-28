import { matchingFiles } from "./verification.js";
import type { Finding, Report } from "./report.js";
import * as core from "@actions/core";
import { context, getOctokit } from "@actions/github";

export function threshold(input: string) {
  const levels = ["none", "high", "normal", "low", "all"];
  const level = levels.indexOf(input || "none");
  if (level < 0) throw Error("Invalid fail-on: " + input);
  return level === 4 ? Infinity : level;
}

function quantity(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function cell(text: string) {
  return text
    .slice(0, 300)
    .replace(/[\r\n]+/g, " ")
    .replace(/[^\p{L}\p{N} ._/-]/gu, (c) => "&#" + c.codePointAt(0) + ";");
}

function details(f: Finding) {
  if (typeof f.location !== "string")
    return cell(f.location.file) + ":" + f.location.line;
  if (f.message === f.type) return f.location;
  return cell(f.message) + "<br><em>" + f.location + "</em>";
}

function findingTable(findings: Finding[]) {
  if (!findings.length) return "";
  const priorities = ["High", "Normal", "Low"];
  const rows = [
    "Priority | Pattern | Class | Details",
    "--- | --- | --- | ---",
  ];
  for (const f of findings.slice(0, 100)) {
    rows.push(
      [
        priorities[f.priority - 1] ?? f.priority,
        cell(f.type),
        cell(f.owner),
        details(f),
      ].join(" | "),
    );
  }
  if (findings.length > 100)
    rows.push(
      "",
      `Showing 100 of ${findings.length}. See XML for all findings.`,
    );
  return "\n\n" + rows.join("\n");
}

function annotationsFor(findings: Finding[]) {
  return findings.flatMap((f) =>
    typeof f.location === "string"
      ? []
      : [
          {
            path: f.location.file,
            start_line: f.location.line,
            end_line: f.location.line,
            annotation_level: "warning" as const,
            title: f.type,
            message: f.message.slice(0, 4000),
          },
        ],
  );
}

export function summarize(reports: Report[], title: string, limit: number) {
  const findings = reports.flatMap((r) => r.findings);
  // Keep the highest priorities visible when GitHub truncates the list.
  findings.sort(
    (a, b) =>
      a.priority - b.priority ||
      Number(typeof b.location === "string") -
        Number(typeof a.location === "string"),
  );
  const annotations = annotationsFor(findings);
  const errors = reports.reduce((n, r) => n + r.errors, 0);
  const missing = reports.reduce((n, r) => n + r.missing, 0);
  const [high, normal, low] = [1, 2, 3].map(
    (p) => findings.filter((f) => f.priority === p).length,
  );
  const total = findings.length;
  const located = annotations.length;
  const unlocated = total - located;
  const rows = [
    "## " + cell(title),
    "",
    `${quantity(total, "finding")} in ${quantity(reports.length, "report")}`,
    "",
    "High | Normal | Low | Other",
    "--- | --- | --- | ---",
    [high, normal, low, total - high - normal - low].join(" | "),
    "",
    `Source locations found for ${located} of ${quantity(total, "finding")}.`,
  ];
  if (errors || missing)
    rows.push(
      "",
      `**Incomplete analysis.** ${quantity(errors, "error")}, ${missing} missing ${missing === 1 ? "class" : "classes"}.`,
    );
  const mismatches = reports.filter((r) => r.countMismatch).length;
  if (mismatches)
    rows.push(
      "",
      `The active finding count differs from FindBugsSummary in ${quantity(mismatches, "report")}. Check whether the XML was filtered.`,
    );
  const overview = rows.join("\n");
  return {
    outputs: {
      total,
      high,
      normal,
      low,
      located,
      unlocated,
      "analysis-errors": errors,
      "missing-classes": missing,
    },
    overview,
    annotations,
    summary: overview + findingTable(findings) + "\n",
    failed: errors > 0 || findings.some((f) => f.priority <= limit),
  };
}

type Result = ReturnType<typeof summarize>;

// Keep the full report and failure threshold even when a line cannot be published.
async function forCommit(result: Result, sha: string): Promise<Result> {
  if (!sha || !result.annotations.length) return result;
  let annotations: Result["annotations"] = [];
  let reason: string;
  try {
    const paths = new Set(result.annotations.map((a) => a.path));
    const verified = await matchingFiles(sha, paths, core.getInput("token"));
    annotations = result.annotations.filter((a) => verified.files.has(a.path));
    reason =
      verified.reason ??
      "The files differ from the target commit or are untracked.";
  } catch {
    reason = "Git could not verify the checked-out files.";
  }
  const skipped = result.annotations.length - annotations.length;
  if (!skipped) return result;
  const note = `Skipped ${quantity(skipped, "annotation")}. ${reason} The summary uses the analyzed checkout.`;
  core.notice(note);
  return {
    ...result,
    annotations,
    overview: result.overview + "\n\n" + note,
    summary: result.summary + "\n" + note + "\n",
  };
}

async function publishCheck(result: Result, title: string, sha: string) {
  const { annotations, outputs, failed } = result;
  const api = getOctokit(core.getInput("token", { required: true })).rest
    .checks;
  const repo = context.repo;
  const { data } = await api.create({
    ...repo,
    name: core.getInput("name") || "spotbugs",
    head_sha: sha,
    status: "in_progress",
  });
  const run = { ...repo, check_run_id: data.id };
  const output = { title, summary: result.overview };
  try {
    for (let i = 0; i < annotations.length; i += 50) {
      await api.update({
        ...run,
        output: { ...output, annotations: annotations.slice(i, i + 50) },
      });
    }
    await api.update({
      ...run,
      status: "completed",
      conclusion: failed
        ? "failure"
        : outputs.total || outputs["missing-classes"]
          ? "neutral"
          : "success",
      output,
    });
  } catch (error) {
    await api
      .update({
        ...run,
        status: "completed",
        conclusion: "failure",
        output: { title, summary: "Unable to publish annotations." },
      })
      .catch(() => core.warning("Could not close the Check."));
    throw error;
  }
}

export async function publish(report: Result, title: string) {
  const sha = context.payload.pull_request?.head?.sha ?? context.sha;
  const result = await forCommit(report, sha);
  const { outputs, summary, annotations, failed } = result;
  for (const [k, v] of Object.entries(outputs)) core.setOutput(k, v);
  if (process.env.GITHUB_STEP_SUMMARY)
    await core.summary.addRaw(summary).write();
  core.info(JSON.stringify(outputs));
  if (core.getBooleanInput("checks")) {
    await publishCheck(result, title, sha);
  } else {
    for (const a of annotations)
      core.warning(a.message, {
        file: a.path,
        startLine: a.start_line,
        title: a.title,
      });
  }
  if (outputs["missing-classes"])
    core.warning(
      "SpotBugs reported missing classes. See the analysis summary.",
    );
  if (failed)
    core.setFailed(
      outputs["analysis-errors"]
        ? "SpotBugs reported analysis errors"
        : "SpotBugs findings met the failure threshold",
    );
}
