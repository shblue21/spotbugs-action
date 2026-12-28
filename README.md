# SpotBugs Action

Publish SpotBugs findings in the GitHub Actions job summary and on the affected lines of code. Findings without a source line still appear in the [summary](docs/example.md) and count toward the failure threshold.

## Usage

Run this action after SpotBugs has generated its XML reports.

The examples use a local copy of the action. Put `action.yml` and the `dist/` directory in `.github/actions/spotbugs/` in your repository. Check out your repository before running the action.

### Maven

Add this step after the Maven build to fail the job on high priority findings.

```yaml
- name: Publish SpotBugs results
  if: always()
  uses: ./.github/actions/spotbugs
  with:
    path: '**/target/spotbugsXml.xml'
    fail-on: high
```

Use the native `spotbugsXml.xml` report. The Maven site report (`spotbugs.xml`) and HTML reports are unsupported.

### Gradle

Enable XML output on your SpotBugs tasks. This step collects reports from all modules.

```yaml
- name: Publish SpotBugs results
  id: spotbugs
  if: always()
  uses: ./.github/actions/spotbugs
  with:
    path: '**/build/reports/spotbugs/*.xml'
```

`if: always()` lets the step publish reports even if the build failed. Use the same condition on later steps that need to run after a failed check, such as an artifact upload.

### Pull requests

The default `actions/checkout` configuration works with `contents: read`. GitHub displays annotations on the PR head, while the build normally analyzes the merge commit. The action only annotates files that match the PR head. Findings in other files still count toward the failure threshold and appear in the job summary.

If the PR head is missing from the checkout, the action makes one [Compare API request](https://docs.github.com/en/rest/commits/commits#compare-two-commits) from the PR head to the checked-out commit. Renamed files are skipped under both names.

GitHub returns at most 300 files in this comparison. At 300, the action cannot tell if the list is complete and skips inline annotations. It also skips them if the PR head is not an ancestor of the checkout or the request fails or times out after 10 seconds. The limit applies to differences between the head and checkout, not the size of the PR.

To verify files locally without the API limit, include the PR head in your checkout. For the usual merge checkout, set `fetch-depth: 2` on `actions/checkout`.

Generate the XML from the same checkout you use to publish it. To analyze the PR branch alone, check out `ref: ${{ github.event.pull_request.head.sha }}`. This can miss findings that appear only after merging.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | Required | XML file or glob pattern. List multiple patterns on separate lines. |
| `fail-on` | `none` | Fail the step on `high` (priority 1), `normal` (1–2), `low` (1–3) or `all` findings. |
| `title` | `SpotBugs` | Heading in the summary and optional check run. |
| `checks` | `false` | Create a separate check run on the PR head or, for other events, `GITHUB_SHA`. |
| `name` | `spotbugs` | Name of the separate check run. |
| `token` | `github.token` | Token for PR file verification and optional check runs. |

The default summary and annotations work with read-only permissions. For a separate check run, grant the job `checks: write`.

The step fails if no files match, a report is invalid or SpotBugs reports an analysis error. Missing classes produce a warning.

## Outputs

Use `${{ steps.spotbugs.outputs.high }}` to read the high priority count from the Gradle example.

| Output | Count |
| --- | --- |
| `total` | Active findings across all reports |
| `high`, `normal`, `low` | Findings at priorities 1, 2 and 3 respectively |
| `located`, `unlocated` | Findings with and without a usable source line |
| `analysis-errors`, `missing-classes` | Analysis errors and missing classes summed across reports |

The summary lists up to 100 findings, highest priority first. `located` counts matches in the checkout before commit verification and GitHub display limits. Keep the XML files for the complete results.

## Working with reports

- For reports from another job, check out the same revision and preserve the module layout. If the action cannot identify a unique source line, it shows the finding in the summary without annotating a file.
- With the SpotBugs CLI, use `-xml:withMessages` to include descriptions. Plain `-xml` reports also work.
- Each report counts separately. Avoid matching multiple copies of the same report. History entries marked as resolved by SpotBugs are excluded.

## Development

With Node.js 24, run `npm ci` and `npm test`. The test command type-checks the code and rebuilds `dist/index.mjs`. Commit the updated bundle with your changes. When dependencies change, review the [third-party notices](dist/THIRD_PARTY_NOTICES.txt).

## License

[MIT](LICENSE)
