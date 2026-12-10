/**
 * APP-3 (I6.2): "any other relevant document" on an application. The form
 * (ApplicationForm.tsx) checks each file as it is added; applyToJob checks
 * the whole set again before uploading, so a stale form, or a job whose
 * toggle was switched off after the form loaded, cannot attach more than
 * the job allows. storage.rules enforces PDF and the 10 MB cap per file
 * (path applications/{jobId}/{uid}/doc-*, create only, S1); it cannot count
 * files, so the count lives here. Pure, unit-tested in
 * tests/supportingDocuments.test.ts.
 */
export const MAX_OTHER_DOCUMENTS = 5;
/** Storage refuses a file of this size or larger (storage.rules: size < 10 MiB). */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

export function isAcceptablePdf(file: { name: string; type?: string }): boolean {
  return file.name.toLowerCase().endsWith('.pdf') && (!file.type || file.type === 'application/pdf');
}

/** Why this set of supporting documents cannot be attached to this job, or null. */
export function otherDocumentsProblem(
  allowOtherDocuments: boolean,
  files: { name: string; size: number; type?: string }[],
): string | null {
  if (files.length === 0) return null;
  if (!allowOtherDocuments) return 'This job does not accept other supporting documents. Remove them and submit again.';
  if (files.length > MAX_OTHER_DOCUMENTS) return `You can attach at most ${MAX_OTHER_DOCUMENTS} supporting documents.`;
  const notPdf = files.find((f) => !isAcceptablePdf(f));
  if (notPdf) return `"${notPdf.name}" is not a PDF. Only PDF files are accepted for supporting documents.`;
  const tooBig = files.find((f) => f.size >= MAX_DOCUMENT_BYTES);
  if (tooBig) return `"${tooBig.name}" is 10 MB or larger; files must be under 10 MB.`;
  return null;
}
