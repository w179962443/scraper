import { defineConfig } from 'wxt';
import { SITE } from './lib/site-config';

export default defineConfig({
  manifestVersion: 3,
  manifest: {
    name: SITE.extensionName,
    description: SITE.description,
    minimum_chrome_version: '116',
    permissions: ['contextMenus', 'downloads', 'offscreen', 'storage'],
    host_permissions: [...SITE.matches],
    action: { default_title: SITE.batchContextMenuTitle },
    icons: {
      16: '/icon-16.png',
      32: '/icon-32.png',
      48: '/icon-48.png',
      128: '/icon-128.png',
    },
  },
});
