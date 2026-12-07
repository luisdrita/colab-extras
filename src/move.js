// Only an internal drag of an existing multi-selection belongs to Colab Extras.
const groupDragType = 'application/x-colab-extras-file-selection';
let groupDrag = null;
let moveHover = null;

function markMoveTarget(view) {
  const row = view?.querySelector(':scope > .file-title-row') || null;
  if (moveHover === row) return;
  moveHover?.removeAttribute('data-cfz-drop-target');
  row?.setAttribute('data-cfz-drop-target', '');
  moveHover = row;
}

function clearGroupDrag() {
  groupDrag = null;
  markMoveTarget(null);
}

document.addEventListener('dragstart', event => {
  if (!event.isTrusted) return;
  clearGroupDrag();
  const view = event.target.closest?.('colab-file-browser colab-file-view');
  if (!view || !hasBulkSelection(filePath(view)) || !event.dataTransfer) return;
  if (event.target !== view && !event.target.matches('.file-title-row')) return;
  event.stopImmediatePropagation();
  try {
    const ctx = context();
    if (jobs.size || selectionState.runtime !== ctx.runtime) { event.preventDefault(); return; }
    const plan = planSelection([...selectionState.items.values()]);
    if (plan.length < 2) { event.preventDefault(); return; }
    event.dataTransfer.setData(groupDragType, 'move');
    event.dataTransfer.effectAllowed = 'move';
    groupDrag = {ctx, plan, sourcePath: filePath(view)};
  } catch { event.preventDefault(); }
}, true);

function moveDestination(event, drag) {
  const view = event.target.closest?.('colab-file-browser colab-file-view');
  const path = folderPath(view);
  if (!path || jobs.size || drag.ctx.kernel.runtime !== drag.ctx.runtime) return null;
  if (path.split('/').some(part => part === '..' || part === '.' || part.startsWith('.colab-folder-zip-'))) return null;
  if (path === drag.sourcePath || drag.plan.some(item => path.startsWith(item.path + '/'))) return null;
  return view;
}

for (const type of ['dragenter', 'dragover', 'drop']) {
  document.addEventListener(type, event => {
    if (!event.isTrusted || !groupDrag || !event.dataTransfer?.types.includes(groupDragType)) return;
    const drag = groupDrag;
    const target = moveDestination(event, drag);
    event.preventDefault();
    event.stopImmediatePropagation();
    event.dataTransfer.dropEffect = target ? 'move' : 'none';
    if (type === 'drop') {
      clearGroupDrag();
      if (target) void moveSelection(drag, folderPath(target));
    } else markMoveTarget(target);
  }, true);
}
document.addEventListener('dragleave', event => {
  if (groupDrag && moveHover?.contains(event.target) && !moveHover.contains(event.relatedTarget)) markMoveTarget(null);
}, true);
document.addEventListener('dragend', clearGroupDrag, true);
window.addEventListener('pagehide', clearGroupDrag);

async function moveSelection({ctx, plan}, destination) {
  const prefix = destination === '/' ? '/' : destination + '/';
  const moves = plan.map(item => ({...item, name: item.path.slice(item.path.lastIndexOf('/') + 1)}))
    .filter(item => item.path !== destination && prefix + item.name !== item.path);
  if (!moves.length || jobs.size) return;
  const job = {id: crypto.randomUUID(), kind: 'move', ctx, path: destination, plan: moves};
  job.groupRows = new Map([...moves.map(item => item.path), destination].map(path =>
    [path, {id: job.id, path, batch: job}]));
  let moved = 0, failure = '';
  jobs.set(destination, job);
  setStatus(job, 'Checking destination…');
  try {
    // Check the whole batch before moving anything. The Contents rename also
    // reports a conflict if a name becomes occupied after this listing.
    const listing = await (await request(ctx, '/api/contents/' + encodePath(destination) + '?content=1')).json();
    if (listing.type !== 'directory' || !Array.isArray(listing.content)) throw new Error('The destination folder is unavailable.');
    const names = new Set(listing.content.map(item => item.name));
    for (const {name} of moves) {
      if (names.has(name)) throw new Error('Name conflict in ' + destination + ': ' + name + '.');
      names.add(name);
    }
    for (const item of moves) {
      if (job.cancelled) break;
      const url = '/api/contents/' + encodePath(item.path);
      const source = await (await request(ctx, url + '?content=0')).json();
      if (!['file', 'notebook', 'directory'].includes(source.type) || (source.type === 'directory') !== item.isDirectory) {
        throw new Error('The selected item changed: ' + item.path + '.');
      }
      if (job.cancelled) break;
      setStatus(job, 'Moving ' + (moved + 1) + ' of ' + moves.length + '…', item.path, false, moved / moves.length);
      job.started = true;
      try {
        await request(ctx, url, 'PATCH', {path: (prefix + item.name).slice(1)});
      } catch (error) {
        if (error.status === 409) throw new Error('Name conflict in ' + destination + ': ' + item.name + '.');
        if (!error.status || error.status === 408 || error.status >= 500) {
          throw new Error('Could not confirm the move of ' + item.name + '. Check both folders before retrying.');
        }
        throw error;
      }
      moved++;
      if (selectionState.runtime === ctx.runtime) selectionState.items.delete(item.path);
    }
  } catch (error) {
    failure = error.message || 'Could not complete the move.';
  } finally {
    const warning = await finishRuntimeWork(job);
    finishStatus(job, 'Moved', destination);
    if (ctx.kernel.runtime === ctx.runtime && (failure || warning || (job.cancelled && moved && moved < moves.length))) {
      const detail = ['Confirmed ' + moved + ' of ' + moves.length + ' moved.', failure, warning].filter(Boolean).join(' ');
      setStatus({path: destination, finished: true}, job.cancelled ? 'Move cancelled' : 'Move stopped', detail, true);
    }
  }
}
