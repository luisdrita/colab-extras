// Runs on the notebook page so the new graph can use Colab's own sparkline,
// usage feed and theme. Never start a runtime, run a cell or change its settings.
(() => {
  'use strict';
  const marker = document.querySelector('meta[name="colab-folder-zip-version"]');
  if (marker?.hasAttribute('data-cfz-resources')) return;
  marker?.setAttribute('data-cfz-resources', '');

  const minute = 60000;
  const idleAfter = 5 * minute;
  const maxRateAge = 7 * minute; // Colab normally refreshes its account rate every five minutes.
  const samplePeriod = 15000;

  function modelName(value) {
    if (typeof value !== 'string') return '';
    const name = value.toUpperCase();
    if (/\bRTX PRO 6000\b/.test(name)) return 'G4';
    return name.match(/\b(?:[ABGHLPV]\d{1,3}|T4)\b/)?.[0] || '';
  }

  function requestedModel(notebook) {
    const settings = notebook.getNotebookModel?.();
    return settings?.getAccelerator?.() === 'GPU' ? modelName(settings.getAcceleratorModel?.()) : '';
  }

  // Colab reports the hourly rate across all assignments. Integrate only
  // observed intervals with a fresh rate. A top-up is not negative usage.
  class Consumption {
    constructor() {
      this.rate = null;
      this.points = [];
      this.total = 0;
    }
    pause() {
      this.rate = null;
      this.updated = null;
    }
    record(info, now) {
      this.advance(now);
      const {balance, consumptionRateHourly: rate, assignmentsCount: count} = info || {};
      if (![balance, rate, count].every(Number.isFinite) || balance < 0 || rate < 0 || count < 1) {
        this.pause();
        return;
      }
      // A repeated account snapshot must not replenish an exhausted estimate.
      const credit = Math.max(0, balance - (this.balance ?? 0));
      this.remaining = Math.min(balance, (this.remaining ?? 0) + credit);
      this.balance = balance;
      this.updated = this.at = now;
      this.rate = this.remaining > 0 ? rate : 0;
      this.count = count;
      this.advance(now);
    }
    advance(now) {
      if (this.rate == null) return;
      if (now < this.at || now - this.updated > maxRateAge) {
        this.pause();
        return;
      }
      const used = Math.min(this.remaining, this.rate * (now - this.at) / 3600000);
      this.total += used;
      this.remaining -= used;
      const exhausted = this.rate > 0 && this.remaining <= Number.EPSILON;
      if (exhausted) this.rate = 0;
      this.at = now;
      const last = this.points.at(-1);
      if (!last || exhausted || now - last.time >= samplePeriod) {
        this.points.push({time: now, total: this.total});
        // Keep the whole observed time range in a small, bounded series.
        if (this.points.length > 480) this.points = this.points.filter((_, i) => !(i % 2));
      }
    }
  }

  const maxIdleGap = 45000;
  class IdleCheck {
    constructor() { this.reset(); }
    reset() {
      this.samples = 0;
      this.since = this.last = null;
      this.idle = this.dismissed = false;
    }
    record(gpus, now) {
      if (!Array.isArray(gpus) || !gpus.length || !gpus.every(gpu => gpu?.gpuUtilization === 0)) {
        this.reset();
        return;
      }
      if (this.last == null || now < this.last || now - this.last > maxIdleGap) this.reset();
      this.since ??= now;
      this.last = now;
      this.samples++;
      this.idle = this.samples >= 11 && now - this.since >= idleAfter;
    }
  }

  function renderChart(panel, usage) {
    const graphs = panel?.querySelector('.graphs');
    if (!graphs) return;
    let chart = graphs.querySelector('[data-cfz-units]');
    if (!usage?.points.length) {
      chart?.remove();
      return;
    }
    const last = usage.points.at(-1);
    if (!chart) {
      chart = document.createElement('colab-usage-sparkline');
      if (typeof chart.set !== 'function') return;
      chart.dataset.cfzUnits = '';
      chart.setAttribute('large', '');
      chart.setAttribute('label', 'Compute units');
      chart.setAttribute('role', 'img');
      graphs.append(chart);
    }
    if (chart.cfzSample === last && chart.cfzRate === usage.rate && chart.cfzCount === usage.count) return;
    chart.cfzSample = last;
    chart.cfzRate = usage.rate;
    chart.cfzCount = usage.count;
    const start = new Date(usage.points[0].time).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
    const value = '≈ ' + last.total.toFixed(2) + ' CU' + (usage.count > 1 ? ' total' : '');
    chart.title = 'Estimated account consumption since ' + start + ' across all sessions. ' +
      (usage.rate == null ? 'Rate unavailable. Estimate paused.' : 'Current rate ' + Number(usage.rate.toFixed(2)) + ' CU/h.');
    chart.setAttribute('aria-label', 'Compute units, ' + value + '. ' + chart.title);
    // The native graph accepts newest-first samples as fractions of a limit.
    // Scale to the observed range, leaving headroom for the next samples.
    const limit = Math.max(0.01, 2 ** Math.ceil(Math.log2(last.total * 1.7)));
    chart.set(usage.points.slice().reverse().map(p => ({
      time: p.time, usage: {usage: p.total, limit}
    })), value);
  }

  function warningIcon() {
    const icon = document.createElement('md-icon');
    icon.style.cssText = '--md-icon-size:18px;color:var(--colab-warning-color,#a15c00);flex:none';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = 'warning';
    return icon;
  }

  function renderWarnings(notebook, panel, messages, dismiss) {
    let button = document.getElementById('cfz-gpu-alert');
    const old = panel?.querySelector('[data-cfz-gpu-detail]');
    if (!messages.length) {
      button?.remove();
      old?.remove();
      return;
    }
    const connect = document.querySelector('colab-connect-button');
    const detail = messages.map(m => m.text).join(' ');
    if (connect && !button) {
      button = document.createElement('button');
      button.type = 'button';
      button.id = 'cfz-gpu-alert';
      button.dataset.cfzGpuAlert = '';
      button.setAttribute('aria-live', 'polite');
      button.style.cssText = 'display:inline-flex;gap:4px;align-items:center;padding:0 8px;height:32px;border:none;border-radius:16px;background:none;color:var(--colab-primary-text-color,inherit);font:inherit;white-space:nowrap;cursor:pointer';
      button.append(warningIcon(), document.createElement('span'));
      button.addEventListener('click', () => notebook.toggleResourceViewer?.(true));
      button.addEventListener('mouseenter', () => { button.style.background = 'var(--colab-highlighted-surface-color)'; });
      button.addEventListener('mouseleave', () => { button.style.background = 'none'; });
      connect.before(button);
    }
    if (button && button.title !== detail) {
      button.title = detail;
      button.setAttribute('aria-label', detail + ' View resources');
      button.lastElementChild.textContent = messages.length > 1 ? 'GPU warnings' : messages[0].label;
    }
    if (button && button.lastElementChild.hidden !== (window.innerWidth < 760)) {
      button.lastElementChild.hidden = window.innerWidth < 760;
    }
    const graphs = panel?.querySelector('.graphs');
    if (!graphs || old?.dataset.cfzGpuDetail === detail) return;
    old?.remove();
    const notice = document.createElement('div');
    notice.dataset.cfzGpuDetail = detail;
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'display:flex;align-items:center;gap:8px;margin:8px 8px 0;line-height:1.4';
    const close = document.createElement('button');
    close.type = 'button';
    close.title = 'Dismiss GPU warning';
    close.setAttribute('aria-label', close.title);
    close.style.cssText = 'display:grid;place-items:center;background:none;border:none;padding:2px;color:inherit;cursor:pointer';
    const icon = document.createElement('md-icon');
    icon.style.setProperty('--md-icon-size', '18px');
    icon.textContent = 'close';
    close.append(icon);
    close.addEventListener('click', dismiss);
    notice.append(warningIcon(), document.createTextNode(detail), close);
    graphs.before(notice);
  }

  function monitor(notebook, kernel) {
    const resources = notebook.runtimeResourceMonitor;
    const paid = notebook.appModel?.paidResourceMonitor;
    const listeners = [];
    let session, pending, stopped = false;
    let previousInfo = null;
    function listen(source, type, callback) {
      if (!source?.addEventListener) return;
      source.addEventListener(type, callback);
      listeners.push(() => source.removeEventListener(type, callback));
    }
    function draw() {
      const panel = document.getElementsByTagName('colab-usage-display')[0]?.shadowRoot;
      const messages = [];
      const visible = session && session.pausedAt == null;
      if (visible) {
        const {requested, actual, dismissed, idle} = session;
        if (!dismissed && requested && actual && requested !== actual) {
          messages.push({label: 'GPU mismatch', text: requested + ' requested, ' + actual + ' assigned.'});
        }
        if (idle.idle && !idle.dismissed) {
          messages.push({label: 'GPU idle', text: 'GPU appears idle for 5+ min at ≈ ' + Number(session.usage.rate.toFixed(2)) + ' CU/h.'});
        }
      }
      renderWarnings(notebook, panel, messages, () => {
        if (!session) return;
        if (messages.some(m => m.label === 'GPU mismatch')) session.dismissed = true;
        if (session.idle.idle) session.idle.dismissed = true;
        draw();
      });
      renderChart(panel, visible ? session.usage : null);
    }
    function clear() {
      session?.request?.abort();
      session = null;
      draw();
    }
    async function sampleGPU(current) {
      const controller = new AbortController();
      current.request = controller;
      try {
        // The built-in sparkline feed has memory allocation, not utilization.
        // Read only the runtime's resource report. No terminal or kernel code.
        const response = await kernel.getKernelXhr().fetch('/api/colab/resources', {
          method: 'GET', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)])
        });
        const stats = response.ok ? JSON.parse((await response.text()).replace(/^\)\]\}'\r?\n/, '')) : null;
        if (current === session && !controller.signal.aborted && kernel.runtime === current.runtime) {
          current.idle.record(stats?.gpus, Date.now());
        }
      } catch {
        if (!controller.signal.aborted) current.idle.reset();
      } finally {
        if (current.request === controller) {
          current.request = null;
          // Vary the interval to avoid sampling the same quiet part of a
          // periodic workload. Check more often only while confirming idle.
          const delay = current.idle.last == null ? 45000 + Math.random() * 15000 : 15000 + Math.random() * 10000;
          current.nextCheck = Date.now() + delay;
        }
        if (current === session && !stopped) draw();
      }
    }
    function sync(info = paid?.lastFetched?.()) {
      if (stopped) return;
      const runtime = kernel.runtime;
      const now = Date.now();
      if (!kernel.isConnected?.() || runtime?.kind !== 'gce') {
        // Colab may change the notebook's requested model to its fallback
        // before the new runtime reports connected. Freeze the first choice.
        if (['allocating', 'authorizing', 'connecting'].includes(kernel.getState?.())) {
          pending ??= requestedModel(notebook);
        } else if (kernel.getState?.() === 'connect') pending = undefined;
        previousInfo = info;
        if (session) {
          session.pausedAt ??= now;
          session.request?.abort();
          session.request = null;
          session.idle.reset();
          session.usage.pause();
          if (kernel.isConnected?.() || now - session.pausedAt > 2 * minute) clear();
          else draw();
        }
        return;
      }
      // Colab rewrites the chosen model to the assigned GPU. Retain the
      // original request and estimate across a brief same-VM reconnect.
      const sameVM = session && (runtime.sessionId ? runtime.sessionId === session.sessionId :
        runtime === session.runtime && !session.sessionId);
      if (!sameVM) {
        session?.request?.abort();
        session = {runtime, sessionId: runtime.sessionId, started: now, requested: pending ?? requestedModel(notebook),
          usage: new Consumption(), idle: new IdleCheck(), nextCheck: 0};
      } else if (session.pausedAt != null || session.runtime !== runtime) {
        session.runtime = runtime;
        session.pausedAt = null;
        session.refreshed = false;
        session.nextCheck = 0;
      }
      pending = undefined;
      const {usage, idle} = session;
      const gpu = runtime.getAccelerator?.() === 'GPU';
      const last = resources?.getCachedUsage?.()?.[0];
      const observed = last?.time >= session.started ? modelName(last.usage?.gpu?.label) : '';
      session.actual = gpu ? observed || modelName(runtime.getAcceleratorModel?.()) : '';
      if (info && previousInfo !== info) {
        usage.record(info, now);
        previousInfo = info;
      }
      // A newly connected runtime can still have the pre-connection rate
      // cached. Ask Colab's own monitor once, then use its normal updates.
      if (usage.updated == null && !session.refreshed && now - session.started >= 2000 &&
          !document.hidden && paid?.fetchCcuInfo && previousInfo?.balance !== 0) {
        session.refreshed = true;
        Promise.resolve().then(() => paid.fetchCcuInfo()).catch(() => {});
      }
      usage.advance(now);
      if (document.hidden || !gpu || !(usage.rate > 0) || usage.count !== 1) {
        session.request?.abort();
        idle.reset();
      } else {
        if (idle.last != null && now - idle.last > maxIdleGap) idle.reset();
        if (!session.request && now >= session.nextCheck) {
          void sampleGPU(session);
        }
      }
      draw();
    }
    const refresh = () => sync();
    listen(document, 'visibilitychange', refresh);
    listen(kernel, 'state_changed', refresh);
    listen(kernel, 'unassigned', clear);
    listen(resources, 'UPDATE', refresh);
    listen(paid, 'ccu-info-updated', event => sync(event.detail?.newCcuInfo));
    sync();
    return {notebook, kernel, paid, refresh, stop() {
      stopped = true;
      for (const remove of listeners) remove();
      clear();
    }};
  }

  let active, timer;
  function reconcile() {
    const notebook = window.colab?.global?.notebook;
    const kernel = notebook?.getKernel?.();
    if (active && (notebook !== active.notebook || kernel !== active.kernel || notebook?.appModel?.paidResourceMonitor !== active.paid)) {
      active.stop();
      active = null;
    }
    if (active) active.refresh();
    else if (kernel) active = monitor(notebook, kernel);
  }
  function start() {
    if (timer) return;
    // Resources opens in a separate shadow root. Also pick up replaced panels
    // and notebook navigation without observing mutations in every code cell.
    timer = setInterval(reconcile, 2000);
    reconcile();
  }
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    timer = null;
    active?.stop();
    active = null;
  });
  window.addEventListener('pageshow', start);
  start();
})();
