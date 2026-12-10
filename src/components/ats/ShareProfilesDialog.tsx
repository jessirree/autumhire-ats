import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Paperclip, Send } from 'lucide-react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { MAX_SHARE_CANDIDATES, SHARE_SKIP_REASON_LABELS, parseRecipients, shareProfilesViaAutumhire } from '../../services/shareService';

interface ShareProfilesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The applications to share: one from candidate detail, several from a bulk selection. */
  applications: { id: string; candidateName: string }[];
  onSent?: () => void;
}

/**
 * I4.3 (C9, LL-9): "Send via Autumhire". One email to the chosen recipients
 * with each candidate's profile summary and questionnaire answers, and their
 * CV, cover letter and other documents attached (up to 15 MB in total).
 */
export function ShareProfilesDialog({ open, onOpenChange, applications, onSent }: ShareProfilesDialogProps) {
  const [recipients, setRecipients] = useState('');
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (open) {
      setRecipients('');
      setNote('');
    }
  }, [open]);

  const handleSend = async () => {
    const { valid, invalid } = parseRecipients(recipients);
    if (invalid.length) {
      toast.error(`Not a valid email address: ${invalid.join(', ')}`);
      return;
    }
    if (valid.length === 0) {
      toast.error('Enter at least one email address.');
      return;
    }
    setSending(true);
    try {
      const result = await shareProfilesViaAutumhire({
        applicationIds: applications.map((a) => a.id),
        recipients: valid,
        note: note.trim(),
      });
      const leftOut = result.skipped.map((s) => `${s.filename} (${SHARE_SKIP_REASON_LABELS[s.reason] ?? s.reason})`);
      if (result.status === 'skipped') {
        toast.warning('Email sending is switched off on this server, so nothing was sent. The share was recorded.', {
          description: `${result.attached.length} document(s) would have been attached.${leftOut.length ? ` Left out: ${leftOut.join(', ')}` : ''}`,
        });
      } else {
        toast.success(`Sent to ${valid.join(', ')} with ${result.attached.length} document(s) attached.`, {
          description: leftOut.length ? `Left out: ${leftOut.join(', ')}` : undefined,
        });
      }
      onOpenChange(false);
      onSent?.();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to share the profile.');
    } finally {
      setSending(false);
    }
  };

  const names = applications.map((a) => a.candidateName);
  // The function refuses more than this; say so before anything is typed.
  const tooMany = applications.length > MAX_SHARE_CANDIDATES;

  return (
    <Dialog open={open} onOpenChange={(o) => !sending && onOpenChange(o)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Send via Autumhire</DialogTitle>
          <DialogDescription>
            {names.length === 1 ? names[0] : `${names.length} candidates`}: profile summary, questionnaire answers, and the CV,
            cover letter and other documents as attachments (up to 15 MB in total; anything over is listed in the email).
          </DialogDescription>
        </DialogHeader>
        {tooMany && (
          <p role="alert" className="text-sm text-autumn-red">
            {names.length} candidates are selected. Send up to {MAX_SHARE_CANDIDATES} at a time.
          </p>
        )}
        {names.length > 1 && (
          <ul className="text-sm text-muted-foreground list-disc pl-5 max-h-32 overflow-y-auto">
            {names.map((n, i) => <li key={`${n}-${i}`}>{n}</li>)}
          </ul>
        )}
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="share-recipients">To</Label>
            <Input
              id="share-recipients"
              placeholder="name@company.com, another@company.com"
              value={recipients}
              onChange={(e) => setRecipients(e.target.value)}
              disabled={sending}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="share-note">Note (optional)</Label>
            <Textarea id="share-note" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} disabled={sending} />
          </div>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Paperclip className="size-3.5" /> Documents are attached to the email, never sent as links.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={sending}>Cancel</Button>
          <Button className="bg-autumn-primary text-white hover:bg-autumn-dark gap-2" onClick={handleSend} disabled={sending || tooMany}>
            {sending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
            Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
