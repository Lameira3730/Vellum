import { viewPreferencesRepository } from "./viewPreferences";
import {
  defaultDashboardLayout,
  dashboardPreferenceKey,
  validateDashboardLayout,
  type DashboardScope,
  type DashboardLayout,
} from "../dashboard/model";
export { dashboardPreferenceKey, type DashboardScope } from "../dashboard/model";

export const dashboardRepository = {
  async getLayout(scope: DashboardScope): Promise<DashboardLayout> {
    const stored = await viewPreferencesRepository.get<DashboardLayout>(dashboardPreferenceKey(scope));
    return stored ? validateDashboardLayout(stored, scope.kind) : defaultDashboardLayout(scope.kind);
  },
  async saveLayout(scope: DashboardScope, layout: DashboardLayout): Promise<DashboardLayout> {
    const validated = validateDashboardLayout(layout, scope.kind);
    await viewPreferencesRepository.save(dashboardPreferenceKey(scope), validated);
    return validated;
  },
};
