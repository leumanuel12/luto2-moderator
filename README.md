# Luto2 moderator tool

> Published copy of the moderator/ folder in the Luto2 app repository. Edit the source there, then sync this deployment copy.

A static web page where a Luto2 moderator reviews reports. The dashboard shows New Cases, Dismissed, Removed, Ban Petitions and Ban Status together. Each section has its own refresh button and search field; the first three also have Recipes / Comments / Cooks tabs. All nine report tab totals load through one moderator-only counts RPC, while only the selected tab fetches ticket contents. Recipes loads by default; Comments and Cooks fetch on selection. Each bucket shows one page of 25 whole cases (a case is never split across pages), with ‹ Prev · Page 2 of 5 · 117 cases · Next › under the list; one page shows just the count. New Cases and Ban Petitions list the oldest case first, the other buckets the newest first. Each tab keeps its own page. The search field queries the server across the whole bucket 300 ms after typing stops (ticket numbers, titles, comment text, usernames, display names, reasons, details; ban cases also petition and decision text) and restarts every tab at page 1. Pages use a 30-second in-memory cache per tab, page and search. If an action empties the page, the bucket shows the last page that still has cases. A bucket refresh clears that bucket's cached tabs and reloads counts; moderation actions clear all dashboard caches and reload counts before reloading the visible tabs. Buckets fit within the viewport and scroll their ticket lists. Cancel and Dismiss buttons are red; destructive actions stay black. Opening a ticket collapses any other expanded ticket in that section, while other sections keep their own open ticket. Expanding a row reveals the existing report details and actions, and the arrow button opens those same details in a popup. The expand button beside each bucket's refresh opens the whole bucket (tabs, search, refresh, list and pager) in a large popup; the same button, Escape or closing returns it to its place. Ticket popups and action dialogs open above it. Each collapsed row has two columns: the case ticket first (the first ticket, with "+2 more" under it for multi-report cases and every number in its tooltip; B-0001 for ban cases), then the title over its description, each report line starts with its ticket number (R- recipe, C- comment, K- cook; one shared counter from 1000) and ban cases show their case number (B-0001); these are the numbers reporters and banned cooks see in their inbox notices, so the section search finds them.

The page is public. It holds only the project's publishable key and is useless without a moderator login. Every moderator power is checked on the server:

- `supabase/migrations/20261208065449_moderators.sql` adds `private.moderators`, the moderator-only RPCs (`is_moderator`, `moderator_reports` (since dropped, see below), `moderator_dismiss_report`) and a Storage policy that lets moderators sign links to photos of reported recipes.
- `supabase/migrations/20261208085040_moderator_admins.sql` adds `private.admins` and the admin-only RPCs behind "Assign mods" (`is_admin`, `admin_accounts`, `admin_set_moderator`). An admin is always a moderator.
- `supabase/migrations/20261208235721_comment_reports_and_notifications.sql` adds `public.comment_reports` and the comment RPCs (`moderator_comment_reports` (since dropped), `moderator_dismiss_comment_report`, `moderator_remove_comment`). Comments have no files, so the page now calls a response-aware wrapper around `moderator_remove_comment`; it checks the caller is a moderator. Until a project has this migration, the Comments queue says comment reports are not set up there.
- `supabase/migrations/20261209194749_cook_blocks_and_reports.sql` adds `public.cook_reports` and the cook RPCs (`moderator_cook_reports` (since dropped), `moderator_dismiss_cook_report`, `moderator_clear_cook_about`). The Cooks queue shows the cook's About Me now and as it was when reported (the report keeps a copy). Clearing the About Me marks the cook's open reports `removed` (shown as "About Me cleared"); their recipes and comments are moderated through their own reports. Until a project has this migration, the Cooks queue says these reports are not set up there.
- `supabase/migrations/20261211195728_moderator_report_counts.sql` adds `moderator_report_counts`, which returns all nine distinct case totals to moderators without loading ticket details. It is applied on staging and production (production version `20261211200237`).
- `supabase/migrations/20261213153356_report_ticket_numbers.sql` adds the ticket and ban case numbers. `supabase/migrations/20261213154402_moderator_paged_search.sql` adds the paged, searched list RPCs the dashboard uses (`moderator_reports_page`, `moderator_comment_reports_page`, `moderator_cook_reports_page`, `moderator_ban_cases_page`). Apply both migrations to a project before deploying a page that needs them. `supabase/migrations/20261213161056_drop_unpaged_moderator_lists.sql` then dropped the unpaged list RPCs (`moderator_reports`, `moderator_comment_reports`, `moderator_cook_reports`, `moderator_ban_cases`) once the page stopped calling them; the page no longer has the hidden single-list queue that used them.
- `supabase/functions/moderate-recipe` deletes a recipe. It checks the caller's session and moderator status, removes the photos in `recipe-photos/<owner>/<recipe>/` with the admin client, then calls the response-aware wrapper around `moderator_remove_recipe` (service role only). That function marks the open reports `removed` and deletes the recipe.

Never put the service-role or secret key in this page.

## Cook bans and petitions

Beside Clear About Me, Ban this cook opens reason presets and an optional explanation. The reporter and banned cook receive different system notices. The cook can sign in to read the reason and petition via their restricted profile or email luto2banpetition@gmail.com. The app hides normal routes, and restrictive RLS plus write triggers deny banned API access even with an existing token.

Ban Petition lists awaiting/submitted petitions. Moderators can record a petition received by email. Lift Ban and Permanent Ban become available after a petition is recorded; a failed permanent deletion can be retried. Permanent Ban requires an irreversible confirmation and calls `moderate-cook`, which checks the moderator, prepares the case, removes Storage files, deletes the Auth user, and finalizes the retained case. Ban Status (formerly Banned Users) preserves permanent/self-deleted and lifted cases. No real accounts are banned/deleted during automated tests.

## Violation history

Every recipe, comment, cook and ban-case card shows the cook’s total recorded violations, recipe/comment/About Me breakdown, latest violation date and separate ban-case count (including lifted bans). `moderator_violation_counts` is moderator-only, batched for the visible queue and independent of its current status/filter/500-report limit. Confirmed content removals count once per content ID, not per reporter. Each reported About Me clearance is a separate incident; repeated calls with no open reports add no violation. Open/dismissed reports, staff assignments and bans themselves do not add content violations. Moderators assess severity and context; serious harmful content can justify an immediate ban without a fixed strike threshold.

The source is the durable private action audit, with cook-ID snapshots retained through deletion. Existing actions are backfilled only where the ID survives. The UI warns about potentially incomplete older history and displays “unavailable” on lookup failure rather than zero. `20261211020458_moderator_violation_counts.sql` is applied on staging and production (production version `20261211021739`) before the matching website publication.

Run `node scripts/check-moderator.mjs` from the app checkout with Node 22 and Chrome (or pass the browser executable path) for fixture-only layout checks at 320px, 390px, 1280px and 1920px viewport widths. It writes screenshots under ignored `work/moderator-check/`. Database regressions in `supabase/tests/moderator_violation_counts.sql` and `moderator_violation_security.sql` are staging-only rolled-back transactions.

Run `node scripts/check-moderator-dashboard.mjs` for a fixture-only DOM check of all five sections, category counts, tab switching, paging (including falling back from an emptied page), row ticket numbers and the debounced server search. It requires the project's installed development dependencies.

The ban backend is deployed on staging and production. `moderate-cook` version 1 checks the caller's session and moderator role itself; its service-only database functions cannot be invoked by ordinary cooks. Publish the matching app update and moderator UI after deploying the database/endpoint changes.

## Report response workflow

Accepted reports generate a private inbox acknowledgement. Dismiss, delete recipe/comment and Clear About Me now collect a response preset and optional explanation (up to 1,000 characters) before resolving. The backend sends a result to each affected reporter in the same transaction as resolution. Cancelling the response dialog leaves reports open. Dismissal calls `moderator_resolve_report`; comment/profile removals use `moderator_remove_comment_with_response` / `moderator_clear_cook_about_with_response`. Recipe removal sends response fields to `moderate-recipe`. Deploy the matching database migration and Edge Function before deploying this page.

Only open reports are deduplicated. A later report after dismissal gets a new report ID and can be reviewed separately. Recipe removals also retain a private stable-ID tombstone, preventing device copies from recreating deleted recipes; the app reconciles these removals when it syncs.

Resolved report cards show the action, resolution time and exact response sent to the reporter. `moderator_report_responses` reads a durable private decision record, so clearing a reporter's inbox does not erase investigation history. Historical response text is recovered only where the original notification still survives; otherwise the page explicitly says no saved response is available. New decisions retain the preset, optional note and full message atomically with resolution.

The response modal uses short dropdown labels with a full response preview and full-width controls. A six-second success notice confirms the action and response delivery. Version the stylesheet and script URLs in `index.html` together when deploying UI changes to avoid mixing cached CSS with new markup.

## Files

- `index.html`: the markup, a Content-Security-Policy and the pinned supabase-js 2.120.0 (jsDelivr, with an SRI hash).
- `app.js`: sign-in, the report queue, the actions. All report and recipe text is written with `textContent`.
- `style.css`: the styles, matching the app's dark theme (`src/styles/theme.ts`): the brand-red header, Manrope type, dark dashboard panels, red selected tabs, and black delete buttons. The page is dark only.
- `images/`: the white Luto2 logo and the app icon (favicon), copied from `assets/`.
- `fonts/`: Manrope 400/500/600/800 from `@expo-google-fonts/manrope`, under the SIL Open Font License (`fonts/OFL.txt`).

There is no build step. To try it locally, serve the folder over `http://localhost` with any static server.

## Signing in

A moderator signs in with their Luto2 username (through the `username-login` function) or email and password. The session is kept in `sessionStorage`, so it ends when the tab closes. "Sign out" ends only this tab's session (`scope: 'local'`), not the moderator's phone app. A signed-in account that is not a moderator is signed out at once.

## Assign mods (admin only)

The admin (`luto2admin` on staging and production) sees an **Assign mods** button in the header. It opens a popup listing every registered account (username, display name, join date; never emails), moderators first, with a search by part of the username or display name. Each account has **Assign** or **Unassign**, behind a confirmation. The admin itself shows an Admin badge and cannot be unassigned. The list shows 100 accounts at a time; search to narrow it.

Other moderators never see the button, and the server refuses the admin functions to anyone not in `private.admins`. Each assign and unassign is logged in `private.moderation_actions` (`grant_moderator` / `revoke_moderator`, with `target_user_id`). A moderator who is unassigned while the page is open is signed out at their next action.

The admin role itself is granted only with database access:

```sql
insert into private.admins (user_id, note)
select id, '<who and when>' from public.profiles where username = '<username>';
```

## Granting a moderator with SQL

The admin normally uses Assign mods. With database access, a moderator can also be granted in the Supabase SQL editor or through the Supabase MCP:

```sql
insert into private.moderators (user_id, note)
select id, '<who and when>' from public.profiles where username = '<username>';
```

To revoke: `delete from private.moderators where user_id = '<id>';`. Each action is recorded in `private.moderation_actions`.

## Pointing at another project

`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` at the top of `app.js`, and the Supabase host in the CSP in `index.html`. The page currently targets **production** (`ornggpcmwqjkabcqdolp`). Staging is `pisubqmiiqojcuqoyefk` (URL and publishable key in local `.env.local`, or the EAS `preview` environment; not in `eas.json`): to moderate staging, change these three places in a local copy and open it from a local web server.
