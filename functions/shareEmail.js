// I4.3 (C9, LL-9): the pure part of "Send via Autumhire" — which documents
// get attached, which are left out and why, and the email text. No Firebase
// here, so tests/shareEmail.test.ts can run it without an emulator.
// functions/shareProfiles.js does the reads, the downloads and the send.

// 15 MB of raw files (C8b.0b, I4 auditor #10). Email encodes attachments in
// base64, a third larger, so this is about 20 MB on the wire: under Gmail's
// and Outlook's 20-25 MB receive limits. 20 MB raw (~27 MB sent) could be
// accepted by our SMTP host and then bounce at the recipient's.
const DEFAULT_CAP_BYTES = 15 * 1024 * 1024;

// Mirrors src/lib/statusLabel.ts (C7: Applied reads "New").
const STATUS_LABELS = {
  applied: 'New',
  longlisted: 'Longlisted',
  shortlisted: 'Shortlisted',
  interview: 'Interview',
  offer: 'Offer',
  hired: 'Hired',
  regretted: 'Regretted',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};

function statusLabel(status) {
  if (!status) return '';
  return STATUS_LABELS[String(status).toLowerCase()] || status;
}

// ── File names: mirrors src/lib/documentFileName.ts (C10, LL-10) ─────────
// eslint-disable-next-line no-control-regex
const ILLEGAL_CHARS = /[\\/:*?"<>|\x00-\x1f]/g;

function sanitizeFileNamePart(raw) {
  const cleaned = String(raw ?? '')
    .replace(ILLEGAL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return cleaned || 'Candidate';
}

function fileExtension(originalFileName) {
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(originalFileName ?? '');
  return m ? `.${m[1].toLowerCase()}` : '.pdf';
}

function documentLabel(doc) {
  if (doc.kind === 'cv') return 'CV';
  if (doc.kind === 'coverLetter') return 'Cover Letter';
  return `Document ${doc.index}`;
}

function documentFileName(candidateName, doc) {
  return `${sanitizeFileNamePart(candidateName)} - ${documentLabel(doc)}${fileExtension(doc.originalName)}`;
}

function makeFileNameUnique(name, used) {
  const dot = name.lastIndexOf('.');
  const stem = dot === -1 ? name : name.slice(0, dot);
  const ext = dot === -1 ? '' : name.slice(dot);
  let candidate = name;
  for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem} (${n})${ext}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

// ── Storage paths ────────────────────────────────────────────────────────

/**
 * The bucket and object path inside a Firebase Storage download URL
 * (https://firebasestorage.googleapis.com/v0/b/<bucket>/o/<path>?alt=media&token=…,
 * or the emulator's http://127.0.0.1:9199/v0/b/…). Null for anything else.
 * The token is ignored: the function reads the object with the Admin SDK and
 * the link itself never leaves the server.
 */
function storagePathFromUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const m = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/.exec(parsed.pathname);
  if (!m) return null;
  let path;
  try {
    path = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  if (!path || path.includes('..')) return null;
  return { bucket: m[1], path };
}

/**
 * Only the folders a candidate's own documents live in (storage.rules):
 * applications/{jobId}/{candidateId}/ and profiles/{candidateId}/. Stops an
 * Application whose cvUrl points at someone else's file (the candidate
 * writes their Application) from attaching that file.
 */
function isCandidateDocumentPath(path, application) {
  if (!application?.candidateId) return false;
  return (
    path.startsWith(`applications/${application.jobId}/${application.candidateId}/`) ||
    path.startsWith(`profiles/${application.candidateId}/`)
  );
}

/** The documents an Application lists, in attachment order: CV, cover letter, others. */
function applicationDocuments(application) {
  const docs = [];
  if (application.cvUrl) docs.push({ kind: 'cv', url: application.cvUrl, originalName: application.cvFileName || '' });
  if (application.coverLetterUrl) {
    docs.push({ kind: 'coverLetter', url: application.coverLetterUrl, originalName: application.coverLetterFileName || '' });
  }
  (Array.isArray(application.otherDocsUrls) ? application.otherDocsUrls : []).forEach((d, i) => {
    if (d && d.url) docs.push({ kind: 'other', index: i + 1, url: d.url, originalName: d.name || '' });
  });
  return docs;
}

const SKIP_REASONS = {
  'too-large': 'over the attachment size limit',
  missing: 'file not found',
  unavailable: 'not a stored candidate document',
};

/**
 * Chooses the attachments. `candidates[i].documents[j]` carries `size`
 * (bytes, from the object's metadata) or `problem` ('missing' |
 * 'unavailable'). Documents are taken in order, candidate by candidate; one
 * that would push the total past `capBytes` is left out and later, smaller
 * ones may still fit. Every document is either attached or listed as
 * skipped, by name, with its reason.
 */
function planAttachments(candidates, capBytes = DEFAULT_CAP_BYTES) {
  const used = new Set();
  const attachments = [];
  const skipped = [];
  let total = 0;
  for (const c of candidates) {
    for (const doc of c.documents) {
      const filename = makeFileNameUnique(documentFileName(c.name, doc), used);
      if (doc.problem) {
        skipped.push({ applicationId: c.applicationId, candidateName: c.name, filename, reason: doc.problem });
      } else if (total + doc.size > capBytes) {
        skipped.push({ applicationId: c.applicationId, candidateName: c.name, filename, reason: 'too-large' });
      } else {
        total += doc.size;
        attachments.push({ applicationId: c.applicationId, candidateName: c.name, filename, path: doc.path, size: doc.size });
      }
    }
  }
  return { attachments, skipped, totalBytes: total };
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatMb(bytes) {
  return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
}

/** "2026-12-09" -> "9 Dec 2026" for date questions (C4); anything else unchanged. */
function formatAnswer(type, answer) {
  const text = answer == null ? '' : String(answer);
  if (type !== 'date') return text;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return text;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCDate() !== Number(m[3])) return text;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The email: one section per candidate with the profile summary, the
 * questionnaire Q&A, and which of their documents are attached or left out.
 * `candidates[i].answers` is [{ question, answer, type? }].
 */
function buildShareEmail({ candidates, note, senderName, plan, capBytes = DEFAULT_CAP_BYTES }) {
  const n = candidates.length;
  const subject =
    n === 1
      ? `Candidate profile: ${candidates[0].name}${candidates[0].jobTitle ? ` (${candidates[0].jobTitle})` : ''}`
      : `${n} candidate profiles from Autumhire`;

  const intro = `${senderName} shared ${n === 1 ? 'a candidate profile' : `${n} candidate profiles`} with you from Autumhire.`;
  const text = [intro, ''];
  const html = [
    '<div style="font-family:Arial,Helvetica,sans-serif;max-width:640px;margin:0 auto;color:#2C3E50;">',
    `<p>${escapeHtml(intro)}</p>`,
  ];
  if (note && note.trim()) {
    text.push(`Note from ${senderName}:`, note.trim(), '');
    html.push(
      `<p style="background:#F5F0EB;padding:12px;border-radius:6px;white-space:pre-wrap;"><strong>Note from ${escapeHtml(senderName)}:</strong><br>${escapeHtml(note.trim())}</p>`
    );
  }

  candidates.forEach((c, i) => {
    const attached = plan.attachments.filter((a) => a.applicationId === c.applicationId).map((a) => a.filename);
    const left = plan.skipped.filter((s) => s.applicationId === c.applicationId);
    const facts = [
      ['Applied for', `${c.jobTitle || '—'}${c.department ? ` (${c.department})` : ''}`],
      ['Status', statusLabel(c.status) || '—'],
      ['Email', c.email || '—'],
      ['Phone', c.phone || '—'],
      ['Location', c.location || '—'],
      ['Screening score', c.prescreenScore == null ? '—' : String(c.prescreenScore)],
    ];

    text.push('='.repeat(48), `CANDIDATE ${i + 1} OF ${n}: ${c.name}`, '='.repeat(48));
    for (const [k, v] of facts) text.push(`${k}: ${v}`);
    html.push(`<h2 style="border-top:1px solid #E5DDD5;padding-top:16px;margin-top:24px;">${escapeHtml(c.name)}</h2>`, '<table style="font-size:14px;">');
    for (const [k, v] of facts) html.push(`<tr><td style="color:#7C7269;padding-right:12px;">${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`);
    html.push('</table>');

    text.push('', 'Questionnaire');
    html.push('<h3>Questionnaire</h3>');
    if (!c.answers || c.answers.length === 0) {
      text.push('  No questionnaire answers.');
      html.push('<p style="color:#7C7269;">No questionnaire answers.</p>');
    } else {
      html.push('<ol style="font-size:14px;">');
      for (const a of c.answers) {
        const answer = formatAnswer(a.type, a.answer) || '—';
        text.push(`  Q: ${a.question}`, `  A: ${answer}`);
        html.push(`<li><strong>${escapeHtml(a.question)}</strong><br>${escapeHtml(answer)}</li>`);
      }
      html.push('</ol>');
    }

    text.push('', `Documents attached: ${attached.length ? attached.join(', ') : 'none'}`);
    html.push(`<p><strong>Documents attached:</strong> ${attached.length ? escapeHtml(attached.join(', ')) : 'none'}</p>`);
    if (left.length) {
      const list = left.map((s) => `${s.filename} (${SKIP_REASONS[s.reason] || s.reason})`);
      text.push(`Documents left out: ${list.join(', ')}`);
      html.push(`<p style="color:#C0392B;"><strong>Documents left out:</strong> ${escapeHtml(list.join(', '))}</p>`);
    }
    text.push('');
  });

  if (plan.skipped.some((s) => s.reason === 'too-large')) {
    const line = `Attachments are limited to ${formatMb(capBytes)} per email. Ask ${senderName} to share the documents left out separately.`;
    text.push(line);
    html.push(`<p style="color:#7C7269;font-size:12px;">${escapeHtml(line)}</p>`);
  }
  html.push('<p style="color:#7C7269;font-size:12px;margin-top:32px;">Sent from Autumhire. Candidate information is confidential: do not forward it outside the hiring process.</p>', '</div>');
  text.push('Sent from Autumhire. Candidate information is confidential: do not forward it outside the hiring process.');

  return { subject, text: text.join('\n'), html: html.join('') };
}

module.exports = {
  DEFAULT_CAP_BYTES,
  applicationDocuments,
  buildShareEmail,
  documentFileName,
  isCandidateDocumentPath,
  planAttachments,
  storagePathFromUrl,
};
