import { invoke } from "./persistenceInvoke.ts";

export type StudyGoalPeriod = "daily" | "weekly";
/** Durations use integer seconds, matching SQLite and StudySession. */
export type StudyGoal = {
  id: string;
  name: string;
  spaceId: string | null;
  spaceName: string | null;
  period: StudyGoalPeriod;
  targetDuration: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
};
export type StudyGoalInput = Pick<StudyGoal, "name" | "spaceId" | "period" | "targetDuration">;
export type StudyGoalProgress = { activeDuration: number; targetDuration: number; ratio: number; percent: number; remainingDuration: number; complete: boolean };

export function calculateStudyGoalProgress(activeDuration: number, targetDuration: number): StudyGoalProgress {
  if (!Number.isFinite(activeDuration) || activeDuration < 0 || !Number.isSafeInteger(targetDuration) || targetDuration <= 0) {
    throw new Error("Study goal progress requires a non-negative duration and a positive target.");
  }
  const ratio = activeDuration / targetDuration;
  return {
    activeDuration,
    targetDuration,
    ratio,
    percent: Math.min(100, Math.round(ratio * 100)),
    remainingDuration: Math.max(0, targetDuration - activeDuration),
    complete: activeDuration >= targetDuration,
  };
}

export const studyGoalsRepository = {
  list: () => invoke<StudyGoal[]>("list_study_goals"),
  create: (input: StudyGoalInput) => invoke<StudyGoal>("create_study_goal", { input }),
  update: (id: string, input: StudyGoalInput) => invoke<StudyGoal>("update_study_goal", { id, input }),
  setEnabled: (id: string, enabled: boolean) => invoke<StudyGoal>("set_study_goal_enabled", { id, enabled }),
  remove: (id: string) => invoke<void>("delete_study_goal", { id }),
};
