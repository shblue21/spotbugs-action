import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { readReport } from "../src/report.js";
import { threshold, summarize } from "../src/publish.js";
const xml = (content: string) =>
  '<BugCollection version="4">' + content + "</BugCollection>";
const source = "package example;\nclass A {\n}\n";
const line = '<SourceLine start="3" sourcepath="A.java" primary="true"/>';
const bug = (source = line) =>
  '<BugInstance type="TEST" priority="2">' + source + "</BugInstance>";
function fixture(t: { after: (f: () => void) => void }) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "spotbugs-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  function put(name: string, value: string) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, value);
    return file;
  }
  const read = (data: string) =>
    readReport(root, put("m/target/report.xml", data));
  return { root, put, read };
}
test("accepts an empty report and rejects invalid XML or findings", (t) => {
  const { read } = fixture(t);
  assert.equal(read(xml("")).findings.length, 0);
  for (const data of [
    "<html/>",
    "<BugCollection>",
    "<Other/>",
    xml("<BugInstance/>"),
    xml('<BugInstance type="X" priority="bad"/>'),
  ])
    assert.throws(() => read(data));
});
test("resolves moved sources within the module and skips ambiguous paths", (t) => {
  const { read, put } = fixture(t);
  const data = xml(
    "<Project><Jar>/old/target/classes</Jar><SrcDir>/old/src/main/java</SrcDir></Project>" +
      bug('<SourceLine start="9" sourcepath="B.java"/>' + line),
  );
  put("src/main/java/A.java", source);
  assert.equal(read(data).findings[0].location, "Source not found");
  put("m/src/main/java/A.java", source);
  assert.deepEqual(read(data).findings[0].location, {
    file: "m/src/main/java/A.java",
    line: 3,
  });
  put("m/src/test/java/A.java", source);
  assert.deepEqual(read(data).findings[0].location, {
    file: "m/src/main/java/A.java",
    line: 3,
  });
  assert.equal(read(xml(bug())).findings[0].location, "Ambiguous source");
});
test("priority thresholds include findings without lines", (t) => {
  const { read } = fixture(t);
  const r = read(xml(bug("")));
  assert.equal(summarize([r], "test", threshold("high")).failed, false);
  assert.equal(summarize([r], "test", threshold("normal")).failed, true);
  assert.equal(summarize([r], "test", threshold("all")).failed, true);
  assert.equal(threshold(""), 0);
  assert.throws(() => threshold("medium"));
});
test("reports missing classes and fails on analysis errors", (t) => {
  const { read } = fixture(t);
  const r = read(
    xml(
      '<Errors errors="1" missingClasses="2"><Error/><MissingClass>A</MissingClass></Errors>',
    ),
  );
  const s = summarize([r], "test", 0);
  assert.equal(s.outputs["missing-classes"], 2);
  assert.equal(s.outputs["analysis-errors"], 1);
  assert.equal(s.failed, true);
});
test("limits the table to 100 rows without changing the totals", (t) => {
  const { read } = fixture(t);
  const s = summarize([read(xml(bug("").repeat(1001)))], "test", 0);
  assert.equal(s.outputs.unlocated, 1001);
  assert.match(s.summary, /Showing 100 of 1001/);
});
async function run(root: string, env: Record<string, string> = {}) {
  const p = spawn(
    process.execPath,
    [fileURLToPath(new URL("../dist/index.mjs", import.meta.url))],
    {
      cwd: root,
      env: {
        GITHUB_WORKSPACE: root,
        GITHUB_STEP_SUMMARY: path.join(root, "summary"),
        GITHUB_OUTPUT: path.join(root, "out"),
        INPUT_PATH: "**/*.xml",
        INPUT_CHECKS: "false",
        ...env,
      },
    },
  );
  let output = "";
  p.stdout.on("data", (b) => (output += b));
  p.stderr.on("data", (b) => (output += b));
  const status = await new Promise((resolve) => p.on("close", resolve));
  return { status, output };
}
test("writes the summary without a token even when the step fails", async (t) => {
  const { root, put } = fixture(t);
  put("summary", "");
  put("out", "");
  assert.equal((await run(root)).status, 1);
  put("a/target/a.xml", xml(bug("")));
  put("b/target/b.xml", xml(bug()));
  put("b/src/main/java/A.java", source);
  const r = await run(root, { "INPUT_FAIL-ON": "normal" });
  assert.equal(r.status, 1);
  assert.match(r.output, /::warning .*file=b\/src\/main\/java\/A.java/);
  assert.match(
    readFileSync(path.join(root, "summary"), "utf8"),
    /2 findings in 2 report/,
  );
  const outputs = readFileSync(path.join(root, "out"), "utf8");
  assert.match(outputs, /^located<<.+\r?\n1\r?$/m);
  assert.match(outputs, /^unlocated<<.+\r?\n1\r?$/m);
  assert.doesNotMatch(outputs, /^(un)?annotated<</m);
});
function commitSources(root: string) {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", "src");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.org",
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=disabled-hooks",
    "commit",
    "-qm",
    "Fixture",
  );
  return git("rev-parse", "HEAD");
}

function pullRequest(
  put: (file: string, value: string) => string,
  head: string,
) {
  return {
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: put(
      "event.json",
      JSON.stringify({ pull_request: { head: { sha: head } } }),
    ),
    GITHUB_SHA: "a".repeat(40),
  };
}

test("runner annotates only files matching the PR head and still applies the full threshold", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  put("src/main/java/A.java", source);
  put("src/main/java/B.java", source);
  const head = commitSources(root);
  put("src/main/java/A.java", "// shifted\n" + source);
  put("src/main/java/C.java", source);
  put(
    "target/report.xml",
    xml(
      bug(line.replace('start="3"', 'start="4"')).replace(
        'priority="2"',
        'priority="1"',
      ) +
        bug(line.replace("A.java", "B.java")) +
        bug(line.replace("A.java", "C.java")),
    ),
  );
  const result = await run(root, {
    ...pullRequest(put, head),
    "INPUT_FAIL-ON": "high",
  });
  assert.equal(result.status, 1);
  assert.match(result.output, /::warning .*file=src\/main\/java\/B.java/);
  assert.doesNotMatch(result.output, /::warning .*file=.*[AC]\.java/);
  assert.match(result.output, /"total":3.*"located":3/);
  const text = readFileSync(path.join(root, "summary"), "utf8");
  assert.match(text, /A.java:4/);
  assert.match(text, /Skipped 2 annotations/);
});

test("an unavailable target keeps the report and suggests a deeper checkout only for PRs", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  put("src/main/java/A.java", source);
  commitSources(root);
  put("target/report.xml", xml(bug()));
  const result = await run(root, pullRequest(put, "b".repeat(40)));
  assert.equal(result.status, 0, result.output);
  assert.doesNotMatch(result.output, /::warning .*file=/);
  assert.match(readFileSync(path.join(root, "summary"), "utf8"), /fetch-depth/);

  const push = await run(root, { GITHUB_SHA: "b".repeat(40) });
  assert.equal(push.status, 0, push.output);
  assert.match(push.output, /unavailable locally/);
  assert.doesNotMatch(push.output, /fetch-depth/);
});

test("sends batches of 50 annotations to one check run", async (t) => {
  const { root, put } = fixture(t);
  put("summary", "");
  put("out", "");
  put(
    "target/a.xml",
    xml(bug().repeat(101) + bug(line.replace("A.java", "B.java"))),
  );
  put("src/main/java/B.java", source);
  put("src/main/java/A.java", source);
  const head = commitSources(root);
  put("src/main/java/B.java", "// shifted\n" + source);
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const b of req) data += b;
    requests.push([req.url, JSON.parse(data)]);
    res.setHeader("Content-Type", "application/json");
    res.end('{"id":42}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const r = await run(root, {
    GITHUB_API_URL: "http://127.0.0.1:" + addr.port,
    ...pullRequest(put, head),
    GITHUB_REPOSITORY: "org/repo",
    INPUT_CHECKS: "true",
    INPUT_TOKEN: "local-test",
  });
  assert.equal(r.status, 0, r.output);
  assert.equal(requests[0][1].head_sha, head);
  assert.match(requests.at(-1)[1].output.summary, /Skipped 1 annotation/);
  assert.deepEqual(
    requests.slice(1, -1).map(([url, b]) => [url, b.output.annotations.length]),
    [50, 50, 1].map((n) => ["/repos/org/repo/check-runs/42", n]),
  );
  assert.equal(requests.at(-1)[1].conclusion, "neutral");
});
test("an explicit shared source wins over an unrelated module-local file", (t) => {
  const { read, put } = fixture(t);
  put("parent/A.java", source);
  put("m/src/main/java/A.java", source);
  const r = read(xml("<Project><SrcDir>../parent</SrcDir></Project>" + bug()));
  assert.deepEqual(r.findings[0].location, {
    file: "parent/A.java",
    line: 3,
  });
});
test("rejects HTML and reports missing all declared findings", (t) => {
  const { read } = fixture(t);
  assert.throws(() => read("<!DOCTYPE html><html></html>"), /received HTML/);
  assert.throws(
    () => read(xml('<FindBugsSummary total_bugs="3"/>')),
    /declares findings/,
  );
});
test("counts missing classes across reports without failing the step", (t) => {
  const { read } = fixture(t);
  const r = read(
    xml(
      '<Errors missingClasses="1"><MissingClass>lib.Type</MissingClass></Errors>',
    ),
  );
  const result = summarize([r, r], "Report", 0);
  assert.equal(result.outputs["missing-classes"], 2);
  assert.equal(result.failed, false);
  assert.match(result.summary, /Incomplete analysis/);
});
test("rejects a mix of valid and invalid reports", async (t) => {
  const { root, put } = fixture(t);
  put("summary", "");
  put("out", "");
  put("a.xml", xml(bug()));
  put("b.xml", "<html/>");
  const r = await run(root);
  assert.equal(r.status, 1);
  assert.match(r.output, /b.xml.*received HTML/);
  assert.equal(readFileSync(path.join(root, "out"), "utf8"), "");
});

function sample(name: string) {
  return readFileSync(
    new URL("./fixtures/" + name + ".xml", import.meta.url),
    "utf8",
  );
}
test("rejects Maven site XML and suggests the native report", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  put("target/spotbugs.xml", sample("maven"));
  const r = await run(root, { "INPUT_FAIL-ON": "all" });
  assert.equal(r.status, 1);
  assert.match(r.output, /spotbugsXml\.xml/);
  assert.equal(readFileSync(path.join(root, "out"), "utf8"), "");
});
test("history excludes last=0 but retains active findings", (t) => {
  const { read } = fixture(t);
  const history = sample("history");
  const result = summarize([read(history)], "history", threshold("all"));
  assert.equal(result.outputs.total, 0);
  assert.equal(result.failed, false);
  const live = history
    .replace("<FindBugsSummary", bug("") + "<FindBugsSummary")
    .replace('total_bugs="0"', 'total_bugs="1"');
  assert.equal(summarize([read(live)], "history", 1).outputs.normal, 1);
  assert.throws(
    () => read(xml('<BugInstance type="X" priority="1" last="bad"/>')),
    /last/,
  );
});
test("does not substitute test sources for missing main sources", (t) => {
  const { read, put } = fixture(t);
  put("m/src/test/java/A.java", source);
  for (const [jar, dir] of [
    ["/old/target/classes", "/old/src/main/java"],
    ["C:\\old\\target\\classes", "C:\\old\\src\\main\\java"],
    ["/old/target/classes", "/old/generated"],
  ]) {
    const r = read(
      xml(
        `<Project><Jar>${jar}</Jar><SrcDir>${dir}</SrcDir></Project>` + bug(),
      ),
    );
    assert.equal(r.findings[0].location, "Source not found");
  }
});
test("source lines beyond the checkout are counted without annotations", (t) => {
  const { read, put } = fixture(t);
  put("m/src/main/java/A.java", source);
  const r = read(xml(bug(line.replace('start="3"', 'start="4"'))));
  const s = summarize([r], "report", 2);
  assert.equal(s.outputs.unlocated, 1);
  assert.equal(s.failed, true);
});
test("lists high priority findings first in the summary and annotations", (t) => {
  const { read, put } = fixture(t);
  put("m/src/main/java/A.java", source);
  const high = bug()
    .replace("TEST", "HIGH")
    .replace('priority="2"', 'priority="1"');
  const r = read(xml(bug("").repeat(100) + bug().repeat(12) + high));
  const s = summarize([r], "Report", 1);
  assert.equal(s.annotations[0].title, "HIGH");
  assert.match(s.summary, /High \| HIGH/);
  assert.equal(s.outputs.total, 113);
});
test("warns when the summary count differs from the active findings", async (t) => {
  const { root, put } = fixture(t);
  put("summary", "");
  put("out", "");
  put("target/report.xml", xml(bug("") + '<FindBugsSummary total_bugs="2"/>'));
  const r = await run(root, { "INPUT_FAIL-ON": "high" });
  assert.equal(r.status, 0);
  assert.match(r.output, /::warning.*FindBugsSummary/);
  assert.match(
    readFileSync(path.join(root, "summary"), "utf8"),
    /FindBugsSummary/,
  );
});

test("relocating shared Gradle sources preserves the sibling module", (t) => {
  const { root, put } = fixture(t);
  const file = put(
    "m/build/reports/spotbugs/main.xml",
    xml(
      "<Project><Jar>/old/repo/m/build/classes/java/main/A.class</Jar>" +
        "<SrcDir>/old/repo/common/src/main/java</SrcDir></Project>" +
        bug(),
    ),
  );
  put("m/src/main/java/A.java", source);
  assert.equal(readReport(root, file).findings[0].location, "Source not found");
  put("common/src/main/java/A.java", source);
  assert.deepEqual(readReport(root, file).findings[0].location, {
    file: "common/src/main/java/A.java",
    line: 3,
  });
});

test("fail-on all fails the step for a finding without a source line", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  put("target/report.xml", xml(bug("")));
  const r = await run(root, { "INPUT_FAIL-ON": "all" });
  assert.equal(r.status, 1);
  assert.match(r.output, /failure threshold/);
  assert.match(readFileSync(path.join(root, "summary"), "utf8"), /TEST/);
});

test("skips relocated shared sources without an absolute class path", (t) => {
  const { read, put } = fixture(t);
  put("m/src/main/java/A.java", source);
  put("common/src/main/java/A.java", source);
  for (const jar of ["<Jar>m/target/classes</Jar>", ""]) {
    const report = read(
      xml(
        "<Project>" +
          jar +
          "<SrcDir>/old/common/src/main/java</SrcDir></Project>" +
          bug(),
      ),
    );
    assert.equal(report.findings[0].location, "Source not found");
    const result = summarize([report], "Analysis", 2);
    assert.equal(result.annotations.length, 0);
    assert.equal(result.failed, true);
  }
});

test("unlocated findings of the same type and class retain their messages", (t) => {
  const { read } = fixture(t);
  const field = (name: string) =>
    bug(
      "<LongMessage>Protected field p.A." +
        name +
        '</LongMessage><Class classname="p.A"/>',
    );
  const report = read(xml(field("buffer") + field("count")));
  const { summary } = summarize([report], "Analysis", 0);
  assert.match(summary, /Protected field p\.A\.buffer/);
  assert.match(summary, /Protected field p\.A\.count/);
  assert.match(summary, /No unique source location/);
});

test("reads plain SpotBugs XML without messages", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  put("m/target/report.xml", sample("plain"));
  put("m/src/main/java/p/A.java", source);
  put("m/src/main/java/p/B.java", source);
  const r = await run(root);
  assert.equal(r.status, 0, r.output);
  assert.match(
    r.output,
    /::warning .*file=m\/src\/main\/java\/p\/A.java,line=3::NP_ALWAYS_NULL/,
  );
  assert.doesNotMatch(r.output, /file=.*B\.java/);
  assert.match(
    readFileSync(path.join(root, "summary"), "utf8"),
    /DMI_COLLECTION_OF_URLS/,
  );
});

test("a shallow checkout uses one complete comparison against the checked-out commit", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  const paths = ["A", "B", "C", "D", "E", "F"].map(
    (n) => "src/main/java/" + n + ".java",
  );
  for (const file of paths) put(file, source);
  const checkout = commitSources(root);
  put(paths[2], source + "// local edit\\n");
  put(
    "target/report.xml",
    xml(
      paths.map((p) => bug(line.replace("A.java", path.basename(p)))).join(""),
    ),
  );
  const head = "b".repeat(40);
  const requests: string[] = [];
  const changed = [
    { filename: paths[1], status: "renamed", previous_filename: paths[3] },
    { filename: paths[4], status: "removed" },
    { filename: paths[5], status: "modified" },
    ...Array.from({ length: 296 }, (_, i) => ({
      filename: "unrelated/" + i,
      status: "added",
    })),
  ];
  let response: unknown = { merge_base_commit: { sha: head }, files: changed };
  const server = createServer((req, res) => {
    requests.push(req.method + " " + req.url);
    res.setHeader("Content-Type", "application/json");
    if (!response) res.statusCode = 403;
    res.end(JSON.stringify(response || { message: "Forbidden" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const env = {
    GITHUB_API_URL: "http://127.0.0.1:" + addr.port,
    GITHUB_REPOSITORY: "org/repo",
    INPUT_TOKEN: "test",
  };
  const pr = { ...env, ...pullRequest(put, head) };
  const valid = await run(root, pr);
  assert.equal(valid.status, 0, valid.output);
  assert.deepEqual(requests, [
    `GET /repos/org/repo/compare/${head}...${checkout}?per_page=1`,
  ]);
  assert.match(valid.output, /::warning .*file=src\/main\/java\/A.java/);
  assert.doesNotMatch(valid.output, /::warning .*file=.*[BCDEF]\.java/);
  assert.match(valid.output, /"total":6.*"located":6/);
  for (const [body, reason, suggestFetch] of [
    [
      {
        merge_base_commit: { sha: head },
        files: [...changed, { filename: "last" }],
      },
      /300/,
      true,
    ],
    [{ merge_base_commit: { sha: checkout }, files: [] }, /ancestor/, false],
    [{ merge_base_commit: { sha: head } }, /file list/, false],
    [null, /403/, false],
  ] as const) {
    response = body;
    const r = await run(root, { ...pr, "INPUT_FAIL-ON": "normal" });
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.output, /::warning .*file=/);
    assert.match(r.output, /failure threshold/);
    assert.match(r.output, reason);
    assert.equal(r.output.includes("fetch-depth: 2"), suggestFetch);
    assert.match(r.output, /"total":6.*"located":6/);
  }
  const available = await run(root, { ...env, ...pullRequest(put, checkout) });
  assert.equal(requests.length, 5);
  assert.equal(available.status, 0);
  assert.match(available.output, /::warning .*file=src\/main\/java\/B.java/);
});

test("limits Git commands to batches of literal source paths", async (t) => {
  const { root, put } = fixture(t);
  put("out", "");
  put("summary", "");
  const names = Array.from(
    { length: 240 },
    (_, i) => "example [test] " + "A".repeat(65) + i + ".java",
  );
  for (const name of names) put("src/main/java/" + name, source);
  const sha = commitSources(root);
  put(
    "target/report.xml",
    xml(names.map((name) => bug(line.replace("A.java", name))).join("")),
  );
  const result = await run(root, { GITHUB_SHA: sha });
  assert.equal(result.status, 0, result.output.slice(0, 200));
  assert.equal(result.output.match(/::warning .*file=/g)?.length, names.length);
});
