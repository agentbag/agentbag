---
name: reviewing-before-done
description: Use before saying that a change is finished, fixed or ready, and before committing it. Runs the project's checks, reads the whole diff as a reviewer would, and names what was not verified.
---

# Reviewing a change before calling it done

"It should work" is a guess. Finish with evidence.

## 1. Run the checks

- Find the project's own commands: the scripts in `package.json`, a `Makefile`, the CI configuration, the contributing guide.
- Run the formatter or linter, the type check, the tests and, if the change can affect it, the build.
- Read the output to the end. Check that tests really ran: "0 tests" also exits without an error.
- For a failure, find out whether it is yours by running the same check without your change, in a separate copy: `git worktree add ../check-base HEAD`, install the dependencies and run the check there, then `git worktree remove ../check-base`. If your change is committed already, name the commit before it instead of `HEAD`. Report the failure either way.
- Never stash, reset, discard or check out files to get your change out of the way. That can lose work that is not committed, also the user's.

## 2. Use the change

Run the thing you changed the way its user would: call the endpoint, open the page, run the command. Try one ordinary case and one that should be refused.

## 3. Read the diff

Read all of `git diff HEAD`, and the untracked files that `git status` lists, as if someone else wrote them. Plain `git diff` leaves out what is staged. For work that is committed already, read `git diff <base>...HEAD` too.

- Does every changed line serve the request? Take out the rest.
- What happens with an empty value, a missing one, a very large one, or two requests at once?
- Does an error reach somebody, or is it swallowed?
- Did a name, a default or a return value change that other code uses? Search for every use.
- Is there leftover debug output, a stale comment, a secret, or a file made by accident?
- Would a test fail if the new behaviour broke? If not, add one.

After a fix, run the checks again. The earlier result no longer counts.

## 4. Report

If there is a skill `reporting-what-was-verified`, use its form. Otherwise say in a few lines:

- what works now;
- which checks ran, and their results;
- **what was not verified, and why**: a platform you do not have, a service that was faked, a case you did not try.

Never leave out that last part because it is inconvenient. If nothing is open, say that too.
