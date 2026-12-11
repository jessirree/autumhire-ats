// Video interviews Wave 0: the pure rules in src/lib/videoInterviewPolicy.ts.
// Titled by the delta item each test pins (docs/video-interviews/02-data-model.md
// and 03-api-contract.md, "Delta 2026-12-10"; 08-resume-brief.md §6).
import { describe, expect, it } from 'vitest';
import {
  aboutMinutes,
  VI_TERMINAL_APPLICATION_STATUSES,
  extendSeconds,
  isVideoInviteEligible,
  newVideoQuestion,
  partUrlCount,
  resolveViApiBase,
  validateVideoKit,
  videoInterviewDurationMinutes,
} from '../src/lib/videoInterviewPolicy';
import { APPLICATION_STATUSES } from '../src/services/applicationService';
import type { VideoKitInput } from '../src/services/videoInterviewService';

function kit(overrides: Partial<VideoKitInput> = {}): VideoKitInput {
  return {
    title: 'Graduate trainee screen',
    description: '',
    jobId: null,
    questions: [{ ...newVideoQuestion(1, 'q_intro'), text: 'Tell us about yourself.' }],
    practiceEnabled: true,
    allowAudioOnly: true,
    retentionDays: 365,
    ...overrides,
  };
}

describe('D6: invite eligibility is by stored key, any non-terminal status', () => {
  it("'applied' (shown as New) and every other non-terminal status are eligible", () => {
    const eligible = APPLICATION_STATUSES.filter((s) => isVideoInviteEligible({ status: s }));
    expect(eligible).toEqual(['applied', 'longlisted', 'shortlisted', 'interview', 'offer']);
  });
  it('hired, regretted, rejected and withdrawn are not; neither is an archived application', () => {
    // Positive control first: the same status is eligible when not archived.
    expect(isVideoInviteEligible({ status: 'shortlisted' })).toBe(true);
    for (const s of VI_TERMINAL_APPLICATION_STATUSES) expect(isVideoInviteEligible({ status: s })).toBe(false);
    expect(isVideoInviteEligible({ status: 'shortlisted', archived: true })).toBe(false);
  });
});

describe('DM-9: kit validation', () => {
  it('a complete kit has no problems', () => {
    expect(validateVideoKit(kit())).toEqual([]);
  });
  it('refuses a missing title, no questions, out-of-range times and attempts, bad and duplicate ids', () => {
    expect(validateVideoKit(kit())).toEqual([]); // positive control
    expect(validateVideoKit(kit({ title: '  ' }))).toContain('Give the kit a title.');
    expect(validateVideoKit(kit({ questions: [] }))).toContain('Add at least one question.');
    const q = { ...newVideoQuestion(1, 'q_a'), text: 'Why us?' };
    const problems = validateVideoKit(
      kit({
        questions: [
          { ...q, thinkSeconds: 121, maxSeconds: 29, attemptsAllowed: 4 },
          { ...q, id: 'q_a' },
          { ...q, id: 'bad/id' },
        ],
      })
    );
    expect(problems.some((p) => p.includes('thinking time'))).toBe(true);
    expect(problems.some((p) => p.includes('answer time'))).toBe(true);
    expect(problems.some((p) => p.includes('attempts must be'))).toBe(true);
    expect(problems).toContain("Question 2 repeats another question's id.");
    expect(problems).toContain('Question 3 has an invalid id.');
  });
});

describe('A8: API base', () => {
  it('uses VITE_VI_API_BASE when set, without a trailing slash', () => {
    expect(resolveViApiBase({ VITE_VI_API_BASE: 'https://api.example.com/', VITE_FIREBASE_PROJECT_ID: 'p' })).toBe(
      'https://api.example.com'
    );
  });
  it('falls back to us-central1 of the project, or the emulator', () => {
    expect(resolveViApiBase({ VITE_FIREBASE_PROJECT_ID: 'autumhire2-4a087' })).toBe(
      'https://us-central1-autumhire2-4a087.cloudfunctions.net'
    );
    expect(resolveViApiBase({ VITE_FIREBASE_PROJECT_ID: 'demo', VITE_USE_EMULATOR: 'true' })).toBe(
      'http://127.0.0.1:5001/demo/us-central1'
    );
  });
  it('throws rather than calling an empty host when the project id is missing', () => {
    expect(() => resolveViApiBase({})).toThrow(/VITE_FIREBASE_PROJECT_ID/);
  });
});

describe('A4: part URLs scale with the extended answer cap', () => {
  it('30 s needs 4, 120 s needs 7, 300 s needs 15, 450 s (300 s extended) needs 21; never fewer than 3', () => {
    expect(partUrlCount(30)).toBe(4);
    expect(partUrlCount(120)).toBe(7);
    expect(partUrlCount(0)).toBe(3);
    expect(partUrlCount(300)).toBe(15);
    expect(partUrlCount(extendSeconds(300, true))).toBe(21);
  });
  it('extended time is 1.5x rounded up, and only when asked', () => {
    expect(extendSeconds(45, true)).toBe(68);
    expect(extendSeconds(45, false)).toBe(45);
  });
});

describe('D3: linked Interviews duration', () => {
  it('sums the answers and rounds up to whole minutes, at least 1', () => {
    expect(videoInterviewDurationMinutes([{ durationSec: 61 }, { durationSec: 60 }])).toBe(3);
    expect(videoInterviewDurationMinutes([{ durationSec: 20 }])).toBe(1);
    expect(videoInterviewDurationMinutes([])).toBe(1);
  });
});

describe('VI-4 (05 §1.1, §2.1): "about {n} minutes"', () => {
  it('VI-4: thinking plus full answer time, rounded up to whole minutes, at least 1', () => {
    expect(aboutMinutes([])).toBe(1);
    expect(aboutMinutes([{ thinkSeconds: 0, maxSeconds: 30 }])).toBe(1);
    expect(aboutMinutes([{ thinkSeconds: 30, maxSeconds: 30 }])).toBe(1); // exactly 60 s
    expect(aboutMinutes([{ thinkSeconds: 30, maxSeconds: 31 }])).toBe(2);
    // 4 x (30 + 120) = 600 s
    expect(aboutMinutes(Array.from({ length: 4 }, () => ({ thinkSeconds: 30, maxSeconds: 120 })))).toBe(10);
    // Extended (viSession's already-multiplied times): 45 + 180 = 225 s -> 4 min
    expect(aboutMinutes([{ thinkSeconds: 45, maxSeconds: 180 }])).toBe(4);
    // A negative value never shortens the estimate.
    expect(aboutMinutes([{ thinkSeconds: -30, maxSeconds: 90 }])).toBe(2);
  });
});
