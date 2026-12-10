# The TrainyThing site

The landing page at [trainything.ryanrinkel.online](https://trainything.ryanrinkel.online): hand-written HTML and CSS in `public/`, and two Cloudflare Pages Functions in `functions/api/` for the waitlist. There is no build step.

```sh
npx wrangler pages dev      # preview locally
npx wrangler pages deploy   # deploy
```

`rec/` holds the script that records the short loop shown on the page.
