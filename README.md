# Талантлар базаси — one-page table on Vercel

A single password-protected page showing six columns:

| # | Column | Source |
|---|--------|--------|
| 1 | **Расм** | first image found in the person's file in folder `Q` (editable — upload your own) |
| 2 | **Ф.И.О** | xlsx column **P** |
| 3 | **Туғилган йили** | xlsx column **AR** |
| 4 | **Маълумоти** | xlsx column **U** |
| 5 | **Лавозими** | xlsx columns **C + D + E**, joined with spaces |
| 6 | **Талант** | blank, typed in the browser |

Every cell is a fixed box; text that doesn't fit scrolls inside its own cell, and the
⤢ button opens the full text. The photo column stays pinned while you scroll sideways.
Built for a phone held upright first, and it works the same on a PC.

---

## How it fits together

```
Your PC                        Vercel                        Browser
┌──────────────┐   HTTPS      ┌───────────────────┐         ┌──────────────┐
│ folder Q     │ ───────────▶ │ Blob  = photos    │ ──────▶ │ the table    │
│  .xlsx       │  update.bat  │ Redis = your edits│ ◀────── │ Талант, расм │
│  .doc/.docx  │              └───────────────────┘  save   └──────────────┘
└──────────────┘
```

The script only ever writes the **base data**. Talant text and hand-uploaded photos
live in a separate place on the server, and the site merges the two on every read
with your edits winning. That is why re-running the script never destroys typed work —
it is structurally impossible, not just avoided by convention.

---

## Part 1 — Put the site on Vercel (once, ~10 minutes)

### 1. Push this folder to GitHub

```bash
cd talant
git init
git add .
git commit -m "Talantlar bazasi"
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

### 2. Import it on Vercel

<https://vercel.com/new> → pick the repo → **Deploy**. Framework detection (Next.js)
and build settings need no changes. The first deploy will show the login page and an
empty table — that is expected, there is no data yet.

### 3. Add storage

**Vercel Blob (required — this is where photos live)**

Project → **Storage** → **Create Database** → **Blob** → access **Public** → Create.
Connect it to the project. This injects `BLOB_READ_WRITE_TOKEN` automatically.

> Photo URLs get a random suffix, so they are unguessable in practice, but a Public
> blob store means anyone holding the exact URL can open that one image. If that is
> not acceptable for your data, tell me and I'll switch photo delivery to a
> password-checked proxy route.

**Upstash Redis (recommended)**

Project → **Storage** → **Create Database** → search **Redis** → pick **Upstash for
Redis** → free plan → Create → connect to the project. This injects `KV_REST_API_URL`
and `KV_REST_API_TOKEN`.

Vercel's own KV product was retired and existing stores were moved to Upstash, so the
Marketplace integration is the current path. It is optional: without it the site keeps
your edits in Blob instead. The only difference is that two people saving different
rows in the same second could lose one of the two saves. With Redis, each save is a
single atomic write and that cannot happen.

### 4. Set the three secrets

Project → **Settings** → **Environment Variables** → add for **all** environments:

| Name | Value |
|------|-------|
| `SITE_PASSWORD` | the password people type to open the site |
| `AUTH_SECRET` | a long random string — `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `ADMIN_TOKEN` | another long random string; the script uses it |

Then **Deployments** → ⋯ on the newest one → **Redeploy** so the variables take effect.

Open your `https://<project>.vercel.app`. You should get the password screen.

---

## Part 2 — The update script (Windows)

### 1. Copy the `scripts` folder to the PC that has folder `Q`

Anywhere you like — Desktop is fine. It does not have to sit next to folder `Q`.

### 2. Run `update.bat` once

It creates `config.json` from the template and opens it in Notepad. Fill in three
fields and save:

```json
{
  "site_url":    "https://your-project.vercel.app",
  "admin_token": "the same ADMIN_TOKEN you set on Vercel",
  "q_folder":    "C:\\Users\\User\\Desktop\\Q"
}
```

Note the **double backslashes** in the path — JSON requires them.

The first run also builds a small Python environment inside `scripts\.venv`
(needs Python 3.9+ from python.org, with *Add python.exe to PATH* ticked).

### 3. Test before going live

Double-click **`update-test.bat`**. It uploads nothing. It reads the first 30 people,
extracts their photos into `scripts\_out\`, and writes `scripts\_out\report.csv`
listing, for every person, which file was matched and how. Open that CSV and check a
few rows — especially anyone whose `match` column says `тахминий` (fuzzy).

### 4. Go live

Double-click **`update.bat`**. Refresh the site — the table is there.

From then on, whenever the xlsx or the documents change, run `update.bat` again.
It only uploads photos whose bytes actually changed, so later runs are much faster
than the first.

### Useful switches

Run from a command prompt inside the `scripts` folder:

```
update.bat --dry-run           check everything, upload nothing
update.bat --limit 50          only the first 50 people
update.bat --only "Холмуродов" only people whose name contains this
update.bat --no-photos         refresh text columns, leave photos alone
update.bat --force-photos      re-extract and re-upload every photo
update.bat --allow-partial     let a --limit/--only run actually publish
update.bat --allow-shrink      publish even if the row count drops sharply
```

### Two guards that stop the table being wiped by accident

A sync replaces the whole table, so a run that reads fewer people than it should
would otherwise destroy it. Two checks prevent that:

- `--limit` and `--only` **refuse to publish** unless you add `--allow-partial`.
  On their own they behave as inspection runs.
- If a run would drop the row count to less than half of what the site currently
  holds, the server rejects it and tells you the two numbers. Add `--allow-shrink`
  if the shrink is intentional (a genuine round of staff cuts, say).

So if someone inserts a column and the name column letter goes stale, you get an
error message instead of an empty website.

---

## Using the page

- **Талант** — tap a cell, a window opens, type, then **Сақлаш** or **Бекор қилиш**.
  Closing with unsaved text asks first.
- **Расм** — tap a photo, a window opens with *Файлдан расм танлаш* (pick a file) and
  *Камерадан суратга олиш* (phone camera). Images are shrunk to 1200px in the browser
  before upload. **Ўчириш** drops back to the document photo, or to the placeholder.
- Both windows only **stage** the change — the yellow border marks edited cells.
  Nothing reaches the server until you press the blue **Сақлаш (N)** button at the
  bottom. **Бекор** throws staged changes away.
- **Маълумоти / Лавозими** — swipe inside the cell to scroll, or tap ⤢ for the full text.
- Search box filters on every column. The chips filter by talant/photo status.
- If a person disappears from the xlsx but had edits, a yellow banner appears. Their
  text is kept, not deleted — restore the name in the xlsx and it comes back.

---

## Photo extraction, in detail

For each person the script looks in folder `Q` (including subfolders) for a file whose
name matches column P, trying progressively looser rules:

1. exact name
2. ignoring spaces and punctuation
3. **transliterated** — a Cyrillic name in the xlsx matches a Latin filename and vice
   versa (`Рахимов Фаррух Ғайратович` ↔ `Rahimov Farrux Gayratovich`)
4. same words in a different order
5. fuzzy, ≥88% similar (tunable via `fuzzy_cutoff`)

Then it pulls the first image out of that file:

| File | Method |
|------|--------|
| `.jpg .jpeg .png .webp .bmp .gif .tif .heic …` | used directly |
| `.docx .docm .dotx .odt` | first image **in document order** (not folder order) |
| `.doc` (old Word) | converted by LibreOffice if installed, otherwise scanned byte-wise for the first embedded JPEG/PNG/GIF |
| `.rtf` | first `\pict` group, hex or binary |
| `.pdf` | first embedded image |
| `.emf .wmf` and other vector clips | converted through LibreOffice |
| wrong extension (a `.doc` that is really a zip or RTF) | detected by content, not by name |

Images smaller than `min_photo_px` (120px default) are skipped, so a letterhead logo or
a bullet icon sitting above the portrait doesn't get picked. Anything the script can't
resolve falls back to the placeholder avatar, and the reason lands in `report.csv`.

**Installing [LibreOffice](https://www.libreoffice.org/download/) is worth it** if you
have many old `.doc` files or photos pasted as EMF/WMF. The script finds it
automatically; if it lives somewhere unusual, set `soffice_path` in `config.json`.

---

## config.json reference

| Key | Meaning |
|-----|---------|
| `site_url`, `admin_token` | where to push and with what secret |
| `q_folder` | the folder holding the xlsx and the documents |
| `xlsx_name`, `sheet`, `header_row` | which file, which sheet (blank = first), which row holds the headers |
| `columns` | letter mapping — change here if the spreadsheet layout ever moves |
| `id_column` | optional but recommended. A stable personnel-number column. Without it rows are keyed by name, so **renaming someone in the xlsx orphans their Talant text**, and two people with identical names are told apart by birth date + position. With it, renames and duplicate names are both safe. |
| `recursive` | search subfolders of `Q` |
| `prefer_extensions` | which file wins when one person has several |
| `min_photo_px` | ignore images smaller than this |
| `photo_max_edge`, `photo_quality`, `thumb_*` | output sizes |
| `fuzzy_cutoff` | 0.88 default. Raise to 0.93 for fewer wrong matches, lower to 0.82 for more matches. |
| `upload_workers` | parallel uploads |
| `soffice_path` | full path to `soffice.exe` if auto-detection fails |

---

## Running the site locally (optional)

```bash
npm install
cp .env.example .env.local     # keep LOCAL_STORE_DIR set
npm run dev
```

With `LOCAL_STORE_DIR` set, no Vercel storage is needed at all — photos and data go
into `.local-store/`. Point `scripts/config.json` at `http://127.0.0.1:3000` and the
script works against it exactly as against production.

`python scripts/make_demo_data.py demo_Q` builds a fake `Q` folder (8 people, one of
each file type) if you want to try the whole pipeline without touching real data.

---

## Layout

```
app/
  page.jsx                 password gate, then the table
  api/login|logout         session cookie (HMAC-signed, 30 days)
  api/data                 base rows merged with manual edits
  api/save                 writes manual edits
  api/photo                browser photo upload
  api/admin/ping           script: check token and storage
  api/admin/manifest       script: which photos already exist (skips re-uploads)
  api/admin/sync           script: replace base data (chunked for big datasets)
  api/local/[...path]      serves LOCAL_STORE_DIR in development only
components/                table, three modal windows, login
lib/auth.js                password check, cookie signing, admin token
lib/store.js               base vs overrides, and the merge rule
lib/blobdriver.js          Vercel Blob or a local folder, same interface
scripts/update.py          the updater
scripts/imgextract.py      everything about digging photos out of documents
scripts/update.bat         double-click launcher (Windows)
```

---

## Troubleshooting

**"ADMIN_TOKEN тўғри келмади"** — the token in `config.json` differs from the one on
Vercel, or you set it on Vercel but haven't redeployed since.

**Table is empty after a run** — check the script printed `Сайт янгиланди: N қатор`
with N > 0. If N is 0, `header_row` is probably wrong, or column P is empty on the
rows you expected.

**A lot of "файл топилмади"** — open `report.csv` and compare the `name` column with
the actual filenames. If they differ in a consistent way, lower `fuzzy_cutoff` a little.

**Photos are wrong (logos, stamps)** — raise `min_photo_px` to 200 and re-run with
`--force-photos`.

**Photos don't upload** — the Blob store isn't connected. `update.bat` prints
`Blob: ЙЎҚ` when the token is missing.

**Everyone lost their Talant text after a rename** — set `id_column` to a stable
personnel number and re-run; text is keyed by name otherwise.

**"Хавфсизлик текшируви" error on sync** — the run produced far fewer rows than the
site holds. Almost always a config problem (wrong `header_row`, a column letter that
moved). Check `report.csv`, and only use `--allow-shrink` once you're sure.

**Two people have the same Ф.И.О** — the script prints a warning and separates them
by birth date + position. If either of those changes, their Talant text can still be
orphaned. Setting `id_column` removes the risk entirely.

**Changing `SITE_PASSWORD` logs everybody out** — that is deliberate: the password is
part of the cookie signature, so rotating it really does end the old sessions.

**Adding Upstash later** — existing edits are imported into Redis automatically on the
first page load after it is connected. Nothing to do by hand.
