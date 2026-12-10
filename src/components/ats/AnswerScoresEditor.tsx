import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle, Save, XCircle } from 'lucide-react';
import { Button } from '../ui/button';
import { setAnswerScores, type Application, type ScreeningAnswer } from '../../services/applicationService';
import type { ScreeningQuestion } from '../../services/jobService';
import { formatAnswerForDisplay } from '../../lib/answerFormat';

interface AnswerScoresEditorProps {
  application: Pick<Application, 'id' | 'answers' | 'prescreenScore'>;
  /** The job question's type, for formatting its answer (C4 dates). */
  questionTypeOf: (questionId: string) => ScreeningQuestion['type'] | undefined;
  /** SEC-3 M16: canRescoreAnswers(role). Read-only points otherwise. */
  canEdit: boolean;
  by: { id: string; name: string } | null;
  /** Called after the write has committed, with what was saved. */
  onSaved: (saved: { answers: ScreeningAnswer[]; prescreenScore: number }) => void;
  /** Screening page: mark each answer passed (earned points, or answered when unscored). */
  showPassMarks?: boolean;
}

/**
 * JA-11: the pre-screening answers with their points, and (recruiters and
 * admins, matrix M16) per-answer re-scoring. Changing an answer's points
 * recomputes the total; the total can also be typed over. One component on
 * candidate detail and on the long-listing (Screening) page (I6.4), so the
 * two never drift.
 */
export function AnswerScoresEditor({ application, questionTypeOf, canEdit, by, onSaved, showPassMarks = false }: AnswerScoresEditorProps) {
  const [newScore, setNewScore] = useState<number>(application.prescreenScore);
  const [editedAnswers, setEditedAnswers] = useState<ScreeningAnswer[]>(application.answers ?? []);
  const [saving, setSaving] = useState(false);

  // A different application, or a saved one, starts from what is stored.
  useEffect(() => {
    setNewScore(application.prescreenScore);
    setEditedAnswers(application.answers ?? []);
  }, [application.id, application.prescreenScore, application.answers]);

  const handleAnswerScoreChange = (index: number, score: number) => {
    setEditedAnswers((prev) => {
      const next = prev.map((a, i) => (i === index ? { ...a, score } : a));
      setNewScore(next.reduce((sum, a) => sum + (a.score ?? 0), 0));
      return next;
    });
  };

  const handleSave = async () => {
    if (!by) return;
    setSaving(true);
    try {
      // newScore may be the auto-recomputed sum of editedAnswers, or a value
      // the recruiter typed over it: either way it is saved as the total.
      await setAnswerScores(application.id, editedAnswers, newScore, by);
      onSaved({ answers: editedAnswers, prescreenScore: newScore });
      toast.success(`Score saved: ${newScore}.`);
    } catch (err: unknown) {
      console.error('Failed to save answer scores', err);
      toast.error(`The score was not saved: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="flex items-center justify-between mb-4 border-b border-border pb-4">
        <h2 className="text-lg font-bold text-foreground">Screening Results</h2>
        {!canEdit ? (
          <span className="text-sm font-bold text-foreground" aria-label="Screening score">{application.prescreenScore}</span>
        ) : (
          <div className="flex items-center gap-2">
            <input
              type="number"
              aria-label="Total screening score"
              value={newScore}
              onChange={(e) => setNewScore(Number(e.target.value))}
              className="w-16 px-2 py-1 text-sm border border-border rounded focus:border-ring outline-none font-bold text-center"
              min="0"
            />
            <Button onClick={handleSave} disabled={saving} size="sm" variant="outline" className="h-8 px-2" title="Save score" aria-label="Save score">
              <Save className="size-4" />
            </Button>
          </div>
        )}
      </div>

      <div className="space-y-4">
        {editedAnswers.length === 0 && <p className="text-sm text-muted-foreground">No pre-screening questions for this job.</p>}
        {editedAnswers.map((item, index) => {
          const passed = item.score === undefined ? !!item.answer.trim() : item.score > 0;
          return (
            <div key={index} className="bg-muted/50 p-3 rounded-lg border border-border">
              <div className="flex justify-between items-start mb-1 gap-2">
                <h4 className="font-semibold text-foreground text-sm leading-tight">{item.question}</h4>
                {item.score !== undefined && !canEdit && (
                  <span className="text-xs font-bold text-autumn-primary shrink-0">{item.score} pts</span>
                )}
                {item.score !== undefined && canEdit && (
                  <div className="flex items-center gap-1 shrink-0">
                    <input
                      type="number"
                      aria-label={`Points for: ${item.question}`}
                      value={item.score}
                      onChange={(e) => handleAnswerScoreChange(index, Number(e.target.value))}
                      className="w-14 px-1.5 py-0.5 text-xs font-bold text-autumn-primary bg-accent border border-border rounded text-center"
                      min="0"
                      title="Edit this answer's points — the total above recomputes automatically"
                    />
                    <span className="text-xs text-autumn-primary">pts</span>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between gap-2 mt-2">
                <p className="text-muted-foreground text-sm">{formatAnswerForDisplay(questionTypeOf(item.questionId), item.answer) || '—'}</p>
                {showPassMarks &&
                  (passed ? (
                    <CheckCircle className="size-4 text-autumn-green shrink-0" aria-label="Passed" />
                  ) : (
                    <XCircle className="size-4 text-autumn-red shrink-0" aria-label="Did not pass" />
                  ))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
