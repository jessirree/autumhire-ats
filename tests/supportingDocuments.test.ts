import { describe, it, expect } from 'vitest';
import { MAX_DOCUMENT_BYTES, otherDocumentsProblem } from '../src/lib/supportingDocuments';

const pdf = (name: string, size = 1000) => ({ name, size, type: 'application/pdf' });

describe('APP-3: other supporting documents (applyToJob guard)', () => {
  it('APP-3: up to five PDFs under 10 MB are accepted when the job allows them', () => {
    expect(otherDocumentsProblem(true, [pdf('a.pdf'), pdf('b.PDF', MAX_DOCUMENT_BYTES - 1)])).toBeNull();
    expect(otherDocumentsProblem(true, [1, 2, 3, 4, 5].map((i) => pdf(`${i}.pdf`)))).toBeNull();
    expect(otherDocumentsProblem(false, [])).toBeNull();
  });
  it('APP-3: none are accepted when the job does not allow them', () => {
    expect(otherDocumentsProblem(false, [pdf('a.pdf')])).toMatch(/does not accept other supporting documents/);
  });
  it('APP-3: a sixth file, a non-PDF or a file of 10 MB or more is refused (storage refuses exactly 10 MiB), by name', () => {
    expect(otherDocumentsProblem(true, [1, 2, 3, 4, 5, 6].map((i) => pdf(`${i}.pdf`)))).toBe('You can attach at most 5 supporting documents.');
    expect(otherDocumentsProblem(true, [pdf('a.pdf'), { name: 'b.docx', size: 10, type: '' }])).toMatch(/"b\.docx" is not a PDF/);
    expect(otherDocumentsProblem(true, [{ name: 'c.pdf', size: 10, type: 'image/png' }])).toMatch(/"c\.pdf" is not a PDF/);
    expect(otherDocumentsProblem(true, [pdf('big.pdf', MAX_DOCUMENT_BYTES + 1)])).toBe('"big.pdf" is 10 MB or larger; files must be under 10 MB.');
    expect(otherDocumentsProblem(true, [pdf('edge.pdf', MAX_DOCUMENT_BYTES)])).toBe('"edge.pdf" is 10 MB or larger; files must be under 10 MB.');
  });
});
