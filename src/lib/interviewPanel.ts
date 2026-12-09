// Pure panel and score logic for interviews (Wave I batch I3: INT-3, C11,
// C12, C13). No Firestore here, so tests/interviewPanel.test.ts covers it
// without an emulator; interviewService.ts and the pages feed it loaded data.
import type { Interview, PanelScore } from '../services/interviewService';

/** A submitted score, marked with whether its author is still on the panel (C11). */
export interface PanelScoreWithStatus extends PanelScore {
  /** True when the author has been removed from the panel since; the score still counts. */
  former: boolean;
}

/**
 * Every submitted score, current panel members first, each flagged
 * `former` when its author is no longer on the panel. Removing someone keeps
 * their score (C11); re-adding them makes it current again, because this is
 * worked out from the panel as it is now, not stored on the score.
 */
export function scoresWithPanelStatus(interview: Pick<Interview, 'scores' | 'panelIds'>): PanelScoreWithStatus[] {
  const active = new Set(interview.panelIds);
  const rows = (interview.scores ?? []).map((s) => ({ ...s, former: !active.has(s.panelistId) }));
  return [...rows.filter((r) => !r.former), ...rows.filter((r) => r.former)];
}

/** The staff who could still be added: everyone not already on the panel, by name. */
export function addablePanelMembers<T extends { id: string; name: string }>(
  staff: T[],
  panel: Pick<Interview, 'panelIds'>
): T[] {
  const on = new Set(panel.panelIds);
  return staff.filter((s) => !on.has(s.id)).sort((a, b) => a.name.localeCompare(b.name));
}
