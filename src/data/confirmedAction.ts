export async function runConfirmedAction(confirmAction: () => boolean, action: () => Promise<void>): Promise<boolean> {
  if (!confirmAction()) return false;
  await action();
  return true;
}
