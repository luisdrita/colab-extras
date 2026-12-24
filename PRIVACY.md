# Colab Extras — Privacy policy

Effective 19 December 2026 · Extension version 0.18.5

Colab Extras adds resource monitoring, notebook exports and file tools to Google Colab. It does not send your files, notebook contents, or operation data to the developer or an external file-processing service.

## Information used

PDF, HTML and Markdown exports read the open notebook in browser memory when requested. A temporary extension frame renders cells and their current outputs, including outputs omitted from Drive saves. Readable figures are embedded locally. Linked HTTPS images are requested from their original hosts without credentials or a referrer. Colab Extras generates the file locally and starts an ordinary browser download from the notebook tab. The frame is removed when the file is handed to Chrome, preparation fails or you cancel.

When you enable ZIP, download & disconnect for the current or next group of cells, Colab Extras compares code cells, execution results, queue state and runtime identity in the notebook tab. When execution finishes successfully, a 10-second countdown begins. At zero, it uses a temporary inventory of local file paths, sizes and timestamps to archive visible files created or changed in /content since the first participating cell started. Files written before the checkbox was selected and concurrent changes by other processes may be included. It excludes hidden paths, symbolic links, mounted drives, drive and sample_data. The extension verifies the ZIP digest in memory and checks the Chrome download status and byte count before releasing the hosted runtime. Releasing it permanently removes local files and variables, including items outside the ZIP. To cancel before release, uncheck the box while cells run or click the X on the progress ring afterward. Local Jupyter servers are disconnected without being shut down.

For requested file operations, the extension reads file paths, names, metadata, contents, and results. ZIP creation, extraction, and verification run inside your connected runtime. Native Colab upload, rename and folder-creation APIs are not intercepted or recorded. Selected files and folders can be moved into a folder, downloaded together as one ZIP or deleted as a group. A group move sends the source and destination paths to the connected runtime through the Colab Contents API. The current sidebar location is read in page memory to show a Back to /content shortcut outside the session folder. Sidebar locations, folder expansion, and preference changes are not tracked as history.

While a hosted Colab runtime is connected, Colab Extras reads the requested and assigned accelerator models and Colab’s account usage information. It estimates compute units consumed across active sessions using the reported hourly rate. When a visible notebook has a single active GPU session with a positive balance and usage rate, the extension checks GPU utilization through the connected runtime’s resource report. Automatic checks run roughly once a minute while busy and every 15–25 seconds when checking for continued inactivity. The usage graph and warning state stay in tab memory, survive brief reconnects to the same runtime and clear when the runtime changes or the tab reloads. No usage history is sent to the developer or stored on disk.

The extension does not collect unrelated browsing history, passwords, keystrokes, analytics, advertising identifiers, or payment information. It does not require an extension account.

## Temporary storage

Temporary worker scripts and status files use `.colab-folder-zip-*` directories. Extraction may stage files and retain originals temporarily while an operation runs. These temporary directories are removed after successful completion where possible. Failed or interrupted operations and rollback conflicts can leave staging files; errors identify retained originals when available. No persistent completed-operation history or Undo backups are created.

Upgrading does not automatically delete recovery data created by older versions. Disabling or uninstalling the extension does not remove runtime files, mounted-drive files, or old recovery data. Preferences are saved in Colab-origin local storage and can be cleared through the browser's site-data controls.

## Optional browser downloads

The two Files sidebar ZIP download actions automatically transfer finished archives up to 100 MiB. Larger ZIPs remain in the runtime. ZIP, download & disconnect requires optional download tracking. Without this permission, the Files sidebar uses Colab's normal download. When the optional permission has been granted, the extension uses Chrome's downloads API to create and track its own ZIP downloads automatically. Chrome asks for the downloads permission only if you choose to enable optional tracking in the popup.

For each ZIP it tracks, the extension stores the Chrome download ID, originating tab ID, operation ID, filename and timestamp in Chrome extension local storage. The tab and operation IDs link status checks and cancellation requests to the job that started the download. The extension checks download status while the action is running. The popup also checks the status and local path when displaying tracked downloads. The popup can cancel a tracked download or, after confirmation, permanently remove its local file. It does not manage downloads created by other extensions or other untracked downloads. Webpages cannot request local-file removal through the extension's message bridge. Download records remain until extension storage is cleared or the extension is uninstalled.

## Processing and access

The interface runs on `https://colab.research.google.com/`. File operations use bundled scripts and independent Jupyter terminals on the connected runtime. ZIP, download & disconnect observes the cells you run using Colab’s normal controls. The extension uses the runtime connection and mounted-drive access already granted to Colab, without creating a separate credential store. Google processes information under its own terms and [privacy policy](https://policies.google.com/privacy).

The required `storage` permission stores metadata for the extension's own optional downloads. The `downloads` permission is optional and is used only for the management described above. No remote executable code is downloaded by the extension.

## Choices and limitations

You choose which file operations to run. Extraction creates a folder named after the archive and numbers it if the name is already taken. The popup can enable replacement of matching files inside the archive-named folder. Failed or cancelled extraction attempts rollback of the running operation while preserving later changes. Extension runtime file and folder deletion, including bulk deletion, starts immediately without a confirmation dialog. Deletion is permanent and does not use Trash. File selections are held in page memory for the connected runtime and are not stored as history. Completed operations cannot be reversed through the extension.

You can disable or uninstall Colab Extras in Chrome. The developer receives none of the operation data. Chrome Web Store may provide aggregate installation statistics and feedback that you submit.

## Data use and contact

Colab Extras does not sell data, transfer it for unrelated purposes, use it for advertising, or use it for creditworthiness or lending decisions. Its handling of data follows the Chrome Web Store User Data Policy, including Limited Use requirements.

For questions, use the [issue tracker](https://github.com/luisdrita/colab-extras/issues) or the developer contact on the Store listing. Do not include confidential data in public reports. This privacy page has no tracking scripts; its hosting provider may process ordinary connection data. Colab Extras is independent and is not affiliated with or endorsed by Google.
