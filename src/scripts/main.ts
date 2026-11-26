import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import { router } from './router/index';

// Conditionally polyfill Popover API only when unsupported (modern-web-guidance)
if (typeof HTMLElement !== 'undefined' && !Object.hasOwn(HTMLElement.prototype, 'popover')) {
  // Progressive enhancement fallback: CSS still displays open toasts cleanly
  document.documentElement.dataset.popoverFallback = '1';
}

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.mount('#app');
