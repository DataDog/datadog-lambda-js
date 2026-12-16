---
name: release-lambda-layer
description: Walks through releasing a new datadog-lambda-js Lambda layer version — the automated Commercial release (version bump, tag, GitLab sign/publish jobs, npm publish, GitHub release) and the manual GovCloud layer publish. Pauses for explicit confirmation before every irreversible or externally-visible step (tag push, GitLab manual jobs, npm publish, GitHub release, GovCloud deploy). Triggers on "release a new layer version", "cut a new datadog-lambda-js release", "publish the lambda layer", or similar. Source of truth: https://datadoghq.atlassian.net/wiki/spaces/SLS/pages/2724037230/Lambda+Layer+Node.js#Commercial
user-invocable: true
agent-invocable: true
---

# Release a new datadog-lambda-js Lambda layer

This mirrors the "Release" section of the SLS Confluence page "Lambda Layer
Node.js" (Commercial + GovCloud). If any discrepancies are found, inform 
the user and ask for directions on which source of truth to follow.

This process pushes git tags, triggers production-publishing GitLab jobs,
publishes to the public npm registry, and creates a public GitHub release.
**Treat every step in the "Guardrails" section as a hard stop** — confirm
with the user before running it, even if they've approved a similar step
earlier in the same run.

## Before starting

- Announce the start of the release in a **#apm-serverless** Slack thread.
  Use this same thread for every update below. Ask the user to post, don't
  post on their behalf unless they've explicitly asked you to send Slack
  messages for them.
- The release gate is the e2e run on the tag pipeline (Phase 1, step 11),
  not a pre-merge Release Candidate. The Confluence page still has a
  "Release Candidate" section (sandbox layers from `main` on self-monitoring
  plus e2e); ask the user whether they want one for this release before
  starting Phase 1.

## Phase 1 — Commercial release

Reference: https://datadoghq.atlassian.net/wiki/spaces/SLS/pages/3375925277

1. Create a branch for the version bump.
2. Bump **both** dd-trace lines the layers ship. dd-trace v6 requires
   Node >= 22, so the layers are split (since #818):

   | Layers     | dd-trace comes from                                              |
   | ---------- | ---------------------------------------------------------------- |
   | Node 22+   | v6, resolved from `yarn.lock`                                    |
   | Node 18/20 | v5, pinned by hand in `DD_TRACE_V5_VERSION` (`scripts/dd_trace_versions.sh`) |

   `yarn upgrade dd-trace` only moves the v6 line. Do all of:
   - Look up the latest of each line: `npm view dd-trace@6 version` and
     `npm view dd-trace@5 version` (last entry; the pin check compares
     against the newest `dd-trace@5`).
   - **v6:** on a Node 22+ host, `yarn upgrade dd-trace --ignore-engines`.
     This keeps the devDependency range and moves `yarn.lock` to the newest
     matching v6. `yarn upgrade dd-trace@^a.b.c` also works but rewrites
     `devDependencies["dd-trace"]`, which the peer range below must mirror.
   - **v5:** set `DD_TRACE_V5_VERSION` in `scripts/dd_trace_versions.sh` to
     the latest v5.
   - **Peer range:** set `peerDependencies["dd-trace"]` in `package.json` to
     `^<v5 pin> || <devDependencies["dd-trace"]>`, e.g.
     `"^5.138.0 || ^6.24.0"`.
   - Verify with `./scripts/check_dd_trace_v5_pin.sh` (needs a working
     `npm`). Don't rely on CI to catch a stale pin: the `publish-npm.yml`
     workflow runs this same check, but only after the `sign layer` jobs
     have already published every layer to every region.
   - The daily `update-deps` workflow's "Update Dependencies" PR also moves
     the v6 line, but it upgrades every dependency and never touches the v5
     pin — it is not a substitute for this step.
3. If dd-trace changed, refresh the integration test snapshots. The local
   RIE-based docker suite is the behavioral gate:
   `UPDATE_SNAPSHOTS=true ./integration_tests_local/run.sh`
   (all runtimes by default; `RUNTIME_PARAM=18` etc. for one). The old
   `./scripts/run_integration_tests.sh` was removed in #826. The
   `local integration tests` GitHub workflow runs this suite on Node 18-26
   for every PR, so stale snapshots fail the PR checks. Rely on the
   end-to-end test suites for coverage that requires real AWS Lambda
   resources.
4. Bump `package.json` version to `X.Y.0`:
   - Minor version bumps on every release, and **must match the layer
     version**.
   - Bump major too for breaking changes.
5. Commit as `vX.Y.0`, open a PR, get approval.
6. Merge the PR. **Tell the user not to merge any other PR until this
   release finishes** — a concurrent merge can tag the wrong commit.
7. `git checkout main && git pull`
8. `git tag vX.Y.0`
9. `git push --tags origin main` — **guardrail: confirm with the user
   before running this.** It kicks off the production build in GitLab and
   can't be cleanly undone.
10. In [GitLab tags](https://gitlab.ddbuild.io/DataDog/datadog-lambda-js/-/tags),
    open the pipeline for the new tag.
11. **Release gate: e2e on the tag pipeline.** In that pipeline the
    `publish layer sandbox (nodeXX): [us-west-2]` jobs run automatically,
    and `e2e-test` then triggers the serverless-e2e-tests pipeline against
    those sandbox layers (`e2e-test-status` polls it). Wait for `e2e-test`
    to pass before step 12. GitLab does not enforce this: the `sign layer`
    jobs don't depend on the e2e stage. If the sandbox publish or e2e
    trigger didn't run, have the user start it; if e2e fails, stop and
    tell the user, and don't sign. Same GitLab access caveat as step 12
    for checking job status.
12. **Guardrail: confirm before triggering**, then run the `sign-layer
    (nodeXX)` manual job for every supported runtime. This deploys the
    layer to every commercial region.
    - Claude does not have GitLab UI/API access by default, so this is
      normally an instruction the user runs themselves — walk them through
      clicking the job in the GitLab pipeline and wait for them to confirm
      it finished before moving on. Only trigger it directly if the user
      has explicitly set up GitLab API credentials for Claude to use, and
      still confirm before every single trigger, per the guardrail above.
13. **Guardrail: confirm before triggering**, then run the
    `publish npm package` manual job (same access caveat as step 12).
    It dispatches the GitHub
    [`publish-npm.yml`](https://github.com/DataDog/datadog-lambda-js/actions/workflows/publish-npm.yml)
    workflow, which publishes with npm trusted publishing (no npm token),
    prints the run link, and fails when the run fails. If the `npm-publish`
    environment requires approval, a reviewer must approve the run in
    GitHub. If the job fails, read the GitHub run's log; the GitLab log
    only shows the run's status. Afterward, verify publicly:
    ```
    mkdir new-dir && cd new-dir && npm init -y
    npm install datadog-lambda-js@<new version>
    npm view datadog-lambda-js@<new version> dist.attestations
    ```
    The last command should show a provenance attestation.
14. **Guardrail: confirm before creating**, then draft a GitHub release on
    the [releases page](https://github.com/DataDog/datadog-lambda-js/releases):
    - Select the new tag and the previous tag, generate release notes.
    - Call out which `dd-trace` versions are packaged in this release (from
      step 2 of Phase 1): the v5 version in the Node 18/20 layers and the v6
      version in the Node 22+ layers — this is important for users
      debugging tracer behavior against a specific layer version.
    - Paste in layer ARNs for every runtime and region pattern, e.g.:
      ```
      arn:aws:lambda:<AWS_REGION>:464622532012:layer:Datadog-Node18-x:117
      arn:aws:lambda:<AWS_REGION>:464622532012:layer:Datadog-Node20-x:117
      arn:aws:lambda:<AWS_REGION>:464622532012:layer:Datadog-Node22-x:117

      arn:aws-us-gov:lambda:us-gov-<AWS_REGION>:002406178527:layer:Datadog-Node18-x:117
      arn:aws-us-gov:lambda:us-gov-<AWS_REGION>:002406178527:layer:Datadog-Node20-x:117
      arn:aws-us-gov:lambda:us-gov-<AWS_REGION>:002406178527:layer:Datadog-Node22-x:117
      ```
      (substitute the actual layer version number for `117`)
    - Attach the layer zip files.
15. Post the finished release + release notes link to the Slack thread.

## Phase 2 — GovCloud (manual)

No automated pipeline exists for this — compliance requirements mean it has
to stay manual.

1. Confirm AWS SSO is set up for both Commercial and GovCloud (see
   [cloud-inventory setup](https://github.com/DataDog/cloud-inventory/tree/master/organizations/aws#aws-cli-config-setup--update)).
2. Check the Phase 1 pipeline for a single job that bundles all runtimes'
   signed layers together (e.g. a "signed layer bundle" artifact) — if one
   exists, download that instead of going job-by-job. Otherwise, fall back
   to downloading each individual `sign-layer (nodeXX)` job's artifacts.
   Place the resulting layer bundle zips in the local `.layers` folder.
3. **Guardrail: confirm before running**, then for each GovCloud
   environment:
   ```
   VERSION=<LAYER_VERSION> ENVIRONMENT=us1-fed ./scripts/publish_govcloud_layers.sh <path-to-layer-bundle.zip>
   VERSION=<LAYER_VERSION> ENVIRONMENT=us2-fed ./scripts/publish_govcloud_layers.sh <path-to-layer-bundle.zip>
   ```
   `VERSION` is the integer layer version (e.g. `116`), not the npm semver.
   When prompted for auth, the user must open the link in their GovCloud
   browser profile — don't attempt to open or approve it yourself.
4. **Guardrail: confirm before editing**, then update
   [`latest-lambda-layer-version.html`](https://github.com/DataDog/documentation/blob/master/layouts/shortcodes/latest-lambda-layer-version.html)
   in the `documentation` repo to the new version, via a PR.

## Guardrails (always confirm before)

- `git push --tags origin main`
- Triggering any GitLab manual job that publishes/signs a layer or
  publishes the npm package
- Creating the GitHub release
- Running `publish_govcloud_layers.sh`
- Opening a PR against the `documentation` repo
- Merging any release-version-bump PR

## Failure modes

- If the `publish-npm.yml` run fails in `check_dd_trace_v5_pin.sh`, stop and
  tell the user. The layers for this tag already shipped with the stale v5
  tracer, so the fix is a pin bump and a new release — don't edit the
  check, re-tag, or publish around it without the user's decision.
- If the `publish-npm.yml` run fails at `npm publish` with a 404 or E422,
  the npm trusted publisher settings or `repository.url` in `package.json`
  don't match the workflow. Stop and tell the user; don't publish with an
  npm token instead.
- If the `publish-npm.yml` run fails because `main` has moved past the tag,
  something merged during the release. npm provenance must cite the tagged
  commit, so stop and tell the user — don't re-tag or publish around it
  without the user's decision.
- If the `publish npm package` GitLab job is red, the publish may still have
  succeeded (runner failure or a dropped watch). Check the GitHub run and
  `npm view datadog-lambda-js versions` before retrying. Retry only if the
  version isn't on npm; a retry of a published version fails with "already
  on npm".
- If a teammate merges a PR to `main` between step 6 and step 8 of Phase 1,
  stop and confirm with the user which commit should actually be tagged.
