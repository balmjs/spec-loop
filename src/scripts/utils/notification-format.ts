/**
 * Bilingual Notification Renderer (en / zh-CN)
 * Dynamically formats structured notification metadata in the viewer's active locale,
 * gracefully falling back to persisted title/content for legacy rows.
 */

import type { Locale } from './i18n';

export interface NotificationRenderSource {
  eventType: string;
  category?: 'action' | 'fyi';
  title: string;
  content: string;
  meta?: Record<string, any> | null;
}

export function isSafeHttpPreviewUrl(raw?: string | null): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function formatNotificationDisplay(
  n: NotificationRenderSource,
  locale: Locale
): { title: string; content: string } {
  const meta = n.meta && typeof n.meta === 'object' ? n.meta : null;
  const taskTitle = typeof meta?.taskTitle === 'string' ? meta.taskTitle.trim() : '';
  if (!meta || !taskTitle) {
    return { title: n.title, content: n.content };
  }

  const actor =
    (typeof meta.actorName === 'string' && meta.actorName.trim()) ||
    (locale === 'zh-CN' ? '协作成员' : 'Teammate');
  const role = typeof meta.audienceRole === 'string' ? meta.audienceRole : '';
  const isZh = locale === 'zh-CN';

  switch (n.eventType) {
    case 'prd_finalized': {
      const skipDesign = Boolean(meta.skipDesign);
      if (isZh) {
        return {
          title: `📝 需求已定稿：${taskTitle}`,
          content: skipDesign
            ? `${actor} 已定稿无 UI 变更需求，请开发者拉取 specs/prd 开始编码并登记分支提测。`
            : `${actor} 已完成标准 Markdown PRD 定稿，请设计师上传设计画板或通过 PageSpec 同步至平台。`,
        };
      }
      return {
        title: `📝 PRD Finalized: ${taskTitle}`,
        content: skipDesign
          ? `${actor} finalized a no-UI requirement. Pull specs/prd to start coding and register branches for QA.`
          : `${actor} finalized the PRD. Please upload design artboards or sync them via PageSpec.`,
      };
    }

    case 'design_ready': {
      if (meta.designUpdatedInFlight) {
        const count = Number(meta.artboardCount) || 1;
        const platform = typeof meta.platform === 'string' && meta.platform.trim() ? meta.platform.trim() : '';
        if (isZh) {
          return {
            title: `🎨 设计画板已更新 (${count} 张)：${taskTitle}`,
            content: `${actor} 已${platform ? `从 ${platform} ` : ''}同步更新设计画板至任务，请留意设计变更。`,
          };
        }
        return {
          title: `🎨 Design Updated (${count}): ${taskTitle}`,
          content: `${actor} synced updated design artboards${platform ? ` from ${platform}` : ''} mid-flight. Review the latest changes.`,
        };
      }
      if (role === 'pm' || n.category === 'fyi') {
        if (isZh) {
          return {
            title: `🎨 设计稿已就绪·可审阅：${taskTitle}`,
            content: `${actor} 已完成设计画板并推进至研发阶段，可随时进入设计阶段审阅确认。`,
          };
        }
        return {
          title: `🎨 Design Ready for Review: ${taskTitle}`,
          content: `${actor} marked design assets ready and moved to Dev. Review the artboards in Stage 2 anytime.`,
        };
      }
      if (isZh) {
        return {
          title: `🎨 设计资源已就绪：${taskTitle}`,
          content: `${actor} 已完成设计画板与视觉规范绑定，请开发同学一键同步 specs/ 至本地 IDE 开始开发。`,
        };
      }
      return {
        title: `🎨 Design Assets Ready: ${taskTitle}`,
        content: `${actor} finalized artboards and visual specs. Sync specs/ into your IDE to start coding.`,
      };
    }

    case 'submitted_to_qa': {
      const branches = typeof meta.branchSummary === 'string' ? meta.branchSummary.trim() : '';
      const previewUrls = Array.isArray(meta.previewUrls)
        ? meta.previewUrls.filter((u): u is string => typeof u === 'string' && isSafeHttpPreviewUrl(u))
        : [];
      if (role === 'pm' || n.category === 'fyi') {
        if (isZh) {
          return {
            title: `🧪 开发已提测：${taskTitle}`,
            content: `开发 ${actor} 已提交${branches ? `分支 ${branches} ` : '代码'}进入测试验收${previewUrls[0] ? `，预览地址：${previewUrls[0]}` : ''}。`,
          };
        }
        return {
          title: `🧪 Submitted to QA: ${taskTitle}`,
          content: `${actor} submitted ${branches ? `branches (${branches}) ` : 'changes '}for QA testing${previewUrls[0] ? ` — preview: ${previewUrls[0]}` : ''}.`,
        };
      }
      if (isZh) {
        return {
          title: `🧪 待测试验收：${taskTitle}`,
          content: `开发 ${actor} 已提交${branches ? `分支 ${branches}` : '代码'}，请生成/核对 AI 测试 TODO 清单并开始验收。`,
        };
      }
      return {
        title: `🧪 Ready for QA Testing: ${taskTitle}`,
        content: `${actor} submitted ${branches ? `(${branches}) ` : ''}for QA. Review the AI test checklist and start verification.`,
      };
    }

    case 'qa_rejected': {
      const count = Math.max(1, Number(meta.failCount) || 1);
      const itemTitle = typeof meta.qaItemTitle === 'string' ? meta.qaItemTitle.trim() : '';
      const note = typeof meta.testerNote === 'string' ? meta.testerNote.trim() : '';
      const isP0Fyi = role === 'pm' || n.category === 'fyi';

      if (isP0Fyi) {
        if (isZh) {
          return {
            title:
              count > 1
                ? `🔴 P0 测试阻塞打回（${count} 项）：${taskTitle}`
                : `🔴 P0 测试阻塞打回：${taskTitle}`,
            content:
              count > 1
                ? `${actor} 累计标记 ${count} 项 P0 阻塞未通过${itemTitle ? `，最新「${itemTitle}」` : ''}${note ? `：${note}` : ''}，已通知开发处理。`
                : `${actor} 标记 P0 项${itemTitle ? `「${itemTitle}」` : ''}未通过${note ? `：${note}` : ''}，已通知开发紧急修复。`,
          };
        }
        return {
          title:
            count > 1
              ? `🔴 P0 QA Blocker (${count} items): ${taskTitle}`
              : `🔴 P0 QA Blocker: ${taskTitle}`,
          content:
            count > 1
              ? `${actor} flagged ${count} P0 blockers${itemTitle ? ` (latest: "${itemTitle}")` : ''}${note ? `: ${note}` : ''}. Developers have been alerted.`
              : `${actor} flagged P0 item${itemTitle ? ` "${itemTitle}"` : ''} as failed${note ? `: ${note}` : ''}. Developers have been alerted.`,
        };
      }

      if (isZh) {
        return {
          title:
            count > 1
              ? `🔴 测试打回（${count} 项未通过）：${taskTitle}`
              : `🔴 测试打回：${taskTitle}`,
          content:
            count > 1
              ? `${actor} 累计标记 ${count} 项未通过${itemTitle ? `，最新「${itemTitle}」` : ''}${note ? `：${note}` : ''}，请查看截图修复后复测。`
              : `${actor} 标记${itemTitle ? `「${itemTitle}」` : '测试项'}未通过${note ? `：${note}` : ''}，请查看截图修复后复测。`,
        };
      }
      return {
        title:
          count > 1
            ? `🔴 QA Rejected (${count} failed): ${taskTitle}`
            : `🔴 QA Rejected: ${taskTitle}`,
        content:
          count > 1
            ? `${actor} flagged ${count} failing QA items${itemTitle ? ` (latest: "${itemTitle}")` : ''}${note ? `: ${note}` : ''}. Inspect evidence and fix.`
            : `${actor} marked${itemTitle ? ` "${itemTitle}"` : ' a test item'} failed${note ? `: ${note}` : ''}. Inspect evidence and fix.`,
      };
    }

    case 'qa_approved_for_release': {
      const branches = typeof meta.branchSummary === 'string' ? meta.branchSummary.trim() : '';
      if (role === 'pm' || role === 'owner' || n.category === 'fyi') {
        if (isZh) {
          return {
            title: `🚀 测试已 100% 通过·待发版：${taskTitle}`,
            content: `测试 ${actor} 已全部验收通过，等待开发合入 release 分支发布，请协调上线窗口。`,
          };
        }
        return {
          title: `🚀 QA Passed 100% · Pending Release: ${taskTitle}`,
          content: `${actor} approved 100% of QA checks. Ready for Dev to merge and deploy — align the release window.`,
        };
      }
      if (isZh) {
        return {
          title: `🚀 测试 100% 通过·准予发布：${taskTitle}`,
          content: branches
            ? `测试 ${actor} 已全部验收通过！请立即在本地运行发布命令将分支更新到位（${branches}），自动触发线上重部署。`
            : `测试 ${actor} 已 100% 验收通过！请在本地将代码更新至 release 分支触发自动上线。`,
        };
      }
      return {
        title: `🚀 QA Passed 100% · Ready to Release: ${taskTitle}`,
        content: branches
          ? `${actor} approved all QA checks! Merge & push (${branches}) to trigger production deployment.`
          : `${actor} approved 100% of QA checks! Update the release branch locally to deploy.`,
      };
    }

    case 'release_deployed': {
      const releasedUrl =
        typeof meta.releasedUrl === 'string' && isSafeHttpPreviewUrl(meta.releasedUrl)
          ? meta.releasedUrl.trim()
          : '';
      const branch = typeof meta.branch === 'string' ? meta.branch.trim() : '';
      const commit = typeof meta.commitSha === 'string' ? meta.commitSha.slice(0, 8) : '';
      const provider = typeof meta.provider === 'string' ? meta.provider.trim() : '';
      if (provider && branch) {
        if (isZh) {
          return {
            title: `🎉 自动部署上线成功：${taskTitle}`,
            content: `分支 ${branch} (Commit ${commit || 'latest'}) 已通过 ${provider} 完成自动发布${releasedUrl ? `，立即访问：${releasedUrl}` : ''}！`,
          };
        }
        return {
          title: `🎉 Production Deployed: ${taskTitle}`,
          content: `Branch ${branch} (${commit || 'latest'}) deployed automatically via ${provider}${releasedUrl ? ` — live at: ${releasedUrl}` : ''}.`,
        };
      }
      if (isZh) {
        return {
          title: `🎉 任务已发布上线：${taskTitle}`,
          content: `${actor} 已确认 release 分支发布生效${releasedUrl ? `，线上访问地址：${releasedUrl}` : ''}。`,
        };
      }
      return {
        title: `🎉 Released to Production: ${taskTitle}`,
        content: `${actor} confirmed the release is live${releasedUrl ? ` at ${releasedUrl}` : ''}.`,
      };
    }

    default:
      return { title: n.title, content: n.content };
  }
}
