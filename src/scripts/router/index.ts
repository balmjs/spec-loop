import { createRouter, createWebHistory } from 'vue-router';
import { useAuthStore } from '@/stores/auth-store';
import LoginView from '@/views/LoginView.vue';
import ExtensionConnectView from '@/views/ExtensionConnectView.vue';
import TaskBoardView from '@/views/TaskBoardView.vue';
import TaskWorkspaceView from '@/views/TaskWorkspaceView.vue';
import NotificationsView from '@/views/NotificationsView.vue';
import ProjectSettingsView from '@/views/ProjectSettingsView.vue';
import AdminSettingsView from '@/views/AdminSettingsView.vue';
import UserManagementView from '@/views/UserManagementView.vue';

// Seamless bridge for legacy /#/... links (e.g. older PageSpec v1.2.0 auth tab URLs)
if (
  typeof window !== 'undefined' &&
  window.location.pathname === '/' &&
  window.location.hash.startsWith('#/')
) {
  window.history.replaceState(null, '', window.location.hash.slice(1));
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: (to) => ({ path: '/board', query: to.query }) },
    { path: '/login', name: 'login', component: LoginView, meta: { public: true } },
    {
      path: '/auth/extension-connect',
      name: 'extension-connect',
      component: ExtensionConnectView,
      meta: { public: true },
    },
    { path: '/board', name: 'board', component: TaskBoardView },
    { path: '/notifications', name: 'notifications', component: NotificationsView },
    { path: '/tasks/:id', name: 'task-workspace', component: TaskWorkspaceView },
    { path: '/projects/:projectId/settings', name: 'project-settings', component: ProjectSettingsView },
    { path: '/users', name: 'users', component: UserManagementView },
    { path: '/admin', name: 'admin', component: AdminSettingsView },
    { path: '/:pathMatch(.*)*', redirect: '/board' },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.initialized) {
    await auth.fetchMe();
  }
  if (!to.meta.public && !auth.isAuthenticated) {
    return { path: '/login', query: { redirect: to.fullPath } };
  }
  if (to.path === '/login' && auth.isAuthenticated && Object.keys(to.query).length === 0) {
    return '/board';
  }
  return true;
});
