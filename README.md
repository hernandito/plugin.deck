<p align="center">
  <img src="branding/full-logo2.png" alt="Plugin Deck" width="440">
</p>

<p align="center">
  <b>An improved, compact and more informative Plugins page for Unraid.</b><br>
  It replaces the stock <i>Installed Plugins</i> list: all plugins in one compact list, with the details of the selected plugin shown&nbsp;beside&nbsp;it.
</p>

<p align="center">
  <img alt="Community Applications" src="https://img.shields.io/badge/Community%20Applications-listed-d45e0b">
  <img alt="Replaces the Plugins page" src="https://img.shields.io/badge/replaces-Plugins%20page-d45e0b">
  <img alt="Unraid 7.3.6+" src="https://img.shields.io/badge/Unraid-7.3.6%2B-f15a2c">
  <img alt="Changes no Unraid files" src="https://img.shields.io/badge/Unraid%20files%20changed-none-2ea043">
  <img alt="Classic page one click away" src="https://img.shields.io/badge/classic%20page-one%20click%20away-555">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-blue">
</p>

<p align="center">
  <a href="https://www.buymeacoffee.com/hernandito" target="_blank"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" width="122" height="34"></a>
</p>

---

<p align="center">
  <img src="screenshots/plugin-deck.png" alt="Plugin Deck: the plugin list with upgrades on top, and the selected plugin's details" width="900">
</p>

## What it is

Plugin Deck is an improved version of Unraid's **Plugins** page. Once installed, **Plugins** opens Plugin Deck in place of the stock **Installed Plugins** list, and the **Install Plugin** tab is rebuilt to match. It is:

- **Compact.** One short row per plugin instead of a tall table row, so a typical server's plugins fit on one screen. Plugins with an update are listed first.
- **More informative.** Selecting a plugin shows its full changelog, its Community Applications details, its support and source links, any warnings about it, and what removing it would delete, without opening pop-ups or other pages.

Unraid's original page is unchanged and one click away under **Classic page**. Removing Plugin Deck restores the stock page.

**Support:** [Unraid forum thread](https://forums.unraid.net/topic/201516-plugin-plugin-deck-a-replacement-for-the-plugins-page/) · [GitHub issues](https://github.com/hernandito/plugin.deck/issues)

## Features

- **Upgrades first.** Plugins with a newer version sit at the top, each with its own **Upgrade** button, plus **Upgrade all**. **Check all** runs six update checks side by side, so one slow or unreachable plugin never holds up the rest.
- **The whole changelog**, newest first, with what's new in the upgrade highlighted and the version you have marked.
- **About each plugin**, from its Community Applications listing or its own README: what it does, downloads, the Unraid version it needs, what else it requires (and whether you have it), license, recommendations, and **screenshot thumbnails** that open full size.
- **The right links, only when they exist.** **Support** for the Unraid forum thread, **Repo** for the GitHub source, **Issues** for bug reports, and **Open settings** for the plugin's own page. Tick *Open in new tab* to keep your place.
- **Warnings you would otherwise miss.** A warning sign on the row, and a **Needs attention** filter, for plugins that Community Applications marks **deprecated**, that a moderator has flagged, or whose **source has moved** to a new maintainer so the old address no longer updates. For a moved plugin, one click switches it to the new source. Plugins that are **not in CA** at all are tagged too.
- **Remove, explained.** Every plugin cleans up differently. Before you confirm, Plugin Deck reads that plugin's own uninstall step and tells you whether its flash folder is deleted, partly deleted or kept (with its size), whether an appdata folder stays behind, and where Unraid keeps the `.plg` for reinstalling. You can read the uninstall step itself.
- **Mine.** Tell Plugin Deck your author or GitHub name once, and the plugins you wrote get a *mine* tag and their own filter.
- **Make it yours.** The settings include a **Custom CSS** box: recolour Plugin Deck or restyle any part of it, previewed as you type. Your CSS only ever applies inside Plugin Deck.

<p align="center">
  <img src="screenshots/details.png" alt="A plugin's details: links, About, changelog and the Remove box" width="900">
</p>

## Install Plugin, rebuilt too

The **Install Plugin** tab gets the same look, and one thing the stock tab never had: a list of **every plugin you removed** (Unraid quietly keeps their `.plg` files), newest first, each with a **Reinstall** button that fetches the latest version, and a **Delete** button that clears out the ones you'll never want back (it deletes only Unraid's saved `.plg` copy, like the X in Community Applications' Previous Apps). Paste a URL or a flash path just like before, with *Force install* when you need it.

<p align="center">
  <img src="screenshots/install.png" alt="The Install Plugin tab with the list of removed plugins" width="900">
</p>

## How it works

```
Plugins page
  ├─ Installed Plugins  ──▶ Plugin Deck (opens here)
  │                           ├─ list + details          read from each .plg, README and CA's cached catalog
  │                           ├─ Check / Upgrade / Remove ──▶ Unraid's own update check and task windows
  │                           └─ Classic page            ──▶ Unraid's original Plugins page, untouched
  └─ Install Plugin     ──▶ Plugin Deck view  (Unraid's form one click away)
```

- **Nothing is changed on disk.** Plugin Deck adds a tab of its own and leaves every Unraid file alone. **Classic page** opens Unraid's original Plugins page exactly as it ships, with a link back. Remove Plugin Deck and the Plugins page is exactly as before.
- **Unraid does the work.** Update checks, upgrades, removals and installs go through the same requests and task windows as the stock page, alert messages included.
- **It can't clash with your theme.** Plugin Deck draws itself inside a Shadow DOM: Unraid's stylesheets and your Custom CSS can't reach it, and its styles can't leak into the rest of the webGUI. It follows Unraid's light and dark themes.
- **Light on the server.** Community Applications' 35 MB catalog is read once into a small index of your installed plugins, and only again when CA refreshes it.

## Install

Plugin Deck is a standard Unraid plugin.

**Community Applications:** search **Plugin Deck** → Install.

**Plugin URL:** **Plugins → Install Plugin**, paste:

```
https://raw.githubusercontent.com/hernandito/plugin.deck/main/plugin.deck.plg
```

That's all: there is nothing to configure. The next time you open **Plugins**, you get Plugin Deck instead of the stock list. It installs offline-safe: every file is cached on the flash drive under `/boot/config/plugins/plugin.deck/<version>/`, so a boot needs no internet after the first install. Requires Unraid **7.3.6+**.

Your settings (*My names*, *Open in new tab*, *Custom CSS*) live in `/boot/config/plugins/plugin.deck/settings.json` and survive reboots and upgrades.

Questions and bug reports: the [Plugin Deck thread on the Unraid forum](https://forums.unraid.net/topic/201516-plugin-plugin-deck-a-replacement-for-the-plugins-page/), or [GitHub issues](https://github.com/hernandito/plugin.deck/issues).

## Files

| File | Role |
|------|------|
| `src/…/plugin.deck/PluginDeck.page` | adds the tab and opens on it (not loaded on the Classic page) |
| `src/…/plugin.deck/PluginDeckClassic.page` | on the Classic page only: a link back to Plugin Deck |
| `src/…/plugin.deck/assets/deck.js` | the plugin list and details |
| `src/…/plugin.deck/assets/install.js` | the Install Plugin tab |
| `src/…/plugin.deck/assets/deck.css` | all styles, inside the Shadow DOM |
| `src/…/plugin.deck/include/api.php` | reads .plg files, update results, CA's catalog; saves settings |
| `plugin.deck.plg` | the plugin manifest: version, release notes, install steps |
| `.github/workflows/release.yml` | releases on every push: file list, MD5s, version tag |
| `branding/` | logo and icon masters |

## Maintainers

Releasing is just: edit, bump the version and add release notes in `plugin.deck.plg`, push. GitHub does the rest. See [RELEASING.md](RELEASING.md).

## Also by hernandito

[Script Deck](https://github.com/hernandito/script.deck) · [Black Box](https://github.com/hernandito/Black.Box) · [unCommander](https://github.com/hernandito/unCommander) · [Drive Placement](https://github.com/hernandito/Drive.Placement) · [Quick Favorites](https://github.com/hernandito/quick.favorites)

## License

[MIT](LICENSE) © 2026 hernandito
