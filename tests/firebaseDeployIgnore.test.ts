// Video interviews Wave 6 (wave-auditor #2): firebase-tools packages the whole
// functions/ folder for a deploy, minus firebase.json's functions `ignore` list.
// It does not read .gitignore. functions/.secret.local holds the emulator's
// copy of the R2 secrets, so it must be on that list, or the next
// `firebase deploy --only functions:...` uploads it to the project's source bucket.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

interface FirebaseJson {
  functions: { source: string; ignore?: string[] }[];
}

const config = JSON.parse(readFileSync(path.resolve('firebase.json'), 'utf8')) as FirebaseJson;

describe('VI-DEPLOY: local-only functions files never ship in a deploy', () => {
  for (const file of ['.secret.local', '.env.local']) {
    it(`VI-DEPLOY: functions ignore lists ${file}`, () => {
      const fns = config.functions.find((f) => f.source === 'functions');
      expect(fns?.ignore ?? []).toContain(file);
    });
  }
});
