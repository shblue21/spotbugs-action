# SpotBugs Action

Publish SpotBugs findings in the GitHub Actions job summary and on the affected lines of code. Findings without a source line still appear in the [summary](docs/example.md) and count toward the failure threshold.

## Usage

Run this action after SpotBugs has generated its XML reports.

The examples use a local copy of the action. Put `action.yml` and the `dist/` directory in `.github/actions/spotbugs/` in your repository. Check out the repository before running the action.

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

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | Required | XML file or glob pattern. List multiple patterns on separate lines. |
| `fail-on` | `none` | Fail the step on `high` (priority 1), `normal` (1–2), `low` (1–3) or `all` findings. |
| `title` | `SpotBugs` | Heading in the summary and optional check run. |
| `checks` | `false` | Create a separate check run on `GITHUB_SHA`. |
| `name` | `spotbugs` | Name of the separate check run. |
| `token` | `github.token` | Token for the Checks API, used only with `checks: true`. |

The default summary and annotations work with read-only permissions. For a separate check run, grant the job `checks: write`. Make sure the report matches `GITHUB_SHA`, normally the merge commit on a pull request.

The step fails if no files match, a report is invalid or SpotBugs reports an analysis error. Missing classes produce a warning.

## Outputs

Use `${{ steps.spotbugs.outputs.high }}` to read the high priority count from the Gradle example.

| Output | Count |
| --- | --- |
| `total` | Active findings across all reports |
| `high`, `normal`, `low` | Findings at priorities 1, 2 and 3 respectively |
| `located`, `unlocated` | Findings with and without a usable source line |
| `analysis-errors`, `missing-classes` | Analysis errors and missing classes summed across reports |

The summary lists up to 100 findings, highest priority first. GitHub may display fewer annotations than the number in `located`. Keep the XML files for the complete results.

## Working with reports

- For reports from another job, check out the same revision and preserve the module layout. If the action cannot identify a unique source line, it shows the finding in the summary without annotating a file.
- With the SpotBugs CLI, use `-xml:withMessages` to include descriptions. Plain `-xml` reports also work.
- Each report counts separately. Avoid matching multiple copies of the same report. History entries marked as resolved by SpotBugs are excluded.

## Development

With Node.js 24, run `npm ci` and `npm test`. The test command type-checks the code and rebuilds `dist/index.mjs`. Commit the updated bundle with your changes. When dependencies change, review the [third-party notices](dist/THIRD_PARTY_NOTICES.txt).

## License

[MIT](LICENSE)
