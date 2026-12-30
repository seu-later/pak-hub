# Automatic Pak Archive descriptions

The existing Discord import workflow checks one pending archive after each successful import. The hosted runner downloads it from PakHub, verifies SHA-256, and reads cooked Unreal properties and Blueprint function calls inside a network-disabled container. It never runs mod code. An empty queue skips the container build.

The separate Cloudflare Worker accepts authenticated requests from GitHub Actions. It sends a bounded selection of decoded facts and public post text to Workers AI. A proposed sentence needs a matching fact. This is static analysis, so an accepted description can still be wrong about gameplay.

## Publication and limits

- The backfill starts at archive row 1222 (MOTDFix_P), the 94th newest group on 2026-12-30. New uploads and the backfill share the daily allowance. Only the newest public PDRG file per group is eligible. The Worker replaces empty text, the exact importer fallback, or its own earlier output. Explicit summaries and other edits stay in place.
- The input limit is 128 MiB. ZIP inspection handles up to eight PAKs and 128 MiB combined. The parser samples up to 80 assets per PAK, skipping asset or export files larger than 8 MB.
- D1 records published, superseded, unsupported, uncertain and retry outcomes by SHA-256 in `pak_analysis`. Failed downloads retry after an hour. AI errors retry after UTC midnight. Uncertain and unsupported results keep the previous description.
- The Worker reserves at most eight inferences per UTC day in `pak_analysis_budget`. Each request allows 6,000 bytes of facts, 900 characters of public context and 250 output tokens. Keep Workers on Free and the repository public with standard GitHub runners. Other workloads share the account quota.
- The archive uses its normal cache. A static recovery snapshot can still show older text during D1 outages.

## Deployment

`descriptions/schema.sql` creates the two bookkeeping tables in the existing pak-hub D1 database. The Worker uses `descriptions/wrangler.toml`. Its TOKEN secret matches the repository's PAK_DESCRIPTION_TOKEN secret. The GitHub runner has no Cloudflare account credentials. The Worker deploys independently of Pages.

Run `node --test descriptions/worker.test.mjs` for the queue and publication checks. The GitHub Actions step logs the content hash, fact count and outcome without printing asset data or Discord posts.
