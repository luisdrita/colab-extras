class ArchiveStatusUnavailable extends Error {}

const cancellationGraceMs = 15000;

// The marker is idempotent. Bound the wait for acknowledgement even when a
// status read is already in flight or keeps returning valid but frozen JSON.
function sendJobCancellation(job) {
  if (job.settled || job.cancelExpired) return;
  if (!job.cancelTimer) {
    job.cancelTimer = setTimeout(() => {
      job.cancelExpired = true;
      job.pollController?.abort();
      job.interruptWait?.();
    }, cancellationGraceMs);
  }
  if (job.cancelDelivered) return;
  if (!job.cancelWrite) {
    job.cancelWrite = put(job.ctx, job.dir + '/cancel', 'cancel', job.pollController?.signal).then(() => {
      job.cancelDelivered = true;
    }).catch(() => {
      // Retry the same marker on the next poll while the deadline permits.
    }).finally(() => { job.cancelWrite = null; });
  }
  return job.cancelWrite;
}

async function readWorkerStatus(job, url) {
  await sleep(750);
  if (job.cancelled) void sendJobCancellation(job);
  job.pollController.signal.throwIfAborted();
  // Classic local Jupyter servers expose CORS on Contents but not /files.
  const local = job.kind === 'outputs' && job.ctx.runtime.kind === 'local';
  const path = local ? url.replace('/files/', '/api/contents/') + '?content=1&format=text&' : url + '?';
  const response = await request(job.ctx, path + 't=' + Date.now(), 'GET', undefined, job.pollController.signal);
  const data = await response.json();
  const result = local ? JSON.parse(data.content) : data;
  assertRuntime(job.ctx);
  return result;
}

async function* archiveJobStatuses(job) {
  const ctx = job.ctx;
  const url = '/files/' + encodePath(job.dir + '/status.json');
  let receivedStatus = false;
  let startupMisses = 0;
  let consecutiveReadErrors = 0;
  job.pollController = new AbortController();
  try {
    while (true) {
      let result;
      try {
        // Some runtime proxies ignore the abort signal. Race the current
        // read only, without accumulating callbacks over a long-running job.
        const interrupted = new Promise(resolve => { job.interruptWait = resolve; });
        if (!job.cancelExpired) result = await Promise.race([readWorkerStatus(job, url), interrupted]);
        if (job.cancelExpired) throw new Error();
      } catch (error) {
        if (!currentRuntime(ctx)) throw new ArchiveStatusUnavailable('The runtime changed.');
        if (job.cancelExpired) {
          throw new ArchiveStatusUnavailable('Cancellation was not confirmed within 15 seconds. The runtime may still be working.');
        }
        if (error.status === 404 && !receivedStatus) {
          if (++startupMisses < 30) continue;
        } else {
          const transient = !error.status || [404, 408, 429].includes(error.status) || error.status >= 500;
          if (transient && ++consecutiveReadErrors <= 2) {
            setStatus(job, 'Rechecking status…', 'Waiting for the existing job’s status.');
            continue;
          }
        }
        throw new ArchiveStatusUnavailable(error.message || 'Colab could not read the job status.');
      } finally {
        job.interruptWait = null;
      }
      receivedStatus = true;
      consecutiveReadErrors = 0;
      yield result;
    }
  } finally {
    if (job.cancelTimer) clearTimeout(job.cancelTimer);
    job.pollController.abort();
  }
}
