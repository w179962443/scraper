function normalizeText(value) {
  return (value || '').replace(/\s+/g, ' ').trim();
}

function textOf(root, selector) {
  return normalizeText(root.querySelector(selector)?.textContent);
}

function absoluteUrl(raw, base) {
  try {
    return new URL(raw, base).href;
  } catch {
    return raw || '';
  }
}

function extractCurrentPage() {
  const url = new URL(location.href);
  const items = Array.from(document.querySelectorAll('[data-scrape-item], article'));
  let pageType = 'generic-page';
  let records;

  if (items.length > 0) {
    pageType = 'list';
    records = items.map((item, index) => ({
      index: index + 1,
      id: item.getAttribute('data-id') || item.getAttribute('data-product-id') || '',
      title: textOf(item, '[data-field="title"], h2, h3, .title'),
      priceText: textOf(item, '[data-field="price"], .price'),
      link: absoluteUrl(item.querySelector('a[href]')?.getAttribute('href') || '', url.href),
      text: normalizeText(item.innerText || item.textContent).slice(0, 2000),
    }));
  } else {
    const main = document.querySelector('main, article, [role="main"]') || document.body;
    records = [{
      title: normalizeText(document.title),
      heading: textOf(document, 'h1'),
      url: url.href,
      visibleText: normalizeText(main?.innerText || main?.textContent).slice(0, 100000),
    }];
  }

  return {
    schemaVersion: 1,
    site: 'example-com',
    pageType,
    sourceUrl: url.href,
    sourceTitle: normalizeText(document.title),
    extractedAt: new Date().toISOString(),
    records,
    summary: { recordCount: records.length },
  };
}

function showNotice(text, level) {
  document.getElementById('__plain_scraper_notice__')?.remove();
  const notice = document.createElement('div');
  notice.id = '__plain_scraper_notice__';
  notice.textContent = text;
  notice.style.cssText = [
    'position:fixed',
    'z-index:2147483647',
    'right:20px',
    'top:20px',
    'max-width:420px',
    'padding:12px 16px',
    'border-radius:8px',
    'font:14px/1.5 system-ui,sans-serif',
    'box-shadow:0 8px 28px rgba(0,0,0,.24)',
    'color:#fff',
    `background:${level === 'error' ? '#b42318' : level === 'success' ? '#067647' : '#344054'}`,
  ].join(';');
  document.documentElement.append(notice);
  setTimeout(() => notice.remove(), level === 'error' ? 8000 : 4000);
}

chrome.runtime.onMessage.addListener((message) => {
  // 未命中的消息同步返回 undefined，避免抢占 Offscreen 的响应。
  if (message.type === 'SHOW_NOTICE') {
    showNotice(message.text, message.level);
    return undefined;
  }
  if (message.type !== 'EXTRACT_CURRENT_PAGE') return undefined;

  return Promise.resolve().then(() => {
    try {
      showNotice('正在提取当前页面…', 'info');
      return { ok: true, dataset: extractCurrentPage() };
    } catch (error) {
      const text = error instanceof Error ? error.message : '提取失败。';
      showNotice(text, 'error');
      return { ok: false, error: text };
    }
  });
});
