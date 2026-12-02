import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { router } from './router/index';
import activeWebPlugin from '@/plugin/active-web-plugin';
import { registerPluginMessages } from '@/utils/i18n';
import { registerApiHeaderProvider } from '@/apis/specloop-api';
import { installViewportZoomLock } from '@/utils/viewport-lock';

installViewportZoomLock();

// Conditionally polyfill Popover API only when unsupported (modern-web-guidance)
if (typeof HTMLElement !== 'undefined' && !Object.hasOwn(HTMLElement.prototype, 'popover')) {
  // Progressive enhancement fallback: CSS still displays open toasts cleanly
  document.documentElement.dataset.popoverFallback = '1';
}

if (activeWebPlugin.messages) {
  registerPluginMessages(activeWebPlugin.messages);
}
if (activeWebPlugin.getRequestHeaders) {
  registerApiHeaderProvider(activeWebPlugin.getRequestHeaders);
}

const app = createApp(App);
const pinia = createPinia();
app.use(pinia);
app.use(router);
activeWebPlugin.setup?.({ router });
app.mount('#app');
