## Git and quality

- Keep each change to one purpose. Mention unrelated problems instead of fixing them in passing.
- Work is done when the project's checks ran and passed. If one was not run, say which and why.
- Reproduce a bug before changing code to fix it.
- Never delete, skip or loosen a failing test to make a run pass.
- Before a commit, read the staged diff and leave out debug output, secrets and files that do not belong.
- Commit, push or open a pull request only when the user asked for it.
