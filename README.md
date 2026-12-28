# SpotBugs Action

Show [SpotBugs](https://spotbugs.github.io/) findings in the [GitHub Actions job summary](https://github.com/shblue21/spotbugs-action/blob/main/docs/example.md) and on the affected lines in pull requests.

## Quick start

Run SpotBugs first, then publish its XML reports in the same job.

### Maven

Use the native `spotbugsXml.xml` report. The Maven site report (`spotbugs.xml`) and HTML reports are unsupported.

```yaml
- name: Publish SpotBugs results
  if: always()
  uses: shblue21/spotbugs-action@v1
  with:
    path: '**/target/spotbugsXml.xml'
```

### Gradle

Enable XML output on your SpotBugs tasks. This example collects reports across modules and fails the step on high-priority findings.

```yaml
- name: Publish SpotBugs results
  id: spotbugs
  if: always()
  uses: shblue21/spotbugs-action@v1
  with:
    path: '**/build/reports/spotbugs/*.xml'
    fail-on: high
```

Use `if: always()` to publish reports even if an earlier step fails.

## Pull requests

The default mode needs only `contents: read`. To publish a separate check run, set `checks: true` and grant the job `checks: write` as well. Leave `checks` off for read-only fork workflows.

GitHub displays annotations on the PR head. If your build analyzes the merge commit, the action only annotates tracked files that match the PR head. All active findings still count toward `fail-on`.

If the PR head is missing locally, the action uses the [Compare API](https://docs.github.com/en/rest/commits/commits#compare-two-commits). It skips inline annotations if the comparison fails or reaches GitHub's 300-file limit. Only differences between the PR head and the checkout count toward this limit.

To compare files locally, fetch both parents of the merge commit.

```yaml
- uses: actions/checkout@v7
  with:
    fetch-depth: 2
```

If another job generates the reports, check out the same revision and keep the same module layout. Findings from a second repository appear only in the summary.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | Required | XML file or glob. Put multiple patterns on separate lines. |
| `fail-on` | `none` | Fail on `high` (priority 1), `normal` (1–2), `low` (1–3) or `all` findings. |
| `title` | `SpotBugs` | Heading for the summary and optional check run. |
| `checks` | `false` | Create a separate check run on the PR head or, for other events, `GITHUB_SHA`. |
| `name` | `spotbugs` | Name of the separate check run. |
| `token` | `github.token` | Token for the Compare API and optional check runs. |

Even with `fail-on: none`, the step fails if no files match, a report is invalid or SpotBugs reports an analysis error. Missing classes produce a warning.

## Outputs

With `id: spotbugs`, later steps can read the high-priority count from `${{ steps.spotbugs.outputs.high }}`.

| Output | Count |
| --- | --- |
| `total` | Active findings across all reports |
| `high`, `normal`, `low` | Findings at priorities 1, 2 and 3 respectively |
| `located`, `unlocated` | Findings with and without a usable source line in the checkout |
| `analysis-errors`, `missing-classes` | Analysis errors and missing classes summed across reports |

The summary lists up to 100 findings, highest priority first. `located` counts matches before commit verification and GitHub display limits.

Each matched file counts separately, so avoid duplicate reports. Resolved findings in history reports are excluded.

The SpotBugs CLI supports both `-xml` and `-xml:withMessages`. Choose `-xml:withMessages` for descriptions of findings without a source line.

## Development

With Node.js 24, run `npm ci` and `npm test`. The tests rebuild `dist/index.mjs`. Include the updated bundle in your commit. When dependencies change, review the [third-party notices](https://github.com/shblue21/spotbugs-action/blob/main/dist/THIRD_PARTY_NOTICES.txt).

## License

[MIT](https://github.com/shblue21/spotbugs-action/blob/main/LICENSE)
