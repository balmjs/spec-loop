/**
 * Lightweight Reactive Bilingual i18n Utility
 * Defaults to the current browser language (zh* -> zh-CN), falling back to English ('en').
 * User manual toggle persists in localStorage and overrides browser detection.
 */

import { ref } from 'vue';

export type Locale = 'en' | 'zh-CN';

const STORAGE_KEY = 'specloop_locale';

function syncDocumentLang(locale: Locale): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
}

export function resolveLocaleFromLanguage(rawLang?: string | null): Locale {
  const normalized = (rawLang || '').trim().toLowerCase();
  if (normalized.startsWith('zh')) {
    return 'zh-CN';
  }
  return 'en';
}

export function detectBrowserLocale(): Locale {
  const rawLang =
    (typeof navigator !== 'undefined' && (navigator.language || navigator.languages?.[0])) || 'en';
  return resolveLocaleFromLanguage(rawLang);
}

export function initLocale(): Locale {
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === 'zh-CN' || saved === 'en') {
        syncDocumentLang(saved);
        return saved;
      }
    }
  } catch {
    // ignore private browsing / SSR storage errors
  }
  const detected = detectBrowserLocale();
  syncDocumentLang(detected);
  return detected;
}

export const currentLocale = ref<Locale>(initLocale());

export function setLocale(locale: Locale): void {
  currentLocale.value = locale;
  syncDocumentLang(locale);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, locale);
    }
  } catch {
    // ignore storage errors
  }
}

export function toggleLocale(): void {
  setLocale(currentLocale.value === 'en' ? 'zh-CN' : 'en');
}

export function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString(currentLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US');
  } catch {
    return iso;
  }
}

export function formatDateTime(iso: string, compact = false): string {
  try {
    const loc = currentLocale.value === 'zh-CN' ? 'zh-CN' : 'en-US';
    if (compact) {
      return new Date(iso).toLocaleString(loc, {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    }
    return new Date(iso).toLocaleString(loc);
  } catch {
    return iso;
  }
}

export const messages = {
  en: {
    // Common
    close: 'Close',
    cancel: 'Cancel',
    clearInput: 'Clear',
    save: 'Save',
    saving: 'Saving...',
    copy: 'Copy',
    copied: 'Copied',
    delete: 'Delete',
    edit: 'Edit',
    refresh: 'Refresh',
    backToBoard: 'Back to Board',
    adminBadge: 'Admin',
    memberFallback: 'Member',
    langToggleLabel: '中文',
    langToggleShort: '中',
    langToggleTitle: 'Switch language to Simplified Chinese (简体中文)',

    // Topbar & Navigation
    navMainAria: 'Main navigation',
    navDrawerAria: 'Navigation menu',
    navMenuOpenAria: 'Open navigation menu',
    navMenuCloseAria: 'Close navigation menu',
    navBoard: 'Task Board',
    navNotifications: 'Notifications',
    navProjectSettings: 'Project & Roles',
    navAdmin: 'Admin Console',
    navSignOut: 'Sign Out',

    // Login & Extension Auth
    authSubtitle: 'AI-Driven Product · Design · Dev · QA · Release Closed-Loop Workspace',
    authAdminSignInToggle: 'Admin / Team Email Sign-In',
    authEmailLabel: 'Passwordless Email Sign-In',
    authEmailPlaceholder: 'name@example.com',
    authEmailHint:
      'Supports allowlisted emails, @domain wildcards, and invited project members. Sends both a 6-digit OTP and a Magic Link.',
    authSendCode: 'Send 6-Digit Sign-In Code',
    authSendingCode: 'Sending code...',
    authOtpLabel: (email: string) => `Enter the 6-digit code sent to ${email}`,
    authVerifyEnter: 'Verify & Enter Workspace',
    authVerifying: 'Verifying...',
    authChangeEmail: 'Change Email / Resend',
    authDevOtpPrefix: 'Dev Debug OTP:',
    authDevOtpHint: '(paste below to sign in instantly)',
    authErrNoEmail: 'Please enter your work or invited email address.',
    authErrNoOtp: 'Please enter the 6-digit verification code.',
    authInfoDevOtp:
      'Local dev mode generated a 6-digit OTP (printed in server console when Resend/SMTP is unconfigured).',
    authInfoOtpSent: (provider: string, email: string) =>
      `Sent a 6-digit OTP and Magic Link to ${email} via ${provider}. Please check your inbox.`,

    extTitle: 'Authorize PageSpec Extension',
    extSubtitle: 'One-click secure handshake to sync Docs, Prototypes, Design Boards & Swagger without manual API tokens',
    extNeedRealLogin:
      'Please sign in with a real email account first. You will return here automatically to complete extension authorization.',
    extGoLogin: 'Continue to Email Sign-In',
    extSignedInAs: 'Signed in as:',
    extGrantDesc:
      'Clicking below issues a scoped access token for PageSpec (spec import & QA updates only) and sends it securely back to the extension.',
    extConfirmBtn: 'Authorize PageSpec Browser Extension',
    extIssuingBtn: 'Issuing access token...',
    extAcked:
      'PageSpec received the token and connected successfully! You can close this tab and return to your doc or design tool.',
    extIssuedManual:
      'Access token issued and dispatched to PageSpec. If the extension did not detect it automatically, copy the token below.',
    extBackBoard: 'Back to SpecLoop Board',

    // Board
    boardTitle: 'Closed-Loop Delivery Board',
    boardDesc:
      'Pick a workspace to manage end-to-end tasks driven by role-routed in-app notifications.',
    boardNewProject: 'New Project',
    boardNewTask: 'New Task',
    boardModeCompliance: 'Compliance Mode',
    boardModeAgile: 'Agile Mode',
    boardMembersCount: (n: number) => `${n} members`,
    boardConfigureProject: 'Settings & Release Webhook',
    boardEmptyTitle: 'No tasks in this workspace yet',
    boardEmptyDesc: 'Click "New Task" to start an AI-powered closed-loop workflow from plain ideas.',
    boardCreateFirstTask: 'Create First Task',
    boardSkipDesignBadge: 'No UI · Skip Design',
    boardTestsProgress: (passed: number, total: number) => `QA ${passed}/${total}`,
    boardStaleBadge: (n: number) => `${n} stale`,
    boardOpenWorkspace: 'Open 5-Stage Workspace →',

    boardCreateProjectTitle: 'Create Project Workspace',
    boardProjNameLabel: 'Project Name *',
    boardProjNamePlaceholder: 'e.g. Event Portal 2026',
    boardProjModeLabel: 'Workflow Governance Mode',
    boardProjModeAgileOpt: 'Agile Mode (Small team / full-stack: any member can advance all stages)',
    boardProjModeComplianceOpt:
      'Compliance Mode (Role gates & Separation of Duties: devs cannot self-approve QA)',
    boardProjInviteLabel: 'Quick-Invite Teammates (optional, searchable directory)',
    boardProjInviteAdd: 'Add',
    boardProjInviteUpdate: 'Update',
    boardProjInviteQueueTitle: (n: number) => `Queued Invites (${n})`,
    boardProjInviteEditTitle: 'Edit roles',
    boardProjInviteRemoveTitle: 'Remove from invite list',
    boardProjInviteErrEmail: 'Please enter a valid email address.',
    boardProjInviteErrSelf: 'You are automatically added as the project Owner.',
    boardProjCreatedNotice:
      'Project workspace created! You hold full owner/collaborator roles and can create tasks immediately.',
    boardCreating: 'Creating...',
    boardCreateProjectSubmit: 'Create Workspace',

    boardCreateTaskTitle: 'Create Closed-Loop Task',
    boardTaskTitleLabel: 'Task Title *',
    boardTaskTitlePlaceholder: 'e.g. Homepage Countdown Banner & One-Click Enroll',
    boardTaskRawLabel: 'Initial Idea / Requirement Notes (AI expands this into a Markdown PRD)',
    boardTaskRawPlaceholder: 'Describe the core user goal and key edge cases...',
    boardTaskLanhuLabel: 'Design Link (optional — Figma / Zeplin / Sketch / MasterGo / Lanhu / Mockplus / Pixso)',
    designUrlPlaceholder: 'https://... (Figma / Zeplin / Sketch / MasterGo / Lanhu / Mockplus / Pixso)',
    boardTaskSkipDesign: 'No UI changes (skip Stage 2 Design)',
    boardCreateTaskSubmit: 'Create & Enter Stage 1',

    stagePmDraft: 'Stage 1 · PRD Draft',
    stageDesignReview: 'Stage 2 · Design Review',
    stageDevCoding: 'Stage 3 · Dev & Handoff',
    stageQaTesting: 'Stage 4 · QA Verification',
    stageReadyToRelease: 'Stage 5 · Ready to Release',
    stageReleased: 'Released Live',

    // Workspace & Stepper
    wsProjectPrefix: 'Project:',
    wsMyRolesPrefix: 'My Roles:',
    wsRefreshTitle: 'Pull latest task updates (e.g. specs synced from PageSpec)',
    wsRefreshBtn: 'Refresh Data',
    stepperAria: '5-Stage Delivery Progress',
    step1Label: '1. Product PRD',
    step1Sub: 'AI Markdown PRD',
    step2Label: '2. Design Assets',
    step2Sub: 'Mockups & Vision Audit',
    step2SkippedSub: 'Skipped (No UI)',
    step3Label: '3. Dev & Specs',
    step3Sub: 'specs/ & Branches',
    step4Label: '4. QA Checklist',
    step4Sub: (rate: number) => `TODO ${rate}%`,
    step4StaleSub: (n: number) => `${n} to re-verify`,
    step5Label: '5. Auto Release',
    step5Sub: 'Release branch loop',
    step5ReleasedSub: 'Live in Production',

    // Notifications
    notifBellAria: 'In-app notification center',
    notifHeader: (n: number) => `Notifications (${n} unread)`,
    notifMarkAllRead: 'Mark all read',
    notifEmpty: 'No notifications yet',
    notifSrLabel: 'Live in-app notifications',
    notifGoHandle: 'Open Task',
    notifCloseAria: 'Dismiss notification',
    notifPanelCloseAria: 'Close notification center',
    notifCategoryAction: 'Action',
    notifCategoryFyi: 'FYI',
    notifViewAll: 'View all notifications',
    notifInboxTitle: 'Notification Center',
    notifInboxSubtitle: 'Actionable handoffs and workflow progress updates across your projects.',
    notifTabAria: 'Filter notifications by category',
    notifTabAll: 'All',
    notifTabUnread: 'Unread',
    notifTabAction: 'Action Required',
    notifTabFyi: 'FYI Updates',
    notifFilterProjectAll: 'All Projects',
    notifFilterEventAll: 'All Events',
    notifEventPrdFinalized: 'PRD Finalized',
    notifEventDesignReady: 'Design Ready / Updated',
    notifEventSubmittedQa: 'Submitted to QA',
    notifEventQaRejected: 'QA Rejected',
    notifEventQaApproved: 'Approved for Release',
    notifEventReleaseDeployed: 'Released',
    notifMarkRead: 'Mark read',
    notifMarkUnread: 'Mark unread',
    notifDelete: 'Delete',
    notifClearRead: 'Clear read',
    notifClearReadDone: 'Read notifications cleared.',
    notifLoadMore: 'Load more',
    notifLoading: 'Loading notifications...',
    notifEmptyFiltered: 'No notifications match the current filters.',
    notifRetentionHint: 'Retention: read 30 days, unread 90 days, up to 500 per account.',
    notifOpenPreview: 'Preview',

    // Image Lightbox Zoom
    lightboxZoomGroupAria: 'Image zoom controls',
    lightboxZoomFit: 'Fit',
    lightboxZoomIn: 'Zoom in',
    lightboxZoomOut: 'Zoom out',

    // LLM Picker
    llmUnconfiguredBadge: 'LLM Unconfigured',
    llmUnconfiguredTip: 'LLM_BASE_URL environment variable is not configured',
    llmSourceEnvTip: (n: number) => `From LLM_MODELS allowlist (${n} models available)`,
    llmSourceRemoteTip: (n: number) => `From upstream /models endpoint (${n} models available)`,
    llmFallbackTip: 'Only the default model is available (upstream /models disabled or single model)',
    llmSelectAria: 'Select AI model',
    llmDetecting: 'Detecting models...',
    llmNoDefault: 'No default model',
    llmRefreshTitle: 'Refresh upstream model catalog',
    llmFetchFailed: 'Failed to load model catalog',

    // Member Email Autocomplete
    acPlaceholder: 'Search by name/email or type a new email...',
    acSearching: 'Searching directory...',
    acNoMatches: 'No matching users found',
    acUseCustom: (email: string) => `Invite new email: ${email}`,
    acAddedBadge: 'Added',

    // Stage 1: PM Markdown Studio
    pmRawTitle: 'Plain-Language Requirement Input',
    pmRawSubtitle:
      'Describe ideas for AI to draft a structured Markdown PRD, drop a local .md file on the right, or sync via PageSpec.',
    pmRawLabel: 'Initial Product Idea / Context',
    pmRawPlaceholder:
      'e.g. Add event registration and QR check-in; disable CTA when full; block duplicate check-ins...',
    pmSkipDesignLabel: 'Backend-only / No UI changes (skip Stage 2 after finalizing PRD)',
    pmGeneratingBtn: 'Generating structured PRD...',
    pmRegenerateBtn: 'Regenerate from Raw Idea',
    pmGenerateBtn: 'AI Generate Markdown PRD',
    pmRefineTitle: (v: number) => `AI Iterative Refinement on Current PRD (v${v})`,
    pmRefineHint:
      'Describe additions, edits, or removals (preserves unsaved edits on the right; press Cmd/Ctrl+Enter to submit).',
    pmRefinePlaceholder:
      'e.g. Add phone masking rules to Section 3; move CSV export to Phase 2; clarify unauthenticated error handling...',
    pmRefiningBtn: 'Refining PRD...',
    pmRefineBtn: 'Apply AI Refinement',
    pmAuditTitle: 'AI Gap Audit Questions (click an option to write straight into the PRD)',
    pmPrdTitle: (v: number) => `Structured Markdown PRD (v${v})`,
    pmNewMenuBtn: 'New MD',
    pmNewMenuTitle: 'Create a blank or template Markdown PRD manually',
    pmNewBlankBtn: 'New Blank MD',
    pmNewBlankDesc: 'Start with an empty Markdown editor',
    pmNewTemplateBtn: 'From PRD Template',
    pmNewTemplateDesc: 'Pre-filled structured PRD sections',
    pmManualNoAiHint: 'No AI required — write manually or type @ to link Design Assets.',
    pmExpandEditorTitle: 'Expand full-width editor (hide AI panel)',
    pmRestoreAiPanelTitle: 'Show left AI assistant panel',
    pmImportBtn: 'Import .md',
    pmImportingBtn: 'Importing...',
    pmImportTooltip: 'Import local .md or PageSpec .specbundle.zip',
    pmTabPreview: 'Preview',
    pmTabSplit: 'Split Edit',
    pmTabEdit: 'Source',
    pmDropOverlay: 'Drop Markdown (.md) or PageSpec .specbundle.zip to import as PRD',
    pmDropIdle: 'Drop a local .md file here, click to upload, or create manually below',
    pmDropImporting: 'Parsing and saving Markdown document...',
    pmDropDesc:
      'Supports .md / .markdown / .txt and PageSpec .specbundle.zip (auto-uploads images), AI generation on the left, or manual Markdown authoring.',
    pmSaveDraft: 'Save Draft',
    pmFinalizeDesign: 'Finalize PRD · Notify Design / Dev',
    pmFinalizeDev: 'Finalize PRD · Notify Dev',
    pmSubmitting: 'Submitting...',
    pmErrNoRaw: 'Please enter product ideas or requirement context on the left first.',
    pmErrNoPrdRefine: 'No PRD document exists yet. Generate or import a PRD before refining.',
    pmErrNoInstruction: 'Please enter specific instructions for AI to modify the PRD.',
    pmErrNoPrdFinalize: 'Please generate, import, or write the PRD before finalizing.',
    pmConfirmRegenTitle: 'Overwrite current PRD from raw idea?',
    pmConfirmRegenDesc: (v: number) =>
      `Current Markdown PRD (v${v}) already has content. Regenerating from raw input replaces the full document (previous version stays in history). For targeted edits, use "AI Iterative Refinement" instead.`,
    pmConfirmRegenBtn: 'Overwrite & Regenerate',
    pmConfirmImportTitle: 'Import file and overwrite current PRD?',
    pmConfirmImportDesc: (name: string, v: number) =>
      `Importing "${name}" will replace the current PRD (v${v}). The previous revision will remain archived in history. Continue?`,
    pmConfirmImportBtn: 'Overwrite & Import',
    pmConfirmBlankTitle: 'Clear current PRD and start a blank document?',
    pmConfirmBlankDesc: (v: number) =>
      `Current Markdown PRD (v${v}) already has content. Starting a blank document clears the editor draft (saved revisions remain in history until overwritten). Continue?`,
    pmConfirmBlankBtn: 'Clear & Start Blank',
    pmConfirmTemplateTitle: 'Replace current PRD with the starter template?',
    pmConfirmTemplateDesc: (v: number) =>
      `Current Markdown PRD (v${v}) already has content. Loading the starter template replaces the current editor draft. Continue?`,
    pmConfirmTemplateBtn: 'Replace with Template',
    pmNoticeRemoteSync: (v: number) => `Detected remote PRD update (v${v}); synced latest content.`,
    pmNoticeGenerated: (model: string, v: number, masked: number) =>
      `AI (${model}) generated Markdown PRD v${v}${masked > 0 ? ` (redacted ${masked} sensitive items)` : ''}`,
    pmNoticeRefined: (model: string, v: number, stale: number) =>
      `AI (${model}) refined PRD to v${v}${stale > 0 ? ` and flagged ${stale} affected QA items as stale` : ''}`,
    pmNoticeBundleImported: (name: string, count: number, stale: number) =>
      `Imported "${name}" (${count} images uploaded & links rewritten)${stale > 0 ? `; flagged ${stale} QA items as stale` : ''}`,
    pmNoticeFileImported: (name: string, v: number, stale: number) =>
      `Imported "${name}" as PRD v${v}${stale > 0 ? `; flagged ${stale} QA items as stale` : ''}`,
    pmNoticeAssetUploaded: (name: string) =>
      `Uploaded "${name}" to Design Assets and inserted into PRD.`,
    pmNoticeSaved: 'PRD draft saved.',
    pmNoticeSavedStale: (n: number) =>
      `PRD saved! Flagged ${n} affected QA test items as "Stale" for re-verification.`,
    pmNoticeFinalized: 'PRD finalized! Downstream team roles have been notified.',
    pmLightboxFallbackTitle: 'Design Image Preview',

    // Markdown Toolbar Editor
    mdToolbarAria: 'Markdown formatting toolbar',
    mdGroupHeadings: 'Headings',
    mdGroupInline: 'Inline formatting',
    mdGroupLists: 'Lists and quotes',
    mdGroupInsert: 'Insert blocks',
    mdGroupHistory: 'Undo and redo',
    mdPlaceholder: 'Write Markdown PRD here or use the toolbar above (type @ to link Design Assets)...',
    mdH1Title: 'Toggle Heading 1 (#)',
    mdH2Title: 'Toggle Heading 2 (##)',
    mdH3Title: 'Toggle Heading 3 (###)',
    mdBoldTitle: 'Toggle Bold (Cmd/Ctrl+B)',
    mdItalicTitle: 'Toggle Italic (Cmd/Ctrl+I)',
    mdCodeTitle: 'Toggle Inline Code',
    mdUlTitle: 'Toggle Bullet List',
    mdOlTitle: 'Toggle Numbered List',
    mdTodoTitle: 'Toggle Checklist',
    mdQuoteTitle: 'Toggle Blockquote',
    mdTableTitle: 'Insert Field Rules Table',
    mdTableLabel: 'Table',
    mdFlowTitle: 'Insert Mermaid Flowchart',
    mdFlowLabel: 'Flowchart',
    mdDesignAssetTitle: 'Insert Design Asset (or type @ in editor)',
    mdDesignAssetLabel: 'Design',
    mdHrTitle: 'Insert Horizontal Rule',
    mdUndoTitle: 'Undo (Cmd/Ctrl+Z)',
    mdRedoTitle: 'Redo (Cmd+Shift+Z / Ctrl+Y)',
    mdPreviewEmpty: 'Live rendered preview',
    mdH1Fallback: 'Document Title',
    mdH2Fallback: 'Section Heading',
    mdH3Fallback: 'Subsection',
    mdBoldFallback: 'highlighted text',
    mdItalicFallback: 'emphasized text',
    mdUlFallback: 'Bullet item',
    mdOlFallback: 'Step description',
    mdTodoFallback: 'Acceptance criterion',
    mdQuoteFallback: 'Constraint or note',
    mdMentionHeader: 'Design Assets',
    mdMentionHint: 'Enter image · Shift+Enter link',
    mdMentionSearchPlaceholder: 'Filter artboards or design link...',
    mdMentionDesignLinkLabel: 'Design Link (Online Design Platform)',
    mdMentionInsertLinkTip: 'Insert as link instead of image (Shift+Enter)',
    mdMentionEmpty: 'No design assets in this task yet.',
    mdMentionNoMatch: 'No matching design resources.',
    mdMentionUploadBtn: 'Upload image to Design Assets',
    mdMentionUploading: 'Uploading to Design Assets...',

    // Stage 2: Design Asset Hub
    designCardTitle: 'Design Link & Artboard Gallery',
    designCardSubtitle:
      'Paste any online design link (Figma, Zeplin, Sketch, MasterGo, Lanhu, Mockplus, Pixso) to capture artboards with PageSpec into specs/design/, or upload PNG / JPG / SVG / WebP mockups directly below for Vision Audit & Stage 4 QA.',
    designMarkReady: 'Design Ready · Notify Dev',
    designSaveUrl: 'Save URL',
    designOpenLanhu: 'Open Design Link',
    designDropIdle: 'Drag, paste (Cmd/Ctrl+V), or click to upload local design assets (PNG / JPG / SVG / WebP)',
    designDropUploading: 'Uploading high-res artboards...',
    designSourcePageSpec: 'PageSpec Sync',
    designSourceLocal: 'Local Upload',
    designDeleteArtboard: 'Remove artboard',
    designDeleteArtboardAria: (name: string) => `Remove artboard ${name}`,
    designPreviewArtboardAria: (name: string) => `Preview artboard ${name}`,
    designSelectArtboardAria: (name: string) => `Select artboard ${name} for co-audit`,
    designAuditSingleBtn: 'Audit',
    designAuditSingleAria: (name: string) => `Audit ${name}`,
    designStatusAudited: 'Audited',
    designStatusPending: 'Pending',
    designStatusSvgVector: 'SVG Vector',
    designSvgExcludedTip: 'Pure vector SVG assets are excluded from multimodal bitmap vision audit.',
    designMaxSelectedHint: 'Up to 3 related sibling-state artboards can be co-audited at once. Audit large flows module by module.',
    designSelectionCount: (n: number, max: number) => `Selected ${n}/${max} artboard(s) for co-audit`,
    designClearSelection: 'Clear',
    designCoAuditBtn: (n: number, max: number) => `Co-Audit Selected (${n}/${max})`,
    designViewReportBtn: 'View Report',
    designReportSummaryTab: 'Combined Summary',
    designReportMetaModel: (model: string) => `Model: ${model}`,
    designErrSelectArtboard: 'Select 1 to 3 bitmap artboards (or click Audit on a card) before running Vision Audit.',
    designChecklistTitle: 'AI Edge-State & Component Reuse Checklist',
    designAnalyzing: 'Analyzing...',
    designGenChecklist: 'AI Generate Checklist',
    designReusePrefix: 'Reuse tip:',
    designChecklistEmpty:
      'Click above to let AI surface easy-to-miss empty/error states and reusable UI tokens from the PRD.',
    designVisionTitle: 'Multimodal AI Design-vs-PRD Audit',
    designAuditing: 'Auditing...',
    designRunAudit: 'Run Vision Audit',
    designVisionEmpty:
      'Click "Audit" on any bitmap artboard card (or select 1–3 related sibling states and co-audit) to inspect PRD coverage without cross-page false positives.',
    designNoticeUrlSaved: 'Design URL saved! Open it to capture artboards via PageSpec.',
    designNoticeChecklist: (model: string) => `AI (${model}) generated UI edge-state checklist.`,
    designNoticeUploaded: (n: number) => `Uploaded ${n} design artboard(s) for Vision Audit & QA reference.`,
    designNoticeVision: (model: string) => `AI (${model}) vision audit completed.`,
    designNoticeVisionBatch: (model: string, count: number) =>
      `AI (${model}) completed Vision Audit for ${count} artboard(s).`,
    designNoticeReady: 'Design marked ready! Dev team has been notified to start Stage 3.',

    // Stage 3: API Spec Panel
    apiDropOverlay: 'Drop local API specification Markdown (.md)',
    apiTitle: 'API Specification Document',
    apiSyncedBadge: (v: number) => `v${v} · Synced`,
    apiUnsyncedBadge: 'Not synced',
    apiSubtitle:
      'Capture Swagger / Knife4j / Apifox / Redoc via PageSpec API Tab or drop a local .md; automatically included in specs/api/ and Stage 4 AI QA test generation.',
    apiImporting: 'Importing...',
    apiImportBtn: 'Import .md',
    apiExpandTip: 'Expand API spec',
    apiCollapseTip: 'Collapse API spec',
    apiEmptyTitle: 'No API specification synced yet',
    apiEmptyDesc:
      'Sync directly from Swagger / Apifox / Knife4j using PageSpec API Tab, drop a local .md file, or switch to Source Edit.',
    apiSaveBtn: 'Save API Spec',
    apiConfirmTitle: 'Overwrite current API specification?',
    apiConfirmDesc: (name: string, v: number) =>
      `Importing "${name}" will replace the current API spec (v${v}). The previous revision stays archived in history. Continue?`,
    apiConfirmBtn: 'Overwrite & Import',
    apiNoticeRemote: (v: number) => `Detected remote API specification update (v${v}).`,
    apiNoticeSaved: (v: number, stale: number) =>
      `API spec saved (v${v})${stale > 0 ? `; flagged ${stale} API/Security QA items as stale` : ''}.`,
    apiNoticeImported: (name: string, v: number, stale: number) =>
      `Imported "${name}" as API spec (v${v})${stale > 0 ? `; flagged ${stale} API/Security QA items as stale` : ''}.`,

    // Stage 3: Dev Context Bridge
    devSyncTitle: 'One-Click Sync Specs to Local specs/{prd,design,api}',
    devSyncSubtitle:
      'Pick your local repo root to write specs/prd, specs/design, and specs/api (auto-detects legacy requirements/) for Cursor / Claude Code.',
    devSyncBtn: 'Sync to Local Directory',
    devSyncingBtn: 'Syncing...',
    devDownloadZip: 'Download specs.zip',
    devCopyPrompt: 'Copy AI Prompt',
    devCopiedPrompt: 'Copied',
    devRepoTitle: 'Bind Repositories & Branches, Then Submit to QA',
    devRepoSubtitle:
      'Register all involved frontend/backend repos and branches. Submitting to QA automatically notifies QA team members.',
    devSubmitQaBtn: 'Submit to QA · Notify Testers',
    devSubmittingQaBtn: 'Submitting...',
    devPreviewUrlLabel: 'Staging Preview URL (optional)',
    devDeployNotesLabel: 'Release Notes & Verification Checklist (SQL / Config / Env)',
    devDeployNotesEditPlaceholder: 'Paste multi-line SQL, Nginx/env config, or verification notes...',
    devSaveChanges: 'Save Changes',
    devStagingPrefix: 'Staging Preview:',
    devDeployNotesHead: 'Release & Verification Notes',
    devEditRepoTitle: 'Edit notes & preview URL',
    devDeleteRepoTitle: 'Remove repository',
    devRepoUrlLabel: 'Repository Git URL *',
    devSourceBranchLabel: 'Source Branch *',
    devTargetBranchLabel: 'Target Release Branch',
    devDeployNotesFormLabel: 'Release & Verification Notes (optional, supports multi-line SQL / config)',
    devDeployNotesPlaceholder:
      'e.g.\n1. Add index before deploy: ALTER TABLE enrollments ADD INDEX idx_act (activity_id);\n2. Env var: MAX_RETRY=3 (upload full scripts below)',
    devAddRepoBtn: 'Bind Repo & Branch',
    devErrMissingRepo: 'Please enter both the Git repository URL and source branch name.',
    devNoticeSynced: (files: number, imgs: number, root: string) =>
      `Synced ${files} spec file(s) and ${imgs} image(s) into local folder ${root}/!`,
    devNoticeRepoUpdated: (name: string) => `Updated release notes for "${name}".`,
    devNoticeRepoAdded: 'Repository & branch bound to task!',
    devNoticeSubmittedQa: 'Submitted to QA! Project QA members have been notified.',

    // Release Attachments Panel
    attDefaultTitle: 'Release Attachments (SQL Scripts / Server Config / Ops Docs)',
    attDefaultSubtitle:
      'Stored in private isolated storage with authenticated downloads. Shared across Stage 3 Handoff and Stage 5 Release Checklist.',
    attStage5Title: 'Release Attachments & Execution Checklist (SQL / Config / Ops)',
    attStage5Subtitle:
      'Verify and check off each script/config before or after deployment. Supports inline source preview and authenticated download.',
    attVerifiedCount: (done: number, total: number) => `Verified: ${done} / ${total}`,
    attCatSql: 'SQL Migration',
    attCatConfig: 'Server Config',
    attCatOps: 'Ops Runbook',
    attTimingBefore: 'Before Deploy',
    attTimingAfter: 'After Deploy',
    attTimingRef: 'Reference',
    attNotePrefix: 'Note:',
    attUploadedBy: 'Uploaded by:',
    attVerifiedBy: (who: string) => `Verified by ${who}`,
    attPreviewBtn: 'Preview',
    attDownloadBtn: 'Download',
    attDeleteBtn: 'Delete attachment',
    attEmptyReadonly: 'No SQL scripts or server config attachments for this task.',
    attNotePlaceholder: 'Optional note (e.g. Run on primary DB before deploying)',
    attUploadBtn: 'Upload Attachment(s)',
    attUploadingBtn: 'Uploading...',
    attSecurityTip:
      'Supports .sql / .conf / .yml / .json / .toml / .ini / .sh / .env.example / .md / .txt / .pdf / .zip (max 10MB). Security note: never upload real production passwords or private keys.',
    attCopyAll: 'Copy Full Text',
    attCopiedAll: 'Copied',
    attLoadingPreview: 'Loading file contents...',
    attPreviewFailed: (msg: string) => `Failed to load preview: ${msg}`,
    attFileTooLarge: (name: string) => `File "${name}" exceeds the 10MB limit.`,
    attNoticeUploaded: (n: number) => `Securely uploaded ${n} release attachment(s).`,
    attNoticeDeleted: (name: string) => `Deleted attachment "${name}".`,
    attAriaCheck: (name: string) => `Mark executed: ${name}`,
    attAriaCategory: 'Attachment category',
    attAriaTiming: 'Execution timing',

    // Stage 4: QA Interactive Test List
    qaTitle: 'AI Interactive QA Checklist (TODO Gate)',
    qaSubtitle:
      'AI generates editable test items from the PRD, mockups, and API spec. Checking 100% passed unlocks Stage 5 release.',
    qaApiSpecBtn: (v: number) => `API Spec v${v} · View`,
    qaApiSpecTip: 'Quick-view synced API specification used by AI test generation',
    qaApiSpecNone: 'No API Spec',
    qaApiSpecNoneTip: 'Sync Swagger/Apifox docs in Stage 3 for stronger API test coverage',
    qaProgressBadge: (passed: number, total: number, rate: number) =>
      `Progress: ${passed}/${total} (${rate}%)`,
    qaGeneratingBtn: 'Generating tests...',
    qaAppendBtn: 'AI Append Cases',
    qaGenerateBtn: 'AI Generate QA Checklist',
    qaApprovingBtn: 'Approving...',
    qaApproveBtn: 'QA Passed · Notify Dev to Release',
    qaStaleAlert: (n: number) =>
      `Upstream PRD or API spec changed: ${n} previously passed item(s) marked "Stale" for re-verification.`,
    qaFailedAlert: (n: number) =>
      `${n} test item(s) failed — developers have been notified automatically.`,
    qaCatCore: 'Core Flow',
    qaCatUi: 'UI Alignment',
    qaCatEdge: 'Edge Cases',
    qaCatApi: 'API & Security',
    qaAddTitlePlaceholder: 'Add a manual QA test item title...',
    qaAddExpectedPlaceholder: 'Expected result (optional)',
    qaAddBtn: 'Add Item',
    qaEmptyTitle: 'No QA test items yet',
    qaEmptyDesc: 'Click "AI Generate QA Checklist" above to break down the PRD & designs into verifiable checks.',
    qaStatusPassed: 'Passed',
    qaStatusFailed: 'Failed · Returned',
    qaStatusStale: 'Stale · Re-verify',
    qaStepsPlaceholder: 'Test steps',
    qaExpectedPlaceholder: 'Expected result',
    qaStepsPrefix: 'Steps:',
    qaExpectedPrefix: 'Expected:',
    qaEditTitle: 'Edit test item',
    qaPassBtn: 'Pass',
    qaPassedBtn: 'Passed',
    qaRejectTitle: 'Mark failed & return to dev',
    qaRejectBtn: 'Reject',
    qaUploadEvidenceBtn: 'Bug Photo',
    qaEvidenceChooseBtn: 'Take Photo / Choose Screenshot',
    qaEvidenceSelected: 'Screenshot ready to attach',
    qaEvidenceClear: 'Remove',
    qaDeleteTitle: 'Delete test item',
    qaFailReasonLabel: 'Failure Reason',
    qaFailReasonPlaceholder: 'e.g. Clicking Register returned HTTP 500 with no error banner',
    qaFailScreenshotLabel: 'Attach Failure Screenshot (optional; PageSpec sidebar also captures console errors automatically)',
    qaConfirmRejectBtn: 'Confirm Reject & Notify Dev',
    qaFailDefaultNote: 'Actual behavior did not match expected result; please investigate.',
    qaFailReasonPrefix: 'Rejection Note:',
    qaFailPagePrefix: 'Page:',
    qaApiDialogTitle: (v: number) => `Linked API Specification (v${v})`,
    qaNoticeGenerated: (model: string, n: number) =>
      `AI (${model}) generated ${n} interactive QA checklist items.`,
    qaNoticeRejected: 'Marked failed and notified developers via in-app alert.',
    qaNoticeApproved: 'QA 100% passed! High-priority release alert sent to developers.',
    qaAriaPass: (title: string) => `Mark passed: ${title}`,

    // Stage 5: Release Automation Hub
    relLockedNotice:
      'Stage 5 Release Gate is locked: reach 100% passed on the Stage 4 QA checklist and click "QA Passed · Notify Dev to Release".',
    relHeroReleased: 'Auto Release Completed · Live in Production',
    relHeroWaiting: 'QA Approved · Waiting for Dev Local Release Push',
    relHeroSubtitle: (branch: string) =>
      `End black-box ops handoffs: once dev pushes to ${branch} locally, CI/CD builds, deploys, and calls back here automatically via inbound webhook.`,
    relOpenLiveBtn: 'Open Production Site',
    relStep1Title: 'QA 100% Gate Passed',
    relStep1Desc: 'Developers notified automatically via in-app alert',
    relStep2Title: (branch: string) => `Push ${branch} Branch Locally`,
    relStep2Desc: 'Zero server-hosted Git private keys; safe local push by dev',
    relStep3Title: 'CI/CD Auto Deploy & Callback',
    relStep3Waiting: 'Waiting for inbound webhook deployment receipt...',
    relStep3WaitingPolling: (sec: number) => `Checking inbound webhook deployment receipt every ${sec}s...`,
    relStep3WaitingOnDemand: 'Waiting for webhook callback (refreshes on tab focus or click "Check Status").',
    relCheckStatusBtn: 'Check Status',
    relLocalCmdLabel: 'One-Click Local Release Git Command (no server-side Git token required)',
    relCopyCmd: 'Copy Release Command',
    relCopiedCmd: 'Copied Command',
    relNotesCardTitle: 'Release & Verification Notes',
    relNotesCardSubtitle: 'Multi-line SQL, env vars, and server notes registered in Stage 3.',
    relCopyContent: 'Copy Notes',
    relWebhookTitle: 'Inbound Project Release Webhook',
    relWebhookSubtitle: (branch: string) =>
      `Configure this URL in GitHub Webhooks (Push & Deployment statuses) or GitLab CI to light up the green release status when ${branch} deploys.`,
    relFallbackTitle: 'Manual Confirmation Fallback & Legacy Summary',
    relConfirmManualBtn: 'I Pushed Locally (Mark Released)',
    relConfirmingBtn: 'Confirming...',
    relCopyLegacyBtn: 'Copy Release Summary (for manual ops/email)',
    relCopiedLegacyBtn: 'Copied Summary',
    relNoticeConfirmed: 'Marked released and notified all project members!',

    // Stage-Scoped AI Prompt Drawer
    promptActiveBadge: 'Active',
    promptDraftBadge: 'Modified',
    promptSaveBtn: 'Save as Project Default',
    promptSavedBtn: 'Saved to Project',
    promptSaveScopeHint:
      'Edits take effect on your next AI run immediately; click Save to reuse across all tasks in this project.',
    promptReadonlySaveHint:
      'Edits apply to this run only (Compliance mode restricts saving project defaults to this stage\'s role or owner).',
    promptPmTitle: 'PM AI Guidelines & Domain Context',
    promptPmHint:
      'Inject project terminology, PRD structure rules, or compliance requirements into AI PRD generation and iterative refinement.',
    promptPmPlaceholder:
      'e.g. Always specify HTTP error codes (401/403/409), rate limits, PII masking rules, and empty-state UX...',
    promptDesignTitle: 'Design System & Component Reuse Prompt',
    promptDesignHint:
      'Fed into both AI Edge-State Checklist and Multimodal Vision Audit so suggestions match your team\'s UI kit and design tokens.',
    promptDesignPlaceholder:
      'e.g. Zero <style> in .vue files; reuse .sl-card, .sl-empty-state, and native <dialog> tokens from src/styles/...',
    promptQaTitle: 'QA Baseline & Regression Prompt',
    promptQaHint:
      'Guide AI test checklist generation with your team\'s mandatory security, permission, browser, or regression rules.',
    promptQaPlaceholder:
      'e.g. Always include idempotency/double-submit tests, 401/403 role checks, and mobile viewport regression checks...',

    // Project Settings
    setSwitchProjectLabel: 'Project',
    setConfigTitle: 'Project Settings & Release Automation',
    setNameLabel: 'Project Name',
    setModeLabel: 'Governance Mode (Agile vs Compliance)',
    setModeAgileOpt: 'Agile Mode (all team members can advance stages)',
    setModeComplianceOpt: 'Compliance Mode (role gates & DEV cannot self-approve QA)',
    setIntegrationsTitle: 'Webhook Integrations',
    setImWebhookLabel: 'IM Notification Bot (Global & China Platforms)',
    setImProviderLabel: 'IM Platform',
    setImProviderNone: 'Disabled (In-App notifications only)',
    setImProviderSlack: 'Slack (Incoming Webhook)',
    setImProviderDiscord: 'Discord (Channel Webhook)',
    setImProviderTelegram: 'Telegram (Bot API)',
    setImProviderFeishu: 'Feishu / Lark (Custom Bot)',
    setImProviderDingtalk: 'DingTalk (Custom Bot)',
    setImProviderWecom: 'WeCom / 企业微信 (Group Bot)',
    setImProviderGeneric: 'Generic JSON Webhook (n8n / Zapier / WhatsApp / ServerChan)',
    setImLocaleLabel: 'Bot Message Language',
    setImLocaleEn: 'English',
    setImLocaleZh: '简体中文',
    setImUrlLabel: 'Webhook URL',
    setImTgTokenLabel: 'Telegram Bot Token',
    setImTgChatLabel: 'Telegram Chat ID',
    setImTgTopicLabel: 'Topic ID (optional)',
    setImSecretLabel: 'Signing Secret (optional, HMAC-SHA256)',
    setImEventsLabel: 'Subscribed Events',
    setImEvtPrd: 'PRD Finalized',
    setImEvtDesign: 'Design Ready',
    setImEvtQaSubmit: 'Submitted to QA',
    setImEvtQaReject: 'QA Rejected',
    setImEvtQaApprove: 'QA Approved',
    setImEvtReleased: 'Released',
    setImHintSlack: 'Sends rich Slack Block Kit cards with deep links back to each SpecLoop task.',
    setImHintDiscord: 'Sends color-coded Discord embeds (red on QA reject, green on release) with task links.',
    setImHintTelegram:
      'Create a bot via @BotFather, add it to your group, and enter its Chat ID (e.g. -100...). Add Topic ID for Forum supergroups.',
    setImHintFeishu:
      'Sends interactive cards with [SpecLoop] prefix. Optionally add a Feishu Signing Secret for HMAC-SHA256 verification.',
    setImHintDingtalk:
      'Sends Markdown alerts with [SpecLoop] prefix. Optionally add a DingTalk SEC... secret for HMAC-SHA256 signing.',
    setImHintWecom:
      'Sends WeCom Markdown alerts. Personal WeChat users can receive them natively via WeCom WeChat Bridge.',
    setImHintGeneric:
      'POSTs structured JSON (plus optional X-SpecLoop-Signature-256 HMAC header). Ideal for bridging WhatsApp, Teams, n8n, or Zapier.',
    setImHintSsrf: 'Private/loopback/metadata IPs are blocked by default unless ALLOW_PRIVATE_WEBHOOKS=true.',
    setImReadonlyConfigured: (provider: string, locale: string, count: number) =>
      `Active: ${provider} (${locale} · ${count} events) — credentials hidden for non-owners.`,
    setImReadonlyNone: 'No IM bot configured for this project.',
    setImShowSecret: 'Show secret',
    setImHideSecret: 'Hide secret',
    setImTestBtn: 'Send Test',
    setImTestingBtn: 'Sending...',
    setImTestSuccess: 'Test notification delivered to IM group bot!',
    setImKeywordHint:
      'Every message automatically includes the [SpecLoop] prefix so Feishu/DingTalk keyword filters pass.',
    setImDisabledTip: 'Outbound IM webhook testing is disabled on this workspace.',
    setInboundWebhookLabel: 'Project-Scoped Inbound Release Webhook (single project / simple curl)',
    setGlobalWhSharedHint:
      'Sharing repos across multiple projects or handing off PM ownership? Ask a system admin to configure the one-time Global Org Release Webhook so GitHub/GitLab never needs re-configuring.',
    setGlobalWhAdminLink: 'Open Admin Console ->',
    setRotateBtn: 'Rotate Secret',
    setRotatingBtn: 'Rotating...',
    setRotateSuccess: 'Release Webhook secret rotated! Remember to update GitHub/GitLab with the new URL.',
    setRotateConfirmTitle: 'Rotate Release Webhook Secret?',
    setRotateConfirmDesc:
      'Generating a new secret immediately invalidates the previous Release Webhook URL. Any existing GitHub/GitLab webhook using the old URL will stop updating tasks until replaced.',
    setRotateConfirmBtn: 'Rotate Secret Now',
    setCiUsageSummary: 'How to connect GitHub / GitLab CI (curl snippet)',
    setCiUsageDesc:
      'Paste the URL above into GitHub/GitLab Webhooks (Push or Deployment/Pipeline events), or call it at the end of your deploy job:',
    setSaveBtn: 'Save Project Settings',
    setMembersTitle: 'Project Members & Role Assignments',
    setMembersSubtitle:
      'In-app notifications route automatically by role (e.g. QA on test submission, DEV on 100% pass).',
    setMembersHandoffHint:
      'Multi-owner handoff supported: when a PM goes on leave, grant the backup PM Owner + PM on this existing project (at least one Owner is always preserved).',
    setEmailLabel: 'Add or Update Member Email',
    setRolesLabel: 'Assign Role Tags (multi-role supported)',
    setRolesHint: 'Select at least one role tag before adding or updating.',
    setErrSelectRole: 'Please select at least one role tag for this member.',
    setEditMemberTitle: 'Edit member roles',
    setUpsertBtn: 'Add / Update Member Roles',
    setRoleOwner: 'Owner',
    setRolePm: 'PM',
    setRoleDesigner: 'UI Designer',
    setRoleDev: 'DEV',
    setRoleQa: 'QA',
    setNoticeSaved: 'Project settings saved.',
    setNoticeMemberSaved:
      'Member roles saved! They can now sign in passwordlessly and receive role-routed notifications.',
    setReadonlyTip: 'Read-only: ask a project Owner or system admin to edit settings & members.',

    // Admin Console
    adminTitle: 'System Admin Console (ADMIN_GRANTS)',
    adminSubtitle: 'Inspect dual-runtime config, manage login allowlist, and review audit logs.',
    adminRuntimeTitle: 'Runtime & Environment Status',
    adminRuntimeLabel: 'Runtime Mode (RUNTIME)',
    adminBaseUrlLabel: 'Base URL (APP_BASE_URL)',
    adminMailLabel: 'Mail Channel',
    adminNotifPollLabel: 'Notification Auto-Polling',
    adminNotifPollDisabled: 'Disabled (on-demand + route/focus sync)',
    adminNotifPollEnabled: (sec: number) => `Enabled (every ${sec}s, foreground only)`,
    adminPolicyLabel: 'Project Creation Policy',
    adminAllowlistLabel: 'Env Allowlist Baseline',
    adminLlmGatewayLabel: 'Unified LLM Gateway (LLM_BASE_URL)',
    adminApiKeySet: 'Configured',
    adminApiKeyEmpty: 'Empty / Keyless',
    adminDefaultModelLabel: 'Default Model (LLM_DEFAULT_MODEL)',
    adminLlmAllowlistLabel: 'Allowlist',
    adminAddAllowlistTitle: 'Dynamically Allowlist User Email',
    adminAllowEmailLabel: 'Allowed Login Email',
    adminGrantAdminLabel: 'Also grant System Admin privileges',
    adminAddBtn: 'Add to Allowlist',
    adminNoticeAdded: 'Email added to allowlist immediately (no restart required).',
    adminGlobalWhTitle: 'Global / Organization Inbound Release Webhook',
    adminGlobalWhSubtitle:
      'Configure ONCE on your GitHub Organization, GitLab Group, or shared repository. Automatically routes deployment callbacks across all real projects by repo_url + target_branch.',
    adminGlobalWhRotateBtn: 'Rotate Global Secret',
    adminGlobalWhEnvLocked: 'Locked via GLOBAL_RELEASE_WEBHOOK_SECRET environment variable.',
    adminGlobalWhRotated: 'Global Release Webhook secret rotated! Update your GitHub Org / GitLab Group secret.',
    adminGlobalWhHeaderUrlLabel: 'Endpoint URL (GitHub X-Hub-Signature-256 / GitLab X-Gitlab-Token)',
    adminGlobalWhSecretLabel: 'Global Webhook Secret',
    adminGlobalWhDirectUrlLabel: 'Direct Path-Secret URL (for zero-header CI curl)',
    adminGlobalWhUsageSummary: 'How to connect GitHub Org / GitLab Group / CI curl',
    adminGlobalWhUsageDesc:
      'In GitHub Webhooks, set Payload URL to the Endpoint URL above and paste the Global Secret into "Secret". In GitLab Webhooks, paste the Global Secret into "Secret token". Custom CI calls MUST include repo_url or repo_name:',
    adminGlobalWhRotateConfirmTitle: 'Rotate Global Release Webhook Secret?',
    adminGlobalWhRotateConfirmDesc:
      'Rotating the global secret immediately invalidates the old secret across all GitHub/GitLab organization webhooks until updated.',
    adminAuditTitle: (n: number) => `Recent Compliance Audit Log (${n})`,
    adminAuditRegionAria: 'Compliance audit log table',
    adminColTime: 'Timestamp',
    adminColActor: 'Actor',
    adminColAction: 'Action',
    adminColTarget: 'Project / Task',
  },

  'zh-CN': {
    // Common
    close: '关闭',
    cancel: '取消',
    clearInput: '清空',
    save: '保存',
    saving: '保存中...',
    copy: '复制',
    copied: '已复制',
    delete: '删除',
    edit: '编辑',
    refresh: '刷新',
    backToBoard: '返回看板',
    adminBadge: 'Admin',
    memberFallback: '成员',
    langToggleLabel: 'EN',
    langToggleShort: 'EN',
    langToggleTitle: '切换为英文界面 (English)',

    // Topbar & Navigation
    navMainAria: '主导航',
    navDrawerAria: '导航菜单',
    navMenuOpenAria: '打开导航菜单',
    navMenuCloseAria: '关闭导航菜单',
    navBoard: '任务看板',
    navNotifications: '通知中心',
    navProjectSettings: '项目与成员角色',
    navAdmin: '超管后台',
    navSignOut: '退出登录',

    // Login & Extension Auth
    authSubtitle: '产 · 设 · 研 · 测 · 自动发布全链路 AI 工作台',
    authAdminSignInToggle: '管理员 / 团队邮箱登录',
    authEmailLabel: '无密码邮箱登录',
    authEmailPlaceholder: 'name@example.com',
    authEmailHint: '支持白名单邮箱、@企业域名通配与受邀项目成员，系统将同封发送 6 位数字码与 Magic Link。',
    authSendCode: '获取 6 位登录验证码',
    authSendingCode: '正在发送验证码...',
    authOtpLabel: (email: string) => `输入发送至 ${email} 的 6 位验证码`,
    authVerifyEnter: '验证并进入工作台',
    authVerifying: '正在校验...',
    authChangeEmail: '更换邮箱 / 重新发送',
    authDevOtpPrefix: '开发调试验证码：',
    authDevOtpHint: '（填入下方即可秒登）',
    authErrNoEmail: '请输入您的工作邮箱或受邀邮箱。',
    authErrNoOtp: '请输入 6 位数字验证码。',
    authInfoDevOtp: '本地开发模式已生成 6 位验证码（未配置 Resend/SMTP 时自动输出于终端）。',
    authInfoOtpSent: (provider: string, email: string) =>
      `已通过 ${provider} 向 ${email} 发送 6 位验证码与一键登录链接，请查收邮件！`,

    extTitle: '授权连接 PageSpec 插件',
    extSubtitle: '免手填 API Token 一键打通在线文档、原型、多平台设计稿与 Swagger 同步',
    extNeedRealLogin: '请先使用真实邮箱登录 SpecLoop 账号，登录完成后将自动回到本页完成插件握手授权。',
    extGoLogin: '前往无密码邮箱登录',
    extSignedInAs: '当前登录账号：',
    extGrantDesc:
      '点击下方按钮将为 PageSpec 签发专属受限访问令牌（仅允许导入规格与更新 QA 测试项），并自动回传插件。',
    extConfirmBtn: '确认授权 PageSpec 浏览器插件',
    extIssuingBtn: '正在签发授权令牌...',
    extAcked: '🎉 PageSpec 插件已成功接收令牌并完成连接！现在可以关闭本标签页回到文档、原型或设计平台继续使用。',
    extIssuedManual: '授权令牌已生成并已发送给 PageSpec 插件；如果插件未自动检测到，可复制下方令牌手动粘贴。',
    extBackBoard: '返回 SpecLoop 任务看板',

    // Board
    boardTitle: '产·设·研·测·发 闭环任务看板',
    boardDesc: '选择项目空间查看或创建全链路任务，通过实时站内信驱动多角色自动流转上线。',
    boardNewProject: '新建项目',
    boardNewTask: '新建需求任务',
    boardModeCompliance: '合规门禁模式',
    boardModeAgile: '敏捷协作模式',
    boardMembersCount: (n: number) => `${n} 成员`,
    boardConfigureProject: '配置项目成员与自动发布 Webhook',
    boardEmptyTitle: '当前项目空间暂无任务',
    boardEmptyDesc: '点击右上角「新建需求任务」，输入几句产品想法即可由 AI 启动全链路闭环。',
    boardCreateFirstTask: '立即新建首个任务',
    boardSkipDesignBadge: '无 UI 跳过设计',
    boardTestsProgress: (passed: number, total: number) => `测试 ${passed}/${total}`,
    boardStaleBadge: (n: number) => `${n} 待复核`,
    boardOpenWorkspace: '进入五步工作台 →',

    boardCreateProjectTitle: '新建项目空间',
    boardProjNameLabel: '项目名称 *',
    boardProjNamePlaceholder: '例如：线上活动门户 2026',
    boardProjModeLabel: '协作治理模式',
    boardProjModeAgileOpt: '敏捷模式（小团队 / 单人全栈：成员可推进全流程）',
    boardProjModeComplianceOpt: '合规门禁模式（大公司职责分离：禁止开发自测过门禁）',
    boardProjInviteLabel: '快速邀请协作同事（可选，支持库内搜索并添加多位）',
    boardProjInviteAdd: '加入列表',
    boardProjInviteUpdate: '更新角色',
    boardProjInviteQueueTitle: (n: number) => `待邀请同事（${n} 人）`,
    boardProjInviteEditTitle: '修改角色',
    boardProjInviteRemoveTitle: '移出邀请列表',
    boardProjInviteErrEmail: '请输入有效的邮箱地址。',
    boardProjInviteErrSelf: '创建者会自动成为项目 Owner，无需重复邀请自己。',
    boardProjCreatedNotice: '新项目空间已创建！您已默认获得全角色协同权限，可立即新建需求任务。',
    boardCreating: '创建中...',
    boardCreateProjectSubmit: '创建项目空间',

    boardCreateTaskTitle: '新建全链路需求任务',
    boardTaskTitleLabel: '需求任务标题 *',
    boardTaskTitlePlaceholder: '例如：首页活动轮播升级与倒计时提醒',
    boardTaskRawLabel: '初步想法 / 需求描述（进入后可由 AI 扩写为标准 Markdown PRD）',
    boardTaskRawPlaceholder: '随手写几句功能诉求与关键边界即可...',
    boardTaskLanhuLabel: '设计稿地址（可选，支持 Figma / 蓝湖 / MasterGo / Sketch / Zeplin / Mockplus / Pixso）',
    designUrlPlaceholder: 'https://...（支持 Figma / 蓝湖 / MasterGo / Sketch / Zeplin / Mockplus / Pixso）',
    boardTaskSkipDesign: '无 UI 变更（跳过 Stage 2 设计阶段）',
    boardCreateTaskSubmit: '创建并进入 Stage 1',

    stagePmDraft: 'Stage 1 · 需求起草',
    stageDesignReview: 'Stage 2 · 设计对齐',
    stageDevCoding: 'Stage 3 · 研发提测',
    stageQaTesting: 'Stage 4 · 测试验收',
    stageReadyToRelease: 'Stage 5 · 待推送 release',
    stageReleased: '已发布上线',

    // Workspace & Stepper
    wsProjectPrefix: '项目：',
    wsMyRolesPrefix: '我的角色：',
    wsRefreshTitle: '拉取最新任务数据（如刚通过 PageSpec 同步了 PRD 或设计稿）',
    wsRefreshBtn: '刷新数据',
    stepperAria: '五步研发闭环进度',
    step1Label: '1. 产品需求',
    step1Sub: 'AI Markdown PRD',
    step2Label: '2. 设计资源',
    step2Sub: '设计稿 & 视觉走查',
    step2SkippedSub: '已跳过 (无 UI)',
    step3Label: '3. 研发提测',
    step3Sub: 'specs/ & 分支绑定',
    step4Label: '4. 测试验收',
    step4Sub: (rate: number) => `TODO ${rate}%`,
    step4StaleSub: (n: number) => `${n} 项待复核`,
    step5Label: '5. 自动发布',
    step5Sub: 'release 分支闭环',
    step5ReleasedSub: '已上线生效',

    // Notifications
    notifBellAria: '站内信通知中心',
    notifHeader: (n: number) => `站内信通知 (${n} 未读)`,
    notifMarkAllRead: '全部已读',
    notifEmpty: '暂无站内信通知',
    notifSrLabel: '站内信实时通知播报',
    notifGoHandle: '立即前往处理',
    notifCloseAria: '关闭通知',
    notifPanelCloseAria: '关闭通知中心',
    notifCategoryAction: '待处理',
    notifCategoryFyi: '知会',
    notifViewAll: '查看全部通知',
    notifInboxTitle: '站内信通知中心',
    notifInboxSubtitle: '集中管理跨项目的待办流转与进度知会，待办与知会分级防打扰。',
    notifTabAria: '按状态或分级筛选通知',
    notifTabAll: '全部',
    notifTabUnread: '未读',
    notifTabAction: '待处理',
    notifTabFyi: '进度知会',
    notifFilterProjectAll: '全部项目',
    notifFilterEventAll: '全部事件',
    notifEventPrdFinalized: '需求定稿',
    notifEventDesignReady: '设计就绪 / 更新',
    notifEventSubmittedQa: '开发提测',
    notifEventQaRejected: '测试打回',
    notifEventQaApproved: '准予发布',
    notifEventReleaseDeployed: '上线发布',
    notifMarkRead: '标为已读',
    notifMarkUnread: '标为未读',
    notifDelete: '删除',
    notifClearRead: '清空已读',
    notifClearReadDone: '已清空全部已读通知。',
    notifLoadMore: '加载更多',
    notifLoading: '正在加载通知...',
    notifEmptyFiltered: '当前筛选条件下暂无通知',
    notifRetentionHint: '留存策略：已读保留 30 天、未读保留 90 天，单账号最多保留 500 条。',
    notifOpenPreview: '预览环境',

    // Image Lightbox Zoom
    lightboxZoomGroupAria: '图片缩放控制',
    lightboxZoomFit: '适应屏宽',
    lightboxZoomIn: '放大',
    lightboxZoomOut: '缩小',

    // LLM Picker
    llmUnconfiguredBadge: '未配置 LLM',
    llmUnconfiguredTip: '未配置 LLM_BASE_URL 环境变量',
    llmSourceEnvTip: (n: number) => `来自 LLM_MODELS 配置（共 ${n} 个可用模型）`,
    llmSourceRemoteTip: (n: number) => `来自上游 /models 接口（共 ${n} 个可用模型）`,
    llmFallbackTip: '当前仅默认模型可用（上游未开放 /models 列表或仅配置了单个模型）',
    llmSelectAria: '选择 AI 模型',
    llmDetecting: '正在探测可用模型...',
    llmNoDefault: '未配置默认模型',
    llmRefreshTitle: '刷新上游可用模型列表',
    llmFetchFailed: '获取模型列表失败',

    // Member Email Autocomplete
    acPlaceholder: '输入姓名或邮箱搜索，也可直接输入新邮箱邀请...',
    acSearching: '正在检索成员库...',
    acNoMatches: '未找到匹配的已注册成员',
    acUseCustom: (email: string) => `直接邀请新邮箱：${email}`,
    acAddedBadge: '已添加',

    // Stage 1: PM Markdown Studio
    pmRawTitle: '零门槛大白话需求输入',
    pmRawSubtitle: '输入业务想法由 AI 生成规范 Markdown；也可直接在右侧拖入本地 .md 或通过 PageSpec 一键同步。',
    pmRawLabel: '初始产品想法 / 需求背景',
    pmRawPlaceholder: '例如：新增活动报名与核销功能，名额满员时按钮置灰，现场扫码核销需防重复...',
    pmSkipDesignLabel: '本任务为纯后端 / 无 UI 变更（定稿后跳过 Stage 2 设计阶段）',
    pmGeneratingBtn: 'AI 正在生成结构化 PRD...',
    pmRegenerateBtn: '按原始想法重新生成',
    pmGenerateBtn: 'AI 一键生成标准 Markdown PRD',
    pmRefineTitle: (v: number) => `AI 基于当前 PRD (v${v}) 继续迭代修改`,
    pmRefineHint: '直接描述要增删改的内容（会保留右侧未保存的手改内容，按 ⌘/Ctrl+Enter 快速提交）。',
    pmRefinePlaceholder: '例如：第 3 节增加手机号脱敏展示规则；把导出功能移到二期；补充未登录访问时的拦截说明...',
    pmRefiningBtn: 'AI 正在按指令修订 PRD...',
    pmRefineBtn: '让 AI 基于当前文档修改',
    pmAuditTitle: 'AI 需求漏洞追问（点击选项自动写入右侧 Markdown，无需手写语法）',
    pmPrdTitle: (v: number) => `标准 Markdown PRD (v${v})`,
    pmNewMenuBtn: '新建 MD',
    pmNewMenuTitle: '手动新建空白或模板 Markdown PRD（无需 AI）',
    pmNewBlankBtn: '新建空白 MD',
    pmNewBlankDesc: '从空白编辑器开始手动撰写',
    pmNewTemplateBtn: '从 PRD 模板创建',
    pmNewTemplateDesc: '预填标准 PRD 章节骨架',
    pmManualNoAiHint: '无需 AI 即可手写，编辑时输入 @ 可直接引用本任务的 Design Assets。',
    pmExpandEditorTitle: '展开全宽编辑（收起左侧 AI 面板）',
    pmRestoreAiPanelTitle: '展开左侧 AI 辅助面板',
    pmImportBtn: '导入 .md',
    pmImportingBtn: '解析导入中...',
    pmImportTooltip: '从本地选择 .md 或 PageSpec .specbundle.zip 导入',
    pmTabPreview: '渲染预览',
    pmTabSplit: '分栏编辑',
    pmTabEdit: '源码编辑',
    pmDropOverlay: '松手导入 Markdown (.md) 或 PageSpec .specbundle.zip 作为需求文档',
    pmDropIdle: '拖拽本地 .md 文件到此处、点击上传，或直接下方手动新建',
    pmDropImporting: '正在解析并保存 Markdown 文档...',
    pmDropDesc: '支持 .md / .markdown / .txt 以及 PageSpec 导出的 .specbundle.zip（自动上传配图）；也可左侧 AI 生成或直接手动编写。',
    pmSaveDraft: '保存草稿',
    pmFinalizeDesign: '需求定稿 · 通知设计/开发',
    pmFinalizeDev: '需求定稿 · 通知开发编码',
    pmSubmitting: '提交中...',
    pmErrNoRaw: '请先在左侧输入产品想法或需求描述。',
    pmErrNoPrdRefine: '当前尚无已生成的 PRD 文档，请先生成或导入后再进行 AI 迭代修改。',
    pmErrNoInstruction: '请输入希望 AI 修改、新增或删除的具体指令。',
    pmErrNoPrdFinalize: '请先点击 AI 生成、拖入本地 Markdown 或手动填写需求文档后再定稿。',
    pmConfirmRegenTitle: '确认按原始想法重新生成 PRD？',
    pmConfirmRegenDesc: (v: number) =>
      `当前标准 Markdown PRD (v${v}) 已有内容。按原始想法重新生成将完全覆盖当前文档（旧版本会保留在修订历史中）。如果只想局部修改，建议使用左侧的「AI 基于当前 PRD 迭代修改」。`,
    pmConfirmRegenBtn: '确认覆盖并重新生成',
    pmConfirmImportTitle: '确认导入文件覆盖当前 PRD？',
    pmConfirmImportDesc: (name: string, v: number) =>
      `即将导入本地文件 "${name}" 并覆盖当前 PRD (v${v}) 的全部内容，原有版本会自动归档至修订记录。确认继续覆盖吗？`,
    pmConfirmImportBtn: '确认覆盖导入',
    pmConfirmBlankTitle: '确认清空当前内容并新建空白 PRD？',
    pmConfirmBlankDesc: (v: number) =>
      `当前标准 Markdown PRD (v${v}) 已有内容。新建空白文档将清空当前编辑草稿（历史已保存版本不会丢失）。确认继续吗？`,
    pmConfirmBlankBtn: '清空并新建空白',
    pmConfirmTemplateTitle: '确认用标准 PRD 模板覆盖当前内容？',
    pmConfirmTemplateDesc: (v: number) =>
      `当前标准 Markdown PRD (v${v}) 已有内容。载入标准 PRD 模板将替换当前编辑区草稿。确认继续吗？`,
    pmConfirmTemplateBtn: '覆盖并载入模板',
    pmNoticeRemoteSync: (v: number) => `检测到远端 PRD 已更新（v${v}），已自动同步最新内容`,
    pmNoticeGenerated: (model: string, v: number, masked: number) =>
      `AI (${model}) 已生成标准 Markdown PRD v${v}${masked > 0 ? `（已自动脱敏 ${masked} 处敏感信息）` : ''}`,
    pmNoticeRefined: (model: string, v: number, stale: number) =>
      `AI (${model}) 已基于当前文档迭代更新至 v${v}${stale > 0 ? `，已自动将 ${stale} 条受影响测试项标为「待复核」` : ''}`,
    pmNoticeBundleImported: (name: string, count: number, stale: number) =>
      `已解析导入 "${name}"（含 ${count} 张配图并自动重写链接）${stale > 0 ? `，并已将 ${stale} 条受影响测试项标为「待复核」` : ''}`,
    pmNoticeFileImported: (name: string, v: number, stale: number) =>
      `已从本地文件 "${name}" 导入并保存为标准 Markdown PRD (v${v})${stale > 0 ? `，已自动将 ${stale} 条受影响测试项标为「待复核」` : ''}`,
    pmNoticeAssetUploaded: (name: string) =>
      `已上传 "${name}" 至 Design Assets 并自动插入当前 PRD。`,
    pmNoticeSaved: 'PRD 需求文档已保存',
    pmNoticeSavedStale: (n: number) =>
      `PRD 已保存！检测到需求变更，已自动将 ${n} 条受影响测试项标为「待复核」`,
    pmNoticeFinalized: '需求已定稿，已自动发送站内信通知下游角色！',
    pmLightboxFallbackTitle: '设计图预览',

    // Markdown Toolbar Editor
    mdToolbarAria: 'Markdown 快捷排版工具栏',
    mdGroupHeadings: '标题级别',
    mdGroupInline: '行内格式',
    mdGroupLists: '列表与引用',
    mdGroupInsert: '插入块元素',
    mdGroupHistory: '撤销与重做',
    mdPlaceholder: '在此编写或用上方工具栏快速排版标准 Markdown PRD（输入 @ 可引用 Design Assets）...',
    mdH1Title: '切换一级文档标题 (#)',
    mdH2Title: '切换二级章节标题 (##)',
    mdH3Title: '切换三级子标题 (###)',
    mdBoldTitle: '切换加粗 (⌘/Ctrl + B)',
    mdItalicTitle: '切换斜体 (⌘/Ctrl + I)',
    mdCodeTitle: '切换行内代码 / 字段名',
    mdUlTitle: '切换无序要点列表',
    mdOlTitle: '切换有序步骤列表',
    mdTodoTitle: '切换待办验收项',
    mdQuoteTitle: '切换引用 / 备注提示',
    mdTableTitle: '一键插入字段规则表格',
    mdTableLabel: '表格',
    mdFlowTitle: '一键插入 Mermaid 业务流程图',
    mdFlowLabel: '流程图',
    mdDesignAssetTitle: '插入 Design Assets 设计资源（也可在正文输入 @）',
    mdDesignAssetLabel: '设计图',
    mdHrTitle: '插入分割线',
    mdUndoTitle: '撤销 (⌘/Ctrl + Z)',
    mdRedoTitle: '重做 / 还原 (⌘+⇧+Z / Ctrl+Y)',
    mdPreviewEmpty: '实时渲染预览区',
    mdH1Fallback: '文档主标题',
    mdH2Fallback: '新章节标题',
    mdH3Fallback: '子标题',
    mdBoldFallback: '重点内容',
    mdItalicFallback: '斜体文字',
    mdUlFallback: '要点说明',
    mdOlFallback: '操作步骤',
    mdTodoFallback: '验收标准',
    mdQuoteFallback: '补充备注或约束条件',
    mdMentionHeader: 'Design Assets 设计资源',
    mdMentionHint: 'Enter 插图 · Shift+Enter 链接',
    mdMentionSearchPlaceholder: '搜索画板名称或设计链接...',
    mdMentionDesignLinkLabel: '在线设计稿链接',
    mdMentionInsertLinkTip: '仅插入文字链接而非大图 (Shift+Enter)',
    mdMentionEmpty: '当前任务尚未上传任何设计资源。',
    mdMentionNoMatch: '未找到匹配的设计资源。',
    mdMentionUploadBtn: '上传图片到 Design Assets 并插入',
    mdMentionUploading: '正在上传至 Design Assets...',

    // Stage 2: Design Asset Hub
    designCardTitle: '设计稿地址登记与画板资源托管',
    designCardSubtitle:
      '支持双轨接入：贴入 Figma / Zeplin / Sketch / 蓝湖 / Mockplus / MasterGo / Pixso 等在线设计稿地址由 PageSpec 一键抓取，或直接在下方手动上传本地设计图（PNG / JPG / SVG / WebP）供 AI 视觉走查与测试对照。',
    designMarkReady: '设计就绪 · 通知开发',
    designSaveUrl: '保存地址',
    designOpenLanhu: '打开设计稿去抓取',
    designDropIdle: '支持拖拽、剪贴板粘贴（⌘/Ctrl+V）或点击此处批量上传本地设计图（PNG / JPG / SVG / WebP）',
    designDropUploading: '正在上传高清画板...',
    designSourcePageSpec: 'PageSpec 导入',
    designSourceLocal: '本地上传',
    designDeleteArtboard: '删除画板',
    designDeleteArtboardAria: (name: string) => `删除画板 ${name}`,
    designPreviewArtboardAria: (name: string) => `查看大图 ${name}`,
    designSelectArtboardAria: (name: string) => `勾选画板 ${name} 参与联审`,
    designAuditSingleBtn: '走查此图',
    designAuditSingleAria: (name: string) => `走查此图 ${name}`,
    designStatusAudited: '已走查',
    designStatusPending: '待走查',
    designStatusSvgVector: 'SVG 矢量',
    designSvgExcludedTip: '纯 SVG 矢量资源不参与多模态位图视觉走查',
    designMaxSelectedHint: '单次最多勾选 3 张同页关联态画板联审，多模块请分批走查以保证精度。',
    designSelectionCount: (n: number, max: number) => `已勾选 ${n}/${max} 张画板待联审`,
    designClearSelection: '清空勾选',
    designCoAuditBtn: (n: number, max: number) => `联审选中画板 (${n}/${max})`,
    designViewReportBtn: '查看结论',
    designReportSummaryTab: '任务汇总视图',
    designReportMetaModel: (model: string) => `走查模型：${model}`,
    designErrSelectArtboard: '请先点选 1~3 张位图画板，或直接点击画板卡片上的「走查此图」。',
    designChecklistTitle: 'AI 必画边缘状态与组件复用清单',
    designAnalyzing: '分析中...',
    designGenChecklist: 'AI 生成状态清单',
    designReusePrefix: '复用提示：',
    designChecklistEmpty: '点击右上角按钮，让 AI 基于 PRD 自动提醒设计师容易漏画的空态、报错态与复用组件。',
    designVisionTitle: '多模态 AI 设计图-PRD 一致性走查',
    designAuditing: '审图中...',
    designRunAudit: '执行 AI 视觉走查',
    designVisionEmpty:
      '点击任意位图画板卡片上的「走查此图」即可局部精准审图，也可勾选 1~3 张同页面关联态画板点击「联审选中画板」避免跨页误报。',
    designNoticeUrlSaved: '设计稿地址已保存！可点击右侧打开后用 PageSpec 一键抓取同步，或在下方直接上传设计图。',
    designNoticeChecklist: (model: string) => `AI (${model}) 已生成 UI 必画边缘状态与组件复用清单`,
    designNoticeUploaded: (n: number) => `已上传 ${n} 张设计画板至平台（供 AI 视觉走查与 Stage 4 测试对照）`,
    designNoticeVision: (model: string) => `AI (${model}) 视觉走查已完成`,
    designNoticeVisionBatch: (model: string, count: number) =>
      `AI (${model}) 已完成 ${count} 张设计画板的精准视觉走查`,
    designNoticeReady: '设计已标记就绪，已发站内信通知开发人员进入 Stage 3！',

    // Stage 3: API Spec Panel
    apiDropOverlay: '松手导入本地 API 接口规格 Markdown (.md)',
    apiTitle: 'API 接口规格文档',
    apiSyncedBadge: (v: number) => `v${v} · 已同步`,
    apiUnsyncedBadge: '未同步',
    apiSubtitle:
      '通过 PageSpec 的 API 标签页抓取 Swagger / Knife4j / Apifox / Redoc 并同步，或拖入本地 .md；保存后自动纳入 specs/api/ 与 Stage 4 接口测试用例生成。',
    apiImporting: '导入中...',
    apiImportBtn: '导入 .md',
    apiExpandTip: '展开 API 文档',
    apiCollapseTip: '收起 API 文档',
    apiEmptyTitle: '尚未同步 API 接口文档',
    apiEmptyDesc:
      '可在 Swagger / Apifox / Knife4j 页面用 PageSpec API Tab 一键同步至本任务，或直接拖入本地 .md 文件 / 切换「源码编辑」手写。',
    apiSaveBtn: '保存 API 接口文档',
    apiConfirmTitle: '确认覆盖当前 API 接口文档？',
    apiConfirmDesc: (name: string, v: number) =>
      `即将导入本地文件 "${name}" 并覆盖当前 API 接口规格（v${v}），旧版本会自动保留在修订历史中。确认继续吗？`,
    apiConfirmBtn: '确认覆盖导入',
    apiNoticeRemote: (v: number) => `检测到远端 API 接口规格已同步更新（v${v}）`,
    apiNoticeSaved: (v: number, stale: number) =>
      `API 接口规格已保存（v${v}）${stale > 0 ? `，已自动将 ${stale} 条受影响的「接口与权限安全」测试项标为待复核` : ''}`,
    apiNoticeImported: (name: string, v: number, stale: number) =>
      `已从 "${name}" 导入并保存 API 接口规格（v${v}）${stale > 0 ? `，已自动将 ${stale} 条「接口与权限安全」测试项标为待复核` : ''}`,

    // Stage 3: Dev Context Bridge
    devSyncTitle: '一键同步全套规格至本地工程 specs/{prd,design,api}',
    devSyncSubtitle:
      '直接选择你的本地项目根目录，自动创建 specs/prd、specs/design、specs/api（老项目已有 requirements/ 自动兼容）喂给 Cursor / Claude Code。',
    devSyncBtn: '一键同步至本地项目目录',
    devSyncingBtn: '同步写入中...',
    devDownloadZip: '下载 specs.zip',
    devCopyPrompt: '复制 AI 指令',
    devCopiedPrompt: '已复制',
    devRepoTitle: '本地开发完成后：登记目标项目库与分支并提测',
    devRepoSubtitle: '填入涉及的前后端代码仓库地址与分支名，提交测试后系统自动发站内信通知项目测试角色开始验收。',
    devSubmitQaBtn: '提交测试 · 站内信通知 QA',
    devSubmittingQaBtn: '提测中...',
    devPreviewUrlLabel: '提测预览地址（可选）',
    devDeployNotesLabel: '上线变更与验证注意事项（SQL / 配置 / 环境变量）',
    devDeployNotesEditPlaceholder: '可直接粘贴多行 SQL、Nginx/环境变量配置或验证注意点...',
    devSaveChanges: '保存修改',
    devStagingPrefix: '提测预览：',
    devDeployNotesHead: '上线变更与验证注意事项',
    devEditRepoTitle: '编辑备注与预览地址',
    devDeleteRepoTitle: '移除仓库',
    devRepoUrlLabel: '项目库 Git 地址 *',
    devSourceBranchLabel: '开发分支 (Source Branch) *',
    devTargetBranchLabel: '目标自动发布分支 (Target Branch)',
    devDeployNotesFormLabel: '上线变更与验证注意事项（可选，支持多行 SQL / 服务器配置片段）',
    devDeployNotesPlaceholder:
      '例如：\n1. 新增报名表索引：ALTER TABLE enrollments ADD INDEX idx_act (activity_id);\n2. 新增环境变量：MAX_RETRY=3（完整脚本可在下方上传附件）',
    devAddRepoBtn: '添加关联仓库分支',
    devErrMissingRepo: '请填写目标 Git 项目库地址与开发分支名。',
    devNoticeSynced: (files: number, imgs: number, root: string) =>
      `已同步 ${files} 份规格与 ${imgs} 张图片至本地工程 ${root}/ 目录！`,
    devNoticeRepoUpdated: (name: string) => `已更新仓库 "${name}" 的上线变更说明`,
    devNoticeRepoAdded: '已绑定项目库与开发分支！',
    devNoticeSubmittedQa: '已提交提测，系统已向项目测试成员发送实时站内信！',

    // Release Attachments Panel
    attDefaultTitle: '上线变更附件（SQL 脚本 / 服务器配置 / 运维文档）',
    attDefaultSubtitle: '上传的附件走鉴权下载与私有存储隔离，Stage 3 提测与 Stage 5 发布页共用展示、在线查看与核对。',
    attStage5Title: '上线变更附件与发版执行核对（SQL / 服务器配置 / 运维文档）',
    attStage5Subtitle: '发版前后按执行时机逐项核对并勾选，支持在线预览复制与安全鉴权下载。',
    attVerifiedCount: (done: number, total: number) => `执行核对：${done} / ${total}`,
    attCatSql: 'SQL 变更',
    attCatConfig: '服务器配置',
    attCatOps: '运维文档',
    attTimingBefore: '发版前执行',
    attTimingAfter: '发版后执行',
    attTimingRef: '参考配置',
    attNotePrefix: '说明：',
    attUploadedBy: '上传人：',
    attVerifiedBy: (who: string) => `已由 ${who} 核对执行`,
    attPreviewBtn: '在线查看',
    attDownloadBtn: '下载',
    attDeleteBtn: '删除附件',
    attEmptyReadonly: '本次任务未附带 SQL 脚本或服务器配置附件。',
    attNotePlaceholder: '附件说明（可选，例如：新增活动表索引，需在发版前于主库执行）',
    attUploadBtn: '选择并上传附件',
    attUploadingBtn: '上传中...',
    attSecurityTip:
      '支持 .sql / .conf / .yml / .json / .toml / .ini / .sh / .env.example / .md / .txt / .pdf / .zip（单文件 ≤ 10MB）。安全提醒：请勿上传真实生产数据库密码或有效私钥。',
    attCopyAll: '复制全文',
    attCopiedAll: '已复制全文',
    attLoadingPreview: '正在加载文件内容...',
    attPreviewFailed: (msg: string) => `加载预览失败：${msg}`,
    attFileTooLarge: (name: string) => `文件 "${name}" 超过 10MB 限制`,
    attNoticeUploaded: (n: number) => `已安全上传 ${n} 个上线变更附件！`,
    attNoticeDeleted: (name: string) => `已删除附件 "${name}"`,
    attAriaCheck: (name: string) => `标记已执行核对：${name}`,
    attAriaCategory: '附件分类',
    attAriaTiming: '执行时机',

    // Stage 4: QA Interactive Test List
    qaTitle: 'AI 交互式测试检验清单 (TODO Checklist)',
    qaSubtitle: 'AI 结合 PRD 与设计画板生成可编辑检验项；测试实测逐条打钩至 100% 通过后解锁发布放行。',
    qaApiSpecBtn: (v: number) => `API 规格 v${v} · 查看`,
    qaApiSpecTip: '点击速览已关联的 API 接口规格（AI 生成测试文档时会自动结合此文档）',
    qaApiSpecNone: '未关联 API 规格',
    qaApiSpecNoneTip: '可在 Stage 3 同步 Swagger/Apifox 接口文档，让 AI 生成更精准的接口测试项',
    qaProgressBadge: (passed: number, total: number, rate: number) =>
      `检验进度：${passed} / ${total} (${rate}%)`,
    qaGeneratingBtn: 'AI 生成中...',
    qaAppendBtn: 'AI 补充生成用例',
    qaGenerateBtn: 'AI 一键生成测试文档',
    qaApprovingBtn: '放行中...',
    qaApproveBtn: '测试完成 · 通知开发发布',
    qaStaleAlert: (n: number) =>
      `检测到上游需求或接口发生了增量变更，有 ${n} 条历史已通过用例被标记为「待复核 (Stale)」，请重新确认勾选。`,
    qaFailedAlert: (n: number) => `当前有 ${n} 条测试项未通过，系统已自动发站内信打回开发修复。`,
    qaCatCore: '正向主流程',
    qaCatUi: 'UI与设计图对齐',
    qaCatEdge: '异常与边界值',
    qaCatApi: '接口与权限安全',
    qaAddTitlePlaceholder: '手动补充一条测试检验项标题...',
    qaAddExpectedPlaceholder: '预期结果（可选）',
    qaAddBtn: '新增条目',
    qaEmptyTitle: '暂无测试检验项',
    qaEmptyDesc: '点击上方「AI 一键生成测试文档」即可根据需求与设计稿瞬间拆解出可勾选测试清单。',
    qaStatusPassed: '已通过',
    qaStatusFailed: '未通过打回',
    qaStatusStale: '需求变更待复核',
    qaStepsPlaceholder: '操作步骤',
    qaExpectedPlaceholder: '预期结果',
    qaStepsPrefix: '步骤：',
    qaExpectedPrefix: '预期结果：',
    qaEditTitle: '编辑调整测试项',
    qaPassBtn: '通过',
    qaPassedBtn: '已通过',
    qaRejectTitle: '标记失败并打回开发',
    qaRejectBtn: '打回',
    qaUploadEvidenceBtn: '传截图',
    qaEvidenceChooseBtn: '拍照 / 选择 Bug 截图',
    qaEvidenceSelected: '已选择截图证据',
    qaEvidenceClear: '移除',
    qaDeleteTitle: '删除条目',
    qaFailReasonLabel: '打回失败原因',
    qaFailReasonPlaceholder: '例如：点击报名按钮接口返回 500，未展示错误提示',
    qaFailScreenshotLabel: '附带报错截图（可选，亦可在 PageSpec 侧边栏一键自动截屏抓报错）',
    qaConfirmRejectBtn: '确认打回并站内信通知开发',
    qaFailDefaultNote: '实测不符合预期，请排查修复',
    qaFailReasonPrefix: '打回原因：',
    qaFailPagePrefix: '页面：',
    qaApiDialogTitle: (v: number) => `关联 API 接口规格文档 (v${v})`,
    qaNoticeGenerated: (model: string, n: number) =>
      `AI (${model}) 已根据 PRD 与设计图生成 ${n} 条交互式测试 TODO 检验项！`,
    qaNoticeRejected: '已标记失败并自动发送站内信通知开发人员修复！',
    qaNoticeApproved: '🎉 测试 100% 通过！已发高优站内信通知开发人员本地更新 release 分支触发自动发布！',
    qaAriaPass: (title: string) => `标记通过：${title}`,

    // Stage 5: Release Automation Hub
    relLockedNotice:
      'Stage 5 发布门禁尚未解锁：请先在 Stage 4 将测试 TODO 清单 100% 勾选通过并点击「测试完成 · 通知开发发布」。',
    relHeroReleased: '自动发布已完成 · 线上环境已生效',
    relHeroWaiting: '测试已放行 · 等待开发本地推送 release 分支触发自动部署',
    relHeroSubtitle: (branch: string) =>
      `彻底终结“发完运维邮件后的黑盒等待”：开发在本地将代码更新至 ${branch} 分支后，CI/CD 发布流水线将自动编译部署并通过入站 Webhook 回执本页面。`,
    relOpenLiveBtn: '打开线上生产页面查看效果',
    relStep1Title: '测试 100% 勾选放行',
    relStep1Desc: '系统已自动发站内信通知开发人员执行发布',
    relStep2Title: (branch: string) => `本地更新 ${branch} 分支`,
    relStep2Desc: '零服务端私钥托管，由开发在本地安全推送更新',
    relStep3Title: 'CI/CD 自动部署生效',
    relStep3Waiting: '正在等待入站 Webhook 部署回执...',
    relStep3WaitingPolling: (sec: number) => `每 ${sec} 秒自动侦听入站 Webhook 部署回执（后台休眠）...`,
    relStep3WaitingOnDemand: '等待入站 Webhook 回调（切回页面或点击「刷新状态」立即检测）',
    relCheckStatusBtn: '刷新状态',
    relLocalCmdLabel: '开发人员本地一键发布命令（无需托管 Git Token 至服务器）',
    relCopyCmd: '复制发布命令',
    relCopiedCmd: '已复制命令',
    relNotesCardTitle: '本次上线变更与验证注意事项',
    relNotesCardSubtitle: '来自 Stage 3 登记的 SQL、环境变量或服务器配置片段，发版前请逐项核对。',
    relCopyContent: '复制内容',
    relWebhookTitle: '项目专属入站 Release Webhook',
    relWebhookSubtitle: (branch: string) =>
      `将下方回调地址配置到 GitHub Webhooks（勾选 Push & Deployment statuses）或公司自建 GitLab CI，即可在 ${branch} 部署成功瞬间自动点亮上方绿灯。`,
    relFallbackTitle: '手动确认发布兜底 & 传统流程摘要',
    relConfirmManualBtn: '我已在本地推送完成（手动完结任务）',
    relConfirmingBtn: '提交中...',
    relCopyLegacyBtn: '复制上线说明文本（供传统人工邮箱流程使用）',
    relCopiedLegacyBtn: '已复制上线摘要',
    relNoticeConfirmed: '🎉 已确认发布上线并向项目全员发送上线成功站内信！',

    // Stage-Scoped AI Prompt Drawer
    promptActiveBadge: '已配置',
    promptDraftBadge: '已修改未保存',
    promptSaveBtn: '保存为项目默认规范',
    promptSavedBtn: '已保存至项目',
    promptSaveScopeHint: '当前编辑内容立即对下次 AI 生成生效；点击保存即可同步复用至本项目全部任务。',
    promptReadonlySaveHint: '当前修改仅对本次生效（合规模式下仅本阶段对应角色或项目负责人可保存为项目默认）。',
    promptPmTitle: 'PM AI 系统提示词与业务规范',
    promptPmHint: '配置项目术语表、PRD 写作规范或合规约束，自动喂给本阶段的 AI 生成与迭代修改。',
    promptPmPlaceholder: '例如：所有 PRD 必须明确 401/403/409 错误码、防连点限流阈值、手机号脱敏规则与空态交互...',
    promptDesignTitle: '设计规范与组件库复用提示词',
    promptDesignHint: '同时喂给「AI 边缘状态清单」与「多模态视觉走查」，确保建议贴合团队设计系统与前端组件库。',
    promptDesignPlaceholder: '例如：Vue 组件严禁写 <style> 块，优先复用 .sl-card / .sl-empty-state 与原生 <dialog> 规范...',
    promptQaTitle: 'QA 测试基线与回归提示词',
    promptQaHint: '配置团队必测安全基线、权限校验或兼容性回归规则，自动喂给 AI 生成测试 TODO 清单。',
    promptQaPlaceholder: '例如：必须覆盖并发防重、未登录 401 / 越权 403 拦截、弱网超时重试以及零控制台报错校验...',

    // Project Settings
    setSwitchProjectLabel: '当前项目',
    setConfigTitle: '项目空间配置 & 自动发布接入',
    setNameLabel: '项目名称',
    setModeLabel: '治理模式（适配小团队 ⇄ 大企业）',
    setModeAgileOpt: '敏捷模式（小团队全员可推进全流程）',
    setModeComplianceOpt: '合规门禁模式（按角色校验、禁止开发自测过门禁）',
    setIntegrationsTitle: 'Webhook 外部集成',
    setImWebhookLabel: 'IM 群机器人通知（全球 & 国内主流平台）',
    setImProviderLabel: 'IM 平台',
    setImProviderNone: '未启用（仅站内信通知）',
    setImProviderSlack: 'Slack（Incoming Webhook）',
    setImProviderDiscord: 'Discord（频道 Webhook）',
    setImProviderTelegram: 'Telegram（Bot API）',
    setImProviderFeishu: '飞书 / Lark（自定义机器人）',
    setImProviderDingtalk: '钉钉（自定义机器人）',
    setImProviderWecom: '企业微信（群机器人）',
    setImProviderGeneric: '通用 JSON Webhook（n8n / Zapier / WhatsApp / Server酱）',
    setImLocaleLabel: '群推送语言',
    setImLocaleEn: 'English',
    setImLocaleZh: '简体中文',
    setImUrlLabel: 'Webhook 地址',
    setImTgTokenLabel: 'Telegram Bot Token',
    setImTgChatLabel: 'Telegram Chat ID（群组 / 频道）',
    setImTgTopicLabel: 'Topic ID（话题群可选）',
    setImSecretLabel: '加签密钥（可选，HMAC-SHA256）',
    setImEventsLabel: '订阅推送事件',
    setImEvtPrd: 'PRD 定稿',
    setImEvtDesign: '设计就绪',
    setImEvtQaSubmit: '提交测试',
    setImEvtQaReject: 'QA 打回',
    setImEvtQaApprove: '准予发布',
    setImEvtReleased: '上线完成',
    setImHintSlack: '自动发送 Slack Block Kit 卡片并附带任务直达链接。',
    setImHintDiscord: '按事件自动着色发送 Discord Embed 卡片（驳回红色、上线绿色）并附带任务链接。',
    setImHintTelegram:
      '通过 @BotFather 创建机器人并拉入群组，填入群 Chat ID（如 -100...）；超级群话题可补充 Topic ID。',
    setImHintFeishu:
      '发送飞书交互卡片并自带 [SpecLoop] 前缀；如群机器人开启「签名校验」，填写下方加签密钥即可。',
    setImHintDingtalk:
      '发送钉钉 Markdown 消息并自带 [SpecLoop] 前缀；如开启「加签」，填入 SEC... 密钥自动计算签名。',
    setImHintWecom:
      '发送企业微信 Markdown 通知；个人微信用户可通过企业微信「微信插件/互通群」合规接收。',
    setImHintGeneric:
      '推送标准结构化 JSON（可选附带 X-SpecLoop-Signature-256 验签头），适合桥接 WhatsApp、Teams、n8n 或 Server酱。',
    setImHintSsrf: '默认拦截内网/回环/云元数据地址防 SSRF；纯内网自托管可通过环境变量 ALLOW_PRIVATE_WEBHOOKS=true 放行。',
    setImReadonlyConfigured: (provider: string, locale: string, count: number) =>
      `已启用：${provider}（${locale} · ${count} 个订阅事件）—— 凭据已对非 Owner 成员脱敏隐藏。`,
    setImReadonlyNone: '该项目尚未配置外部 IM 群机器人。',
    setImShowSecret: '显示密钥',
    setImHideSecret: '隐藏密钥',
    setImTestBtn: '发送测试消息',
    setImTestingBtn: '发送中...',
    setImTestSuccess: '测试通知已成功送达群机器人！',
    setImKeywordHint: '推送消息自动携带 [SpecLoop] 前缀，可直接通过飞书/钉钉的「SpecLoop」自定义关键词校验。',
    setImDisabledTip: '当前项目空间已禁止对外发起群机器人测试请求。',
    setInboundWebhookLabel: '本项目专属入站 Release Webhook（单项目独立接入 / 简易 curl）',
    setGlobalWhSharedHint:
      '多个项目共用同一前后端代码库或 PM 交接？可由系统超管配置一次「全局/组织级 Release Webhook」，此后新建项目或换人开发无需再改 GitHub / GitLab。',
    setGlobalWhAdminLink: '前往超管后台配置 →',
    setRotateBtn: '重置密钥',
    setRotatingBtn: '重置中...',
    setRotateSuccess: '入站 Release Webhook 密钥已轮换！请及时将新地址更新至 GitHub / GitLab。',
    setRotateConfirmTitle: '确认重置 Release Webhook 密钥？',
    setRotateConfirmDesc:
      '生成新密钥后，旧的 Release Webhook 地址将立即失效。已配置旧地址的 GitHub / GitLab 流水线需同步替换为新地址才能继续回执上线状态。',
    setRotateConfirmBtn: '确认立即重置',
    setCiUsageSummary: '查看 GitHub / GitLab CI 接入示例（curl）',
    setCiUsageDesc: '在 GitHub / GitLab 仓库 Webhooks 填入上方地址（勾选 Push 或 Deployment/Pipeline），或在部署脚本末尾追加：',
    setSaveBtn: '保存项目配置',
    setMembersTitle: '项目成员与岗位角色分配',
    setMembersSubtitle:
      '系统将根据以下角色自动派发站内信（如提测自动通知 QA，100% 通过自动通知 DEV 执行本地发布）。',
    setMembersHandoffHint:
      '支持多 Owner 共管交接：PM 请假或换人时，直接将接任 PM 设为本项目的 Owner + PM 即可无缝接管，无需新建重复项目（系统会保护至少保留 1 位 Owner）。',
    setEmailLabel: '添加或更新成员邮箱',
    setRolesLabel: '赋予角色标签（支持一人多角色）',
    setRolesHint: '请至少勾选 1 个角色标签后再提交。',
    setErrSelectRole: '请至少为该成员勾选 1 个角色标签。',
    setEditMemberTitle: '编辑该成员角色',
    setUpsertBtn: '添加 / 更新成员角色',
    setRoleOwner: 'Owner 负责人',
    setRolePm: 'PM 产品',
    setRoleDesigner: 'UI 设计',
    setRoleDev: 'DEV 开发',
    setRoleQa: 'QA 测试',
    setNoticeSaved: '项目配置已保存',
    setNoticeMemberSaved: '已添加/更新项目成员与角色标签，该成员已自动获准无密码登录并接收对应节点站内信！',
    setReadonlyTip: '只读模式：当前角色非项目 Owner，请联系项目负责人或系统管理员修改项目配置与成员。',

    // Admin Console
    adminTitle: '系统超管后台 (ADMIN_GRANTS)',
    adminSubtitle: '查看双栖运行状态、动态管理无密码白名单与审计流水。',
    adminRuntimeTitle: '运行底座与环境变量状态',
    adminRuntimeLabel: '运行模式 (RUNTIME)',
    adminBaseUrlLabel: '应用基址 (APP_BASE_URL)',
    adminMailLabel: '发码通道',
    adminNotifPollLabel: '站内信定时轮询',
    adminNotifPollDisabled: '已关闭（首屏 / 切路由 / 切回前台 / 点铃铛按需拉取）',
    adminNotifPollEnabled: (sec: number) => `已开启（每 ${sec} 秒，仅前台标签页 + 跨 Tab 共享）`,
    adminPolicyLabel: '新建项目权限策略',
    adminAllowlistLabel: '环境变量白名单基线',
    adminLlmGatewayLabel: '统一 LLM 网关 (LLM_BASE_URL)',
    adminApiKeySet: '已配置',
    adminApiKeyEmpty: '空/免密',
    adminDefaultModelLabel: '默认模型 (LLM_DEFAULT_MODEL)',
    adminLlmAllowlistLabel: '白名单',
    adminAddAllowlistTitle: '动态增补无密码白名单用户',
    adminAllowEmailLabel: '允许登录邮箱',
    adminGrantAdminLabel: '同时授予系统超管权限',
    adminAddBtn: '添加至白名单',
    adminNoticeAdded: '已动态写入允许登录白名单（无需重启服务）',
    adminGlobalWhTitle: '全局 / 组织级入站 Release Webhook（共用代码库只配一次）',
    adminGlobalWhSubtitle:
      '配置到 GitHub Organization、GitLab Group 或公共仓库后永久免维护：系统按 repo_url + target_branch 自动跨项目精准匹配所有待发布任务，新建项目或 PM 换人无需改动 CI。',
    adminGlobalWhRotateBtn: '重置全局密钥',
    adminGlobalWhEnvLocked: '当前密钥由环境变量 GLOBAL_RELEASE_WEBHOOK_SECRET 锁定，不可在页面轮换。',
    adminGlobalWhRotated: '全局 Release Webhook 密钥已轮换！请及时更新 GitHub / GitLab 组织级 Webhook 密钥。',
    adminGlobalWhHeaderUrlLabel: '标准验签地址（推荐用于 GitHub Secret / GitLab Secret token）',
    adminGlobalWhSecretLabel: '全局 Webhook 密钥',
    adminGlobalWhDirectUrlLabel: '路径密钥直连地址（适合无 Header 配置的简易 CI curl）',
    adminGlobalWhUsageSummary: '查看 GitHub 组织 / GitLab 群组 / CI curl 接入方式',
    adminGlobalWhUsageDesc:
      'GitHub 填写上方标准地址并在 Secret 栏粘贴全局密钥（自动验签 X-Hub-Signature-256）；GitLab 粘贴至 Secret token 栏（自动校验 X-Gitlab-Token）；自定义 curl 必须携带 repo_url 或 repo_name：',
    adminGlobalWhRotateConfirmTitle: '确认重置全局 Release Webhook 密钥？',
    adminGlobalWhRotateConfirmDesc:
      '轮换后旧的全局密钥将立即失效，所有依赖旧密钥的 GitHub / GitLab 组织级 Webhook 在同步替换前都将返回 401/404。',
    adminAuditTitle: (n: number) => `近期合规审计流水 (${n})`,
    adminAuditRegionAria: '合规审计流水表',
    adminColTime: '时间',
    adminColActor: '操作人',
    adminColAction: '动作',
    adminColTarget: '项目 / 任务',
  },
} as const;

export type MessageKey = keyof typeof messages.en;

const pluginDictionaries: Record<Locale, Record<string, any>> = {
  en: {},
  'zh-CN': {},
};

export function registerPluginMessages(bundle: {
  en: Record<string, any>;
  'zh-CN': Record<string, any>;
}): void {
  Object.assign(pluginDictionaries.en, bundle.en);
  Object.assign(pluginDictionaries['zh-CN'], bundle['zh-CN']);
}

export function t<K extends MessageKey>(key: K): (typeof messages.en)[K] {
  return (messages[currentLocale.value]?.[key] ?? messages.en[key]) as (typeof messages.en)[K];
}

export function tPlugin<T = string>(key: string): T {
  return (pluginDictionaries[currentLocale.value]?.[key] ?? pluginDictionaries.en[key] ?? key) as T;
}
