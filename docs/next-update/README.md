# Next update: new Nimbus home screens (chosen)

The four designs picked for the next Nimbus update. Nothing here is built yet.
Each mockup shows the computer version (left) and the phone version (right). File
names and photos are placeholders.

**Decided:** remove all the old interfaces and replace them with these four, on
computers *and* phones:
- the desktop layouts **Studio** and **Lightbox** (`src/ui/desk/*`, `layout:
  "studio" | "lightbox"` in `src/core/settings.ts`, `src/core/prefsBackup.ts`,
  the Appearance entries in `src/ui/finder.tsx`, `LayoutPicker.tsx`);
- the current phone Home (`src/ui/Home.tsx`).

The four become the choices in Settings → Appearance. Anyone with an old layout
saved moves to the default. (Default not picked yet; proposed: **Drive**.)

| File | Design |
|---|---|
| `drive.png` | **Drive:** sidebar with a **New** button (My files, Photos, Recent, Starred, Shared spaces, Vault, Transfers, Trash, "214 GB in Telegram · no storage limit"), a search bar, suggested folders and a table of suggested/recent files (name, when opened, size, location). Phone: search pill, suggested file cards, folders, a **+** button and a bottom tab bar (Home, Files, Photos, Shared, Vault). |
| `dashboard.png` | **Dashboard:** greeting with a one-line status ("Everything is backed up. 3 files are uploading."), quick actions (Upload, Scan, New folder, Open vault, Send to chat), cards for storage in Telegram (split by type), camera backup status with recent photos, uploads with progress and time left, and recent files. Phone: the same cards stacked. |
| `categories.png` | **Browse by type:** big search, cards for Clean up (duplicates), Offline and Vault, a grid of types with counts (Documents, Images, Videos, Audio, PDFs, Archives, Apps, Sheets) and recent files as cards. Phone: the same, in two columns. |
| `search-first.png` | **Search first:** a large "What are you looking for?" search box (Ctrl K), suggestion chips (PDFs from this month, Photos of receipts, Shared with me, Large videos, Tagged: taxes), "Pick up where you left off" and folder shortcuts. Phone: the same, stacked. |

Works with the existing features: global search, tags, vault, shared spaces,
camera backup, transfers, offline files, the activity indicator planned in the Nimbus
TV plan (`nimbus-tv` `docs/next-update/README.md`).
