import { describe, it, expect } from 'vitest';
import { mergeHiringTeam } from '../src/lib/hiringTeamMerge';

const m = (id: string, name = id) => ({ id, name });

describe('SEC-3 (I6 follow-up F1): a job save merges the hiring team, never drops anyone', () => {
  it('keeps an HM who joined after the form loaded (panel or approver), and names them', () => {
    // Form loaded with [rec]; HM joined through a panel meanwhile.
    const r = mergeHiringTeam([m('rec'), m('hm', 'Panel HM')], ['rec', 'hm'], [m('rec')], ['rec']);
    expect(r.team.map((x) => x.id)).toEqual(['rec', 'hm']);
    expect(r.ids).toEqual(['rec', 'hm']);
    expect(r.kept.map((x) => x.name)).toEqual(['Panel HM']);
  });

  it('adds who the form added', () => {
    const r = mergeHiringTeam([m('rec')], ['rec'], [m('rec'), m('new')], ['rec']);
    expect(r.team.map((x) => x.id)).toEqual(['rec', 'new']);
    expect(r.added.map((x) => x.id)).toEqual(['new']);
    expect(r.kept).toEqual([]);
  });

  it('does not put back someone removed after the form loaded (they are in the baseline, not stored)', () => {
    const r = mergeHiringTeam([m('rec')], ['rec'], [m('rec'), m('gone')], ['rec', 'gone']);
    expect(r.team.map((x) => x.id)).toEqual(['rec']);
    expect(r.ids).toEqual(['rec']);
  });

  it('keeps stored ids with no team entry (the requisition HM, a backfill)', () => {
    const r = mergeHiringTeam([m('rec')], ['rec', 'req-hm'], [m('rec')], ['rec']);
    expect(r.ids).toEqual(['rec', 'req-hm']);
  });

  it('uses the form entry for a member in both (an edited name)', () => {
    const r = mergeHiringTeam([m('rec', 'Old')], ['rec'], [m('rec', 'New')], ['rec']);
    expect(r.team).toEqual([m('rec', 'New')]);
  });

  it('without a baseline (a draft from before F1), every form member counts as added: nobody is dropped', () => {
    const r = mergeHiringTeam([m('hm')], ['hm'], [m('rec')], null);
    expect(r.team.map((x) => x.id)).toEqual(['hm', 'rec']);
    expect(r.ids).toEqual(['hm', 'rec']);
  });
});
