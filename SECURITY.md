# Security policy

## Reporting a vulnerability

Please report vulnerabilities **privately**, through GitHub's private vulnerability reporting:
[report a vulnerability](https://github.com/underwoodpeter/lifedeck-platform/security/advisories/new)
(the repository's **Security** tab → **Report a vulnerability**). Only the maintainer can see the report.

Please don't open a public issue or pull request with the details.

A useful report includes:
- the release or commit affected;
- what an attacker can do, and what they need first (an account, a guest share, network access);
- steps to reproduce, on synthetic data;
- any suggested fix.

Please don't include real personal data, credentials or anything from a real LifeDeck instance.

## What to expect

LifeDeck is maintained by one person, as an open-source project, not a commercial service. Reports are acknowledged as soon as practical, fixed in a release, and credited in the advisory unless you prefer otherwise. There is no bug bounty.

## Scope

- The code in this repository, deployed as its documentation describes.
- The public website (lifedeckai.org) and the browser-only demo (demo.lifedeckai.org).

Each LifeDeck instance runs in its owner's own AWS account. The maintainer has no access to anyone else's instance and can't investigate one.

## Known limitations

The current release's known limitations are listed on the website's [security page](https://lifedeckai.org/security/). They're known and planned for, so you don't need to report them.
