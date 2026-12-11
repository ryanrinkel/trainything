# The TrainyThing site

The landing page at [trainything.ryanrinkel.online](https://trainything.ryanrinkel.online): hand-written HTML and CSS in `public/`, and three Cloudflare Pages Functions in `functions/api/` (the waitlist, its count, and the demo's vote counter).

The page frames a live demo queue, served at `/try`. The demo is the real reviewer UI from `src/ui`, built with its API client and Done screen swapped for the ones in `try-src/`, so it runs on a five-card deck held in the page. `pnpm build:try` writes it to `public/try/` (not committed).

```sh
bash site/deploy.sh             # build the demo, scan public/, deploy
bash site/deploy.sh --dry-run   # build and scan only
```

`deploy.sh` is the only way to deploy: `scan.sh` refuses to go on if anything under `public/` looks private.

```sh
pnpm test:ui                    # includes the demo's gate and the page's
node test/ui/gate-t1.mjs        # the vote counter, under a local `wrangler pages dev`
```

`schema.sql` is the vote counter's one table. `rec/` holds the scripts that made the poster and the social image.
