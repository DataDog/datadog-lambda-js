#!/bin/bash

# Unless explicitly stated otherwise all files in this repository are licensed
# under the Apache License Version 2.0.
# This product includes software developed at Datadog (https://www.datadoghq.com/).
# Copyright 2026 Datadog, Inc.

# npm trusted publishing doesn't accept OIDC tokens from gitlab.ddbuild.io, so the
# publish runs in .github/workflows/publish-npm.yml. This dispatches that workflow
# for $CI_COMMIT_TAG and exits with the run's result.

set -eo pipefail

REPO="DataDog/datadog-lambda-js"
WORKFLOW="publish-npm.yml"

if [[ ! "$CI_COMMIT_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    printf "[Error] CI_COMMIT_TAG must look like vX.Y.Z, got '%s'.\n" "$CI_COMMIT_TAG"
    printf "Exiting script...\n"
    exit 1
fi

GH_TOKEN=$(dd-octo-sts token --scope "$REPO" --policy self.gitlab.publish-npm)
export GH_TOKEN
trap 'dd-octo-sts revoke -t "$GH_TOKEN" || true' EXIT

printf "Dispatching %s for %s...\n" "$WORKFLOW" "$CI_COMMIT_TAG"
gh workflow run "$WORKFLOW" --repo "$REPO" --ref main \
    -f tag="$CI_COMMIT_TAG" \
    -f dry_run=false \
    -f gitlab_job_id="$CI_JOB_ID"

# The dispatch API doesn't return the run, so find it by the job ID in its run name.
run_id=""
for _ in $(seq 1 20); do
    sleep 15
    run_id=$(gh run list --repo "$REPO" --workflow "$WORKFLOW" --event workflow_dispatch --limit 20 \
        --json databaseId,displayTitle \
        --jq "map(select(.displayTitle | endswith(\"(GitLab job $CI_JOB_ID)\"))) | first | .databaseId // empty")
    if [ -n "$run_id" ]; then
        break
    fi
done

if [ -z "$run_id" ]; then
    printf "[Error] No %s run found for GitLab job %s.\n" "$WORKFLOW" "$CI_JOB_ID"
    printf "Check https://github.com/%s/actions/workflows/%s\n" "$REPO" "$WORKFLOW"
    exit 1
fi

run_url="https://github.com/$REPO/actions/runs/$run_id"
printf "GitHub run: %s\n" "$run_url"
if ! gh run watch "$run_id" --repo "$REPO" --exit-status --interval 30; then
    printf "[Error] The GitHub run failed or could not be watched. Check %s and npm before retrying.\n" "$run_url"
    exit 1
fi
