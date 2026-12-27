import { invoke } from "./persistenceInvoke.ts";

export type TaskStatus = "pending" | "in_progress" | "completed";
export type TaskPriority = "none" | "low" | "medium" | "high";

export type Task = {
  id: string;
  spaceId: string | null;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  dueDate: string | null;
  scheduledStart: number | null;
  scheduledEnd: number | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
};

export type CreateTaskInput = {
  spaceId?: string | null;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  scheduledStart?: number | null;
  scheduledEnd?: number | null;
};

export type UpdateTaskInput = {
  spaceId?: string | null;
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  scheduledStart?: number | null;
  scheduledEnd?: number | null;
};

export const tasksRepository = {
  list: (options: { spaceId?: string | null; includeCompleted?: boolean } = {}) =>
    invoke<Task[]>("list_tasks", {
      spaceId: options.spaceId ?? null,
      includeCompleted: options.includeCompleted ?? true,
    }),
  get: (id: string) => invoke<Task | null>("get_task", { id }),
  create: (input: CreateTaskInput) => invoke<Task>("create_task", { input }),
  update: (id: string, input: UpdateTaskInput) =>
    invoke<Task>("update_task", { id, input }),
  remove: (id: string) => invoke<void>("delete_task", { id }),
};
