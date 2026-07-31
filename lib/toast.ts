export function showToast(
  text: string,
  level: 'success' | 'error' | 'info',
): void {
  const previous = document.getElementById('__domain_scraper_notice__');
  previous?.remove();

  const host = document.createElement('div');
  host.id = '__domain_scraper_notice__';
  host.style.position = 'fixed';
  host.style.zIndex = '2147483647';
  host.style.right = '20px';
  host.style.top = '20px';

  const shadow = host.attachShadow({ mode: 'closed' });
  const notice = document.createElement('div');
  notice.textContent = text;
  notice.setAttribute('role', 'status');
  notice.style.cssText = [
    'max-width: 420px',
    'padding: 12px 16px',
    'border-radius: 8px',
    'font: 14px/1.5 system-ui, sans-serif',
    'box-shadow: 0 8px 28px rgba(0,0,0,.24)',
    'color: #fff',
    `background: ${level === 'error' ? '#b42318' : level === 'success' ? '#067647' : '#344054'}`,
  ].join(';');

  shadow.append(notice);
  document.documentElement.append(host);
  window.setTimeout(() => host.remove(), level === 'error' ? 8_000 : 4_000);
}
