// VI5.6 (06 E10, INT-4): the video scorecards for printInterviewReport. Pure:
// the caller reads VideoInterviews/{id} and its staff/review through the
// linked Interview's videoInterviewId, and only when the rules let it
// (recruiters, admins, an HM on the job's hiring team: M43), then passes them
// here. Only submitted scorecards are reported; drafts are counted, never
// shown (a draft's recommendation may be a placeholder, AC-20).
import type {
  VideoInterview,
  VideoInterviewReview,
  VideoRecommendation,
} from '../services/videoInterviewService';
import { answerRestarts, notAnsweredIds, partialLabel, restartLabel } from './videoReview';

export interface VideoReportQuestion {
  id: string;
  number: number;
  text: string;
  notAnswered: boolean;
  /** VER-1: "Answer re-sent or restarted N times before submitting", or null (0 restarts, or not answered). */
  restarts: string | null;
  /** One row per submitted scorecard that scored this question. */
  scores: { panelistName: string; score: number; comments: string }[];
}

export interface VideoReportScorecard {
  panelistName: string;
  overall: number;
  recommendation: VideoRecommendation;
  comments: string;
}

export interface VideoReportData {
  /** "Partial, 4 of 5 answered" (or the expired-before-finishing wording); null when complete. */
  partial: string | null;
  questions: VideoReportQuestion[];
  scorecards: VideoReportScorecard[];
  /** Drafts not shown. */
  draftCount: number;
}

export const VIDEO_RECOMMENDATION_LABELS: Record<VideoRecommendation, string> = {
  recommended: 'Recommended',
  'on-hold': 'On hold',
  'not-recommended': 'Not recommended',
};

export function buildVideoReportData(iv: VideoInterview, review: VideoInterviewReview | null): VideoReportData {
  const submitted = (review?.scores ?? []).filter((s) => s.submitted);
  const notAnswered = notAnsweredIds(iv);
  const questions = [...(iv.kitSnapshot ?? [])]
    .sort((a, b) => a.order - b.order)
    .map((q, i) => ({
      id: q.id,
      number: i + 1,
      text: q.text,
      notAnswered: notAnswered.has(q.id),
      restarts: notAnswered.has(q.id) ? null : restartLabel(answerRestarts(iv.answers.find((a) => a.questionId === q.id))),
      scores: notAnswered.has(q.id)
        ? []
        : submitted.flatMap((s) => {
            const p = s.perQuestion.find((x) => x.questionId === q.id);
            return p ? [{ panelistName: s.panelistName, score: p.score, comments: p.comments }] : [];
          }),
    }));
  return {
    partial: partialLabel(iv),
    questions,
    scorecards: submitted.map((s) => ({
      panelistName: s.panelistName,
      overall: s.overall,
      recommendation: s.recommendation,
      comments: s.comments,
    })),
    draftCount: (review?.scores ?? []).length - submitted.length,
  };
}
