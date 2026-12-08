# Plex Folder Grid

A userscript that adds a poster grid to the **Folders** view of a library in Plex Web
(`app.plex.tv`, or a server's own `/web` page). Plex only offers a list there.

- Folders and media show as tiles; a folder borrows the poster of the first thing inside it.
- Breadcrumb trail to move back up; the open folder and scroll position are remembered.
- **List view / Grid view** button and a poster-size slider in the Folders toolbar.
- Clicking a poster opens the normal Plex details page.

It only works in a desktop browser. It cannot change the Plex TV, phone or desktop apps.

## Install

1. Install the Tampermonkey browser extension. In Chrome, also switch on **Allow User Scripts**
   for Tampermonkey on the browser's extensions page.
2. Open https://raw.githubusercontent.com/JasonBee99/plex-folder-grid/main/plex-folder-grid.user.js
   in the browser. Tampermonkey shows an install page: press **Install**.
3. Reload Plex Web, open a library, and choose **Folders** from the view menu.

## How it works

Plex Web draws the folder list as a virtual list (only the rows on screen exist), so it cannot be
restyled into a grid. The script hides that list and draws its own grid from the server's
`/library/sections/<id>/folder` API, using the server address and token Plex Web already has.
The token is only sent to your own Plex server and to plex.tv.

Plex Web's class names carry a build hash, so the script matches on their stable prefixes
(`DirectoryListPageContent-listContainer`, `DirectoryListToolbar-pageHeader`). If a Plex Web
update renames those, the grid stops appearing and the normal list shows instead; update the two
selectors at the top of the script.
