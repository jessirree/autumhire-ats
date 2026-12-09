// File names for downloaded candidate documents (client request C10, LL-10).
// One helper shared by the bulk zip (downloadJobCvs.ts) and the single
// document download on CandidateDetail, so the two can never drift:
//   "{Candidate Name} - CV.pdf"
//   "{Candidate Name} - Cover Letter.pdf"
//   "{Candidate Name} - Document {n}.pdf"
// No job code (the zip's own name already carries it).

export type CandidateDocumentKind =
  | { kind: 'cv' }
  | { kind: 'coverLetter' }
  /** `index` is 1-based: the first supporting document is "Document 1". */
  | { kind: 'other'; index: number };

// Windows-illegal characters plus ASCII control characters.
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHARS = /[\\/:*?"<>|\x00-\x1f]/g;
const FALLBACK_NAME = 'Candidate';

/**
 * Makes a person's name safe as part of a file name on Windows, macOS and
 * Linux: illegal characters become spaces (so "Jane/Doe" reads "Jane Doe",
 * not "JaneDoe"), runs of whitespace collapse, and leading/trailing spaces
 * and dots are dropped (Windows silently strips trailing dots). Empty
 * results fall back to "Candidate".
 */
export function sanitizeFileNamePart(raw: string | null | undefined): string {
  const cleaned = (raw ?? '')
    .replace(ILLEGAL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return cleaned || FALLBACK_NAME;
}

function documentLabel(doc: CandidateDocumentKind): string {
  if (doc.kind === 'cv') return 'CV';
  if (doc.kind === 'coverLetter') return 'Cover Letter';
  return `Document ${doc.index}`;
}

/**
 * Extension of the stored file ("cv.PDF" -> ".pdf"); ".pdf" when the
 * original name has none, since uploads are PDF-only (applicationService
 * stores them with contentType application/pdf).
 */
export function fileExtension(originalFileName: string | null | undefined): string {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(originalFileName ?? '');
  return m ? `.${m[1].toLowerCase()}` : '.pdf';
}

/** "{Candidate Name} - {Document type}{.ext}" */
export function candidateDocumentFileName(
  candidateName: string | null | undefined,
  doc: CandidateDocumentKind,
  originalFileName?: string | null
): string {
  return `${sanitizeFileNamePart(candidateName)} - ${documentLabel(doc)}${fileExtension(originalFileName)}`;
}

/**
 * De-duplicates names within one zip: the first "Jane Doe - CV.pdf" keeps
 * its name, later ones become "Jane Doe - CV (2).pdf", "(3)", ... Compared
 * case-insensitively, because Windows and macOS file systems are, and a zip
 * extracted there would otherwise silently overwrite one file with another.
 */
export function makeFileNameUnique(name: string, used: Set<string>): string {
  const dot = name.lastIndexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  const ext = dot === -1 ? '' : name.slice(dot);
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) {
    candidate = `${stem} (${n})${ext}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}
