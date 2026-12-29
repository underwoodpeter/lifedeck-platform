# Articles

One Markdown file per article, named `slug.md` (its date is in the front matter; the newest is listed first), published at `/articles/<file name>/`:

```
---
title: The article's title
description: One sentence for search results and link previews.
date: 2027-01-05
summary: One sentence shown in the list.
published: https://… (where it first appeared, if anywhere; shown as the original)
author: Name (optional; the site's author from site.json otherwise; a name only, never contact details)
---
# The article's title

The text, in the same Markdown as the pages.
```

Every article is reviewed for personal information, internal infrastructure identifiers, credentials and sensitive implementation details before it is added (`node site/test_site.mjs` checks the built site for the patterns it can).
