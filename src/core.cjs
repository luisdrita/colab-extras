'use strict';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
function normalizePath(value) {
  if (typeof value !== 'string') throw new Error('Choose a folder first.');
  const path = value.replace(/\/+$/, '');
  if (!path.startsWith('/') || path === '' || /[\x00-\x1f\x7f]/.test(path) || path.split('/').some(p => p === '..' || p === '.')) {
    throw new Error('Enter an absolute folder path, for example /content/results.');
  }
  if (path.split('/').pop().startsWith('.colab-folder-zip-')) throw new Error('Choose your original folder, not a ZIP staging folder.');
  return path.replace(/\/{2,}/g, '/');
}
function deletionPath(value) {
  const path = normalizePath(value);
  if (!path.startsWith('/content/') || path.split('/').some(p => p.startsWith('.colab-folder-zip-'))) {
    throw new Error('Choose a file or folder inside /content. Runtime roots and job folders cannot be deleted.');
  }
  if (['/content/drive', '/content/drive/MyDrive', '/content/drive/Shareddrives'].includes(path) ||
      /^\/content\/drive\/Shareddrives\/[^/]+$/.test(path)) {
    throw new Error('Drive roots cannot be deleted. Choose a file or folder inside the drive.');
  }
  return path;
}
function conflictingJob(jobs, path, kind) {
  const scope = (p, k) => k === 'extract' ? p.slice(0, p.lastIndexOf('/')) || '/' : p;
  const overlaps = (a, b) => a === b || a === '/' || b === '/' || a.startsWith(b + '/') || b.startsWith(a + '/');
  return [...jobs.values()].some(job => job.kind === 'bulk-delete' || job.path === path ||
    ((['delete', 'extract'].includes(kind) || ['delete', 'extract'].includes(job.kind)) &&
      overlaps(scope(path, kind), scope(job.path, job.kind))));
}
const archiveSuffix = /\.(?:tar\.gz|zip|tar|tgz)$/i;
const isExtractable = path => typeof path === 'string' && archiveSuffix.test(path);
function extractionPath(value) {
  const path = normalizePath(value);
  if (!isExtractable(path)) throw new Error('Choose a ZIP, TAR, TAR.GZ, or TGZ file.');
  if (!path.startsWith('/content/') || path.split('/').some(p => p.startsWith('.colab-folder-zip-'))) {
    throw new Error('Choose an archive inside /content or a mounted Drive folder.');
  }
  return path;
}
function matchesExtractionDestination(result, source) {
  if (!result || result.path !== source || typeof result.destination !== 'string') return false;
  const slash = source.lastIndexOf('/');
  const stem = source.slice(slash + 1).replace(archiveSuffix, '');
  const base = source.slice(0, slash + 1) + (['', '.', '..'].includes(stem) ? 'archive' : stem);
  return result.destination === base || (result.destination.startsWith(base) &&
    /^ \([1-9][0-9]*\)$/.test(result.destination.slice(base.length)));
}
function validateExtraction(result, source) {
  const count = n => Number.isSafeInteger(n) && n >= 0;
  if (!matchesExtractionDestination(result, source) ||
      !['checking', 'extracting', 'extracted'].includes(result.state) ||
      !['files', 'folders', 'done', 'total'].every(key => count(result[key])) || result.done > result.total) {
    throw new Error('Unexpected extraction result. Refresh Files before retrying.');
  }
  return result;
}
const encodePath = path => path.replace(/^\//, '').split('/').map(encodeURIComponent).join('/');
const quote = text => "'" + text.replaceAll("'", "'\"'\"'") + "'";
function currentRuntime(ctx) {
  const notebook = typeof window !== 'undefined' && window.colab?.global?.notebook;
  const kernel = notebook && (notebook.getKernel?.() || notebook.kernel);
  return (!kernel || kernel === ctx.kernel) && ctx.kernel.runtime === ctx.runtime;
}
function assertRuntime(ctx) {
  if (!currentRuntime(ctx)) throw new Error('The runtime changed. Reconnect and try again.');
}
async function request(ctx, path, method = 'GET', body, signal, timeoutMs = 30000) {
  assertRuntime(ctx);
  // Streaming downloads supply their own inactivity timer and abort signal.
  const timeout = timeoutMs === null && signal ? null : AbortSignal.timeout(timeoutMs);
  const opts = {method, headers: new Headers({'Content-Type':'application/json'}),
    signal: timeout && signal ? AbortSignal.any([signal, timeout]) : signal || timeout};
  if (body !== undefined) opts.body = JSON.stringify(body);
  const response = await ctx.xhr.fetch(path, opts);
  if (!response.ok) {
    const error = new Error(`Colab request failed (${response.status}) for ${path.split('?')[0]}.`);
    error.status = response.status;
    throw error;
  }
  return response;
}
async function put(ctx, path, content, signal) {
  return request(ctx, '/api/contents/' + encodePath(path), 'PUT', {type:'file', format:'text', content}, signal);
}
async function openTerminal(ctx, allowLocal = false) {
  // Never attach to Colab's shared /colab/tty shell.
  const local = allowLocal && ctx.runtime.kind === 'local' && ctx.kernel.localTunnel;
  if (!local && typeof ctx.kernel.runtimeProxy?.createSocket !== 'function') {
    throw new Error('This runtime does not expose an isolated terminal. Use a hosted Colab runtime.');
  }
  let data;
  try { data = await (await request(ctx, '/api/terminals', 'POST', {})).json(); }
  catch (error) {
    if ([403,404,405].includes(error.status)) throw new Error('Independent terminals are unavailable on this runtime. No notebook code was executed.');
    throw error;
  }
  if (typeof data.name !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(data.name)) throw new Error('Unexpected terminal response from Colab.');
  const name = data.name;
  let socket, timer, closed = false;
  const cleanup = async () => {
    if (closed) return;
    closed = true;
    if (local && socket) {
      // Classic Jupyter rejects cross-origin DELETE on /api/terminals/:id.
      try { socket.sendString(JSON.stringify(['stdin', 'exit\n'])); } catch {}
      socket.stop();
      return;
    }
    socket?.stop();
    // This name came from our POST, never from a list of other terminals.
    try { await request(ctx, '/api/terminals/' + name, 'DELETE'); }
    catch { /* A disconnected/deleted VM cannot be cleaned up from this tab. */ }
  };
  try {
    const path = '/terminals/websocket/' + name;
    if (local) {
      const ws = new WebSocket(local.buildWebSocketUrl(path));
      socket = {
        connect: () => new Promise((resolve, reject) => {
          ws.onopen = resolve;
          ws.onerror = () => reject(new Error('Could not open an isolated local Jupyter terminal.'));
        }),
        sendString: data => ws.send(data),
        stop: () => ws.close()
      };
    } else socket = ctx.kernel.runtimeProxy.createSocket(path);
    await Promise.race([
      socket.connect(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Independent terminal connection timed out.')), 15000); })
    ]);
    return {
      send(command) { assertRuntime(ctx); socket.sendString(JSON.stringify(['stdin', command])); },
      close: cleanup
    };
  } catch (error) { await cleanup(); throw error; }
  finally { clearTimeout(timer); }
}
const zipDownloadLimit = 100 * 1024 * 1024;
function validateArchive(result, source) {
  const suffix = typeof result.archive === 'string' && result.archive.startsWith(source) ? result.archive.slice(source.length) : '';
  if (!/^(?: \([1-9]\d*\))?\.zip$/.test(suffix) || !Number.isSafeInteger(result.size) || result.size < 0) throw new Error('Unexpected archive result.');
  return result.archive;
}
function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return (bytes / 1024 ** index).toLocaleString(undefined, {maximumFractionDigits:index ? 2 : 0}) + ' ' + units[index];
}
function validateDetails(result, source) {
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const relative = value => typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.split('/').some(p => !p || p === '.' || p === '..');
  if (!result || !['scanning', 'details'].includes(result.state) || result.path !== source ||
      !['bytes', 'files', 'folders', 'links', 'special', 'skipped', 'excluded'].every(key => count(result[key])) ||
      !Array.isArray(result.largest) || result.largest.length > Math.min(10, result.files) ||
      !result.largest.every(file => file && relative(file.path) && count(file.size) && file.size <= result.bytes) ||
      !Array.isArray(result.errors) || result.errors.length > Math.min(5, result.skipped) ||
      !result.errors.every(item => item && typeof item.path === 'string' && typeof item.error === 'string')) {
    throw new Error('Unexpected folder details from Colab. Please try the scan again.');
  }
  return result;
}
function planSelection(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Select at least one file or folder.');
  const unique = new Map();
  for (const item of items) {
    if (!item || typeof item.isDirectory !== 'boolean') throw new Error('Invalid file selection.');
    const path = deletionPath(item.path);
    if (unique.has(path) && unique.get(path).isDirectory !== item.isDirectory) throw new Error('Conflicting file types in selection.');
    unique.set(path, {path, isDirectory:item.isDirectory});
  }
  return [...unique.values()].filter(item => {
    let parent = item.path.slice(0, item.path.lastIndexOf('/'));
    while (parent) {
      if (unique.get(parent)?.isDirectory) return false;
      parent = parent.slice(0, parent.lastIndexOf('/'));
    }
    return true;
  });
}
function validateDeletionStatus(result, plan) {
  if (!result || !['deleting','complete','cancelled'].includes(result.state) || result.total !== plan.length ||
      !Array.isArray(result.results) || result.completed !== result.results.length || result.completed > plan.length ||
      (result.state === 'complete' && result.completed !== plan.length) ||
      !result.results.every((item, index) => item?.path === plan[index].path && typeof item.deleted === 'boolean' &&
        (item.deleted || (typeof item.error === 'string' && typeof item.partial === 'boolean')))) {
    throw new Error('Unexpected deletion result. Refresh Files before retrying.');
  }
  return result;
}
// Exports are removed by build.py; the browser bundle keeps these functions private.
module.exports = {zipDownloadLimit, normalizePath, deletionPath, conflictingJob, isExtractable, extractionPath, matchesExtractionDestination, validateExtraction, encodePath, quote, currentRuntime, assertRuntime, request, put, openTerminal, validateArchive, formatBytes, validateDetails, planSelection, planDeletion:planSelection, validateDeletionStatus};
