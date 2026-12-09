# Unwind

Bookmark your open tabs, spaces and tab folders in one click, then bring them back later into a space, a tab folder or a new window. Basically you can shove the mess you've made from your tabs into your bookmarks, so you can ignore that forever and go on with your life, but fully-customizable.

Unwind is a [Sine](https://github.com/CosmoCreeper/Sine) mod for [Zen Browser](https://zen-browser.app/), written in JavaScript.

<img src="screenshot.png" align="center">

## Install

1. Install [Sine](https://github.com/CosmoCreeper/Sine) and restart Zen.
2. Once Unwind is in the Sine marketplace, install it from **Settings → Sine Mods**.
3. Until then, or to test a development version:
   1. In Sine's settings, turn on installing JS from unofficial sources (Unwind is a JavaScript mod).
   2. Enter `cherrynoize/unwind` into the "add from repo box".
   3. If Unwind doesn't load, try restarting Zen or going to `about:support` and clicking on **Clear startup cache**.

## Usage

Check the current default shortcuts in the settings or open the panel from the app menu or a tab's context menu **Unwind** submenu.

The panel has three views:

- **Tabs:** pick tabs, folders or whole spaces and bookmark them. Folder structure is kept, and each space is saved as a folder inside your destination.
- **Bookmarks:** pick bookmarks or folders and open them again.
- **⌨ (Shortcuts):** view and change keyboard shortcuts.

By default pages are saved under **Other Bookmarks → Unwind**. Use **Save to** to choose another folder, or create a new one with the `+` button.

### Tabs options

| Option | What it does |
| --- | --- |
| Close tabs after saving | Closes each tab once it is bookmarked, and removes folders left empty. |
| Skip pages already bookmarked | Doesn't create duplicate bookmarks. |
| Close skipped tabs | Also closes the tabs that were skipped because they were already bookmarked. |
| Tidy up | Strips tracking parameters (or all parameters), asks about near-duplicate pages, ignores search result pages, removes `(N)` counters from titles. |

### Bookmarks options

| Option | What it does |
| --- | --- |
| Open in | Current space, new tab folder, new space or new window (see below). |
| Remove bookmarks after opening | Deletes the bookmarks you opened, and folders left empty. |
| Skip pages already open | Doesn't open a page that is already in a tab. |
| Remove skipped pages from bookmarks | Also deletes the bookmarks that were skipped because the page was already open. |

### Open in

- **Current space:** pages go back to the spaces they were saved from, matched by space name. Anything that doesn't match opens in the current space.
- **New tab folder:** everything opens in a folder in the current space. Type the folder name. An existing folder with that name is reused.
- **New space:** everything opens in a space with the name (and optional emoji icon) you type. An existing space with that name is reused.
- **New window:** everything opens in a new window. Folders are flattened.

Your choice is remembered.

## Shortcuts

All shortcuts work from anywhere in the browser window and can be changed in the ⌨ view. Click a shortcut, then press the new keys. `Esc` cancels and `Backspace` clears it. Shortcuts need at least one of Ctrl, Alt or Meta, unless you use an F-key.

| Action | Default |
| --- | --- |
| Toggle sidebar panel | `Ctrl+Alt+B` |
| Open Tabs view | `Ctrl+Alt+1` |
| Open Bookmarks view | `Ctrl+Alt+2` |
| Unwind current tab | `Ctrl+Alt+U` |
| Unwind current space | `Ctrl+Alt+S` |
| Unwind all open tabs | `Ctrl+Alt+Shift+U` |
| Open all unwound bookmarks | `Ctrl+Alt+Shift+O` |

The three unwind shortcuts do not open the panel. They always close the tabs they save, apply your **tidy up** settings and show a short confirmation. Essential tabs and blank tabs are never unwound.

"Open all unwound bookmarks" opens everything in your destination folder using the current **Open in** setting.

## Known limitations

- Opening into a new window flattens folders.

## Contributing

Issues and pull requests are welcome. When reporting a bug, include your Zen version, your OS and any errors from the Browser Console (`Ctrl+Shift+J`).
