import { describe, it, expect } from 'vitest';
// CommonJS module from functions/: the pure half of "Send via Autumhire" (I4.3, LL-9).
import {
  DEFAULT_CAP_BYTES,
  applicationDocuments,
  buildShareEmail,
  isCandidateDocumentPath,
  planAttachments,
  storagePathFromUrl,
} from '../functions/shareEmail.js';

const MB = 1024 * 1024;

function candidate(id: string, name: string, docs: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return {
    applicationId: id, name, email: `${id}@example.com`, phone: '0700 000 000', location: 'Nairobi, Kenya',
    jobTitle: 'Data Analyst', department: 'Finance', status: 'shortlisted', prescreenScore: 15,
    answers: [{ question: 'Years of experience?', answer: '4' }, { question: 'Earliest start date?', answer: '2027-03-15', type: 'date' }],
    documents: docs,
    ...extra,
  };
}
const cv = (size: number, path = 'applications/J/c/cv-x.pdf') => ({ kind: 'cv', originalName: 'my cv.pdf', path, size });
const cover = (size: number) => ({ kind: 'coverLetter', originalName: 'letter.PDF', path: 'applications/J/c/cover-x.pdf', size });
const other = (index: number, size: number) => ({ kind: 'other', index, originalName: `doc${index}.pdf`, path: `applications/J/c/doc-${index}.pdf`, size });

describe('planAttachments (LL-9)', () => {
  it("attaches the CV and cover letter, named by candidate and document type", () => {
    const plan = planAttachments([candidate('A', 'Asha Wanjiru', [cv(1 * MB), cover(1 * MB)])]);
    expect(plan.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Asha Wanjiru - CV.pdf', 'Asha Wanjiru - Cover Letter.pdf']);
    expect(plan.skipped).toEqual([]);
    expect(plan.totalBytes).toBe(2 * MB);
  });

  it('leaves out, by name, a document that would pass the size cap, and still attaches a smaller later one', () => {
    const plan = planAttachments(
      [candidate('A', 'Asha', [cv(8 * MB), cover(9 * MB), other(1, 4 * MB), other(2, 2 * MB)])],
      20 * MB,
    );
    expect(plan.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Asha - CV.pdf', 'Asha - Cover Letter.pdf', 'Asha - Document 2.pdf']);
    expect(plan.skipped).toEqual([{ applicationId: 'A', candidateName: 'Asha', filename: 'Asha - Document 1.pdf', reason: 'too-large' }]);
    expect(plan.totalBytes).toBe(19 * MB);
  });

  it('caps the total across several candidates, in order', () => {
    const plan = planAttachments([candidate('A', 'Asha', [cv(15 * MB)]), candidate('B', 'Brian', [cv(6 * MB), cover(5 * MB)])], 20 * MB);
    expect(plan.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Asha - CV.pdf', 'Brian - Cover Letter.pdf']);
    expect(plan.skipped.map((s: { filename: string }) => s.filename)).toEqual(['Brian - CV.pdf']);
  });

  it('lists a missing or foreign file as skipped with its reason', () => {
    const plan = planAttachments([candidate('A', 'Asha', [{ kind: 'cv', originalName: 'cv.pdf', problem: 'missing' }, { kind: 'coverLetter', originalName: '', problem: 'unavailable' }])]);
    expect(plan.attachments).toEqual([]);
    expect(plan.skipped.map((s: { reason: string }) => s.reason)).toEqual(['missing', 'unavailable']);
  });

  it('keeps two candidates with the same name apart', () => {
    const plan = planAttachments([candidate('A', 'Sam Otieno', [cv(MB)]), candidate('B', 'Sam Otieno', [cv(MB)])]);
    expect(plan.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Sam Otieno - CV.pdf', 'Sam Otieno - CV (2).pdf']);
  });
});

describe('buildShareEmail (LL-9)', () => {
  it('carries the profile summary, the questionnaire Q&A, the note and the attached / left-out lists', () => {
    const cands = [candidate('A', 'Asha Wanjiru', [cv(8 * MB), cover(13 * MB)])];
    const plan = planAttachments(cands, 20 * MB);
    const email = buildShareEmail({ candidates: cands, note: 'Please review before Friday.', senderName: 'Rita Recruiter', plan, capBytes: 20 * MB });
    expect(email.subject).toBe('Candidate profile: Asha Wanjiru (Data Analyst)');
    expect(email.text).toContain('Rita Recruiter shared a candidate profile with you');
    expect(email.text).toContain('Please review before Friday.');
    expect(email.text).toContain('Status: Shortlisted');
    expect(email.text).toContain('Location: Nairobi, Kenya');
    expect(email.text).toContain('Q: Years of experience?');
    expect(email.text).toContain('A: 4');
    expect(email.text).toContain('A: 15 Mar 2027'); // date question formatted (C4)
    expect(email.text).toContain('Documents attached: Asha Wanjiru - CV.pdf');
    expect(email.text).toContain('Documents left out: Asha Wanjiru - Cover Letter.pdf (over the attachment size limit)');
    expect(email.text).toContain('limited to 20 MB');
    expect(email.html).toContain('Asha Wanjiru - Cover Letter.pdf');
    // No storage link of any kind in the body.
    expect(email.text + email.html).not.toMatch(/https?:\/\//);
  });

  it('escapes HTML in candidate-supplied text', () => {
    const cands = [candidate('A', '<b>Eve</b>', [], { answers: [{ question: 'Why?', answer: '<script>x</script>' }] })];
    const email = buildShareEmail({ candidates: cands, note: '', senderName: 'R', plan: planAttachments(cands) });
    expect(email.html).not.toContain('<script>');
    expect(email.html).toContain('&lt;script&gt;');
  });

  it('names the count for several candidates', () => {
    const cands = [candidate('A', 'Asha', []), candidate('B', 'Brian', [])];
    const email = buildShareEmail({ candidates: cands, note: '', senderName: 'R', plan: planAttachments(cands) });
    expect(email.subject).toBe('2 candidate profiles from Autumhire');
    expect(email.text).toContain('CANDIDATE 2 OF 2: Brian');
  });
});

describe('document locations (LL-9)', () => {
  it("reads the bucket and path from a download URL, production or emulator", () => {
    expect(storagePathFromUrl('https://firebasestorage.googleapis.com/v0/b/proj.firebasestorage.app/o/applications%2FJ1%2Fu1%2Fcv-a%20b.pdf?alt=media&token=abc'))
      .toEqual({ bucket: 'proj.firebasestorage.app', path: 'applications/J1/u1/cv-a b.pdf' });
    expect(storagePathFromUrl('http://127.0.0.1:9199/v0/b/proj.firebasestorage.app/o/profiles%2Fu1%2Fcv.pdf?alt=media&token=t'))
      .toEqual({ bucket: 'proj.firebasestorage.app', path: 'profiles/u1/cv.pdf' });
    expect(storagePathFromUrl('https://example.com/cv.pdf')).toBeNull();
    expect(storagePathFromUrl('not a url')).toBeNull();
  });

  it("accepts only the candidate's own document folders", () => {
    const app = { jobId: 'J1', candidateId: 'u1' };
    expect(isCandidateDocumentPath('applications/J1/u1/cv.pdf', app)).toBe(true);
    expect(isCandidateDocumentPath('profiles/u1/cv.pdf', app)).toBe(true);
    expect(isCandidateDocumentPath('applications/J1/u2/cv.pdf', app)).toBe(false);
    expect(isCandidateDocumentPath('profiles/u2/cv.pdf', app)).toBe(false);
    expect(isCandidateDocumentPath('job-descriptions/R1/jd.pdf', app)).toBe(false);
  });

  it('lists an application\'s documents in order: CV, cover letter, others', () => {
    const docs = applicationDocuments({
      cvUrl: 'u-cv', cvFileName: 'cv.pdf', coverLetterUrl: 'u-cl', otherDocsUrls: [{ name: 'a.pdf', url: 'u-a' }, { name: 'b.pdf', url: 'u-b' }],
    });
    expect(docs.map((d: { kind: string; index?: number }) => `${d.kind}${d.index ?? ''}`)).toEqual(['cv', 'coverLetter', 'other1', 'other2']);
  });
});

describe('default attachment cap (C8b.0b, I4 auditor #10)', () => {
  it('is 15 MB of raw files, about 20 MB once base64-encoded for email', () => {
    expect(DEFAULT_CAP_BYTES).toBe(15 * MB);
    // base64 is 4/3 the size: still under Gmail's and Outlook's 20-25 MB limits.
    expect((DEFAULT_CAP_BYTES * 4) / 3).toBeLessThanOrEqual(20 * MB + 1);
  });

  it('with no cap passed, a document past 15 MB is left out and named in the body', () => {
    const cands = [candidate('A', 'Asha Wanjiru', [cv(8 * MB), cover(8 * MB)])];
    const plan = planAttachments(cands);
    // Positive control: the CV fits and is attached.
    expect(plan.attachments.map((a: { filename: string }) => a.filename)).toEqual(['Asha Wanjiru - CV.pdf']);
    expect(plan.skipped).toEqual([expect.objectContaining({ filename: 'Asha Wanjiru - Cover Letter.pdf', reason: 'too-large' })]);
    const email = buildShareEmail({ candidates: cands, note: '', senderName: 'Rita Recruiter', plan });
    expect(email.text).toContain('Documents left out: Asha Wanjiru - Cover Letter.pdf (over the attachment size limit)');
    expect(email.text).toContain('limited to 15 MB');
  });
});
