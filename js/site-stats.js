'use strict';

// Butterfly re-runs this data-pjax script on each navigation. Keep the original
// nodes so that a slow response cannot overwrite a different article's count.
(async () => {
  if (document.currentScript?.isConnected === false || !/^https?:$/.test(location.protocol)) return;
  const counters = ['site_uv', 'site_pv', 'page_pv'].map(key =>
    [key, document.getElementById('busuanzi_value_' + key)]);
  const url = location.origin + location.pathname;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  const marker = 'vercount_uv_' + location.host.replace(/[^a-zA-Z0-9_-]/g, '_') + '=1';
  let isNewUv = false;

  try {
    // Reserve the first visit across overlapping PJAX requests. Persist the
    // marker only once Vercount has acknowledged the visit.
    isNewUv = !window.vercountUv && !document.cookie.split(/;\s*/).includes(marker);
    if (isNewUv) window.vercountUv = true;

    const response = await fetch('https://events.vercount.one/api/v2/log', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, isNewUv }),
      signal: controller.signal
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const result = await response.json();
    if (result.status !== 'success' || !result.data) throw new Error('Unexpected counter response');
    for (const [key, node] of counters) {
      const count = result.data[key];
      if (node && Number.isSafeInteger(count) && count >= 0) node.textContent = String(count);
    }
    if (isNewUv) document.cookie = marker + '; Path=/; Max-Age=31536000; SameSite=Lax';
  } catch (error) {
    if (isNewUv) delete window.vercountUv;
    // Retain the static dash instead of reporting a made-up zero.
    console.warn('访问统计暂不可用', error);
  } finally {
    clearTimeout(timeout);
  }
})();
