import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { DndProvider, useDrag, useDrop } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  Clock,
  Copy,
  ChevronDown,
  ChevronUp,
  GripVertical,
  Plus,
  Search,
  Trash2,
  Video,
} from 'lucide-react';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Skeleton } from '../../components/ui/skeleton';
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { confirm } from '../../components/ui/confirm-dialog';
import { useAuth } from '../../context/AuthContext';
import { canDeleteVideoKit, canManageVideoKits } from '../../lib/permissions';
import { VI_LIMITS, aboutMinutes, newVideoQuestion, validateVideoKit } from '../../lib/videoInterviewPolicy';
import { getJobs, type Job } from '../../services/jobService';
import {
  createVideoKit,
  deleteVideoKit,
  listVideoKits,
  setVideoKitArchived,
  updateVideoKit,
  type VideoKit,
  type VideoKitInput,
  type VideoQuestion,
} from '../../services/videoInterviewService';

const ITEM_TYPE = 'VIDEO_KIT_QUESTION';
const NO_JOB = '__none__';

interface DragItem {
  id: string;
  index: number;
}

function blankKit(): VideoKitInput {
  return {
    title: '',
    description: '',
    jobId: null,
    questions: [newVideoQuestion(1)],
    practiceEnabled: false,
    allowAudioOnly: false,
    retentionDays: VI_LIMITS.retentionDays.default,
  };
}

function kitToDraft(k: VideoKit): VideoKitInput {
  return {
    title: k.title,
    description: k.description ?? '',
    jobId: k.jobId ?? null,
    questions: [...k.questions].sort((a, b) => a.order - b.order).map((q) => ({ ...q })),
    practiceEnabled: k.practiceEnabled,
    allowAudioOnly: k.allowAudioOnly,
    retentionDays: k.retentionDays,
  };
}

function numberFrom(raw: string): number {
  return raw.trim() === '' ? 0 : Number(raw);
}

// ── One question row: drag by the handle, drop anywhere on the row ──────────

interface QuestionRowProps {
  question: VideoQuestion;
  index: number;
  readOnly: boolean;
  canRemove: boolean;
  /** Number of questions, so the last row's "move down" can be disabled. */
  total: number;
  moveQuestion: (dragIndex: number, hoverIndex: number) => void;
  onChange: (id: string, updates: Partial<VideoQuestion>) => void;
  onRemove: (id: string) => void;
}

function QuestionRow({ question, index, readOnly, canRemove, total, moveQuestion, onChange, onRemove }: QuestionRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const handleRef = useRef<HTMLDivElement>(null);

  const [{ handlerId }, drop] = useDrop<DragItem, void, { handlerId: string | symbol | null }>({
    accept: ITEM_TYPE,
    collect: (monitor) => ({ handlerId: monitor.getHandlerId() }),
    hover(item, monitor) {
      if (!rowRef.current) return;
      const dragIndex = item.index;
      const hoverIndex = index;
      if (dragIndex === hoverIndex) return;
      const rect = rowRef.current.getBoundingClientRect();
      const middleY = (rect.bottom - rect.top) / 2;
      const offset = monitor.getClientOffset();
      if (!offset) return;
      const hoverY = offset.y - rect.top;
      // Only move once the cursor has crossed half the row, as PrescreeningBuilder does.
      if (dragIndex < hoverIndex && hoverY < middleY) return;
      if (dragIndex > hoverIndex && hoverY > middleY) return;
      moveQuestion(dragIndex, hoverIndex);
      item.index = hoverIndex;
    },
  });

  const [{ isDragging }, drag, preview] = useDrag<DragItem, void, { isDragging: boolean }>({
    type: ITEM_TYPE,
    item: () => ({ id: question.id, index }),
    canDrag: !readOnly,
    collect: (monitor) => ({ isDragging: monitor.isDragging() }),
  });

  drop(preview(rowRef));
  drag(handleRef);

  const n = index + 1;
  return (
    <div
      ref={rowRef}
      data-handler-id={handlerId}
      data-testid="vi-kit-question"
      className={`bg-card rounded-lg border border-border p-4 transition-opacity ${isDragging ? 'opacity-40' : 'opacity-100'}`}
    >
      <div className="flex items-start gap-3">
        <div
          ref={handleRef}
          className={`mt-1 text-muted-foreground ${readOnly ? '' : 'cursor-grab hover:text-autumn-charcoal'}`}
          aria-label={`Drag question ${n} to reorder`}
          data-testid="vi-kit-drag"
        >
          <GripVertical className="size-5" />
        </div>
        <div className="flex-1 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-autumn-charcoal">Question {n}</span>
            {!readOnly && (
              <div className="flex items-center gap-1">
              {/* Keyboard alternative to dragging the handle. */}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={index === 0}
                onClick={() => moveQuestion(index, index - 1)}
                aria-label={`Move question ${n} up`}
                data-testid="vi-kit-move-up"
                className="text-muted-foreground hover:text-autumn-charcoal"
              >
                <ChevronUp className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={index === total - 1}
                onClick={() => moveQuestion(index, index + 1)}
                aria-label={`Move question ${n} down`}
                data-testid="vi-kit-move-down"
                className="text-muted-foreground hover:text-autumn-charcoal"
              >
                <ChevronDown className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!canRemove}
                onClick={() => onRemove(question.id)}
                aria-label={`Remove question ${n}`}
                className="text-muted-foreground hover:text-autumn-red"
              >
                <Trash2 className="size-4" />
              </Button>
              </div>
            )}
          </div>
          <div className="space-y-1">
            <Label htmlFor={`q-text-${question.id}`}>Question the candidate sees</Label>
            <Textarea
              id={`q-text-${question.id}`}
              rows={2}
              maxLength={VI_LIMITS.questionTextMax}
              value={question.text}
              onChange={(e) => onChange(question.id, { text: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`q-guide-${question.id}`}>Guidance for the candidate (optional)</Label>
            <Input
              id={`q-guide-${question.id}`}
              maxLength={VI_LIMITS.guidanceMax}
              value={question.guidance ?? ''}
              onChange={(e) => onChange(question.id, { guidance: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Label htmlFor={`q-rubric-${question.id}`}>What a good answer looks like</Label>
              <Badge variant="outline" data-testid="vi-rubric-badge" className="text-xs">
                Reviewers only
              </Badge>
            </div>
            <Textarea
              id={`q-rubric-${question.id}`}
              rows={2}
              maxLength={VI_LIMITS.rubricMax}
              value={question.rubric ?? ''}
              onChange={(e) => onChange(question.id, { rubric: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1">
              <Label htmlFor={`q-think-${question.id}`}>Think (s)</Label>
              <Input
                id={`q-think-${question.id}`}
                type="number"
                min={VI_LIMITS.thinkSeconds.min}
                max={VI_LIMITS.thinkSeconds.max}
                value={question.thinkSeconds}
                onChange={(e) => onChange(question.id, { thinkSeconds: numberFrom(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`q-max-${question.id}`}>Answer (s)</Label>
              <Input
                id={`q-max-${question.id}`}
                type="number"
                min={VI_LIMITS.maxSeconds.min}
                max={VI_LIMITS.maxSeconds.max}
                value={question.maxSeconds}
                onChange={(e) => onChange(question.id, { maxSeconds: numberFrom(e.target.value) })}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`q-att-${question.id}`}>Attempts</Label>
              <Input
                id={`q-att-${question.id}`}
                type="number"
                min={VI_LIMITS.attemptsAllowed.min}
                max={VI_LIMITS.attemptsAllowed.max}
                value={question.attemptsAllowed}
                onChange={(e) => onChange(question.id, { attemptsAllowed: numberFrom(e.target.value) })}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── The page ────────────────────────────────────────────────────────────────

function VideoKitBuilderBody() {
  const { user } = useAuth();
  const role = user?.role;
  const canEdit = canManageVideoKits(role);
  const canDelete = canDeleteVideoKit(role);

  const [kits, setKits] = useState<VideoKit[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  // selectedId: null = nothing open, 'new' = an unsaved kit, otherwise a kit id.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<VideoKitInput>(blankKit);
  const [baseline, setBaseline] = useState<string>(() => JSON.stringify(blankKit()));
  const [problems, setProblems] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [k, j] = await Promise.all([listVideoKits({ includeArchived: true }), getJobs()]);
      setKits(k);
      setJobs(j);
    } catch (err) {
      console.error('VideoKitBuilder load failed', err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = selectedId !== null && JSON.stringify(draft) !== baseline;

  const open = useCallback((id: string | null, input: VideoKitInput) => {
    setSelectedId(id);
    setDraft(input);
    setBaseline(JSON.stringify(input));
    setProblems([]);
  }, []);

  const guardDirty = async (): Promise<boolean> => {
    if (!dirty) return true;
    return confirm({
      title: 'Discard your changes?',
      description: 'This kit has changes that have not been saved.',
      confirmText: 'Discard',
      variant: 'destructive',
    });
  };

  const selectKit = async (kit: VideoKit) => {
    if (kit.id === selectedId || !(await guardDirty())) return;
    open(kit.id, kitToDraft(kit));
  };

  const startNew = async () => {
    if (!(await guardDirty())) return;
    open('new', blankKit());
  };

  const visibleKits = useMemo(() => {
    const term = search.trim().toLowerCase();
    return kits.filter(
      (k) => (showArchived || !k.archived) && (!term || k.title.toLowerCase().includes(term))
    );
  }, [kits, search, showArchived]);

  const moveQuestion = useCallback((dragIndex: number, hoverIndex: number) => {
    setDraft((d) => {
      const qs = [...d.questions];
      const [moved] = qs.splice(dragIndex, 1);
      qs.splice(hoverIndex, 0, moved);
      return { ...d, questions: qs };
    });
  }, []);

  const changeQuestion = useCallback((id: string, updates: Partial<VideoQuestion>) => {
    setDraft((d) => ({ ...d, questions: d.questions.map((q) => (q.id === id ? { ...q, ...updates } : q)) }));
  }, []);

  const removeQuestion = useCallback((id: string) => {
    setDraft((d) => ({ ...d, questions: d.questions.filter((q) => q.id !== id) }));
  }, []);

  const addQuestion = () => {
    setDraft((d) => {
      if (d.questions.length >= VI_LIMITS.questions.max) return d;
      return { ...d, questions: [...d.questions, newVideoQuestion(d.questions.length + 1)] };
    });
  };

  const by = user ? { id: user.id, name: user.name } : null;

  const save = async () => {
    if (!by || !canEdit) return;
    const found = validateVideoKit(draft);
    setProblems(found);
    if (found.length) return;
    setSaving(true);
    try {
      // createVideoKit / updateVideoKit write the AuditLog entry in the same batch (logAudit for kits).
      if (selectedId === 'new') {
        const id = await createVideoKit(draft, by);
        toast.success('Kit created.');
        await load();
        setSelectedId(id);
      } else if (selectedId) {
        await updateVideoKit(selectedId, draft, by);
        toast.success('Kit saved. Invites already sent keep the questions they were sent with.');
        await load();
      }
      setBaseline(JSON.stringify(draft));
    } catch (err) {
      console.error('Save kit failed', err);
      toast.error('The kit could not be saved. Check your connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  const duplicate = async (kit: VideoKit) => {
    if (!by) return;
    try {
      const input = kitToDraft(kit);
      const copy: VideoKitInput = {
        ...input,
        title: `Copy of ${kit.title}`.slice(0, VI_LIMITS.titleMax),
        questions: input.questions.map((q, i) => ({ ...q, id: newVideoQuestion(i + 1).id })),
      };
      const id = await createVideoKit(copy, by);
      toast.success('Kit duplicated.');
      await load();
      if (await guardDirty()) open(id, copy);
    } catch (err) {
      console.error('Duplicate kit failed', err);
      toast.error('The kit could not be duplicated.');
    }
  };

  const toggleArchive = async (kit: VideoKit) => {
    if (!by) return;
    try {
      await setVideoKitArchived(kit.id, !kit.archived, by);
      toast.success(kit.archived ? 'Kit restored.' : 'Kit archived. It no longer appears when inviting.');
      await load();
    } catch (err) {
      console.error('Archive kit failed', err);
      toast.error('The kit could not be updated.');
    }
  };

  const remove = async (kit: VideoKit) => {
    if (!by || !canDelete) return;
    const ok = await confirm({
      title: `Delete "${kit.title}"?`,
      description: 'Invites already sent keep their questions. This cannot be undone.',
      confirmText: 'Delete kit',
      variant: 'destructive',
    });
    if (!ok) return;
    try {
      await deleteVideoKit(kit.id, by);
      toast.success('Kit deleted.');
      if (selectedId === kit.id) open(null, blankKit());
      await load();
    } catch (err) {
      console.error('Delete kit failed', err);
      toast.error('The kit could not be deleted.');
    }
  };

  const selectedKit = kits.find((k) => k.id === selectedId);
  const readOnly = !canEdit;
  const jobKnown = draft.jobId ? jobs.some((j) => j.id === draft.jobId) : true;

  return (
    <DndProvider backend={HTML5Backend}>
      <div className="space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between pr-14 gap-4">
          <div>
            <h1 className="text-2xl font-semibold text-autumn-charcoal">Video interview kits</h1>
            <p className="text-muted-foreground mt-1">
              Reusable sets of questions for one-way video interviews.
              {readOnly && ' You can view kits but not change them.'}
            </p>
          </div>
          {canEdit && (
            <Button className="bg-autumn-primary text-white hover:bg-autumn-dark" onClick={startNew}>
              <Plus className="size-4 mr-2" />
              New kit
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[22rem_1fr] gap-6 items-start">
          {/* Left: the kit list */}
          <div className="bg-card rounded-lg border border-border overflow-hidden">
            <div className="p-4 border-b border-border space-y-3">
              <div className="relative">
                <Search className="size-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="pl-9"
                  placeholder="Search kits"
                  aria-label="Search kits"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <label className="flex items-center justify-between text-sm text-muted-foreground">
                Show archived
                <Switch checked={showArchived} onCheckedChange={setShowArchived} aria-label="Show archived kits" />
              </label>
            </div>
            <div className="max-h-[70vh] overflow-y-auto" data-testid="vi-kit-list">
              {loading ? (
                <div className="p-4 space-y-3">
                  {[0, 1, 2].map((i) => (
                    <Skeleton key={i} className="h-14 w-full" />
                  ))}
                </div>
              ) : loadError ? (
                <div className="p-6 text-center space-y-3">
                  <AlertTriangle className="size-6 mx-auto text-autumn-red" />
                  <p className="text-sm text-muted-foreground">The kits could not be loaded.</p>
                  <Button variant="outline" size="sm" onClick={() => void load()}>
                    Retry
                  </Button>
                </div>
              ) : visibleKits.length === 0 ? (
                <div className="p-6 text-center space-y-3">
                  <Video className="size-6 mx-auto text-muted-foreground" />
                  <p className="text-sm text-muted-foreground">
                    {kits.length === 0 ? 'No kits yet.' : 'No kits match.'}
                  </p>
                  {canEdit && kits.length === 0 && (
                    <Button size="sm" className="bg-autumn-primary text-white hover:bg-autumn-dark" onClick={startNew}>
                      Create your first kit
                    </Button>
                  )}
                </div>
              ) : (
                <ul>
                  {visibleKits.map((k) => (
                    <li
                      key={k.id}
                      data-testid="vi-kit-item"
                      className={`border-b border-border last:border-b-0 p-3 flex items-start gap-2 ${
                        k.id === selectedId ? 'bg-accent' : 'hover:bg-muted'
                      }`}
                    >
                      <button
                        type="button"
                        className="flex-1 text-left min-w-0 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        onClick={() => void selectKit(k)}
                      >
                        <div className="font-medium text-autumn-charcoal truncate">{k.title}</div>
                        <div className="text-xs text-muted-foreground flex items-center gap-2">
                          <span>
                            {k.questions.length} {k.questions.length === 1 ? 'question' : 'questions'}
                          </span>
                          {k.archived && <Badge variant="outline">Archived</Badge>}
                        </div>
                      </button>
                      {canEdit && (
                        <div className="flex shrink-0">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void duplicate(k)}
                            aria-label={`Duplicate ${k.title}`}
                            title="Duplicate"
                          >
                            <Copy className="size-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void toggleArchive(k)}
                            aria-label={`${k.archived ? 'Restore' : 'Archive'} ${k.title}`}
                            title={k.archived ? 'Restore' : 'Archive'}
                          >
                            {k.archived ? <ArchiveRestore className="size-4" /> : <Archive className="size-4" />}
                          </Button>
                          {canDelete && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void remove(k)}
                              aria-label={`Delete ${k.title}`}
                              title="Delete"
                              className="text-muted-foreground hover:text-autumn-red"
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Right: the editor */}
          {selectedId === null ? (
            <div className="bg-card rounded-lg border border-dashed border-border p-12 text-center text-muted-foreground">
              <Video className="size-8 mx-auto mb-3" />
              <p>{canEdit ? 'Pick a kit to edit, or create a new one.' : 'Pick a kit to view it.'}</p>
            </div>
          ) : (
            <fieldset disabled={readOnly || saving} className="space-y-6 min-w-0">
              <div className="bg-card rounded-lg border border-border p-6 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold text-autumn-charcoal">
                    {selectedId === 'new' ? 'New kit' : 'Edit kit'}
                    {selectedKit?.archived && <Badge variant="outline" className="ml-2">Archived</Badge>}
                  </h2>
                  <div
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                    data-testid="vi-kit-minutes"
                  >
                    <Clock className="size-4" />
                    Candidates will spend about {aboutMinutes(draft.questions)} minutes
                  </div>
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kit-title">Title</Label>
                  <Input
                    id="kit-title"
                    maxLength={VI_LIMITS.titleMax + 20}
                    value={draft.title}
                    onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="kit-desc">Description (optional)</Label>
                  <Textarea
                    id="kit-desc"
                    rows={2}
                    value={draft.description ?? ''}
                    onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                  />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1">
                    <Label htmlFor="kit-job">Job</Label>
                    <Select
                      value={draft.jobId ?? NO_JOB}
                      onValueChange={(v) => setDraft((d) => ({ ...d, jobId: v === NO_JOB ? null : v }))}
                    >
                      <SelectTrigger id="kit-job" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NO_JOB}>Any job (template)</SelectItem>
                        {!jobKnown && draft.jobId && <SelectItem value={draft.jobId}>Linked job</SelectItem>}
                        {jobs.map((j) => (
                          <SelectItem key={j.id} value={j.id}>
                            {j.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="kit-retention">Keep recordings (days)</Label>
                    <Input
                      id="kit-retention"
                      type="number"
                      min={VI_LIMITS.retentionDays.min}
                      max={VI_LIMITS.retentionDays.max}
                      value={draft.retentionDays}
                      onChange={(e) => setDraft((d) => ({ ...d, retentionDays: numberFrom(e.target.value) }))}
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <label className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
                    <span>
                      <span className="font-medium text-autumn-charcoal block">Practice question</span>
                      <span className="text-muted-foreground">Candidates try one that is not recorded.</span>
                    </span>
                    <Switch
                      checked={draft.practiceEnabled}
                      onCheckedChange={(v) => setDraft((d) => ({ ...d, practiceEnabled: v }))}
                      aria-label="Practice question"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-3 rounded-md border border-border p-3 text-sm">
                    <span>
                      <span className="font-medium text-autumn-charcoal block">Allow audio only</span>
                      <span className="text-muted-foreground">For candidates without a working camera.</span>
                    </span>
                    <Switch
                      checked={draft.allowAudioOnly}
                      onCheckedChange={(v) => setDraft((d) => ({ ...d, allowAudioOnly: v }))}
                      aria-label="Allow audio only"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-semibold text-autumn-charcoal">Questions</h2>
                  <span className="text-xs text-muted-foreground">
                    {draft.questions.length} of {VI_LIMITS.questions.max}
                  </span>
                </div>
                {draft.questions.map((q, i) => (
                  <QuestionRow
                    key={q.id}
                    question={q}
                    index={i}
                    readOnly={readOnly}
                    canRemove={draft.questions.length > VI_LIMITS.questions.min}
                    total={draft.questions.length}
                    moveQuestion={moveQuestion}
                    onChange={changeQuestion}
                    onRemove={removeQuestion}
                  />
                ))}
                {canEdit && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full border-dashed border-2 py-6 text-muted-foreground hover:text-autumn-primary hover:border-autumn-primary"
                    disabled={draft.questions.length >= VI_LIMITS.questions.max}
                    onClick={addQuestion}
                  >
                    <Plus className="size-4 mr-2" />
                    Add question
                  </Button>
                )}
              </div>

              {problems.length > 0 && (
                <div
                  role="alert"
                  data-testid="vi-kit-problems"
                  className="rounded-lg border border-autumn-red/30 bg-autumn-red/10 p-4 text-sm text-autumn-red"
                >
                  <p className="font-medium mb-1">Fix these before saving:</p>
                  <ul className="list-disc pl-5 space-y-0.5">
                    {problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}

              {canEdit && (
                <div className="flex justify-end gap-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={async () => {
                      if (await guardDirty()) open(null, blankKit());
                    }}
                    disabled={saving}
                  >
                    Close
                  </Button>
                  <Button
                    type="button"
                    className="bg-autumn-primary text-white hover:bg-autumn-dark"
                    onClick={() => void save()}
                    disabled={saving}
                    data-testid="vi-kit-save"
                  >
                    {saving ? 'Saving...' : 'Save kit'}
                  </Button>
                </div>
              )}
            </fieldset>
          )}
        </div>
      </div>
    </DndProvider>
  );
}

/**
 * Page padding as on the neighbouring staff pages (p-8 max-w-7xl mx-auto).
 * The header row also keeps pr-14 clear: DashboardLayout floats the
 * notification bell over the top-right corner (absolute, z-40), and a
 * control there could not be clicked.
 */
export function VideoKitBuilder() {
  return (
    <div className="p-8 max-w-7xl mx-auto">
      <VideoKitBuilderBody />
    </div>
  );
}
