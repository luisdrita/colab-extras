<p align="center"><img src="extension/icons/icon-128.png" width="96" height="96" alt="Colab Extras icon"></p>

# Colab Extras

See estimated compute-unit usage beside Colab’s RAM and Disk charts. Get a warning if your GPU appears idle or Colab assigns a different model from the one you requested.

Use **File → Download** to save a searchable PDF, offline HTML with expandable code, or Markdown with its figures. In **Files**, move a selection into a folder, download it as one ZIP, inspect folder sizes or extract archives.

**Version 0.18.5 · Chrome 120+ · Independent extension, not affiliated with Google.**

## Download outputs and disconnect when cells finish

1. Save anything you need to keep. **Releasing a hosted runtime permanently deletes its local state.** Keep the notebook tab open and wait for any background writers or other users of the runtime to finish.
2. Connect to a runtime. In the Colab Extras popup, choose **Enable optional download tracking** once so Chrome can confirm the saved ZIP.
3. Check **ZIP, download & disconnect** next to **Run all** while a cell or group of cells is executing. If the notebook is idle, check it before starting a single cell, a selection or the whole notebook. The checkbox applies once. Unchecking it cancels automation and lets the notebook continue normally.

A **10-second countdown** starts when the last queued cell finishes successfully. The ring replaces the checkbox next to **Run all** and stays there through ZIP creation, download and verification, even with Files closed. Starting another cell during the countdown resets the timer to 10 seconds when the new work succeeds. Hover over the ring and click the X during the countdown to cancel before any ZIP is created.

At zero, Colab Extras creates and downloads a ZIP of files created or changed under `/content` since the first participating cell started. This includes files written before you checked the box. It uses runtime file timestamps, so changes from other processes during the same interval can be included. Hidden paths, links, mounted drives, `drive`, `sample_data` and inline cell displays are excluded. Write results to visible files to include them. The ZIP preserves relative paths and uses a numbered name if `outputs.zip` already exists.

Colab Extras checks the archive against the runtime digest and waits for Chrome to confirm the saved file and byte count. It rechecks files, execution, the runtime session and the download before releasing the hosted runtime. There is only one countdown. Failed, interrupted or incomplete runs, empty output sets, ZIPs above 100 MiB and unconfirmed downloads leave the runtime connected. No notebook cells are added or run by the extension.

Local Jupyter support requires an isolated terminal starting in the server root, a `content/` folder there, Python 3 and Contents API access to hidden staging folders. For a local runtime the extension disconnects the notebook and leaves the Jupyter server running.

## GPU warnings and compute units

Open **View resources** from the connection menu to see **Compute units** beside Colab’s RAM and Disk plots. The line estimates cumulative account usage since the first valid rate for this connection. Hover for the start time and hourly rate. Colab reports a combined rate across all active sessions. The estimate stops at the last known available balance. If the rate is missing or more than seven minutes old, the graph keeps its history and pauses until a fresh rate arrives. A brief reconnect to the same runtime preserves the graph and original GPU request. Switching runtimes or reloading the tab clears them.

- **GPU mismatch** appears next to the connection button when Colab assigns a different GPU from the specific model you requested. A generic GPU preference triggers no warning.
- **GPU idle** requires at least five minutes of consecutive zero-utilization readings from every GPU. Checks run only in a visible hosted notebook with one active session, a positive estimated balance and a positive consumption rate. They run roughly once a minute while busy and every 15–25 seconds while checking for continued inactivity. Activity or gaps in readings reset the check. Brief work between samples can go undetected.

Click the warning to see details in **Resources**. The **×** dismisses the current warning. The GPU warnings never change the accelerator, run cells or stop the runtime. These features rely on Colab exposing the relevant data and do not require new Chrome permissions.

## Export a notebook as PDF

In the notebook, choose **File → Download → Download .pdf**. Colab Extras prepares a paginated PDF and starts the download in the same tab. The PDF contains the notebook title, Markdown, equations, code and current outputs in cell order, including collapsed sections. Text is searchable and links are clickable.

## Export offline HTML or Markdown

Choose a format under **File → Download**. Each command starts preparing the file immediately and downloads it as soon as it is ready.

- **Download .html** saves one HTML file with its figures, styles and equation fonts embedded. Open it in a browser offline. Click **Code** above an output to expand its source.
- **Download Markdown with images (.zip)** saves a ZIP containing `README.md` and a `figures/` folder when the notebook contains images. Extract them together or commit them to GitHub in the same directory. Relative links keep plots and attachments alongside the text.

All three exports work with the runtime disconnected. While an export is running, a loading circle appears beside the buttons in the Files sidebar. Hover over the circle or focus it with Tab to cancel. When several formats are exporting, the same control cancels them together. Closing Files keeps the export running. If Colab briefly cannot read the notebook, the extension retries automatically. It can also restart an interrupted renderer once before the download begins. If an export fails or omits an item, its File → Download entry shows the details when you reopen the menu. Exports include static representations of interactive outputs and mark unavailable items. External images must be readable by the browser for embedding. Chrome applies your normal download-location settings.

## Move selected items into a folder

Command-click (Mac) or Ctrl-click (Windows/Linux) to select files or folders in the Files sidebar. Drag any selected row onto the destination folder and release when the folder is outlined. The entire selection moves. A name conflict found before the move leaves the group in place. Cancelling stops the remaining moves and keeps items already moved in their destination.

## Download selected as ZIP

Hold **Command** on Mac or **Ctrl** on Windows/Linux and click two or more files or folders in the Files sidebar. Right-click any selected item and choose **Download selected as ZIP (N)**. Colab Extras saves one archive at `/content/selected-files.zip` and downloads it automatically up to 100 MiB. If that name exists, it uses `selected-files (1).zip`, then `(2)`, and so on.

Paths inside the ZIP start at the deepest folder shared by the selected items’ parents. Selecting `runs/a/results.csv` and `runs/b/results.csv` gives you `a/results.csv` and `b/results.csv`. Selecting a folder includes its contents, including hidden files and empty folders. Right-click any participating row and choose **Cancel ZIP** to stop compression.

## File tools

Right-click a folder for **Folder details**, **ZIP only**, **ZIP and download**, or **Delete folder**. The normal folder Delete entry removes that folder and its entire contents, including nested and hidden items. If Colab does not expose a recognized Delete entry, **Delete folder and contents** remains available as a fallback. Folder details shows total file size, file and subfolder counts, and the largest files. Right-click a supported archive for **Extract here**. Native Colab upload, rename, new-folder, and navigation controls operate normally. The extension reads the current Files location only to show the return shortcut; it does not retain navigation history.

Single-folder ZIPs are saved beside the source folder with a numbered name if necessary. The loading circle stays through terminal cleanup and the final Files refresh. When all affected rows disappear, the Files toolbar shows the circle until the next action is available. Cancellation during compression removes incomplete output; cancelling a download after ZIP creation leaves the saved runtime archive in place.

Hold **Command (⌘) on Mac** or **Ctrl on Windows/Linux** while clicking file and folder rows to add or remove them from the selection. Selected rows are slightly highlighted using Colab’s theme. A normal click selects just that row and keeps Colab’s ordinary opening/expanding behavior. Right-click a selected row and choose **Delete selected items (N)** in the existing Delete menu position. Left-clicking blank space outside the selected rows clears the selection, including the sidebar, space inside an expanded folder, and the rest of the page. A normal left-click on another row selects that item instead. Right-clicking blank space preserves the selection; right-clicking another row switches the context to that item. Right-clicking a selected row, including its icons or menu button, preserves the group and shows only supported batch actions. Group actions include **Download selected as ZIP** and **Delete selected items**. Single-item commands such as Open, Rename, ZIP, and Extract are hidden for a group and restored for a single item. Press **Escape** on a focused file row to clear selection; **Delete** (or **Command-Backspace** on Mac) starts deletion immediately, without a confirmation box. If keyboard focus moves to a row outside the selection, Delete acts only on that focused row. Native rename inputs, expansion arrows, and action buttons keep their usual behavior. Selections survive automatic file-list refreshes and are reset when the runtime changes. A selected folder includes its entire contents. Command/Ctrl-clicking a child replaces any selected ancestor, so opening a folder and then selecting items inside it does not include the enclosing folder in deletion. Explicitly selecting a folder replaces selected descendants with that folder. Unrelated selections are preserved. Loading circles appear to the right of the names of all selected rows and visible affected descendants, including queued items. Each visible affected row keeps its circle until the entire batch finishes cleanup and the Files sidebar has refreshed. If Colab removes all affected rows during refresh, the circle moves to the Files toolbar. When the circle clears, the next action is available. Clearing the selection does not change the running operation. Successful items are removed from the selection, while failures show a path-specific error and remain selected unless you explicitly cleared the selection. A connection loss reports uncertain results without automatically retrying deletion.

Extension runtime file and folder deletion starts immediately and is permanent: contents are not retained or moved to Trash. Runtime roots, Drive roots, symbolic-link parents, and staging folders are protected.

## Extraction

Hover over a working file or folder and click the cancel icon on its loading circle. You can also Tab to the control and press Enter or Space. For a group, every row cancels the same batch. Deletion stops at the next filesystem operation. Items already removed stay deleted. The circle remains during cleanup and sidebar refresh, and the × disappears when the operation can no longer be stopped.

Right-click a ZIP, TAR, TAR.GZ, or TGZ and choose **Extract here**. For example, `results.zip` and `results.tar.gz` each extract into a sibling folder called `results/`. Loose files, subfolders and empty directories stay inside it. If the archive already contains a single `results/` folder, its contents go directly into the output folder. The original archive is kept.

If the folder name is taken, the extension creates `results (1)/`, then `results (2)/`. With **Allow extraction to replace files** enabled in the popup, it reuses the existing `results/` directory and replaces matching files only inside it.

Archive traversal paths, links, special files, encrypted ZIPs, sparse TAR entries, and archives over 100,000 entries are rejected. Executable permissions and ownership are not inherited from archives. Failed or cancelled extraction attempts rollback of that running operation, preserving subsequent changes. If rollback encounters a conflict, the error lists temporary originals that remain for manual inspection. There is no completed-operation Undo.

## Automatic downloads

If a ZIP or extraction status request times out, Colab Extras checks the same job again. If Colab still cannot confirm the outcome, the sidebar shows **status unknown**. Refresh Files to check the output before starting the operation again.

**ZIP and download** and **Download selected as ZIP** start an automatic transfer when the finished archive is **100 MiB or smaller**. Larger archives stay in Colab and Files shows the saved path. The limit applies to the compressed ZIP size. **ZIP only** continues to save archives of any size that the runtime can create.

Without optional download permission, the two Files actions use Colab's normal download. If permission has already been granted, downloads are automatically tracked and request no Save As dialog. The old tracking toggle is ignored. An unavailable tracking helper falls back to normal download; an uncertain response after a download was dispatched is not retried, to avoid duplicate files.

For tracked ZIP downloads, each incoming block restarts a 30-second inactivity timer. A stalled or incomplete transfer leaves the original ZIP in Colab. The indicator also waits for Chrome to report completion or interruption. With tracking off, Colab reports its own transfer and browser handoff. The popup's optional tracking button enables cancellation and local-copy management for future tracked downloads. Cancelling a tracked download or deleting its completed local copy does not remove the runtime ZIP. Other downloads and copies outside the browser are unaffected. Large browser downloads may require substantial memory.

## Temporary storage and upgrades

Worker scripts and status files use temporary `.colab-folder-zip-*` directories. Extraction uses private temporary staging only for the running operation and cleans it after success. Interrupted operations or rollback conflicts can leave temporary files. If a worker fails to confirm cancellation within 15 seconds, Colab Extras gives terminal close and Files refresh up to three more seconds. It then releases the controls and reports the uncertain result. The runtime may still be working. Check Files before retrying.

The extension no longer creates a persistent recovery journal or retains completed-operation backups. Recovery data left by older versions is not automatically deleted during upgrade, so existing user files are preserved.

## Install and develop

Packaged releases are available on [GitHub Releases](https://github.com/luisdrita/colab-extras/releases).

Load the `extension/` directory as an unpacked extension in Chrome Developer mode. Disable other copies while testing, then refresh Colab. File operations require a connected runtime with Python 3.8+ and independent Jupyter terminal access. Unsupported terminal access fails without executing a notebook cell. Runtime CPU, memory, and disk are used by the operations.

The export renderer bundles its Markdown, math, HTML and PDF libraries in `extension/pdf/vendor/`. The extension builds without installing npm packages.

```sh
python3 build.py
python3 -m unittest discover -s tests -p 'test_*.py'
node --test tests/*.test.cjs
node --check extension/colab-zip.js
```

`extension/colab-zip.js` is generated from `src/`. For the simulated browser harness, serve the repository with `python3 -m http.server 8765 --bind 127.0.0.1`, then open `http://127.0.0.1:8765/tests/ui.html`. This is a simulated runtime, not live Colab validation.

## Privacy and feedback

No analytics, ads, developer-operated file service, or extension account. File contents and temporary operation data stay in the user's browser, runtime, and selected mounted filesystem. Read the [privacy policy](PRIVACY.md).

[Report an issue](https://github.com/luisdrita/colab-extras/issues) with the version, action, runtime type, and error. Remove confidential paths, file contents, and credentials before posting.
