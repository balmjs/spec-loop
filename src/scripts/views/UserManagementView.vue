<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import {
  Users,
  UserPlus,
  Upload,
  Download,
  Search,
  Pencil,
  Ban,
  RotateCcw,
  Trash2,
  Shield,
  Lock,
  AlertTriangle,
  FileSpreadsheet,
  ArrowLeft,
  Check,
  X,
} from 'lucide-vue-next';
import { apiFetch } from '@/apis/specloop-api';
import { useAuthStore } from '@/stores/auth-store';
import type { ProjectRole } from '@/stores/project-store';
import { t, currentLocale, formatDateTime } from '@/utils/i18n';

interface ManagedUser {
  id: string;
  email: string;
  displayName: string;
  department: string;
  defaultRoles: ProjectRole[];
  memberType: 'internal' | 'external';
  isAllowlisted: boolean;
  isSystemAdmin: boolean;
  isEnvAdmin: boolean;
  isEnvAllowlisted: boolean;
  isDisabled: boolean;
  disabledAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  projectCount: number;
  canHardDelete: boolean;
}

interface DirectorySummary {
  total: number;
  active: number;
  disabled: number;
  internal: number;
  external: number;
  admins: number;
}

interface UsersListResponse {
  ok: boolean;
  summary: DirectorySummary;
  departments: string[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  users: ManagedUser[];
}

interface ImportPreviewRow {
  rowNumber: number;
  email: string;
  displayName: string;
  department: string;
  defaultRoles: ProjectRole[];
  memberType: 'internal' | 'external';
  action: 'create' | 'update' | 'skip' | 'error';
  reason: string;
  errors: string[];
}

interface ImportPreviewResponse {
  ok: boolean;
  conflictMode: 'skip' | 'update_non_empty';
  delimiter: string;
  hasHeader: boolean;
  summary: { total: number; create: number; update: number; skip: number; error: number };
  pluginBlockError?: string;
  rows: ImportPreviewRow[];
}

const FUNCTIONAL_ROLES: { id: ProjectRole; label: string }[] = [
  { id: 'pm', label: 'PM' },
  { id: 'designer', label: 'Designer / UI' },
  { id: 'dev', label: 'DEV' },
  { id: 'qa', label: 'QA' },
];

const auth = useAuthStore();

const loading = ref(false);
const errorMsg = ref('');
const notice = ref('');

const summary = ref<DirectorySummary>({
  total: 0,
  active: 0,
  disabled: 0,
  internal: 0,
  external: 0,
  admins: 0,
});
const departments = ref<string[]>([]);
const users = ref<ManagedUser[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 25;
const totalPages = ref(1);

// Filters
const searchQuery = ref('');
const filterDept = ref('all');
const filterMemberType = ref<'all' | 'internal' | 'external'>('all');
const filterRole = ref<'all' | ProjectRole>('all');
const filterStatus = ref<'all' | 'active' | 'disabled'>('all');
const filterAdminOnly = ref(false);
let searchTimer: ReturnType<typeof setTimeout> | null = null;

const hasActiveFilters = computed(
  () =>
    Boolean(searchQuery.value.trim()) ||
    filterDept.value !== 'all' ||
    filterMemberType.value !== 'all' ||
    filterRole.value !== 'all' ||
    filterStatus.value !== 'all' ||
    filterAdminOnly.value
);

// Add / Edit Modal
const userDialogRef = ref<HTMLDialogElement | null>(null);
const emailInputRef = ref<HTMLInputElement | null>(null);
const nameInputRef = ref<HTMLInputElement | null>(null);
const editingUser = ref<ManagedUser | null>(null);
const formEmail = ref('');
const formDisplayName = ref('');
const formDepartment = ref('');
const formDefaultRoles = ref<ProjectRole[]>([]);
const formMemberType = ref<'internal' | 'external'>('internal');
const formIsSystemAdmin = ref(false);
const formSubmitting = ref(false);
const formError = ref('');

const isCurrentEnvAdmin = computed(() => Boolean(auth.user?.isEnvAdmin));
const isEditingSelf = computed(() =>
  Boolean(editingUser.value && auth.user && editingUser.value.id === auth.user.id)
);
const isEditingEnvAdmin = computed(() => Boolean(editingUser.value?.isEnvAdmin));

function isSelfUser(u: ManagedUser): boolean {
  return Boolean(auth.user && u.id === auth.user.id);
}

function canEditUser(u: ManagedUser): boolean {
  if (u.isEnvAdmin) return isCurrentEnvAdmin.value;
  if (u.isSystemAdmin) return isCurrentEnvAdmin.value || isSelfUser(u);
  return true;
}

function canToggleStatus(u: ManagedUser): boolean {
  if (u.isEnvAdmin || isSelfUser(u)) return false;
  if (u.isSystemAdmin && !isCurrentEnvAdmin.value) return false;
  return true;
}

function canDeleteUser(u: ManagedUser): boolean {
  if (!u.canHardDelete || u.isEnvAdmin || isSelfUser(u)) return false;
  if (u.isSystemAdmin && !isCurrentEnvAdmin.value) return false;
  return true;
}

watch(formIsSystemAdmin, (val) => {
  if (val) {
    formMemberType.value = 'internal';
  }
});

// Confirmation Modal (Disable / Enable / Hard Delete)
const confirmDialogRef = ref<HTMLDialogElement | null>(null);
const confirmMode = ref<'disable' | 'enable' | 'delete'>('disable');
const confirmTarget = ref<ManagedUser | null>(null);
const confirmSubmitting = ref(false);

// Bulk Import Modal
const importDialogRef = ref<HTMLDialogElement | null>(null);
const importFileInputRef = ref<HTMLInputElement | null>(null);
const importStep = ref<'input' | 'preview'>('input');
const importRawText = ref('');
const importFileName = ref('');
const importConflictMode = ref<'skip' | 'update_non_empty'>('skip');
const importValidating = ref(false);
const importCommitting = ref(false);
const importError = ref('');
const importPreview = ref<ImportPreviewResponse | null>(null);

const importActionableCount = computed(() => {
  if (!importPreview.value) return 0;
  return importPreview.value.summary.create + importPreview.value.summary.update;
});

function buildFilterParams(includePagination = true): URLSearchParams {
  const params = new URLSearchParams();
  if (searchQuery.value.trim()) params.set('q', searchQuery.value.trim());
  if (filterDept.value !== 'all') params.set('department', filterDept.value);
  if (filterMemberType.value !== 'all') params.set('memberType', filterMemberType.value);
  if (filterRole.value !== 'all') params.set('role', filterRole.value);
  if (filterStatus.value !== 'all') params.set('status', filterStatus.value);
  if (filterAdminOnly.value) params.set('adminOnly', '1');
  if (includePagination) {
    params.set('page', String(page.value));
    params.set('pageSize', String(pageSize));
  }
  return params;
}

async function loadUsers() {
  loading.value = true;
  errorMsg.value = '';
  try {
    const qs = buildFilterParams(true).toString();
    const res = await apiFetch<UsersListResponse>(`/admin/users${qs ? `?${qs}` : ''}`);
    summary.value = res.summary;
    departments.value = res.departments || [];
    users.value = res.users || [];
    total.value = res.total;
    page.value = res.page;
    totalPages.value = res.totalPages;
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}

function scheduleSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    page.value = 1;
    void loadUsers();
  }, 220);
}

function onFilterChange() {
  page.value = 1;
  void loadUsers();
}

function resetFilters() {
  searchQuery.value = '';
  filterDept.value = 'all';
  filterMemberType.value = 'all';
  filterRole.value = 'all';
  filterStatus.value = 'all';
  filterAdminOnly.value = false;
  page.value = 1;
  void loadUsers();
}

function applyQuickKpi(preset: 'all' | 'active' | 'internal' | 'external' | 'admins' | 'disabled') {
  filterDept.value = 'all';
  filterRole.value = 'all';
  filterMemberType.value = 'all';
  filterStatus.value = 'all';
  filterAdminOnly.value = false;

  if (preset === 'active') filterStatus.value = 'active';
  else if (preset === 'disabled') filterStatus.value = 'disabled';
  else if (preset === 'internal') filterMemberType.value = 'internal';
  else if (preset === 'external') filterMemberType.value = 'external';
  else if (preset === 'admins') filterAdminOnly.value = true;

  page.value = 1;
  void loadUsers();
}

function isKpiActive(preset: 'all' | 'active' | 'internal' | 'external' | 'admins' | 'disabled'): boolean {
  if (preset === 'all') {
    return (
      filterStatus.value === 'all' &&
      filterMemberType.value === 'all' &&
      !filterAdminOnly.value
    );
  }
  if (preset === 'active') return filterStatus.value === 'active' && !filterAdminOnly.value;
  if (preset === 'disabled') return filterStatus.value === 'disabled';
  if (preset === 'internal') return filterMemberType.value === 'internal' && !filterAdminOnly.value;
  if (preset === 'external') return filterMemberType.value === 'external';
  return filterAdminOnly.value;
}

function goPage(nextPage: number) {
  if (nextPage < 1 || nextPage > totalPages.value || nextPage === page.value) return;
  page.value = nextPage;
  void loadUsers();
}

function toggleFormRole(role: ProjectRole) {
  const idx = formDefaultRoles.value.indexOf(role);
  if (idx >= 0) {
    formDefaultRoles.value.splice(idx, 1);
  } else {
    formDefaultRoles.value.push(role);
  }
}

async function openAddModal() {
  editingUser.value = null;
  formEmail.value = '';
  formDisplayName.value = '';
  formDepartment.value = '';
  formDefaultRoles.value = [];
  formMemberType.value = 'internal';
  formIsSystemAdmin.value = false;
  formError.value = '';
  userDialogRef.value?.showModal();
  await nextTick();
  emailInputRef.value?.focus();
}

async function openEditModal(u: ManagedUser) {
  editingUser.value = u;
  formEmail.value = u.email;
  formDisplayName.value = u.displayName;
  formDepartment.value = u.department;
  formDefaultRoles.value = [...u.defaultRoles];
  formMemberType.value = u.memberType;
  formIsSystemAdmin.value = u.isSystemAdmin;
  formError.value = '';
  userDialogRef.value?.showModal();
  await nextTick();
  nameInputRef.value?.focus();
}

function closeUserDialog() {
  if (userDialogRef.value) {
    userDialogRef.value.returnValue = '';
    if (userDialogRef.value.open) {
      userDialogRef.value.close();
    }
  }
}

async function submitUserForm() {
  formError.value = '';
  formSubmitting.value = true;
  try {
    if (editingUser.value) {
      const target = editingUser.value;
      const patchBody: Record<string, any> = {
        displayName: formDisplayName.value.trim(),
        department: formDepartment.value.trim(),
        defaultRoles: formDefaultRoles.value,
      };
      if (!target.isEnvAdmin) {
        patchBody.memberType = formMemberType.value;
      }
      if (isCurrentEnvAdmin.value && !target.isEnvAdmin && !isEditingSelf.value) {
        patchBody.isSystemAdmin = formIsSystemAdmin.value;
      }
      await apiFetch(`/admin/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: patchBody,
      });
      notice.value = t('usersNoticeUpdated')(target.email);
    } else {
      const email = formEmail.value.trim().toLowerCase();
      await apiFetch('/admin/users', {
        method: 'POST',
        body: {
          email,
          displayName: formDisplayName.value.trim(),
          department: formDepartment.value.trim(),
          defaultRoles: formDefaultRoles.value,
          memberType: formMemberType.value,
          isSystemAdmin: isCurrentEnvAdmin.value ? formIsSystemAdmin.value : false,
        },
      });
      notice.value = t('usersNoticeCreated')(email);
    }
    closeUserDialog();
    await loadUsers();
  } catch (err: any) {
    formError.value = err?.message || String(err);
  } finally {
    formSubmitting.value = false;
  }
}

function openConfirmDialog(mode: 'disable' | 'enable' | 'delete', target: ManagedUser) {
  confirmMode.value = mode;
  confirmTarget.value = target;
  confirmDialogRef.value?.showModal();
}

function closeConfirmDialog() {
  if (confirmDialogRef.value) {
    confirmDialogRef.value.returnValue = '';
    if (confirmDialogRef.value.open) {
      confirmDialogRef.value.close();
    }
  }
}

async function executeConfirmAction() {
  const target = confirmTarget.value;
  if (!target) return;
  confirmSubmitting.value = true;
  errorMsg.value = '';
  notice.value = '';
  try {
    if (confirmMode.value === 'delete') {
      await apiFetch(`/admin/users/${encodeURIComponent(target.id)}`, { method: 'DELETE' });
      notice.value = t('usersNoticeDeleted')(target.email);
    } else {
      const nextDisabled = confirmMode.value === 'disable';
      await apiFetch(`/admin/users/${encodeURIComponent(target.id)}`, {
        method: 'PATCH',
        body: { isDisabled: nextDisabled },
      });
      notice.value = nextDisabled
        ? t('usersNoticeDisabled')(target.email)
        : t('usersNoticeEnabled')(target.email);
    }
    closeConfirmDialog();
    await loadUsers();
  } catch (err: any) {
    closeConfirmDialog();
    errorMsg.value = err?.message || String(err);
  } finally {
    confirmSubmitting.value = false;
  }
}

function openImportModal() {
  importStep.value = 'input';
  importRawText.value = '';
  importFileName.value = '';
  importConflictMode.value = 'skip';
  importError.value = '';
  importPreview.value = null;
  if (importFileInputRef.value) importFileInputRef.value.value = '';
  importDialogRef.value?.showModal();
}

function closeImportDialog() {
  if (importDialogRef.value) {
    importDialogRef.value.returnValue = '';
    if (importDialogRef.value.open) {
      importDialogRef.value.close();
    }
  }
}

async function handleImportFileSelected(ev: Event) {
  const input = ev.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  importError.value = '';
  importFileName.value = file.name;
  try {
    importRawText.value = await file.text();
  } catch (err: any) {
    importError.value = err?.message || String(err);
  }
}

async function runImportPreview() {
  importError.value = '';
  if (!importRawText.value.trim()) {
    importError.value = t('usersImportStepInputDesc');
    return;
  }
  importValidating.value = true;
  try {
    const res = await apiFetch<ImportPreviewResponse>('/admin/users/import/preview', {
      method: 'POST',
      body: {
        rawText: importRawText.value,
        conflictMode: importConflictMode.value,
      },
    });
    importPreview.value = res;
    importStep.value = 'preview';
  } catch (err: any) {
    importError.value = err?.message || String(err);
  } finally {
    importValidating.value = false;
  }
}

async function onPreviewConflictModeChange(mode: 'skip' | 'update_non_empty') {
  if (importConflictMode.value === mode) return;
  importConflictMode.value = mode;
  await runImportPreview();
}

async function commitImport() {
  if (!importPreview.value || importActionableCount.value === 0) return;
  importError.value = '';
  importCommitting.value = true;
  try {
    const res = await apiFetch<{
      ok: boolean;
      created: number;
      updated: number;
      skipped: number;
      failed: number;
    }>('/admin/users/import/commit', {
      method: 'POST',
      body: {
        rawText: importRawText.value,
        conflictMode: importConflictMode.value,
      },
    });
    notice.value = t('usersImportNoticeDone')(res.created, res.updated, res.skipped);
    closeImportDialog();
    await loadUsers();
  } catch (err: any) {
    importError.value = err?.message || String(err);
  } finally {
    importCommitting.value = false;
  }
}

async function triggerCsvDownload(apiPath: string, fallbackFileName: string) {
  errorMsg.value = '';
  try {
    const resp = await fetch(`/api/v1${apiPath}`, { credentials: 'include' });
    if (!resp.ok) {
      const text = await resp.text();
      let msg = `HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(text);
        if (parsed?.error) msg = parsed.error;
      } catch {
        // ignore
      }
      throw new Error(msg);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  }
}

function downloadTemplate() {
  void triggerCsvDownload(
    `/admin/users/template?locale=${encodeURIComponent(currentLocale.value)}`,
    'specloop-users-template.csv'
  );
}

function exportCsv() {
  const qs = buildFilterParams(false).toString();
  void triggerCsvDownload(
    `/admin/users/export${qs ? `?${qs}` : ''}`,
    'specloop-users-export.csv'
  );
}

function previewActionLabel(action: ImportPreviewRow['action']): string {
  if (action === 'create') return t('usersImportActionCreate');
  if (action === 'update') return t('usersImportActionUpdate');
  if (action === 'skip') return t('usersImportActionSkip');
  return t('usersImportActionError');
}

onMounted(() => {
  void loadUsers();
});

onUnmounted(() => {
  if (searchTimer) clearTimeout(searchTimer);
});
</script>

<template>
  <main class="sl-main">
    <div class="sl-page-header">
      <div>
        <h1 class="sl-page-header__title sl-users-heading">
          <Users :size="20" aria-hidden="true" />
          <span>{{ t('usersTitle') }}</span>
        </h1>
        <p class="sl-page-header__desc">{{ t('usersSubtitle') }}</p>
      </div>

      <div class="sl-users-header-actions">
        <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="exportCsv">
          <Download :size="14" aria-hidden="true" />
          <span>{{ t('usersExportBtn') }}</span>
        </button>
        <button type="button" class="sl-btn sl-btn--secondary sl-btn--sm" @click="openImportModal">
          <Upload :size="14" aria-hidden="true" />
          <span>{{ t('usersImportBtn') }}</span>
        </button>
        <button type="button" class="sl-btn sl-btn--primary sl-btn--sm" @click="openAddModal">
          <UserPlus :size="14" aria-hidden="true" />
          <span>{{ t('usersAddBtn') }}</span>
        </button>
      </div>
    </div>

    <div v-if="errorMsg" class="sl-alert sl-alert--error">{{ errorMsg }}</div>
    <div v-if="notice" class="sl-alert sl-alert--success">{{ notice }}</div>

    <!-- Clickable Summary KPI Strip -->
    <div class="sl-users-kpis" role="group" :aria-label="t('usersTitle')">
      <button
        type="button"
        class="sl-users-kpi"
        :class="{ 'is-active': isKpiActive('all') }"
        @click="applyQuickKpi('all')"
      >
        <span class="sl-users-kpi__num">{{ summary.total }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatTotal') }}</span>
      </button>
      <button
        type="button"
        class="sl-users-kpi sl-users-kpi--success"
        :class="{ 'is-active': isKpiActive('active') }"
        @click="applyQuickKpi('active')"
      >
        <span class="sl-users-kpi__num">{{ summary.active }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatActive') }}</span>
      </button>
      <button
        type="button"
        class="sl-users-kpi"
        :class="{ 'is-active': isKpiActive('internal') }"
        @click="applyQuickKpi('internal')"
      >
        <span class="sl-users-kpi__num">{{ summary.internal }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatInternal') }}</span>
      </button>
      <button
        type="button"
        class="sl-users-kpi"
        :class="{ 'is-active': isKpiActive('external') }"
        @click="applyQuickKpi('external')"
      >
        <span class="sl-users-kpi__num">{{ summary.external }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatExternal') }}</span>
      </button>
      <button
        type="button"
        class="sl-users-kpi sl-users-kpi--primary"
        :class="{ 'is-active': isKpiActive('admins') }"
        @click="applyQuickKpi('admins')"
      >
        <span class="sl-users-kpi__num">{{ summary.admins }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatAdmins') }}</span>
      </button>
      <button
        type="button"
        class="sl-users-kpi sl-users-kpi--danger"
        :class="{ 'is-active': isKpiActive('disabled') }"
        @click="applyQuickKpi('disabled')"
      >
        <span class="sl-users-kpi__num">{{ summary.disabled }}</span>
        <span class="sl-users-kpi__label">{{ t('adminUsersStatDisabled') }}</span>
      </button>
    </div>

    <!-- Directory Card: Toolbar + Responsive Table + Pagination -->
    <section class="sl-card">
      <div class="sl-users-toolbar">
        <div class="sl-users-search sl-input-clearable">
          <Search :size="14" class="sl-users-search__icon" aria-hidden="true" />
          <input
            v-model="searchQuery"
            type="search"
            class="sl-input sl-users-search__input sl-input-clearable__input"
            :placeholder="t('usersSearchPlaceholder')"
            :aria-label="t('usersSearchPlaceholder')"
            @input="scheduleSearch"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="sl-input-clearable__btn"
            :title="t('clearInput')"
            :aria-label="t('clearInput')"
            @click="
              searchQuery = '';
              onFilterChange();
            "
          >
            <X :size="14" aria-hidden="true" />
          </button>
        </div>

        <select v-model="filterDept" class="sl-select sl-users-filter" @change="onFilterChange">
          <option value="all">{{ t('usersFilterDeptAll') }}</option>
          <option value="__none__">{{ t('usersFilterDeptNone') }}</option>
          <option v-for="dept in departments" :key="dept" :value="dept">{{ dept }}</option>
        </select>

        <select v-model="filterMemberType" class="sl-select sl-users-filter" @change="onFilterChange">
          <option value="all">{{ t('usersFilterTypeAll') }}</option>
          <option value="internal">{{ t('usersTypeInternal') }}</option>
          <option value="external">{{ t('usersTypeExternal') }}</option>
        </select>

        <select v-model="filterRole" class="sl-select sl-users-filter" @change="onFilterChange">
          <option value="all">{{ t('usersFilterRoleAll') }}</option>
          <option v-for="r in FUNCTIONAL_ROLES" :key="r.id" :value="r.id">{{ r.label }}</option>
        </select>

        <select v-model="filterStatus" class="sl-select sl-users-filter" @change="onFilterChange">
          <option value="all">{{ t('usersFilterStatusAll') }}</option>
          <option value="active">{{ t('usersStatusActive') }}</option>
          <option value="disabled">{{ t('usersStatusDisabled') }}</option>
        </select>

        <button
          v-if="hasActiveFilters"
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm"
          @click="resetFilters"
        >
          {{ t('usersFilterReset') }}
        </button>
      </div>

      <div v-if="loading && users.length === 0" class="sl-users-empty">
        {{ t('usersLoading') }}
      </div>

      <div v-else-if="users.length === 0" class="sl-users-empty">
        {{ t('usersEmpty') }}
      </div>

      <div
        v-else
        class="sl-table-scroll sl-users-table-wrap"
        tabindex="0"
        role="region"
        aria-labelledby="sl-users-table-caption"
      >
        <table class="sl-users-table">
          <caption id="sl-users-table-caption" class="sl-sr-only">
            {{ t('usersTableCaption') }}
          </caption>
          <thead>
            <tr>
              <th scope="col">{{ t('usersColUser') }}</th>
              <th scope="col">{{ t('usersColDepartment') }}</th>
              <th scope="col">{{ t('usersColRoles') }}</th>
              <th scope="col">{{ t('usersColAccess') }}</th>
              <th scope="col">{{ t('usersColActivity') }}</th>
              <th scope="col" class="sl-users-table__actions-col">{{ t('usersColActions') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="u in users" :key="u.id" :class="{ 'is-disabled': u.isDisabled }">
              <th scope="row" class="sl-users-table__user">
                <div class="sl-users-cell-name">
                  <span class="sl-users-cell-name__text">{{ u.displayName }}</span>
                  <span v-if="auth.user && u.id === auth.user.id" class="sl-badge sl-badge--info">
                    {{ t('usersYouBadge') }}
                  </span>
                  <span v-if="u.isEnvAdmin" class="sl-badge sl-badge--warning">
                    {{ t('usersEnvLockedBadge') }}
                  </span>
                </div>
                <div class="sl-users-cell-email">{{ u.email }}</div>
              </th>

              <td :data-label="t('usersColDepartment')">
                <span v-if="u.department" class="sl-users-dept">{{ u.department }}</span>
                <span v-else class="sl-users-muted">—</span>
              </td>

              <td :data-label="t('usersColRoles')">
                <div v-if="u.defaultRoles.length" class="sl-users-roles">
                  <span v-for="r in u.defaultRoles" :key="r" class="sl-ac__role">
                    {{ r.toUpperCase() }}
                  </span>
                </div>
                <span v-else class="sl-users-muted">—</span>
              </td>

              <td :data-label="t('usersColAccess')">
                <div class="sl-users-badges">
                  <span
                    class="sl-badge"
                    :class="u.memberType === 'internal' ? 'sl-badge--success' : 'sl-badge--muted'"
                  >
                    {{ u.memberType === 'internal' ? t('usersTypeInternalShort') : t('usersTypeExternalShort') }}
                  </span>
                  <span v-if="u.isSystemAdmin" class="sl-badge sl-badge--primary">
                    <Shield :size="11" aria-hidden="true" />
                    <span>{{ t('adminBadge') }}</span>
                  </span>
                </div>
              </td>

              <td :data-label="t('usersColActivity')">
                <div class="sl-users-activity">
                  <span
                    class="sl-badge"
                    :class="u.isDisabled ? 'sl-badge--danger' : 'sl-badge--success'"
                  >
                    {{ u.isDisabled ? t('usersStatusDisabled') : t('usersStatusActive') }}
                  </span>
                  <span class="sl-users-activity__meta">
                    {{ u.lastLoginAt ? formatDateTime(u.lastLoginAt) : t('usersNeverLoggedIn') }}
                    · {{ t('usersProjectsCount')(u.projectCount) }}
                  </span>
                </div>
              </td>

              <td class="sl-users-table__actions" :data-label="t('usersColActions')">
                <div class="sl-users-action-group">
                  <button
                    v-if="canEditUser(u)"
                    type="button"
                    class="sl-btn sl-btn--secondary sl-btn--sm"
                    @click="openEditModal(u)"
                  >
                    <Pencil :size="13" aria-hidden="true" />
                    <span>{{ t('usersActionEdit') }}</span>
                  </button>

                  <template v-if="canToggleStatus(u)">
                    <button
                      v-if="!u.isDisabled"
                      type="button"
                      class="sl-btn sl-btn--ghost sl-btn--sm sl-users-btn-danger"
                      @click="openConfirmDialog('disable', u)"
                    >
                      <Ban :size="13" aria-hidden="true" />
                      <span>{{ t('usersActionDisable') }}</span>
                    </button>

                    <button
                      v-else
                      type="button"
                      class="sl-btn sl-btn--secondary sl-btn--sm"
                      @click="openConfirmDialog('enable', u)"
                    >
                      <RotateCcw :size="13" aria-hidden="true" />
                      <span>{{ t('usersActionEnable') }}</span>
                    </button>
                  </template>

                  <span
                    v-else-if="u.isEnvAdmin || (u.isSystemAdmin && !isCurrentEnvAdmin && !isSelfUser(u))"
                    class="sl-users-locked-tag"
                    :title="u.isEnvAdmin ? t('usersFieldAdminEnvLockedHint') : t('usersFieldAdminRootOnlyHint')"
                  >
                    <Lock :size="12" aria-hidden="true" />
                    <span>{{ t('usersProtectedTag') }}</span>
                  </span>

                  <button
                    v-if="canDeleteUser(u)"
                    type="button"
                    class="sl-btn sl-btn--ghost sl-btn--sm sl-users-btn-danger"
                    :title="t('usersActionDeleteTitle')"
                    :aria-label="t('usersActionDelete')"
                    @click="openConfirmDialog('delete', u)"
                  >
                    <Trash2 :size="13" aria-hidden="true" />
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="total > 0" class="sl-users-pagination">
        <span class="sl-users-pagination__info">
          {{ t('usersPaginationSummary')(total, page, totalPages) }}
        </span>
        <div class="sl-users-pagination__controls">
          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :disabled="page <= 1"
            @click="goPage(page - 1)"
          >
            {{ t('usersPrevPage') }}
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--secondary sl-btn--sm"
            :disabled="page >= totalPages"
            @click="goPage(page + 1)"
          >
            {{ t('usersNextPage') }}
          </button>
        </div>
      </div>
    </section>

    <!-- Native <dialog> 1: Add / Edit User -->
    <dialog
      ref="userDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-user-form-title"
      @close="closeUserDialog"
    >
      <form @submit.prevent="submitUserForm">
        <div class="sl-dialog__header">
          <h2 id="sl-user-form-title">
            {{ editingUser ? t('usersModalEditTitle') : t('usersModalAddTitle') }}
          </h2>
          <button
            type="button"
            class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
            :aria-label="t('close')"
            @click="closeUserDialog"
          >
            <X :size="18" aria-hidden="true" />
          </button>
        </div>

        <div class="sl-dialog__body">
          <div v-if="formError" class="sl-alert sl-alert--error">{{ formError }}</div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-user-email">{{ t('usersFieldEmail') }}</label>
            <input
              id="sl-user-email"
              ref="emailInputRef"
              v-model="formEmail"
              type="email"
              class="sl-input"
              required
              :disabled="Boolean(editingUser)"
              :placeholder="t('usersFieldEmailPlaceholder')"
            />
            <p v-if="!editingUser" class="sl-field__hint">{{ t('usersFieldEmailHint') }}</p>
          </div>

          <div class="sl-im-row-2">
            <div class="sl-field">
              <label class="sl-field__label" for="sl-user-name">{{ t('usersFieldName') }}</label>
              <input
                id="sl-user-name"
                ref="nameInputRef"
                v-model="formDisplayName"
                type="text"
                class="sl-input"
                maxlength="80"
                :required="Boolean(editingUser)"
                :placeholder="t('usersFieldNamePlaceholder')"
              />
            </div>

            <div class="sl-field">
              <label class="sl-field__label" for="sl-user-dept">{{ t('usersFieldDepartment') }}</label>
              <input
                id="sl-user-dept"
                v-model="formDepartment"
                type="text"
                class="sl-input"
                maxlength="80"
                list="sl-users-dept-datalist"
                :placeholder="t('usersFieldDepartmentPlaceholder')"
              />
              <datalist id="sl-users-dept-datalist">
                <option v-for="dept in departments" :key="dept" :value="dept" />
              </datalist>
            </div>
          </div>

          <div class="sl-field">
            <span class="sl-field__label">{{ t('usersFieldDefaultRoles') }}</span>
            <div class="sl-users-role-picker">
              <label
                v-for="r in FUNCTIONAL_ROLES"
                :key="r.id"
                class="sl-role-chip"
                :class="{ 'sl-role-chip--active': formDefaultRoles.includes(r.id) }"
              >
                <input
                  type="checkbox"
                  :checked="formDefaultRoles.includes(r.id)"
                  @change="toggleFormRole(r.id)"
                />
                <span>{{ r.label }}</span>
              </label>
            </div>
            <p class="sl-field__hint">{{ t('usersFieldDefaultRolesHint') }}</p>
          </div>

          <div class="sl-field">
            <span class="sl-field__label">{{ t('usersFieldMemberType') }}</span>
            <div class="sl-users-radio-row">
              <label
                class="sl-role-chip"
                :class="{ 'sl-role-chip--active': formMemberType === 'internal' }"
              >
                <input
                  v-model="formMemberType"
                  type="radio"
                  value="internal"
                  :disabled="formIsSystemAdmin || isEditingEnvAdmin"
                />
                <span>{{ t('usersTypeInternal') }}</span>
              </label>
              <label
                class="sl-role-chip"
                :class="{ 'sl-role-chip--active': formMemberType === 'external' }"
              >
                <input
                  v-model="formMemberType"
                  type="radio"
                  value="external"
                  :disabled="formIsSystemAdmin || isEditingEnvAdmin"
                />
                <span>{{ t('usersTypeExternal') }}</span>
              </label>
            </div>
            <p class="sl-field__hint">{{ t('usersFieldMemberTypeHint') }}</p>
          </div>

          <div class="sl-field" style="margin-bottom: 0">
            <label
              class="sl-role-chip"
              :class="{ 'sl-role-chip--active': formIsSystemAdmin }"
            >
              <input
                v-model="formIsSystemAdmin"
                type="checkbox"
                :disabled="!isCurrentEnvAdmin || isEditingEnvAdmin || isEditingSelf"
              />
              <span>{{ t('usersFieldSystemAdmin') }}</span>
            </label>
            <p v-if="isEditingEnvAdmin" class="sl-field__hint">
              {{ t('usersFieldAdminEnvLockedHint') }}
            </p>
            <p v-else-if="!isCurrentEnvAdmin" class="sl-field__hint">
              {{ t('usersFieldAdminRootOnlyHint') }}
            </p>
            <p v-else-if="isEditingSelf" class="sl-field__hint">
              {{ t('usersFieldAdminSelfHint') }}
            </p>
          </div>
        </div>

        <div class="sl-dialog__footer">
          <button type="button" class="sl-btn sl-btn--secondary" @click="closeUserDialog">
            {{ t('cancel') }}
          </button>
          <button type="submit" class="sl-btn sl-btn--primary" :disabled="formSubmitting">
            <Check :size="14" aria-hidden="true" />
            <span>{{ formSubmitting ? t('saving') : t('save') }}</span>
          </button>
        </div>
      </form>
    </dialog>

    <!-- Native <dialog> 2: Bulk Roster CSV / TSV Import -->
    <dialog
      ref="importDialogRef"
      class="sl-dialog sl-dialog--wide"
      aria-labelledby="sl-import-modal-title"
      @close="closeImportDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-import-modal-title" class="sl-users-dialog-heading">
          <FileSpreadsheet :size="18" aria-hidden="true" />
          <span>{{ t('usersImportModalTitle') }}</span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeImportDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>

      <div class="sl-dialog__body">
        <div v-if="importError" class="sl-alert sl-alert--error">{{ importError }}</div>

        <!-- Step 1: Upload or Paste -->
        <template v-if="importStep === 'input'">
          <p class="sl-users-import-desc">{{ t('usersImportStepInputDesc') }}</p>

          <div class="sl-users-import-actions-row">
            <button
              type="button"
              class="sl-btn sl-btn--secondary sl-btn--sm"
              @click="downloadTemplate"
            >
              <Download :size="14" aria-hidden="true" />
              <span>{{ t('usersImportDownloadTemplate') }}</span>
            </button>

            <label class="sl-btn sl-btn--secondary sl-btn--sm sl-users-file-btn">
              <Upload :size="14" aria-hidden="true" />
              <span>{{ importFileName || t('usersImportChooseFile') }}</span>
              <input
                ref="importFileInputRef"
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                class="sl-sr-only"
                @change="handleImportFileSelected"
              />
            </label>
          </div>

          <div class="sl-field">
            <label class="sl-field__label" for="sl-import-textarea">
              {{ t('usersImportPasteLabel') }}
            </label>
            <textarea
              id="sl-import-textarea"
              v-model="importRawText"
              class="sl-textarea sl-users-import-textarea"
              rows="8"
              autofocus
              :placeholder="t('usersImportPastePlaceholder')"
            />
          </div>

          <div class="sl-field">
            <span class="sl-field__label">{{ t('usersImportConflictLabel') }}</span>
            <div class="sl-users-conflict-options">
              <label class="sl-users-conflict-opt" :class="{ 'is-active': importConflictMode === 'skip' }">
                <input v-model="importConflictMode" type="radio" value="skip" />
                <span>{{ t('usersImportConflictSkip') }}</span>
              </label>
              <label
                class="sl-users-conflict-opt"
                :class="{ 'is-active': importConflictMode === 'update_non_empty' }"
              >
                <input v-model="importConflictMode" type="radio" value="update_non_empty" />
                <span>{{ t('usersImportConflictUpdate') }}</span>
              </label>
            </div>
          </div>

          <div class="sl-users-guardrail">
            {{ t('usersImportGuardrailNote') }}
          </div>
        </template>

        <!-- Step 2: Validation Preview -->
        <template v-else-if="importPreview">
          <div class="sl-users-preview-summary">
            <span class="sl-badge sl-badge--muted">
              {{ t('usersImportStatTotal') }}: {{ importPreview.summary.total }}
            </span>
            <span class="sl-badge sl-badge--success">
              {{ t('usersImportStatCreate') }}: {{ importPreview.summary.create }}
            </span>
            <span class="sl-badge sl-badge--primary">
              {{ t('usersImportStatUpdate') }}: {{ importPreview.summary.update }}
            </span>
            <span class="sl-badge sl-badge--muted">
              {{ t('usersImportStatSkip') }}: {{ importPreview.summary.skip }}
            </span>
            <span
              v-if="importPreview.summary.error > 0"
              class="sl-badge sl-badge--danger"
            >
              {{ t('usersImportStatError') }}: {{ importPreview.summary.error }}
            </span>
          </div>

          <div class="sl-users-conflict-options sl-users-conflict-options--inline">
            <label class="sl-users-conflict-opt" :class="{ 'is-active': importConflictMode === 'skip' }">
              <input
                type="radio"
                :checked="importConflictMode === 'skip'"
                :disabled="importValidating"
                @change="onPreviewConflictModeChange('skip')"
              />
              <span>{{ t('usersImportConflictSkip') }}</span>
            </label>
            <label
              class="sl-users-conflict-opt"
              :class="{ 'is-active': importConflictMode === 'update_non_empty' }"
            >
              <input
                type="radio"
                :checked="importConflictMode === 'update_non_empty'"
                :disabled="importValidating"
                @change="onPreviewConflictModeChange('update_non_empty')"
              />
              <span>{{ t('usersImportConflictUpdate') }}</span>
            </label>
          </div>

          <div v-if="importPreview.pluginBlockError" class="sl-alert sl-alert--error">
            {{ importPreview.pluginBlockError }}
          </div>

          <div
            class="sl-table-scroll sl-users-preview-scroll"
            tabindex="0"
            role="region"
            :aria-label="t('usersImportPreviewAria')"
          >
            <table class="sl-users-preview-table">
              <thead>
                <tr>
                  <th scope="col">{{ t('usersImportColRow') }}</th>
                  <th scope="col">{{ t('usersImportColAction') }}</th>
                  <th scope="col">{{ t('usersColUser') }}</th>
                  <th scope="col">{{ t('usersColDepartment') }}</th>
                  <th scope="col">{{ t('usersColRoles') }}</th>
                  <th scope="col">{{ t('usersImportColReason') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="row in importPreview.rows"
                  :key="`${row.rowNumber}-${row.email}`"
                  :class="`is-${row.action}`"
                >
                  <td>{{ row.rowNumber }}</td>
                  <td>
                    <span
                      class="sl-badge"
                      :class="{
                        'sl-badge--success': row.action === 'create',
                        'sl-badge--primary': row.action === 'update',
                        'sl-badge--muted': row.action === 'skip',
                        'sl-badge--danger': row.action === 'error',
                      }"
                    >
                      {{ previewActionLabel(row.action) }}
                    </span>
                  </td>
                  <td>
                    <div class="sl-users-cell-name__text">{{ row.displayName || '—' }}</div>
                    <div class="sl-users-cell-email">{{ row.email || '—' }}</div>
                  </td>
                  <td>{{ row.department || '—' }}</td>
                  <td>
                    <span v-if="row.defaultRoles.length">{{ row.defaultRoles.join(', ').toUpperCase() }}</span>
                    <span v-else class="sl-users-muted">—</span>
                  </td>
                  <td class="sl-users-preview-reason">{{ row.reason }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>
      </div>

      <div class="sl-dialog__footer">
        <template v-if="importStep === 'input'">
          <button type="button" class="sl-btn sl-btn--secondary" @click="closeImportDialog">
            {{ t('cancel') }}
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--primary"
            :disabled="importValidating || !importRawText.trim()"
            @click="runImportPreview"
          >
            {{ importValidating ? t('usersImportValidating') : t('usersImportPreviewBtn') }}
          </button>
        </template>
        <template v-else>
          <button
            type="button"
            class="sl-btn sl-btn--secondary"
            :disabled="importCommitting"
            @click="importStep = 'input'"
          >
            <ArrowLeft :size="14" aria-hidden="true" />
            <span>{{ t('usersImportBackBtn') }}</span>
          </button>
          <button
            type="button"
            class="sl-btn sl-btn--primary"
            :disabled="
              importCommitting ||
              importValidating ||
              importActionableCount === 0 ||
              Boolean(importPreview?.pluginBlockError)
            "
            @click="commitImport"
          >
            <Check :size="14" aria-hidden="true" />
            <span>
              {{
                importCommitting
                  ? t('usersImportCommitting')
                  : t('usersImportCommitBtn')(importActionableCount)
              }}
            </span>
          </button>
        </template>
      </div>
    </dialog>

    <!-- Native <dialog> 3: Destructive / Status Confirmation -->
    <dialog
      ref="confirmDialogRef"
      class="sl-dialog"
      aria-labelledby="sl-user-confirm-title"
      @close="closeConfirmDialog"
    >
      <div class="sl-dialog__header">
        <h2 id="sl-user-confirm-title" class="sl-users-dialog-heading">
          <AlertTriangle
            :size="18"
            :class="confirmMode === 'enable' ? 'sl-users-icon-primary' : 'sl-users-icon-warn'"
            aria-hidden="true"
          />
          <span>
            {{
              confirmMode === 'delete'
                ? t('usersConfirmDeleteTitle')
                : confirmMode === 'disable'
                  ? t('usersConfirmDisableTitle')
                  : t('usersConfirmEnableTitle')
            }}
          </span>
        </h2>
        <button
          type="button"
          class="sl-btn sl-btn--ghost sl-btn--sm sl-dialog__close"
          :aria-label="t('close')"
          @click="closeConfirmDialog"
        >
          <X :size="18" aria-hidden="true" />
        </button>
      </div>
      <div class="sl-dialog__body">
        <p v-if="confirmTarget" class="sl-users-confirm-desc">
          {{
            confirmMode === 'delete'
              ? t('usersConfirmDeleteDesc')(confirmTarget.email)
              : confirmMode === 'disable'
                ? t('usersConfirmDisableDesc')(confirmTarget.email)
                : t('usersConfirmEnableDesc')(confirmTarget.email)
          }}
        </p>
      </div>
      <div class="sl-dialog__footer">
        <button
          type="button"
          class="sl-btn sl-btn--secondary"
          autofocus
          :disabled="confirmSubmitting"
          @click="closeConfirmDialog"
        >
          {{ t('cancel') }}
        </button>
        <button
          type="button"
          class="sl-btn"
          :class="confirmMode === 'enable' ? 'sl-btn--primary' : 'sl-btn--danger'"
          :disabled="confirmSubmitting"
          @click="executeConfirmAction"
        >
          {{
            confirmMode === 'delete'
              ? t('usersConfirmDeleteBtn')
              : confirmMode === 'disable'
                ? t('usersConfirmDisableBtn')
                : t('usersConfirmEnableBtn')
          }}
        </button>
      </div>
    </dialog>
  </main>
</template>
