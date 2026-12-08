# Plex Folder Grid

A userscript that adds a poster grid to the **Folders** view of a library in Plex Web
(`app.plex.tv`, or a server's own `/web` page). Plex only offers a list there.

- Folders and media show as tiles; a folder shows a dimmed block of up to nine posters from
  inside it, a folder badge and its item count.
- Breadcrumb trail to move back up; the open folder and scroll position are remembered.
- **Grid / Details / List** buttons and a poster-size slider in the Folders toolbar. Details
  shows each poster with its running time and a short description; List is Plex's own list.
- Clicking a poster opens the normal Plex details page.

It only works in a desktop browser. It cannot change the Plex TV, phone or desktop apps.

## Install

These steps are for Brave. Chrome is the same, with "Add to Chrome".

1. In Brave, open the Chrome Web Store, search for **Tampermonkey**, and press **Add to Brave**.
2. Click the **puzzle-piece icon** by the address bar, click the **three dots** next to
   Tampermonkey, and choose **Manage extension**.
3. On that page, switch on **Allow User Scripts**. If there is no such switch, turn on
   **Developer mode** at the top right instead.
4. Paste this into the address bar and press Enter:
   `https://raw.githubusercontent.com/JasonBee99/plex-folder-grid/main/plex-folder-grid.user.js`
5. Tampermonkey shows a page for **Plex Folder Grid**: press **Install**.
6. Open Plex, sign in, open a library, and choose **Folders** from the view menu. The grid
   appears, with **Grid / Details / List** buttons and a size slider at the top right.

If the grid does not appear, step 3 is the usual cause: check the switch is on, then reload Plex.

The link has to be opened in a browser that has Tampermonkey. Anywhere else it only shows the
script as text.

To update later, open the same link again and press **Update**. Tampermonkey also checks for
new versions by itself once a day.

## How it works

Plex Web draws the folder list as a virtual list (only the rows on screen exist), so it cannot be
restyled into a grid. The script hides that list and draws its own grid from the server's
`/library/sections/<id>/folder` API, using the server address and token Plex Web already has.
The token is only sent to your own Plex server and to plex.tv.

Plex Web's class names carry a build hash, so the script matches on their stable prefixes
(`DirectoryListPageContent-listContainer`, `DirectoryListToolbar-pageHeader`). If a Plex Web
update renames those, the grid stops appearing and the normal list shows instead; update the two
selectors at the top of the script.
