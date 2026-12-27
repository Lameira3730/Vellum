import type { FlushPermit, TrackerOperationPermit } from "./snapshotPreparation.ts";
import { invoke } from "./persistenceInvoke.ts";

/** Unix timestamp or duration in whole seconds. Rust, SQLite, and TypeScript use seconds. */
export type StudySessionSource = "automatic" | "manual";

export type StudySession = {
  id: string;
  spaceId: string | null;
  spaceName: string | null;
  workspaceId: string | null;
  startedAt: number;
  endedAt: number | null;
  activeDuration: number;
  pausedDuration: number;
  source: StudySessionSource;
  createdAt: number;
  updatedAt: number;
};

export type StudySessionSegment = {
  id: string;
  sessionId: string;
  startedAt: number;
  endedAt: number | null;
  lastCheckpointAt: number;
};

export type StudySessionInput = Omit<StudySession, "id" | "spaceName" | "createdAt" | "updatedAt">;

export type ActivityTrackingPreferences = {
  version: 1;
  trackingEnabled: boolean;
  idleDetectionEnabled: boolean;
  idleThresholdMinutes: 1 | 3 | 5 | 10 | 15 | 30;
};

export const DEFAULT_ACTIVITY_TRACKING_PREFERENCES: ActivityTrackingPreferences = {
  version: 1,
  trackingEnabled: false,
  idleDetectionEnabled: true,
  idleThresholdMinutes: 5,
};

export function createStudySessionsRepository(permit?: FlushPermit | TrackerOperationPermit) {
  const invokeSession: typeof invoke = (command, args, options) => invoke(command, args, options, permit);
  return {
  create: (input: StudySessionInput) =>
    invokeSession<StudySession>("create_study_session", { input }),
  update: (id: string, input: StudySessionInput) =>
    invokeSession<StudySession>("update_study_session", { id, input }),
  complete: (id: string, endedAt?: number) =>
    invokeSession<StudySession>("complete_study_session", { id, endedAt: endedAt ?? null }),
  get: (id: string) => invokeSession<StudySession | null>("get_study_session", { id }),
  list: (options: { rangeStart?: number; rangeEnd?: number; spaceId?: string } = {}) =>
    invokeSession<StudySession[]>("list_study_sessions", {
      rangeStart: options.rangeStart ?? null,
      rangeEnd: options.rangeEnd ?? null,
      spaceId: options.spaceId ?? null,
    }),
  recent: (limit = 20, spaceId?: string | null) => invokeSession<StudySession[]>("list_recent_study_sessions", { limit, spaceId: spaceId ?? null }),
  remove: (id: string) => invokeSession<void>("delete_study_session", { id }),
  clearHistory: () => invokeSession<void>("delete_all_study_sessions"),
  recoverInterrupted: () => invokeSession<number>("recover_interrupted_study_sessions"),
  startSegment: (sessionId: string, startedAt: number) => invokeSession<StudySessionSegment>("start_study_session_segment", { sessionId, startedAt }),
  checkpointSegment: (sessionId: string, checkpointAt: number) => invokeSession<void>("checkpoint_study_session_segment", { sessionId, checkpointAt }),
  closeSegment: (sessionId: string, endedAt: number) => invokeSession<void>("close_study_session_segment", { sessionId, endedAt }),
  getPreferences: () => invokeSession<ActivityTrackingPreferences>("get_activity_tracking_preferences"),
  savePreferences: (preferences: ActivityTrackingPreferences) =>
    invokeSession<void>("save_activity_tracking_preferences", { preferences }),
  };
}
export const studySessionsRepository = createStudySessionsRepository();
