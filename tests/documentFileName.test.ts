import { describe, it, expect } from 'vitest';
import {
  candidateDocumentFileName,
  fileExtension,
  makeFileNameUnique,
  sanitizeFileNamePart,
} from '../src/lib/documentFileName';

describe('candidateDocumentFileName (C10 / LL-10)', () => {
  it('names each document type, with no job code', () => {
    expect(candidateDocumentFileName('Jane Doe', { kind: 'cv' })).toBe('Jane Doe - CV.pdf');
    expect(candidateDocumentFileName('Jane Doe', { kind: 'coverLetter' })).toBe('Jane Doe - Cover Letter.pdf');
    expect(candidateDocumentFileName('Jane Doe', { kind: 'other', index: 1 })).toBe('Jane Doe - Document 1.pdf');
    expect(candidateDocumentFileName('Jane Doe', { kind: 'other', index: 3 })).toBe('Jane Doe - Document 3.pdf');
  });

  it('takes the extension from the stored file name, lower-cased, defaulting to .pdf', () => {
    expect(candidateDocumentFileName('Jane Doe', { kind: 'cv' }, 'my cv.PDF')).toBe('Jane Doe - CV.pdf');
    expect(candidateDocumentFileName('Jane Doe', { kind: 'cv' }, 'cv.docx')).toBe('Jane Doe - CV.docx');
    expect(candidateDocumentFileName('Jane Doe', { kind: 'cv' }, 'no-extension')).toBe('Jane Doe - CV.pdf');
    expect(fileExtension(undefined)).toBe('.pdf');
    expect(fileExtension('archive.tar.gz')).toBe('.gz');
  });
});

describe('sanitizeFileNamePart', () => {
  it('replaces every Windows-illegal character with a space and collapses runs', () => {
    expect(sanitizeFileNamePart('Jane/Doe')).toBe('Jane Doe');
    expect(sanitizeFileNamePart('a\\b:c*d?e"f<g>h|i')).toBe('a b c d e f g h i');
    expect(sanitizeFileNamePart('Jane:  "Doe"')).toBe('Jane Doe');
  });

  it('drops control characters and leading/trailing spaces and dots', () => {
    expect(sanitizeFileNamePart('\tJane\nDoe\u0000 ')).toBe('Jane Doe');
    expect(sanitizeFileNamePart('  ..Jane Doe.. ')).toBe('Jane Doe');
  });

  it('keeps legal punctuation and non-ASCII letters', () => {
    expect(sanitizeFileNamePart("Seán O'Brien-Wanjiru")).toBe("Seán O'Brien-Wanjiru");
  });

  it('falls back to "Candidate" when nothing usable is left', () => {
    expect(sanitizeFileNamePart('')).toBe('Candidate');
    expect(sanitizeFileNamePart(null)).toBe('Candidate');
    expect(sanitizeFileNamePart('???')).toBe('Candidate');
    expect(candidateDocumentFileName('***', { kind: 'cv' })).toBe('Candidate - CV.pdf');
  });
});

describe('makeFileNameUnique', () => {
  it('keeps the first name and appends " (2)", " (3)" to repeats', () => {
    const used = new Set<string>();
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV.pdf');
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV (2).pdf');
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV (3).pdf');
    // A different document for the same person is not a duplicate.
    expect(makeFileNameUnique('Jane Doe - Cover Letter.pdf', used)).toBe('Jane Doe - Cover Letter.pdf');
  });

  it('treats names differing only in case as duplicates (Windows/macOS file systems)', () => {
    const used = new Set<string>();
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV.pdf');
    expect(makeFileNameUnique('JANE DOE - CV.pdf', used)).toBe('JANE DOE - CV (2).pdf');
  });

  it('does not collide with a name that already looks numbered', () => {
    const used = new Set<string>(['jane doe - cv (2).pdf']);
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV.pdf');
    expect(makeFileNameUnique('Jane Doe - CV.pdf', used)).toBe('Jane Doe - CV (3).pdf');
  });
});
