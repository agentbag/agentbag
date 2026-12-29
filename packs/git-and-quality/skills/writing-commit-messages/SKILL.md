---
name: writing-commit-messages
description: Use when committing changes or when asked to write, reword or squash commit messages. Covers what goes into one commit, the subject line, and when a body is needed.
---

# Writing a commit message

Someone will find this commit with `git blame` a year from now. Tell them what the diff cannot.

## Before writing

1. Run `git status` and `git diff --staged`. Describe what is staged, not what you remember changing.
2. Read `git log --oneline -15` and follow the style that is there: prefixes, ticket numbers, tense.
3. If the subject needs "and" to be true, split the commit. `git add <path>` separates whole files.
4. Unstage debug output, commented-out code, local settings and anything that looks like a credential.

## Subject

- Say what the commit does, in the imperative: "Reject expired invite links".
- Aim for 50 characters and stay under 72. No full stop.
- Name the behaviour, not the file: "Update user.ts" says nothing.

## Body

Leave it out when the subject says everything. Write one, after a blank line and wrapped at 72 characters, when a reader would ask:

- Why was this needed? Give the symptom or the requirement.
- Why this way? Name the obvious alternative and what was wrong with it.
- What should I watch for? A migration, a changed default, a follow-up.

Do not retell the diff.

## Example

```
Retry webhook delivery on connection resets

The provider closes idle connections after 60 seconds, so the first
delivery after a quiet period failed and was never sent again. Only
resets are retried: a timeout may mean the event was processed.
```

## After

Check the result with `git show --stat HEAD`: the files listed are the ones you meant.
