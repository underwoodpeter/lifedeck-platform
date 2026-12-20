# Showcases

LifeDeck is the architecture; a showcase is one demonstration of it: a demonstration, a research project or a competition submission.

- `showcases/<name>/index.md` is the showcase's page, kept current. Front matter: `title`, `description`, `kind` (Demonstration | Research project | Competition submission), `date`, `status`, `summary`. `{{records}}` lists its historical records.
- `showcases/<name>/records/<version>.md` is a **historical record**: an original (a submission as submitted, a paper as published), never edited after publication. Front matter: `title`, `description`, `version`, `date`, `source` (where it was submitted or the tag it was taken from).
- `records.lock.json` pins every record's SHA-256. The build refuses a record that has changed, or one not yet in the lock. A new record is added deliberately: `node site/build.mjs --lock <name>/<version>`, then committed with the lock in the same reviewed release. A correction is a new version, never an edit.

Every page and record is reviewed for personal information, internal infrastructure identifiers, credentials and sensitive implementation details before it is added.
