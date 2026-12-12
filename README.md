# Reader Tracker

A Chrome extension that tracks which chapter you're on for novels and manhwa, stores it in Supabase, and shows what your friends are reading.

## Supported sites

| Site | Chapter URL it recognizes | Where the series title comes from |
|---|---|---|
| chikari.moe | `/novels/<slug>/<n>`, `/series/<slug>/<n>` | the site's API `/api/{novels,series}/<slug>` |
| freewebnovel.com | `/novel/<slug>/chapter-<n>` | `<meta property="og:novel:novel_name">` |
| novelping.com (novelarrow.com redirects here) | `/book/<slug>/chapter-<n>-…` | page title "Series – Chapter N" |

The rules live in `SITE_RULES` in `sites.js` and are based on the LNReader plugins. You can turn on tracking for any other site from the popup. Those sites use a generic URL parser and page parser.

## How tracking works

1. **First chapter of a series on a site:** a small panel asks *"What are you reading?"*. Pick an entry you already track, or create a new one. Your answer is saved as a link from site + series slug to entry.
2. **Every chapter after that:** after 15 seconds on the page, the chapter is saved automatically. It only ever moves forward, so rereading an old chapter won't lower your progress.
3. **Manual:** the popup's **This page** tab lets you set any chapter. It also works on pages where no chapter number is found (for example, novelping chapters titled "Day One Thousand…"). In **My list** you can use −/+ to adjust progress or delete an entry.

## Setup

1. Create a free project at supabase.com.
2. **SQL Editor:** paste in and run `schema.sql`.
3. **Authentication → Sign In / Providers → Email:** turn **off** "Confirm email". Usernames are turned into fake emails (`name@example.com`), so no confirmation mail could ever arrive.
4. **Project Settings → API:** copy the Project URL and the `anon` public key into `config.js`.
5. Go to `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick this folder.
6. Click the extension icon and choose **Create account**.

To share it with friends, send them this folder with your `config.js` already filled in. The anon key is safe to share: Row Level Security lets everyone *read* all progress but only *change* their own.

## Files

- `manifest.json`: MV3 manifest
- `config.js`: Supabase URL and key
- `background.js`: auth (signup/login/token refresh) and all Supabase REST calls
- `sites.js`: site rules and chapter/title detection
- `content.js`: runs on pages; shows the "What are you reading?" prompt and saves automatically
- `popup.*`: login, manual tracking, My list, Friends
- `schema.sql`: tables, signup trigger, RLS policies
