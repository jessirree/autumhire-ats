/**
 * JA-2 / JE-2 (I6.1): the fields a live advert must have, in the order the
 * job wizard asks for them. Empty when the advert is complete. Pure, so
 * jobService (createJob, updateJob) and tests/advertCompleteness.test.ts
 * share one definition.
 */
export function missingAdvertFields(input: {
  title?: unknown;
  location?: unknown;
  jobType?: unknown;
  description?: unknown;
  grade?: unknown;
}): string[] {
  const blank = (v: unknown) => typeof v !== 'string' || !v.trim();
  const missing: string[] = [];
  if (blank(input.title)) missing.push('title');
  if (blank(input.grade)) missing.push('grade');
  if (blank(input.location)) missing.push('location');
  if (blank(input.jobType)) missing.push('contract type');
  if (blank(input.description)) missing.push('description');
  return missing;
}

/** The error createJob/updateJob throw for an incomplete advert, or null. */
export function incompleteAdvertMessage(input: Parameters<typeof missingAdvertFields>[0]): string | null {
  const missing = missingAdvertFields(input);
  if (!missing.length) return null;
  return `Cannot post an incomplete advert: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} required.`;
}
