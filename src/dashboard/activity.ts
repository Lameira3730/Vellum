import type { DashboardLayout, DashboardScope, DashboardStudyPeriod, DashboardWidget } from "./model.ts";
import { isDashboardWidgetType } from "./model.ts";

export type DashboardStatisticsRequest = { key: string; period: DashboardStudyPeriod; spaceId: string | null };
export type DashboardSessionRequest = { key: string; spaceId: string | null; limit: number };
export type DashboardActivityPlan = { statistics: DashboardStatisticsRequest[]; sessions: DashboardSessionRequest[]; needsGoals: boolean; missingSpaceIds: string[] };

/** SQLite timestamps are Unix seconds; Date.now() is milliseconds. */
export function formatRelativeUpdate(timestampSeconds: number, nowMilliseconds = Date.now()): string {
  if (!Number.isFinite(timestampSeconds)) return "Unknown";
  const days = Math.max(0, Math.floor((nowMilliseconds / 1000 - timestampSeconds) / 86_400));
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : `${days}d ago`;
}

export function dashboardStatisticsRequestKey(period: DashboardStudyPeriod, spaceId: string | null): string {
  return `${period}:${spaceId ?? "global"}`;
}
export function dashboardSessionRequestKey(spaceId: string | null): string {
  return spaceId ?? "global";
}
export function dashboardWidgetSpaceId(widget: DashboardWidget, scope: DashboardScope): string | null {
  if (scope.kind === "space") return scope.spaceId;
  const config = widget.configuration as Record<string, unknown>;
  return typeof config.spaceId === "string" && config.spaceId ? config.spaceId : null;
}

export function planDashboardActivity(layout: DashboardLayout | null, scope: DashboardScope, validSpaceIds: ReadonlySet<string>): DashboardActivityPlan {
  const statistics = new Map<string, DashboardStatisticsRequest>();
  const sessions = new Map<string, DashboardSessionRequest>();
  const missingSpaceIds = new Set<string>();
  let needsGoals = false;
  for (const widget of layout?.widgets ?? []) {
    if (!isDashboardWidgetType(widget.type)) continue;
    const config = widget.configuration as Record<string, unknown>;
    const spaceId = dashboardWidgetSpaceId(widget, scope);
    if (spaceId && !validSpaceIds.has(spaceId)) { missingSpaceIds.add(spaceId); continue; }
    const addStatistics = (period: DashboardStudyPeriod) => {
      const key = dashboardStatisticsRequestKey(period, spaceId);
      statistics.set(key, { key, period, spaceId });
    };
    switch (widget.type) {
      case "studyTime":
      case "studyActivityChart":
        addStatistics(config.period as DashboardStudyPeriod);
        break;
      case "studyStreak":
      case "activityHeatmap":
        addStatistics("thisWeek");
        break;
      case "studyGoalProgress":
        needsGoals = true;
        addStatistics("thisWeek");
        break;
      case "recentStudySessions": {
        const key = dashboardSessionRequestKey(spaceId);
        const limit = typeof config.limit === "number" ? config.limit : 5;
        const previous = sessions.get(key);
        sessions.set(key, { key, spaceId, limit: Math.max(previous?.limit ?? 0, limit) });
        break;
      }
      default:
        break;
    }
  }
  return { statistics: [...statistics.values()], sessions: [...sessions.values()], needsGoals, missingSpaceIds: [...missingSpaceIds] };
}
