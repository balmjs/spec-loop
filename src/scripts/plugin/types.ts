import type { Component } from 'vue';
import type { Router } from 'vue-router';
import type { CurrentUser } from '@/stores/auth-store';
import type { ProjectSummary } from '@/stores/project-store';

export interface SpecLoopWebPlugin {
  readonly id: string;

  messages?: {
    en: Record<string, string | ((...args: any[]) => string)>;
    'zh-CN': Record<string, string | ((...args: any[]) => string)>;
  };

  loginLayout?: 'standard' | 'plugin-primary';

  setup?(ctx: { router: Router }): void;

  getRequestHeaders?(): Record<string, string>;

  formatAiNoticeSuffix?(res: { simulated?: boolean; simulationReason?: string }): string;

  validateMemberInvite?(
    email: string,
    user: CurrentUser | null
  ): { ok: boolean; error?: string };

  getMemberAutocompletePlaceholder?(user: CurrentUser | null): string | undefined;

  getProjectSettingsBanner?(
    project: ProjectSummary,
    canManage: boolean,
    user: CurrentUser | null
  ): string;

  getOutboundImDisabledHint?(): string;

  slots?: {
    TopBanner?: Component;
    LoginHero?: Component;
    BoardToolbarExtra?: Component;
    AdminSection?: Component;
  };
}
