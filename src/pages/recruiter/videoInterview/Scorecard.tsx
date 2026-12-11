import { Info } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Switch } from '../../../components/ui/switch';
import { Textarea } from '../../../components/ui/textarea';
import { VI_LIMITS } from '../../../lib/videoInterviewPolicy';
import { panelAverage } from '../../../lib/videoReview';
import type {
  VideoQuestionSnapshot,
  VideoRecommendation,
  VideoScoreEntry,
} from '../../../services/videoInterviewService';

const SCORES = [1, 2, 3, 4, 5] as const;

export const RECOMMENDATIONS: { value: VideoRecommendation; label: string; testId: string }[] = [
  { value: 'recommended', label: 'Recommended', testId: 'vi-rec-recommended' },
  { value: 'on-hold', label: 'On hold', testId: 'vi-rec-on-hold' },
  { value: 'not-recommended', label: 'Not recommended', testId: 'vi-rec-not-recommended' },
];

const REC_LABEL: Record<VideoRecommendation, string> = {
  recommended: 'Recommended',
  'on-hold': 'On hold',
  'not-recommended': 'Not recommended',
};

interface QuestionScoreProps {
  question: VideoQuestionSnapshot;
  index: number;
  total: number;
  rubric: string | undefined;
  score: number | undefined;
  comment: string;
  onScore: (n: number) => void;
  onComment: (text: string) => void;
  autoAdvance: boolean;
  onAutoAdvance: (on: boolean) => void;
  disabled: boolean;
  disabledReason?: string;
}

/** The right-hand column: the rubric, five score buttons, comments and the auto-advance switch. */
export function QuestionScore({
  question,
  index,
  total,
  rubric,
  score,
  comment,
  onScore,
  onComment,
  autoAdvance,
  onAutoAdvance,
  disabled,
  disabledReason,
}: QuestionScoreProps) {
  return (
    <div className="bg-card rounded-lg border border-border p-5 space-y-4" data-testid="vi-scorecard">
      <div>
        <p className="text-xs uppercase tracking-wide text-muted-foreground">
          Question {index + 1} of {total}
        </p>
        <h2 className="text-base font-medium text-autumn-charcoal mt-1">{question.text}</h2>
      </div>

      <div className="rounded-md bg-muted p-3 text-sm" data-testid="vi-rubric">
        <p className="font-medium text-autumn-charcoal mb-1">What a good answer looks like</p>
        <p className="text-muted-foreground whitespace-pre-wrap">{rubric?.trim() ? rubric : 'No rubric was set for this question.'}</p>
      </div>

      {disabled && disabledReason && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="vi-score-disabled">
          <Info className="size-4 mt-0.5 shrink-0" />
          {disabledReason}
        </p>
      )}

      <div>
        <p className="text-sm font-medium text-autumn-charcoal mb-2">Your score</p>
        <div className="grid grid-cols-5 gap-2" role="group" aria-label="Score from 1 to 5">
          {SCORES.map((n) => (
            <button
              key={n}
              type="button"
              disabled={disabled}
              aria-pressed={score === n}
              data-testid={`vi-score-${n}`}
              onClick={() => onScore(n)}
              className={`h-12 rounded-md border text-lg font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed ${
                score === n
                  ? 'bg-autumn-primary text-white border-autumn-primary'
                  : 'bg-card text-autumn-charcoal border-border hover:bg-muted'
              }`}
            >
              {n}
            </button>
          ))}
        </div>
        <div className="flex justify-between text-xs text-muted-foreground mt-1">
          <span>Weak</span>
          <span>Strong</span>
        </div>
      </div>

      <div className="space-y-1">
        <label htmlFor="vi-q-comment" className="text-sm font-medium text-autumn-charcoal">
          Comments on this answer
        </label>
        <Textarea
          id="vi-q-comment"
          rows={3}
          disabled={disabled}
          maxLength={VI_LIMITS.commentsMax}
          value={comment}
          onChange={(e) => onComment(e.target.value)}
        />
      </div>

      <label className="flex items-center justify-between gap-3 text-sm">
        <span>
          <span className="font-medium text-autumn-charcoal block">Auto-advance</span>
          <span className="text-muted-foreground">After you score, play the next question.</span>
        </span>
        <Switch checked={autoAdvance} onCheckedChange={onAutoAdvance} data-testid="vi-auto-advance" aria-label="Auto-advance" />
      </label>
    </div>
  );
}

interface FooterProps {
  overall: number;
  scoredCount: number;
  total: number;
  recommendation: VideoRecommendation | null;
  onRecommendation: (r: VideoRecommendation) => void;
  notes: string;
  onNotes: (text: string) => void;
  disabled: boolean;
  saving: boolean;
  alreadySubmitted: boolean;
  canSubmit: boolean;
  onSaveDraft: () => void;
  onSubmit: () => void;
}

/** The sticky footer: the computed overall, the recommendation, notes and the two save actions. */
export function ScorecardFooter({
  overall,
  scoredCount,
  total,
  recommendation,
  onRecommendation,
  notes,
  onNotes,
  disabled,
  saving,
  alreadySubmitted,
  canSubmit,
  onSaveDraft,
  onSubmit,
}: FooterProps) {
  return (
    <div className="sticky bottom-0 z-10 -mx-1 border-t border-border bg-card px-4 py-3 shadow-sm rounded-b-lg" data-testid="vi-footer">
      <div className="flex flex-col lg:flex-row lg:items-center gap-3">
        <div className="shrink-0" data-testid="vi-overall">
          <p className="text-xs text-muted-foreground">
            Overall ({scoredCount} of {total} scored)
          </p>
          <p className="text-2xl font-semibold text-autumn-charcoal leading-none">
            {overall}
            <span className="text-sm text-muted-foreground font-normal"> / 100</span>
          </p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Recommendation">
          {RECOMMENDATIONS.map((r) => (
            <button
              key={r.value}
              type="button"
              disabled={disabled}
              aria-pressed={recommendation === r.value}
              data-testid={r.testId}
              onClick={() => onRecommendation(r.value)}
              className={`rounded-md border px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 disabled:cursor-not-allowed ${
                recommendation === r.value
                  ? 'bg-autumn-charcoal text-white border-autumn-charcoal'
                  : 'bg-card text-autumn-charcoal border-border hover:bg-muted'
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
        <Textarea
          rows={1}
          disabled={disabled}
          maxLength={VI_LIMITS.commentsMax}
          placeholder="Overall notes"
          aria-label="Overall notes"
          value={notes}
          onChange={(e) => onNotes(e.target.value)}
          className="flex-1 min-h-10"
        />
        <div className="flex gap-2 shrink-0">
          {!alreadySubmitted && (
            <Button variant="outline" disabled={disabled || saving} onClick={onSaveDraft} data-testid="vi-save-draft">
              Save draft
            </Button>
          )}
          <Button
            className="bg-autumn-primary text-white hover:bg-autumn-dark"
            disabled={disabled || saving || !canSubmit}
            onClick={onSubmit}
            data-testid="vi-submit-scorecard"
          >
            {saving ? 'Saving...' : alreadySubmitted ? 'Resubmit scorecard' : 'Submit scorecard'}
          </Button>
        </div>
      </div>
      {!disabled && !canSubmit && (
        <p className="text-xs text-muted-foreground mt-2">Score every question and choose a recommendation to submit.</p>
      )}
    </div>
  );
}

interface PanelScoresProps {
  entries: VideoScoreEntry[];
  questions: VideoQuestionSnapshot[];
  ownId: string;
}

/**
 * Shown only after this reviewer has submitted (the caller passes the result
 * of visiblePanelScores, which is empty before that). All submitted
 * scorecards side by side, with the average.
 */
export function PanelScores({ entries, questions, ownId }: PanelScoresProps) {
  const avg = panelAverage(entries);
  return (
    <div className="bg-card rounded-lg border border-border p-5 space-y-3" data-testid="vi-panel-scores">
      <h2 className="text-base font-medium text-autumn-charcoal">Panel scores</h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-left text-muted-foreground">
              <th className="py-2 pr-3 font-medium">Question</th>
              {entries.map((e) => (
                <th key={e.panelistId} className="py-2 px-3 font-medium whitespace-nowrap">
                  {e.panelistId === ownId ? 'You' : e.panelistName}
                </th>
              ))}
              <th className="py-2 pl-3 font-medium">Average</th>
            </tr>
          </thead>
          <tbody>
            {questions.map((q, i) => (
              <tr key={q.id} className="border-b border-border last:border-b-0">
                <td className="py-2 pr-3 text-muted-foreground">Q{i + 1}</td>
                {entries.map((e) => (
                  <td key={e.panelistId} className="py-2 px-3">
                    {e.perQuestion.find((p) => p.questionId === q.id)?.score ?? '-'}
                  </td>
                ))}
                <td className="py-2 pl-3 font-medium text-autumn-charcoal">{avg.perQuestion[q.id] ?? '-'}</td>
              </tr>
            ))}
            <tr className="border-t border-border font-medium text-autumn-charcoal">
              <td className="py-2 pr-3">Overall</td>
              {entries.map((e) => (
                <td key={e.panelistId} className="py-2 px-3">
                  {e.overall}
                </td>
              ))}
              <td className="py-2 pl-3" data-testid="vi-panel-average">
                {avg.overall ?? '-'}
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 text-muted-foreground">Recommendation</td>
              {entries.map((e) => (
                <td key={e.panelistId} className="py-2 px-3 text-xs">
                  {REC_LABEL[e.recommendation]}
                </td>
              ))}
              <td />
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
