# Luto2 moderator tool

> Published copy of the `moderator/` folder in the Luto2 app repository. Make changes there, then copy them here; this repo is only what GitHub Pages serves.

A static web page where a Luto2 moderator reviews recipe reports: it lists reports, dismisses them, and deletes a reported recipe together with its photo.

The page is public. It holds only the project's publishable key and is useless without a moderator login. Every moderator power is checked on the server:

- `supabase/migrations/20261208065449_moderators.sql` adds `private.moderators`, the moderator-only RPCs (`is_moderator`, `moderator_reports`, `moderator_dismiss_report`) and a Storage policy that lets moderators sign links to photos of reported recipes.
- `supabase/functions/moderate-recipe` deletes a recipe. It checks the caller's session and moderator status, removes the photos in `recipe-photos/<owner>/<recipe>/` with the admin client, then calls `moderator_remove_recipe` (service role only). That function marks the open reports `removed` and deletes the recipe.

Never put the service-role or secret key in this page.

## Files

- `index.html`: the markup, a Content-Security-Policy and the pinned supabase-js 2.120.0 (jsDelivr, with an SRI hash).
- `app.js`: sign-in, the report queue, the actions. All report and recipe text is written with `textContent`.
- `style.css`: the styles, matching the app's dark theme (`src/styles/theme.ts`): the brand-red header, Manrope type, the app's radii, yellow selected chips, and black delete buttons. The page is dark only.
- `images/`: the white Luto2 logo and the app icon (favicon), copied from `assets/`.
- `fonts/`: Manrope 400/500/600/800 from `@expo-google-fonts/manrope`, under the SIL Open Font License (`fonts/OFL.txt`).

There is no build step. To try it locally, serve the folder over `http://localhost` with any static server.

## Signing in

A moderator signs in with their Luto2 username (through the `username-login` function) or email and password. The session is kept in `sessionStorage`, so it ends when the tab closes. "Sign out" ends only this tab's session (`scope: 'local'`), not the moderator's phone app. A signed-in account that is not a moderator is signed out at once.

## Granting a moderator

Only someone with database access can grant moderator rights. Run this in the Supabase SQL editor or through the Supabase MCP:

```sql
insert into private.moderators (user_id, note)
select id, '<who and when>' from public.profiles where username = '<username>';
```

To revoke: `delete from private.moderators where user_id = '<id>';`. Each action is recorded in `private.moderation_actions`.

## Pointing at another project

`SUPABASE_URL` and `SUPABASE_PUBLISHABLE_KEY` at the top of `app.js`, and the Supabase host in the CSP in `index.html`. The page currently targets **production** (`ornggpcmwqjkabcqdolp`). Staging is `pisubqmiiqojcuqoyefk`: to moderate staging, change these three places in a local copy and open it from a local web server.
