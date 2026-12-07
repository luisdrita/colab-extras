class ArchiveStatusUnavailable extends Error {}

// Each worker polls its own cancellation marker and publishes status atomically.
function sendJobCancellation(job) {
  if(job.cancelDelivered||job.settled)return;
  if(!job.cancelWrite){
    job.cancelWrite=put(job.ctx,job.dir+'/cancel','cancel').then(()=>{
      job.cancelDelivered=true;
    }).catch(()=>{
      // A timeout is ambiguous. Retry the same idempotent marker on the next poll.
    }).finally(()=>{job.cancelWrite=null;});
  }
  return job.cancelWrite;
}

async function* archiveJobStatuses(job) {
  const ctx = job.ctx;
  const url = '/files/' + encodePath(job.dir + '/status.json');
  let receivedStatus = false;
  let startupMisses = 0;
  let consecutiveReadErrors = 0;

  while (true) {
    await sleep(750);
    if (job.cancelled) await sendJobCancellation(job);

    let result;
    try {
      const response = await request(ctx, url + '?t=' + Date.now());
      result = await response.json();
      assertRuntime(ctx);
    } catch (error) {
      if (ctx.kernel.runtime !== ctx.runtime) {
        throw new ArchiveStatusUnavailable('The runtime changed.');
      }
      if (error.status === 404 && !receivedStatus) {
        // Allow the worker time to start without spending its recovery attempts.
        if (++startupMisses < 30) continue;
      } else {
        const transient = !error.status || [404, 408, 429].includes(error.status) || error.status >= 500;
        if (transient && ++consecutiveReadErrors <= 2) {
          setStatus(job, 'Rechecking status…', 'Waiting for the existing job’s status.');
          continue;
        }
      }
      throw new ArchiveStatusUnavailable(error.message || 'Colab could not read the job status.');
    }

    receivedStatus = true;
    consecutiveReadErrors = 0;
    yield result;
  }
}
