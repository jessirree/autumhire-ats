import { describe, it, expect } from 'vitest';
import { incompleteAdvertMessage, missingAdvertFields } from '../src/lib/advertCompleteness';

const complete = { title: 'Analyst', grade: '4b', location: 'Nairobi', jobType: 'Full-time', description: '<p>Do things</p>' };

describe('JA-2 / JE-2: incomplete adverts', () => {
  it('JA-2: a complete advert has nothing missing', () => {
    expect(missingAdvertFields(complete)).toEqual([]);
    expect(incompleteAdvertMessage(complete)).toBeNull();
  });
  it('JE-2: a missing or blank grade is named', () => {
    const { grade: _g, ...noGrade } = complete;
    void _g;
    expect(missingAdvertFields(noGrade)).toEqual(['grade']);
    expect(missingAdvertFields({ ...complete, grade: '   ' })).toEqual(['grade']);
    expect(incompleteAdvertMessage(noGrade)).toBe('Cannot post an incomplete advert: grade is required.');
  });
  it('JA-2: title, location, contract type and description are named too, in wizard order', () => {
    expect(missingAdvertFields({})).toEqual(['title', 'grade', 'location', 'contract type', 'description']);
    expect(incompleteAdvertMessage({ ...complete, location: '', jobType: '' })).toBe(
      'Cannot post an incomplete advert: location, contract type are required.'
    );
  });
  it('JA-2: a non-string value counts as missing (a deleteField sentinel, a number)', () => {
    expect(missingAdvertFields({ ...complete, grade: 4 })).toEqual(['grade']);
  });
});
