# Security

## Reporting a problem

Please do not open a public issue. On GitHub, open the **Security** tab of this repository and choose **Report a vulnerability**: only the maintainers see the report.

Say what somebody could do with it, how to repeat it, and which version or commit you looked at. We answer in the report, and name you in the advisory if you like.

Fixes go into the newest version only.

## What to know before you trust it

- **A bag can hold hooks, MCP servers and skills, and your agents run or follow them.** Whoever can change your bag can change what your agents do on your machines. That is true of the managed service, of your own server and of a stolen account. So use a passkey or two-step login, and look at the history, where every change is a version that can be undone.
- **The server can read the files of a bag.** It needs to for the diffs, the secret check and the dashboard. They are not end-to-end encrypted.
- **Secrets are held back, not guaranteed to be found.** The tool and the server look for known key formats, private keys and long random values. A secret in an unusual form can pass.
- **The server cannot open a connection to your machine.** The tool asks the server, never the other way round. It syncs only folders that setup listed.
- **Each machine has a credential of its own.** It works for syncing alone, and removing the machine in the dashboard ends it.

What the tool reads and writes is listed in `README.md`.
