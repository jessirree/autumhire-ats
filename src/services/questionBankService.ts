import { doc, getDocs, collection, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { logAudit } from './auditService';

/** Shape used by the Pre-screening Builder. */
export type BankQuestionType = 'Short Text' | 'Long Text' | 'Yes/No' | 'Multiple Choice' | 'File Upload' | 'Date';

/**
 * Per-job screening-question type (ScreeningQuestion.type in jobService,
 * CreateJob's editor). Defined once here so the bank mapping below and the
 * job shape cannot drift. 'date' (C4) is answered with a calendar date,
 * stored as "YYYY-MM-DD", and is never scored.
 */
export type JobQuestionType = 'text' | 'checkbox' | 'dropdown' | 'number' | 'file' | 'date';

/** A single selectable choice for Yes/No and Multiple Choice questions, with its own point value. */
export interface QuestionChoice {
  label: string;
  points: number;
}

/**
 * Candidate-matching spec §4: which candidate-matching requirement a
 * question's answer satisfies. An explicit, authored mapping — never
 * inferred from question text. Named for what it actually links to (a
 * requirement), not "profile field" — 'workAuthorization' has no profile
 * field at all (work authorisation is deliberately NOT part of the
 * reusable capability profile; it's location-specific, not a stable
 * biographical fact, so it can only ever be resolved from the application
 * answer this links to). 'yearsOfExperience'/'highestEducation' are the
 * two that happen to also be profile-backed and support ApplicationForm's
 * prefill; 'workAuthorization' has no prefill source — see ApplicationForm.
 */
export type RequirementMapping = 'yearsOfExperience' | 'highestEducation' | 'workAuthorization';

export interface BankQuestion {
  id: string;
  text: string;
  type: BankQuestionType;
  required: boolean;
  score: number;
  options?: string[];
  /** Per-choice scoring for 'Yes/No' (labels always 'Yes'/'No') and 'Multiple Choice'. */
  choices?: QuestionChoice[];
  requirementField?: RequirementMapping;
}

const QUESTION_BANK_COLLECTION = collection(db, 'QuestionBank');

export async function getQuestionBank(): Promise<BankQuestion[]> {
  try {
    // Get all question documents from QuestionBank collection
    const snapshot = await getDocs(QUESTION_BANK_COLLECTION);
    const questions: BankQuestion[] = [];

    // For each question document, fetch its choices subcollection
    for (const docSnap of snapshot.docs) {
      const questionData = docSnap.data();
      const questionId = docSnap.id;

      // Fetch choices subcollection for this question
      const choicesRef = collection(db, 'QuestionBank', questionId, 'choices');
      const choicesSnap = await getDocs(choicesRef);
      const choices: QuestionChoice[] = [];

      choicesSnap.docs.forEach((choiceDoc) => {
        const choiceData = choiceDoc.data();
        const label = typeof choiceData.label === 'string' ? choiceData.label : '';
        const points = typeof choiceData.points === 'number' ? choiceData.points : 0;
        choices.push({
          label,
          points,
        });
      });

      questions.push({
        id: questionId,
        text: questionData.text ?? '',
        type: (questionData.type ?? 'Short Text') as BankQuestionType,
        required: questionData.required ?? false,
        score: questionData.score ?? 0,
        ...(Array.isArray(questionData.options) ? { options: questionData.options as string[] } : {}),
        ...(choices.length > 0 ? { choices } : {}),
        ...(questionData.requirementField ? { requirementField: questionData.requirementField as RequirementMapping } : {}),
      });
    }

    return questions;
  } catch (err) {
    console.error('Failed to load question bank:', err);
    return [];
  }
}

export async function saveQuestionBank(
  questions: BankQuestion[],
  by: { id: string; name: string }
): Promise<void> {
  const batch = writeBatch(db);

  // A question removed in the builder (PrescreeningBuilder's
  // handleDeleteQuestion) only drops it from local state — this save is
  // the only place that can actually remove it from Firestore. Without
  // this, a "deleted" question's document (and its choices subcollection)
  // just sits there and reappears the next time anyone reloads the bank,
  // since nothing in this function ever touched a document for a question
  // not present in the array it was handed.
  const existingSnap = await getDocs(QUESTION_BANK_COLLECTION);
  const keptIds = new Set(questions.map((q) => q.id));
  for (const existingDoc of existingSnap.docs) {
    if (keptIds.has(existingDoc.id)) continue;
    batch.delete(existingDoc.ref);
    const orphanedChoices = await getDocs(collection(db, 'QuestionBank', existingDoc.id, 'choices'));
    orphanedChoices.docs.forEach((c) => batch.delete(c.ref));
  }

  // Save each question and its choices subcollection
  for (const q of questions) {
    const isChoiceType = q.type === 'Yes/No' || q.type === 'Multiple Choice';

    // Prepare choices for this question. Only choice types keep choices: a
    // question switched to Date (or text) must not carry its old ones.
    let finalChoices = isChoiceType ? q.choices || [] : [];
    if (isChoiceType && finalChoices.length === 0) {
      // Fallback: create from options if choices are missing
      if (q.options && q.options.length > 0) {
        finalChoices = q.options.map((label) => ({ label, points: 0 }));
      }
    }

    // Calculate max score from choices
    const score = finalChoices.length > 0
      ? Math.max(0, ...finalChoices.map((c) => c.points))
      : q.score;

    // Save the question document. This is a full-document set(), not a
    // merging update() — omitting requirementField here correctly clears it
    // (unlike updateJob/updateCandidateProfile's partial merges, where
    // omitting a key means "leave alone" and a deleteField() is needed
    // instead).
    const questionDocRef = doc(QUESTION_BANK_COLLECTION, q.id);
    batch.set(questionDocRef, {
      text: q.text,
      type: q.type,
      required: q.required,
      score,
      ...(q.options ? { options: q.options } : {}),
      ...(q.requirementField ? { requirementField: q.requirementField } : {}),
      updatedAt: serverTimestamp(),
      updatedBy: by.name,
    });

    // Delete all existing choices for this question (recreated below for
    // choice types). Always, not only when new choices exist: otherwise a
    // question switched from Multiple Choice to Date kept its old choice
    // docs, which reloaded and were copied onto job questions.
    const existingChoices = await getDocs(collection(db, 'QuestionBank', q.id, 'choices'));
    existingChoices.docs.forEach((doc) => {
      batch.delete(doc.ref);
    });
    if (finalChoices.length > 0) {
      // Save each choice as a separate document in the choices subcollection
      finalChoices.forEach((choice, idx) => {
        const choiceDocRef = doc(QUESTION_BANK_COLLECTION, q.id, 'choices', `choice_${idx}`);
        batch.set(choiceDocRef, {
          label: choice.label,
          points: choice.points,
        });
      });
    }
  }

  await batch.commit();
  await logAudit(by, 'update', 'QuestionBank', '*', `${questions.length} questions updated`);
}

/** Map a bank question to the per-job screening-question shape used by CreateJob. */
export function bankToJobQuestion(q: BankQuestion): {
  id: string;
  text: string;
  type: JobQuestionType;
  mandatory: boolean;
  instructions: string;
  expectedAnswer?: string;
  score?: number;
  choices?: QuestionChoice[];
  requirementField?: RequirementMapping;
} {
  const typeMap: Record<BankQuestionType, JobQuestionType> = {
    'Short Text': 'text',
    'Long Text': 'text',
    'Yes/No': 'checkbox',
    'Multiple Choice': 'dropdown',
    'File Upload': 'file',
    Date: 'date',
  };
  return {
    id: Math.random().toString(36).slice(2, 11),
    text: q.text,
    type: typeMap[q.type],
    mandatory: q.required,
    instructions: '',
    // Only choice types carry choices (older bank entries may hold stale ones).
    ...(q.choices?.length && (q.type === 'Yes/No' || q.type === 'Multiple Choice') ? { choices: q.choices } : {}),
    // Date questions are never scored, even if a bank entry carries points.
    ...(q.score && q.type !== 'Date' ? { score: q.score } : {}),
    ...(q.requirementField ? { requirementField: q.requirementField } : {}),
  };
}
