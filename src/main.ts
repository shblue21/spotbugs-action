import * as core from "@actions/core";
import * as glob from "@actions/glob";
import { realpathSync } from "node:fs";
import { readReport } from "./report.js";
import { publish, summarize, threshold } from "./publish.js";

async function main() {
  const root = realpathSync(process.env.GITHUB_WORKSPACE || process.cwd());
  const pattern = core.getInput("path", { required: true });
  const title = core.getInput("title") || "SpotBugs";
  const limit = threshold(core.getInput("fail-on"));
  const finder = await glob.create(pattern, {
    followSymbolicLinks: false,
    matchDirectories: false,
  });
  const files = new Set(
    (await finder.glob()).map((file) => realpathSync(file)),
  );
  if (!files.size) throw Error("No SpotBugs XML reports matched " + pattern);
  const reports = [...files].map((file) => {
    try {
      const report = readReport(root, file);
      if (report.countMismatch)
        core.warning(
          `${file}: FindBugsSummary differs from the number of active findings. Using the active entries.`,
        );
      return report;
    } catch (e) {
      throw Error(`${file}: ${String(e)}`);
    }
  });
  await publish(summarize(reports, title, limit), title);
}

main().catch((e) => core.setFailed(String(e)));
