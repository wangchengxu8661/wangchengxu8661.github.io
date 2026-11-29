'use strict';

/* ============================================================================
   交互体验增强层：
   1. 导航当前页高亮（兼容 PJAX 与文章所属分类联动）
   2. 文章顶部阅读进度条
   3. 搜索栏 Ctrl+K / / 快捷键与按键徽章
   4. 桌面端丝滑星光指针环 + 点击星光涟漪微粒 + 卡片镜面指针反光
   5. 滚动渐显入场动画
   零外部依赖，完整遵循 prefers-reduced-motion 与触控设备自适应。
   ========================================================================= */
(function initUiEnhance() {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

  function normalizePath(raw) {
    if (!raw) return '/';
    try {
      const url = new URL(raw, window.location.origin);
      let pathname = decodeURIComponent(url.pathname);
      pathname = pathname.replace(/\/index\.html$/i, '/');
      if (!pathname.endsWith('/')) pathname += '/';
      return pathname;
    } catch {
      return '/';
    }
  }

  /* ---------- 1. 导航栏当前页高亮 ---------- */
  function highlightActiveNav() {
    const currentPath = normalizePath(window.location.pathname);
    const postCategoryLink = document.querySelector('#post-info a.post-meta-categories');
    const postCategoryPath = postCategoryLink ? normalizePath(postCategoryLink.getAttribute('href')) : null;
    const isHome = currentPath === '/' || /^\/page\/\d+\/$/.test(currentPath);

    const navLinks = document.querySelectorAll('#nav .menus_item > a.site-page, #sidebar-menus .menus_item > a.site-page');
    for (const link of navLinks) {
      const href = normalizePath(link.getAttribute('href'));
      const matched =
        (href === '/' && isHome) ||
        (href !== '/' && (currentPath === href || currentPath.startsWith(href))) ||
        (postCategoryPath && href === postCategoryPath);
      link.classList.toggle('is-active', Boolean(matched));
      if (matched) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
  }

  /* ---------- 2. 搜索快捷键提示 & Ctrl+K / / 唤起搜索 ---------- */
  function decorateSearchButton() {
    const btn = document.querySelector('#search-button > .search');
    if (!btn || btn.querySelector('.search-kbd')) return;
    const isMac = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
    const kbd = document.createElement('kbd');
    kbd.className = 'search-kbd';
    kbd.textContent = isMac ? '⌘K' : 'Ctrl K';
    kbd.setAttribute('aria-hidden', 'true');
    btn.appendChild(kbd);
  }

  document.addEventListener('keydown', event => {
    const target = event.target;
    const typing = target instanceof HTMLElement &&
      (target.isContentEditable || /^(?:INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
    const isCmdK = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
    const isSlash = !event.ctrlKey && !event.metaKey && !event.altKey && event.key === '/' && !typing;
    if (!isCmdK && !isSlash) return;
    const trigger = document.querySelector('#search-button > .search');
    if (!trigger) return;
    event.preventDefault();
    trigger.click();
  });

  /* ---------- 3. 文章页顶部阅读进度条 ---------- */
  let bar = document.getElementById('reading-progress');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'reading-progress';
    bar.setAttribute('aria-hidden', 'true');
    document.body.appendChild(bar);
  }

  let progressRaf = 0;
  function updateReadingProgress() {
    progressRaf = 0;
    const post = document.getElementById('post');
    if (!post) {
      bar.classList.remove('is-visible');
      bar.style.transform = 'scaleX(0)';
      return;
    }
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const ratio = Math.min(1, Math.max(0, window.scrollY / maxScroll));
    bar.classList.toggle('is-visible', window.scrollY > 40);
    bar.style.transform = 'scaleX(' + ratio.toFixed(4) + ')';
  }

  function scheduleProgress() {
    if (!progressRaf) progressRaf = window.requestAnimationFrame(updateReadingProgress);
  }
  window.addEventListener('scroll', scheduleProgress, { passive: true });
  window.addEventListener('resize', scheduleProgress, { passive: true });

  /* ---------- 4. 卡片镜面指针反光 + 丝滑星光指针环 + 点击涟漪 ---------- */
  const GLOW_SELECTOR = '#recent-posts .recent-post-item, #aside-content .card-widget, #article-container .flink .flink-list-item';
  const INTERACTIVE_SELECTOR = 'a, button, summary, input, [role="button"], [role="slider"], #search-button > .search, #scroll-down';

  let aura = document.getElementById('cursor-aura');
  if (!aura && finePointer.matches) {
    aura = document.createElement('div');
    aura.id = 'cursor-aura';
    aura.setAttribute('aria-hidden', 'true');
    document.body.appendChild(aura);
  }

  let activeCard = null;
  let glowRaf = 0;
  let pointerX = 0;
  let pointerY = 0;
  let auraX = 0;
  let auraY = 0;
  let auraInitialized = false;
  let auraRaf = 0;

  function paintGlow() {
    glowRaf = 0;
    if (!activeCard) return;
    const rect = activeCard.getBoundingClientRect();
    activeCard.style.setProperty('--mx', Math.round(pointerX - rect.left) + 'px');
    activeCard.style.setProperty('--my', Math.round(pointerY - rect.top) + 'px');
  }

  function stepAura() {
    auraRaf = 0;
    if (!aura || reducedMotion.matches || !finePointer.matches) return;
    const dx = pointerX - auraX;
    const dy = pointerY - auraY;
    auraX += dx * 0.22;
    auraY += dy * 0.22;
    aura.style.transform = 'translate3d(' + auraX.toFixed(1) + 'px,' + auraY.toFixed(1) + 'px,0)';
    if (Math.abs(dx) > 0.35 || Math.abs(dy) > 0.35) {
      auraRaf = window.requestAnimationFrame(stepAura);
    }
  }

  document.addEventListener('pointermove', event => {
    if (reducedMotion.matches || !finePointer.matches) return;
    pointerX = event.clientX;
    pointerY = event.clientY;

    if (aura) {
      if (!auraInitialized) {
        auraX = pointerX;
        auraY = pointerY;
        auraInitialized = true;
        aura.style.transform = 'translate3d(' + auraX + 'px,' + auraY + 'px,0)';
      }
      aura.classList.add('is-visible');
      const interactive = event.target instanceof Element && Boolean(event.target.closest(INTERACTIVE_SELECTOR));
      aura.classList.toggle('is-hover', interactive);
      if (!auraRaf) auraRaf = window.requestAnimationFrame(stepAura);
    }

    const card = event.target instanceof Element ? event.target.closest(GLOW_SELECTOR) : null;
    if (!card) {
      activeCard = null;
      return;
    }
    activeCard = card;
    if (!glowRaf) glowRaf = window.requestAnimationFrame(paintGlow);
  }, { passive: true });

  document.addEventListener('pointerleave', () => {
    if (aura) aura.classList.remove('is-visible', 'is-hover', 'is-down');
  });

  const SPARK_COLORS = ['#6e96d4', '#9e84cc', '#d48cb6', '#8ec5e8', '#f0c4a8'];
  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || reducedMotion.matches) return;
    if (aura && finePointer.matches) aura.classList.add('is-down');

    const x = event.clientX;
    const y = event.clientY;
    const ripple = document.createElement('span');
    ripple.className = 'fx-ripple';
    ripple.style.left = x + 'px';
    ripple.style.top = y + 'px';
    document.body.appendChild(ripple);

    const sparks = [];
    const count = finePointer.matches ? 6 : 4;
    for (let i = 0; i < count; i++) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45;
      const dist = 20 + Math.random() * 18;
      const spark = document.createElement('span');
      spark.className = 'fx-spark';
      spark.style.left = x + 'px';
      spark.style.top = y + 'px';
      spark.style.setProperty('--dx', (Math.cos(angle) * dist).toFixed(1) + 'px');
      spark.style.setProperty('--dy', (Math.sin(angle) * dist).toFixed(1) + 'px');
      spark.style.setProperty('--spark-color', SPARK_COLORS[i % SPARK_COLORS.length]);
      document.body.appendChild(spark);
      sparks.push(spark);
    }
    window.setTimeout(() => {
      ripple.remove();
      for (const spark of sparks) spark.remove();
    }, 620);
  }, { passive: true });

  document.addEventListener('pointerup', () => {
    if (aura) aura.classList.remove('is-down');
  }, { passive: true });

  /* ---------- 5. 滚动视口渐显 ---------- */
  let revealObserver = null;
  function setupScrollReveal() {
    if (revealObserver) {
      revealObserver.disconnect();
      revealObserver = null;
    }
    if (reducedMotion.matches || !('IntersectionObserver' in window)) return;
    const targets = document.querySelectorAll('#recent-posts .recent-post-item, #article-container .flink .flink-list-item');
    if (!targets.length) return;

    revealObserver = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.remove('reveal-pending');
        entry.target.classList.add('reveal-done');
        revealObserver.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -30px 0px', threshold: 0.06 });

    for (const el of targets) {
      const rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.96) {
        el.classList.add('reveal-pending');
        revealObserver.observe(el);
      }
    }
  }

  function syncPage() {
    highlightActiveNav();
    decorateSearchButton();
    updateReadingProgress();
    setupScrollReveal();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', syncPage);
  else syncPage();
  window.addEventListener('pjax:complete', syncPage);
})();
