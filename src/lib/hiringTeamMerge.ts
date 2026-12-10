/**
 * I6 follow-up F1 (I6 audit #1): what a job save writes to the hiring team.
 *
 * A save never takes anyone off the team. Someone can join after the form
 * was loaded (an HM put on an interview panel or named offer approver,
 * I6.0), and a stale form (a sessionStorage draft, or a second recruiter's
 * open edit) does not have them; overwriting the team with the form would
 * silently take their access away. Removing someone is its own explicit,
 * audited action (jobService.removeFromHiringTeam), never a save.
 *
 * `baselineIds` are the team ids the form was loaded with. With them, the
 * save adds only the members the form itself added, so a stale form cannot
 * put back someone removed since it was loaded. Without them (a draft saved
 * before this change), every form member counts as added: nobody is
 * dropped, at the cost of possibly re-adding a removed member.
 *
 * Pure, so the rule is unit-tested on its own (tests/hiringTeamMerge.test.ts).
 */
export interface HiringTeamMerge<M extends { id: string }> {
  /** The team to store: the stored team (with the form's entry for members in both), then the form's additions. */
  team: M[];
  /** hiringTeamIds: the stored ids plus the team's, never fewer than stored. */
  ids: string[];
  /** Stored members the form did not have, kept anyway (for the audit entry). */
  kept: M[];
  /** Members the form added. */
  added: M[];
}

export function mergeHiringTeam<M extends { id: string }>(
  storedTeam: M[],
  storedIds: string[],
  formTeam: M[],
  baselineIds?: string[] | null,
): HiringTeamMerge<M> {
  const baseline = baselineIds ? new Set(baselineIds) : null;
  const formById = new Map(formTeam.filter((m) => !!m.id).map((m) => [m.id, m]));
  const storedById = new Set(storedTeam.map((m) => m.id));
  const added = [...formById.values()].filter((m) => !storedById.has(m.id) && !(baseline && baseline.has(m.id)));
  const team = [...storedTeam.map((m) => formById.get(m.id) ?? m), ...added];
  const kept = storedTeam.filter((m) => !formById.has(m.id));
  const ids = [...new Set([...storedIds, ...team.map((m) => m.id)].filter(Boolean))];
  return { team, ids, kept, added };
}
