import { execFileSync } from "node:child_process";
import { context, getOctokit } from "@actions/github";

// Leave room for Git options and quoting on platforms with short command lines.
const MAX_PATH_BYTES = 12_000;
const FETCH_HINT = "For a PR merge checkout, try `fetch-depth: 2`.";

function git(...args: string[]) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    cwd: process.env.GITHUB_WORKSPACE,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
}

function* batches(paths: Set<string>) {
  let batch: string[] = [];
  let bytes = 0;
  for (const file of paths) {
    const size = Buffer.byteLength(file) + 1;
    if (batch.length && bytes + size > MAX_PATH_BYTES) {
      yield batch;
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += size;
  }
  if (batch.length) yield batch;
}

async function excludeChangedFiles(
  head: string,
  checkout: string,
  token: string,
  paths: Set<string>,
): Promise<string | undefined> {
  const signal = AbortSignal.timeout(10_000);
  try {
    const { data } = await getOctokit(
      token,
    ).rest.repos.compareCommitsWithBasehead({
      ...context.repo,
      basehead: head + "..." + checkout,
      per_page: 1,
      request: { signal },
    });
    // GitHub compares from the merge base and lists at most 300 files on page one.
    if (data.merge_base_commit?.sha !== head)
      return "Could not verify the PR head as an ancestor of the checkout. Check the revision used for analysis.";
    if (!Array.isArray(data.files)) return "GitHub returned no file list.";
    if (data.files.length >= 300)
      return `The comparison reached GitHub's 300-file limit. ${FETCH_HINT}`;
    for (const file of data.files) {
      paths.delete(file.filename);
      if (file.previous_filename) paths.delete(file.previous_filename);
    }
  } catch (error) {
    if (signal.aborted)
      return "The GitHub comparison timed out after 10 seconds.";
    const status = (error as { status?: number }).status;
    return status
      ? `GitHub comparison failed (HTTP ${status}).`
      : "GitHub comparison failed.";
  }
}

export async function matchingFiles(
  sha: string,
  paths: Set<string>,
  token: string,
) {
  const files = new Set<string>();
  let revision = sha;
  try {
    git("cat-file", "-e", sha + "^{commit}");
  } catch {
    const unavailable = "The target commit is unavailable locally.";
    if (context.eventName !== "pull_request")
      return { files, reason: unavailable };
    if (!token) return { files, reason: `${unavailable} ${FETCH_HINT}` };
    revision = git("rev-parse", "--verify", "HEAD").trim();
    const reason = await excludeChangedFiles(sha, revision, token, paths);
    if (reason) return { files, reason };
  }
  for (const batch of batches(paths)) {
    for (const file of git("ls-files", "-z", "--", ...batch).split("\0"))
      if (file) files.add(file);
    for (const file of git(
      "diff",
      "--name-only",
      "--no-renames",
      "--no-ext-diff",
      "-z",
      revision,
      "--",
      ...batch,
    ).split("\0"))
      files.delete(file);
  }
  return { files };
}
