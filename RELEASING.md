# Releasing Plugin Deck

Every push to `main` is a release. There is no build script to run.

## The one workflow

1. Make your changes under `src/usr/local/emhttp/plugins/plugin.deck/`. Add, rename or delete files freely: the file list in the `.plg` is written for you.
2. In `plugin.deck.plg`, **change the version** and **add release notes** at the top of `<CHANGES>`:
   ```xml
   <!ENTITY version   "2026.12.07">
   ```
   ```xml
   <CHANGES>
   ###2026.12.07
   - What changed, in plain language.
   ```
3. Commit and push (GitHub Desktop is fine).

Within about a minute, the **release** workflow on GitHub (the *Actions* tab):

- writes every file under `src/` into the `.plg`, each with the MD5 that Community Applications requires
- commits that `.plg` back to `main` (a commit by *github-actions[bot]*)
- tags the version, because the `.plg` downloads every file from the version tag

On the server: **Plugins → Check all → Upgrade**.

> **After each push, pull once** (GitHub Desktop: *Fetch origin*, then *Pull origin*). The bot's commit changes `plugin.deck.plg`, and your next push is refused until you have it.

## Changing the icon or logos

Edit only the files in `branding/`:

- `branding/logo2.png` is **the icon everywhere**: the installed plugin, the Plugins page, Plugin Deck's own card and the Community Applications listing. On every push it is copied into the plugin for you (`src/…/images/plugin.deck.png`, which you never edit).
- `branding/full-logo2.png` is the logo at the top of the README.

The README and CA pick up `branding/` changes as soon as you push. Installed servers get the new icon with the next version, so change the version and add release notes as usual.

## Versioning

The version is a date string, and Unraid compares it as text to decide whether there is a newer one:

- Use `YYYY.MM.DD`, for example `2026.12.07`.
- **A second release on the same day needs a suffix**, `2026.12.07a`, `2026.12.07b`…, or Unraid won't offer it as an update.
- Pushing without changing the version re-releases the same version: anyone already on it won't be offered the change. Change the version whenever users should get the update.

## When the workflow refuses

The run fails (red ✗ in *Actions*) and nothing is released when:

- **the version has no release notes.** Add a `###<version>` line to `<CHANGES>`.
- **the newest release notes are for a different version** than the version line. Usually you added `###2026.12.05` notes but forgot to change `<!ENTITY version …>`. Without this check the changed files would be re-released under the old version number, and nobody who already has it would be offered the update.
- **the `.plg` is not valid XML.** Usually an `&` or `<` typed in the release notes: write `&amp;` and `&lt;`, or avoid them.
- **a file name under `src/` has a space** or an `& < > "` character.

Fix it and push again.

## What a release touches and keeps

- Installing or upgrading lays down a clean copy of the plugin folder from the flash drive cache, `/boot/config/plugins/plugin.deck/<version>/`. Older cached versions are removed.
- **Settings are kept:** `settings.json` sits directly in `/boot/config/plugins/plugin.deck/`, outside the version folders.
- Removing the plugin deletes the cached versions and keeps `settings.json`.

## Trying a change on Tower before releasing

Copy the source straight into the running plugin folder (RAM only, gone at the next reboot or upgrade), then reload the Plugins page with Ctrl+F5:

```bash
cp -r src/usr/local/emhttp/plugins/plugin.deck/. /usr/local/emhttp/plugins/plugin.deck/
```

## Community Applications

- **Install by URL works as soon as the first release is pushed:** Plugins → Install Plugin → `https://raw.githubusercontent.com/hernandito/plugin.deck/main/plugin.deck.plg`.
- **Appearing in CA's Apps search** is a one-time step: add `plugin.deck.xml` to your templates repo (`hernandito/docker-templates`), which CA already reads. It does not change the release workflow.
