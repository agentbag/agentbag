---
name: writing-pull-requests
description: Use when opening a pull request or when asked to write or improve its title or description. Covers reading the whole branch, what a reviewer needs to know, and how to report testing honestly.
---

# Writing a pull request description

The reader is a reviewer with ten minutes who has not followed the work. Help them decide where to look.

## Before writing

1. Find the base branch and read everything the branch adds: `git log <base>..HEAD` and `git diff <base>...HEAD`. The last commit alone is not the pull request.
2. If the repository has a pull request template, fill that in instead of the shape below.
3. If the diff holds two unrelated changes, suggest two pull requests.

## Title

The outcome in one line, specific enough to be found later: "Stop charging twice when checkout is retried", not "Fix checkout bug".

## Description

- **Why**: the problem in one to three sentences, with a link to the issue. State the user-visible symptom if there is one.
- **What changed**: the approach and the decisions behind it, not a list of files.
- **Where to look**: the risky or surprising part, named by file. Say so when the rest is mechanical, such as a rename.
- **Testing**: the commands you ran and what you tried by hand, with the results. List what was not tested.
- **Rollout**: migrations, new settings, the order of deployment, how to go back. Leave the section out if there is nothing.

For a visible change, add a screenshot from before and one from after, or say that they are missing.

## Rules

- Claim only what you did. "Tests pass" means that you ran them on this commit.
- Keep it short: a small fix needs three sentences and no headings.
- Do not list every commit; the reviewer can see them.
- When the change grows in review, update the description. It is what people find later.
