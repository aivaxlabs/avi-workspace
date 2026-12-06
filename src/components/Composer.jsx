import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { useModalFocus } from '../lib/use-modal-focus.js';
import { METHODS, supportsMethod } from '../rpc/contracts.js';
import { moveQueueId, steerQueuedParams } from '../lib/queue-actions.js';
import { PERMISSION_OPTIONS } from '../lib/permissions.js';

const BUILT_INS = [
  { name: 'stop', description: 'Stop the active run', method: METHODS.stop },
  { name: 'side', description: 'Open a side chat', method: METHODS.createSideChat },
  { name: 'optimize-prompt', description: 'Expand and optimize the current prompt using the auxiliary model', method: METHODS.expandPrompt },
  { name: 'translate-prompt', description: 'Translate the current prompt to English using AIVAX or the auxiliary model', method: METHODS.translatePrompt },
];
const AUTOSAVE_DEBOUNCE_MS = 300;
const FILE_SIZE_LIMIT = 10 * 1024 * 1024;

function checkComposerPayload(payload) {
  if (new TextEncoder().encode(JSON.stringify(payload)).byteLength > 32 * 1024 * 1024 - 4096) throw new Error('Message and attachments exceed the 32 MB transfer limit. Send some files in another message.');
}

function serializeDraft({ permissionMode, model, reasoningEffort, workMode, ultraMode, text, attachments }) {
  return { permissionMode, model, reasoningEffort: reasoningEffort || null, workMode, ultraMode, draftText: text, attachments };
}

export function Composer({ client, state, models, lastModel, discovery, draftCache, intelligenceLevels = [], messageDeliveryMode = 'queue', compact = false, mobile = false, onExpand, onSent, onStop, onSideChat, onOpenTasks, onOpenAgents, onQueueOrder, onError, composerRef }) {
  const conversation = state.conversation;
  const runningBot = conversation.isBot === true && state.run.active;
  const snapshot = state.composer;
  const goal = conversation.goal;
  const goalStatus = { active: 'Working', paused: 'Paused', completed: 'Completed', blocked: 'Blocked', cancelled: 'Stopped' }[goal?.status];
  const [goalNow, setGoalNow] = useState(Date.now);
  useEffect(() => {
    setGoalNow(Date.now());
    if (goal?.status !== 'active') return;
    const interval = window.setInterval(() => setGoalNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [conversation.id, goal?.status, goal?.resumedAt]);
  const resumedAt = Date.parse(goal?.resumedAt);
  const goalElapsedSeconds = Math.floor(Math.max(0, (goal?.activeElapsedMs ?? 0) + (
    goal?.status === 'active' && Number.isFinite(resumedAt) ? Math.max(0, goalNow - resumedAt) : 0
  )) / 1000);
  const goalElapsedLabel = [Math.floor(goalElapsedSeconds / 3600), Math.floor((goalElapsedSeconds % 3600) / 60), goalElapsedSeconds % 60].map((part) => String(part).padStart(2, '0')).join(':');
  const goalTokens = Number(goal?.tokensTransacted) || 0;
  const goalTokenLabel = goalTokens >= 1_000_000
    ? `${(goalTokens / 1_000_000).toFixed(goalTokens >= 10_000_000 ? 0 : 1)}M`
    : goalTokens >= 1_000 ? `${Math.round(goalTokens / 1_000)}K` : String(goalTokens);
  const localCache = useRef(new Map());
  draftCache ??= localCache.current;
  const [queueOpen, setQueueOpen] = useState(false);
  const [queueMenu, setQueueMenu] = useState(null);
  const [queueFeedback, setQueueFeedback] = useState('');
  const [queueError, setQueueError] = useState('');
  const [queueBusy, setQueueBusy] = useState(false);
  const queueBusyRef = useRef(false);
  const queueDialogRef = useRef(null);
  const queueTriggerRef = useRef(null);
  useModalFocus({ open: queueOpen, containerRef: queueDialogRef, returnFocusRef: queueTriggerRef, onClose: () => setQueueOpen(false) });
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 640px)');
    const close = (event) => { if (!event.matches) setQueueOpen(false); };
    media?.addEventListener?.('change', close);
    return () => media?.removeEventListener?.('change', close);
  }, []);
  const saveInFlight = useRef(false);
  const pasteInFlight = useRef(false);
  const [pasting, setPasting] = useState(false);
  const [rewriting, setRewriting] = useState(null);
  const [text, setText] = useState('');
  const [model, setModel] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState('');
  const [permissionMode, setPermissionMode] = useState('approve_for_me');
  const [workMode, setWorkMode] = useState(null);
  const [ultraMode, setUltraMode] = useState(false);
  const [attachments, setAttachments] = useState([]);
  const [options, setOptions] = useState([]);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsLoaded, setOptionsLoaded] = useState(false);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [activeOption, setActiveOption] = useState(0);
  const [openMenu, setOpenMenu] = useState(null);
  const [modelSubmenu, setModelSubmenu] = useState(null);
  const [advancedPickerOpen, setAdvancedPickerOpen] = useState(false);
  const sliderLevels = intelligenceLevels.filter((level) => models.some((item) => item.id === level?.modelId)).map((level) => {
    const item = models.find((item) => item.id === level.modelId);
    return { ...level, reasoningEffort: level.reasoningEffort ?? (item.reasoning.includes('medium') ? 'medium' : item.reasoning[0] ?? '') };
  });
  const hasModelSlider = sliderLevels.length >= 3;
  const sliderIndex = Math.max(0, sliderLevels.findIndex((level) => level.modelId === model && level.reasoningEffort === reasoningEffort));
  const [busy, setBusy] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [saveStatus, setSaveStatus] = useState(() => (supportsMethod(discovery, METHODS.composerSave) ? 'saved' : 'unsupported'));
  const hydratedConversationId = useRef(null);
  const aliveRef = useRef(true);
  const skipDraftEffect = useRef(false);
  const dirtyRef = useRef(false);
  const latestDraftRef = useRef(null);
  const saveTimer = useRef();
  const timer = useRef();
  const submitMode = useRef(null);
  const root = useRef();
  const fileInput = useRef();
  const photoInput = useRef(null);
  const cameraInput = useRef(null);
  const videoInput = useRef(null);
  const plusTriggerRef = useRef(null);
  const modelTriggerRef = useRef(null);
  const modelDialogRef = useRef(null);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [audioOpen, setAudioOpen] = useState(false);
  const [audioPhase, setAudioPhase] = useState('idle');
  const [audioBlob, setAudioBlob] = useState(null);
  const [audioElapsed, setAudioElapsed] = useState(0);
  const audioDialogRef = useRef(null);
  const recorderRef = useRef(null);
  const audioStreamRef = useRef(null);
  const audioSessionRef = useRef(0);
  const canRecordAudio = typeof window.MediaRecorder === 'function' && Boolean(navigator.mediaDevices?.getUserMedia);
  const attachmentsDisabled = busy || pasting || !supportsMethod(discovery, METHODS.send);
  useModalFocus({ open: modelSheetOpen, containerRef: modelDialogRef, returnFocusRef: modelTriggerRef, onClose: () => setModelSheetOpen(false) });
  useModalFocus({ open: audioOpen, containerRef: audioDialogRef, returnFocusRef: plusTriggerRef, onClose: closeRecorder });
  useEffect(() => {
    if (mobile) return;
    setModelSheetOpen(false);
    closeRecorder();
  }, [mobile]);
  useEffect(() => {
    closeRecorder();
    setModelSheetOpen(false);
    return releaseAudio;
  }, [conversation.id]);
  useEffect(() => {
    if (audioPhase !== 'recording') return;
    const startedAt = Date.now();
    const interval = setInterval(() => setAudioElapsed(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(interval);
  }, [audioPhase]);
  const modelHolderRef = useRef(null);
  const effortHolderRef = useRef(null);
  const modelSubmenuRef = useRef(null);
  const effortSubmenuRef = useRef(null);
  const invocation = useMemo(() => text.match(/(?:^|\s)([@/$])([^\s]*)$/), [text]);
  const selectedModel = models.find((item) => item.id === model);
  const permission = PERMISSION_OPTIONS.find((item) => item.id === permissionMode) ?? PERMISSION_OPTIONS.find((item) => item.id === 'approve_for_me');
  const contextPercent = state.contextUsage.limit
    ? Math.min(100, Math.round((state.contextUsage.tokens / state.contextUsage.limit) * 100))
    : null;
  const editStats = useMemo(() => {
    const lastUser = state.messages.findLastIndex((message) => message.role === 'user' && !message.hidden);
    const edits = new Map();
    for (const message of state.messages.slice(lastUser + 1)) {
      if (message.hidden) continue;
      for (const edit of message.edits ?? []) {
        if (typeof edit?.filePath !== 'string' || typeof edit.after !== 'string') continue;
        const current = edits.get(edit.filePath);
        edits.set(edit.filePath, current ? { ...current, after: edit.after } : edit);
      }
    }
    return [...edits.values()].reduce((result, edit) => {
      const before = edit.before === null || edit.before === '' ? [] : String(edit.before).split(/\r?\n/);
      const after = edit.after === '' ? [] : edit.after.split(/\r?\n/);
      let start = 0;
      while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
      let beforeEnd = before.length;
      let afterEnd = after.length;
      while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) { beforeEnd -= 1; afterEnd -= 1; }
      if (beforeEnd === start && afterEnd === start) return result;
      return { files: result.files + 1, additions: result.additions + afterEnd - start, deletions: result.deletions + beforeEnd - start };
    }, { files: 0, additions: 0, deletions: 0 });
  }, [state.messages]);
  const agents = [...state.subagents, ...state.rubberDucks];
  const agentCounts = agents.reduce((counts, item) => {
    const status = item.workStatus ?? item.status;
    if (['working', 'waiting', 'sleeping'].includes(status)) counts.working += 1;
    else if (status === 'failed') counts.failed += 1;
    else counts.finished += 1;
    return counts;
  }, { working: 0, finished: 0, failed: 0 });

  useEffect(() => {
    if (!conversation?.id || hydratedConversationId.current === conversation.id) return;
    hydratedConversationId.current = conversation.id;
    const cached = draftCache.get(conversation.id);
    const draft = cached?.draft ?? snapshot ?? {};
    const nextText = draft.draftText ?? '';
    const nextAttachments = draft.attachments ?? [];
    const nextPermissionMode = draft.permissionMode ?? 'approve_for_me';
    const nextModel = [draft.model, conversation.model, lastModel, models[0]?.id].find((id) => models.some((item) => item.id === id)) ?? '';
    const efforts = models.find((item) => item.id === nextModel)?.reasoning ?? [];
    const nextReasoningEffort = efforts.includes(draft.reasoningEffort) ? draft.reasoningEffort : efforts[0] ?? '';
    const nextWorkMode = draft.workMode ?? (conversation.orchestrationMode === 'plan' ? 'plan' : null);
    const nextUltraMode = Boolean(draft.ultraMode ?? conversation.orchestrationMode === 'ultra');
    setText(nextText);
    setAttachments(nextAttachments);
    setPermissionMode(nextPermissionMode);
    setModel(nextModel);
    setReasoningEffort(nextReasoningEffort);
    setWorkMode(nextWorkMode);
    setUltraMode(nextUltraMode);
    skipDraftEffect.current = true;
    dirtyRef.current = Boolean(cached?.dirty);
    const payload = serializeDraft({ permissionMode: nextPermissionMode, model: nextModel, reasoningEffort: nextReasoningEffort, workMode: nextWorkMode, ultraMode: nextUltraMode, text: nextText, attachments: nextAttachments });
    latestDraftRef.current = payload;
    draftCache.set(conversation.id, { draft: payload, dirty: dirtyRef.current });
    setHydrated(true);
    if (dirtyRef.current) scheduleSave();
  }, [conversation?.id, snapshot, models, draftCache]);

  useEffect(() => {
    if (!hydrated || !conversation?.id) return undefined;
    if (skipDraftEffect.current) { skipDraftEffect.current = false; return undefined; }
    dirtyRef.current = true;
    const payload = serializeDraft({ permissionMode, model, reasoningEffort, workMode, ultraMode, text, attachments });
    latestDraftRef.current = payload;
    draftCache.set(conversation.id, { draft: payload, dirty: true });
    scheduleSave();
    return undefined;
  }, [attachments, conversation?.id, draftCache, hydrated, model, permissionMode, reasoningEffort, text, ultraMode, workMode]);

  useEffect(() => {
    if (!supportsMethod(discovery, METHODS.composerSave)) setSaveStatus('unsupported');
    else if (dirtyRef.current) scheduleSave();
    else setSaveStatus('saved');
  }, [discovery]);

  useEffect(() => {
    aliveRef.current = true;
    const reconnect = (event) => { if (event.detail.status === 'online') runSave(); };
    client.addEventListener?.('status', reconnect);
    return () => {
      aliveRef.current = false;
      clearTimeout(saveTimer.current);
      client.removeEventListener?.('status', reconnect);
    };
  }, [client, conversation?.id, discovery, draftCache]);

  function scheduleSave() {
    if (aliveRef.current) setSaveStatus(supportsMethod(discovery, METHODS.composerSave) ? 'pending' : 'unsupported');
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => { void runSave(); }, AUTOSAVE_DEBOUNCE_MS);
  }

  async function runSave() {
    if (!aliveRef.current || saveInFlight.current || !dirtyRef.current || !latestDraftRef.current) return;
    if (!supportsMethod(discovery, METHODS.composerSave)) { setSaveStatus('unsupported'); return; }
    saveInFlight.current = true;
    setSaveStatus('saving');
    try {
      while (aliveRef.current && dirtyRef.current) {
        const payload = latestDraftRef.current;
        checkComposerPayload(payload);
        await client.request(METHODS.composerSave, payload);
        if (latestDraftRef.current === payload) dirtyRef.current = false;
        if (draftCache.get(conversation.id)?.draft === payload) draftCache.set(conversation.id, { draft: payload, dirty: false });
      }
      if (aliveRef.current) setSaveStatus('saved');
    } catch {
      if (aliveRef.current) setSaveStatus('unsynced');
    } finally { saveInFlight.current = false; }
  }

  function retrySave() {
    void runSave();
  }

  useEffect(() => {
    const close = (event) => {
      const holder = root.current?.querySelector('[aria-haspopup][aria-expanded="true"]:not(textarea)')?.closest('.composer-menu-holder');
      if (!holder?.contains(event.target)) {
        setOpenMenu(null);
        setModelSubmenu(null);
      }
      if (!root.current?.querySelector('textarea')?.contains(event.target) && !root.current?.querySelector('.command-picker')?.contains(event.target)) {
        setSuggestionsDismissed(true);
        setOptions([]);
      }
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, []);

  useEffect(() => {
    if (!modelSubmenu) return undefined;
    const holder = modelSubmenu === 'model' ? modelHolderRef.current : effortHolderRef.current;
    const submenu = modelSubmenu === 'model' ? modelSubmenuRef.current : effortSubmenuRef.current;
    if (!holder || !submenu) return undefined;
    const position = () => {
      if (window.matchMedia?.('(max-width: 640px)')?.matches) {
        for (const property of ['right', 'left', 'top']) submenu.style.removeProperty(property);
        return;
      }
      const holderRect = holder.getBoundingClientRect();
      const width = submenu.offsetWidth;
      const height = submenu.offsetHeight;
      const margin = 8;
      const gap = 6;
      let left = holderRect.left - gap - width;
      if (left < margin) left = Math.min(holderRect.right + gap, window.innerWidth - width - margin);
      let top = holderRect.top;
      if (top + height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - height - margin);
      submenu.style.right = 'auto';
      submenu.style.left = `${left - holderRect.left}px`;
      submenu.style.top = `${top - holderRect.top}px`;
    };
    const frame = window.requestAnimationFrame(position);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
    };
  }, [modelSubmenu]);

  useEffect(() => {
    clearTimeout(timer.current);
    setOptions([]);
    setLoadingOptions(false);
    setOptionsLoaded(false);
    if (!invocation || suggestionsDismissed) return;
    let cancelled = false;
    timer.current = setTimeout(async () => {
      const canFetch = supportsMethod(discovery, invocation[1] === '@' ? METHODS.mentions : METHODS.commands);
      setLoadingOptions(canFetch);
      try {
        const query = invocation[2];
        const remote = invocation[1] === '@'
          ? (supportsMethod(discovery, METHODS.mentions) ? ((await client.request(METHODS.mentions, { query })).paths ?? []).map((item) => ({ ...item, label: item.label ?? item.path, value: item.path })) : [])
          : supportsMethod(discovery, METHODS.commands) ? (await client.request(METHODS.commands)).filter((item) => item.type === (invocation[1] === '$' ? 'skill' : 'workflow') && (!query || item.name.toLowerCase().includes(query.toLowerCase()))).map((item) => ({ ...item, label: `${invocation[1]}${item.name}`, value: `${invocation[1]}${item.name}` })) : [];
        if (cancelled) return;
        setOptions(invocation[1] === '/' ? [...BUILT_INS.filter((item) => supportsMethod(discovery, item.method) && (!query || item.name.includes(query.toLowerCase()))).map((item) => ({ ...item, label: `/${item.name}`, value: `/${item.name}` })), ...remote] : remote);
        setActiveOption(0);
        if (!cancelled) setOptionsLoaded(canFetch);
      } catch { if (!cancelled) setOptions([]); }
      finally { if (!cancelled) setLoadingOptions(false); }
    }, 120);
    return () => { cancelled = true; clearTimeout(timer.current); };
  }, [discovery, invocation?.[0], invocation?.[2], client, suggestionsDismissed]);

  useEffect(() => {
    if (!options.length) return;
    document.getElementById(`composer-option-${activeOption}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeOption, options]);

  async function rewritePrompt(method) {
    const prompt = text.slice(0, text.length - invocation[0].trimStart().length).trim();
    setOptions([]);
    setText(prompt);
    if (!prompt) return onError(new Error('Write a prompt before using this command.'));
    setRewriting(method);
    try {
      const result = await client.request(method, method === METHODS.translatePrompt ? { prompt, model: model || undefined } : { prompt });
      if (typeof result === 'string' && result.trim()) setText((current) => current === prompt ? result : current);
    } catch (error) { onError(error); }
    finally { setRewriting(null); }
  }

  function choose(option) {
    if (option.method === METHODS.expandPrompt || option.method === METHODS.translatePrompt) {
      rewritePrompt(option.method);
      return;
    }
    if (option.name && BUILT_INS.some((item) => item.name === option.name)) {
      setText(text.slice(0, text.length - invocation[0].trimStart().length) + option.value + ' ');
      setOptions([]);
      return;
    }
    const prefix = invocation[1];
    const markerType = prefix === '$' ? 'skill' : prefix === '/' ? 'workflow' : option.type === 'directory' || option.kind === 'directory' ? 'directory_reference' : 'file_reference';
    const markerKey = option.path ?? option.name;
    setAttachments((current) => current.some((item) => item.markerType === markerType && item.markerKey === markerKey) ? current : [...current, {
      id: crypto.randomUUID(), kind: 'context_marker', markerType, markerKey,
      ...(prefix === '@' ? { path: option.path } : { commandName: option.name }),
      name: option.label, size: 0,
      text: prefix === '@' ? `The user mentioned workspace ${markerType === 'directory_reference' ? 'directory' : 'file'} “${option.path}”. Inspect it when relevant.` : `Use the ${option.name} ${markerType}.`,
    }]);
    setText(text.slice(0, text.length - invocation[0].trimStart().length));
    setOptions([]);
  }

  function releaseAudio() {
    audioSessionRef.current += 1;
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      recorder.onerror = null;
      if (recorder.state !== 'inactive') recorder.stop();
      recorderRef.current = null;
    }
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
  }

  function closeRecorder() {
    releaseAudio();
    setAudioOpen(false);
    setAudioPhase('idle');
    setAudioBlob(null);
    setAudioElapsed(0);
  }

  function chooseModel(item) {
    setModel(item.id);
    setReasoningEffort(item.reasoning?.includes(reasoningEffort) ? reasoningEffort : item.reasoning?.includes('medium') ? 'medium' : item.reasoning?.[0] ?? '');
  }

  async function handleFileChange(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    await addFiles(files);
    input.value = '';
  }

  async function addFiles(files) {
    if (!files.length || busy || pasteInFlight.current) return false;
    if (!supportsMethod(discovery, METHODS.send)) { onError(new Error('Attachments cannot be sent on this Avi instance.')); return false; }
    pasteInFlight.current = true;
    setPasting(true);
    try {
      const existing = latestDraftRef.current?.attachments ?? attachments;
      if (files.some((file) => file.size > FILE_SIZE_LIMIT)) throw new Error('Each file must be 10 MB or smaller.');
      const total = [...existing, ...files].reduce((sum, item) => sum + (Number(item.size) || 0), 0);
      if (Math.ceil(total / 3) * 4 > 32 * 1024 * 1024 - 4096) throw new Error('Attachments exceed the 32 MB transfer limit. Send some files in another message.');
      const added = await Promise.all(files.map(async (file) => {
        const dataUrl = await new Promise((resolve, reject) => {
          const reader = new window.FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(new Error(`Could not read ${file.name || 'attachment'}.`));
          reader.readAsDataURL(file);
        });
        return { id: crypto.randomUUID(), name: file.name || 'Attachment', mime: file.type || 'application/octet-stream', size: file.size, kind: file.type.startsWith('image/') ? 'image_url' : 'file', source: 'clipboard', dataUrl };
      }));
      if (!aliveRef.current) return false;
      const nextAttachments = [...existing, ...added];
      const draft = { ...latestDraftRef.current, attachments: nextAttachments };
      checkComposerPayload(draft);
      latestDraftRef.current = draft;
      dirtyRef.current = true;
      draftCache.set(conversation.id, { draft, dirty: true });
      setAttachments(nextAttachments);
      return true;
    } catch (error) { if (aliveRef.current) onError(error); return false; }
    finally { pasteInFlight.current = false; if (aliveRef.current) setPasting(false); }
  }

  async function mutateQueue(method, payload, feedback = 'Queue updated') {
    if (queueBusyRef.current || !supportsMethod(discovery, method)) return;
    queueBusyRef.current = true; setQueueBusy(true); setQueueError(''); setQueueFeedback('');
    try { await onQueueOrder(await client.request(method, payload)); setQueueFeedback(feedback); setQueueMenu(null); }
    catch (error) { setQueueError(error.message); if (!queueOpen) onError(error); }
    finally { queueBusyRef.current = false; setQueueBusy(false); }
  }

  function reorderQueue(items, queueType, index, direction) {
    const moved = moveQueueId(items.map((item) => item.id), index, direction);
    if (moved) mutateQueue(METHODS.reorderQueued, { queueType, messageIds: moved }, `Moved to position ${index + direction + 1}`);
  }

  async function submit(event) {
    event.preventDefault();
    const activeSendMode = runningBot ? 'steer' : submitMode.current ?? messageDeliveryMode;
    submitMode.current = null;
    if ((!text.trim() && attachments.length === 0) || !model || busy || pasteInFlight.current) return;
    if (text.trim() === '/stop') {
      if (!supportsMethod(discovery, METHODS.stop)) return onError(new Error('Stopping runs is not available on this Avi instance.'));
      return Promise.resolve().then(onStop).catch(onError);
    }
    if (text.trim() === '/side') {
      if (!supportsMethod(discovery, METHODS.createSideChat)) return onError(new Error('Side chats are not available on this Avi instance.'));
      return Promise.resolve().then(onSideChat).catch(onError);
    }
    if (!supportsMethod(discovery, METHODS.send)) return onError(new Error('Sending messages is not available on this Avi instance.'));
    setBusy(true);
    try {
      checkComposerPayload({ text, attachments, model, reasoningEffort, permissionMode, workMode, ultraMode });
      const goalContinues = conversation.goal && ['active', 'paused'].includes(conversation.goal.status);
      if (workMode === 'goal' && !goalContinues) {
        if (!supportsMethod(discovery, METHODS.startGoal)) throw new Error('Starting Goals is not available on this Avi instance.');
        await client.request(METHODS.startGoal, { specification: text.trim(), model, reasoningEffort: reasoningEffort || null, attachments, permissionMode, ultraMode });
      } else {
        await client.request(METHODS.send, { text: text.trim(), model, reasoningEffort: reasoningEffort || null, attachments, permissionMode, workMode, ultraMode, steer: state.run.active && activeSendMode === 'steer' });
      }
      setText((current) => current === text ? '' : current);
      setAttachments((current) => current.filter((item) => !attachments.some((sent) => sent.id === item.id)));
      await onSent();
    } catch (error) { onError(error); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    if (!compact) return;
    setOpenMenu(null);
    setModelSubmenu(null);
    setOptions([]);
    root.current?.querySelector('textarea')?.blur();
  }, [compact]);

  const visibleOptions = invocation && !suggestionsDismissed ? options.slice(0, 12) : [];
  const showOptionsStatus = invocation && !suggestionsDismissed && !visibleOptions.length && (loadingOptions || (optionsLoaded && invocation[2]));
  const intelligenceSlider = hasModelSlider && <div class="intelligence-slider" style={{ '--slider-fill': `${sliderIndex / (sliderLevels.length - 1) * 100}%`, '--slider-offset': `${13 - 26 * sliderIndex / (sliderLevels.length - 1)}px` }}>
    <div class="intelligence-dots" aria-hidden="true">{sliderLevels.map((level, index) => <span key={index} class={index <= sliderIndex ? 'filled' : undefined} />)}</div>
    <input type="range" min="0" max={sliderLevels.length - 1} step="1" value={sliderIndex} aria-label="Intelligence level" aria-valuetext={`${selectedModel?.name ?? model} - ${reasoningEffort || 'Default'}`} onInput={(event) => {
      const level = sliderLevels[Number(event.currentTarget.value)];
      setModel(level.modelId); setReasoningEffort(level.reasoningEffort);
    }} />
  </div>;
  const hasDraft = Boolean(text.trim()) || attachments.length > 0;
  const queueSections = [
    { id: 'steer', label: 'Steer', description: 'Applied after the current assistant turn', icon: 'ri-corner-down-left-line', items: state.queue.steer },
    { id: 'queue', label: 'Queue', description: 'Sent after the assistant finishes', icon: 'ri-time-line', items: state.queue.queued },
  ].filter((section) => section.items.length);
  return <section class={`composer-wrap${compact ? ' is-compact' : ''}`} ref={(element) => { root.current = element; if (composerRef) composerRef.current = element; }}>
    <button type="button" class="composer-expand" aria-label="Expand message composer" onClick={onExpand}><i class="ri-edit-line" /><span>Message Avi...</span></button>
    {editStats.files > 0 && <div class="composer-edit-pill" role="status"><i class="ri-file-edit-line" /><span>{editStats.files} {editStats.files === 1 ? 'file' : 'files'}</span><b>+{editStats.additions}</b><em>-{editStats.deletions}</em></div>}
    {(goalStatus || state.tasks.length > 0 || agents.length > 0 || queueSections.length > 0) && <div class="composer-strips">
      {goalStatus && <section class={`composer-strip goal-strip ${goal.status}`} aria-label={`Goal ${goal.status}`}>
        <i class={goal.status === 'completed' ? 'ri-check-line' : goal.status === 'blocked' ? 'ri-shield-question-line' : goal.status === 'cancelled' ? 'ri-close-line' : 'ri-focus-3-line'} aria-hidden="true" />
        <span class="goal-strip-copy">
          <strong title={goal.specification}>{goal.specification}</strong>
          <small><i class="ri-time-line" aria-hidden="true" /><span>{goalElapsedLabel}</span><span aria-hidden="true">·</span><span>{goalStatus}</span>{goalTokens > 0 && <><span aria-hidden="true">·</span><span aria-label={`${goalTokens} tokens`}>{goalTokenLabel}</span></>}</small>
        </span>
      </section>}
      {state.tasks.length > 0 && <button type="button" class="composer-strip" onClick={onOpenTasks}><i class="ri-list-check-3" /><span>{state.tasks.filter((task) => task.done).length}/{state.tasks.length} tasks completed</span><i class="ri-arrow-right-s-line" /></button>}
      {agents.length > 0 && <button type="button" class="composer-strip" onClick={onOpenAgents}><i class="ri-node-tree" /><span>{agentCounts.working} sub-agents working, {agentCounts.finished} finished{agentCounts.failed ? `, ${agentCounts.failed} failed` : ''}</span><i class="ri-arrow-right-s-line" /></button>}
      {queueSections.length > 0 && <button ref={queueTriggerRef} type="button" class="composer-strip mobile-queue-summary" aria-haspopup="dialog" aria-expanded={queueOpen} onClick={() => { root.current?.querySelector('textarea')?.blur(); setQueueMenu(null); setQueueOpen(true); }}><i class="ri-time-line" /><span><strong>{queueSections.reduce((sum, section) => sum + section.items.length, 0)} messages waiting</strong><small>Next: {queueSections[0].items[0].content || 'Message with attachments'}</small></span><i class="ri-arrow-right-s-line" /></button>}
      <div class="composer-queues">
        {queueSections.map((section) => <section class={`composer-strip queue-strip ${section.id}-queue-strip`} aria-label={`${section.label} messages`} key={section.id}>
          <header class="queue-strip-header">
            <span class="queue-strip-title"><i class={section.icon} /><strong>{section.label}</strong><span>{section.items.length}</span></span>
            <small>{section.description}</small>
          </header>
          <ol class="queue-list">{section.items.map((message, index) => <li key={message.id}>
            <span class="queue-position">{index + 1}</span>
            <p title={message.content || message.attachments?.map((item) => item.name).join(', ')}>{message.content || message.attachments?.map((item) => item.name).join(', ') || 'Message with attachments'}</p>
            <div class="queue-actions">
              <button type="button" title="Move up" aria-label={`Move ${section.label.toLowerCase()} message up`} disabled={index === 0 || !supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => reorderQueue(section.items, section.id, index, -1)}><i class="ri-arrow-up-line" /></button>
              <button type="button" title="Move down" aria-label={`Move ${section.label.toLowerCase()} message down`} disabled={index === section.items.length - 1 || !supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => reorderQueue(section.items, section.id, index, 1)}><i class="ri-arrow-down-line" /></button>
              {section.id === 'queue' && <button type="button" class="queue-steer" title="Prioritize after the current assistant turn" aria-label="Steer queued message" disabled={!supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => mutateQueue(METHODS.reorderQueued, steerQueuedParams(section.items, message.id))}><i class="ri-corner-down-left-line" /><span>Steer</span></button>}
              <button type="button" class="queue-remove" title={`Remove from ${section.label.toLowerCase()}`} aria-label="Cancel queued message" disabled={!supportsMethod(discovery, METHODS.cancelQueued)} onClick={() => mutateQueue(METHODS.cancelQueued, { messageId: message.id })}><i class="ri-delete-bin-line" /></button>
            </div>
          </li>)}</ol>
        </section>)}
      </div>
    </div>}
    {queueOpen && createPortal(<div class="queue-sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setQueueOpen(false); }}>
      <section ref={queueDialogRef} class="queue-sheet" role="dialog" aria-modal="true" aria-label="Manage queued messages">
        <header><strong>Queued messages</strong><button type="button" aria-label="Close queued messages" onClick={() => setQueueOpen(false)}><i class="ri-close-line" /></button></header>
        <div class="queue-sheet-body">
          {queueSections.length === 0 && <p>No messages waiting.</p>}
          {queueSections.map((section) => <section key={section.id}><h3>{section.id === 'steer' ? 'Next step' : 'After the response'}</h3><p>{section.description}</p><ol>{section.items.map((message, index) => <li key={message.id}>
            <div class="queue-sheet-message"><span>{index + 1}</span><p>{message.content || message.attachments?.map((item) => item.name).join(', ') || 'Message with attachments'}</p><button type="button" aria-label={`Actions for message ${index + 1} in ${section.label}`} aria-expanded={queueMenu === message.id} onClick={() => setQueueMenu(queueMenu === message.id ? null : message.id)}><i class="ri-more-2-fill" /></button></div>
            {queueMenu === message.id && <div class="queue-sheet-actions" aria-label="Message actions">
              <button type="button" disabled={queueBusy || index === 0 || !supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => reorderQueue(section.items, section.id, index, -1)}>Move up</button>
              <button type="button" disabled={queueBusy || index === section.items.length - 1 || !supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => reorderQueue(section.items, section.id, index, 1)}>Move down</button>
              {section.id === 'queue' && <button type="button" disabled={queueBusy || !supportsMethod(discovery, METHODS.reorderQueued)} onClick={() => mutateQueue(METHODS.reorderQueued, steerQueuedParams(section.items, message.id), 'Will apply after the current assistant turn')}>Apply at the next step<small>After the current assistant turn, instead of waiting for the full response.</small></button>}
              <button type="button" class="danger" disabled={queueBusy || !supportsMethod(discovery, METHODS.cancelQueued)} onClick={() => mutateQueue(METHODS.cancelQueued, { messageId: message.id }, 'Message removed from queue')}>Remove from queue</button>
            </div>}
          </li>)}</ol></section>)}
        </div>
        <footer><span role="status">{queueBusy ? 'Updating queue...' : queueFeedback}</span>{queueError && <span role="alert">{queueError}</span>}</footer>
      </section>
    </div>, document.body)}
    {modelSheetOpen && createPortal(<div class="queue-sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setModelSheetOpen(false); }}>
      <section ref={modelDialogRef} class="queue-sheet model-sheet" role="dialog" aria-modal="true" aria-label="Choose model">
        <header><strong>Model</strong><button type="button" aria-label="Close model picker" onClick={() => setModelSheetOpen(false)}><i class="ri-close-line" /></button></header>
        <div class="queue-sheet-body">
          {hasModelSlider && <section class="model-sheet-intelligence"><h3>Intelligence</h3>{intelligenceSlider}<p class="model-sheet-selection" aria-live="polite"><strong>{selectedModel?.name ?? model}</strong>{reasoningEffort && <span>{reasoningEffort}</span>}</p></section>}
          {selectedModel?.reasoning?.length > 0 && <section class="model-sheet-effort"><h3>Effort</h3><div role="group" aria-label="Reasoning effort">{selectedModel.reasoning.map((effort) => <button key={effort} type="button" aria-pressed={effort === reasoningEffort} onClick={() => setReasoningEffort(effort)}>{effort}</button>)}</div></section>}
          <div class="model-sheet-options" role="radiogroup" aria-label="Models" onKeyDown={(event) => {
            if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key) || !models.length) return;
            event.preventDefault();
            const index = models.findIndex((item) => item.id === model);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? models.length - 1 : (index + (['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1) + models.length) % models.length;
            chooseModel(models[next]);
            event.currentTarget.querySelectorAll('[role="radio"]')[next]?.focus();
          }}>{models.map((item, index) => <button key={item.id} type="button" role="radio" aria-checked={item.id === model} tabIndex={item.id === model || (index === 0 && !selectedModel) ? 0 : -1} onClick={() => chooseModel(item)}>
            <span><strong>{item.name ?? item.id}</strong></span>{item.id === model && <i class="ri-check-line" />}
          </button>)}</div>
        </div>
      </section>
    </div>, document.body)}
    {audioOpen && createPortal(<div class="queue-sheet-backdrop" onClick={(event) => { if (event.target === event.currentTarget) closeRecorder(); }}>
      <section ref={audioDialogRef} class="queue-sheet audio-recorder-sheet" role="dialog" aria-modal="true" aria-label="Record audio">
        <header><strong>Record audio</strong><button type="button" aria-label="Close audio recorder" onClick={closeRecorder}><i class="ri-close-line" /></button></header>
        <div class="queue-sheet-body">
          <p class="recorder-timer" role="timer" aria-label="Recording duration">{String(Math.floor(audioElapsed / 60)).padStart(2, '0')}:{String(audioElapsed % 60).padStart(2, '0')}</p>
          <button type="button" class={`recorder-control${audioPhase === 'recording' ? ' is-recording' : ''}`} aria-label={audioPhase === 'recording' ? 'Stop recording' : 'Start recording'} disabled={attachmentsDisabled || audioPhase === 'requesting' || audioPhase === 'stopping'} onClick={async () => {
            if (audioPhase === 'recording') {
              setAudioPhase('stopping');
              recorderRef.current.stop();
              audioStreamRef.current?.getTracks().forEach((track) => track.stop());
              audioStreamRef.current = null;
              return;
            }
            releaseAudio();
            const session = audioSessionRef.current;
            setAudioBlob(null);
            setAudioElapsed(0);
            setAudioPhase('requesting');
            try {
              const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
              if (session !== audioSessionRef.current) { stream.getTracks().forEach((track) => track.stop()); return; }
              audioStreamRef.current = stream;
              const mimeType = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find((mime) => window.MediaRecorder.isTypeSupported(mime));
              if (!mimeType) throw new Error('This browser does not support MP4 or WebM audio recording.');
              const recorder = new window.MediaRecorder(stream, { mimeType });
              recorderRef.current = recorder;
              const chunks = [];
              recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
              recorder.onstop = () => {
                stream.getTracks().forEach((track) => track.stop());
                if (session !== audioSessionRef.current) return;
                setAudioBlob(new window.Blob(chunks, { type: recorder.mimeType || mimeType }));
                setAudioPhase('recorded');
                audioStreamRef.current = null;
              };
              recorder.onerror = () => { closeRecorder(); onError(new Error('Audio recording failed. Please try again.')); };
              recorder.start();
              setAudioPhase('recording');
            } catch (error) {
              if (session !== audioSessionRef.current) return;
              closeRecorder();
              onError(new Error(error.name === 'NotAllowedError' ? 'Microphone access was denied. Allow microphone access in your browser settings to record audio.' : error.name === 'NotFoundError' ? 'No microphone was found on this device.' : error.message || 'Could not start audio recording.'));
            }
          }}><i class={audioPhase === 'requesting' || audioPhase === 'stopping' ? 'ri-loader-4-line spinning' : audioPhase === 'recording' ? 'ri-stop-fill' : 'ri-mic-line'} /></button>
          <p role="status">{audioPhase === 'requesting' ? 'Waiting for microphone access...' : audioPhase === 'recording' ? 'Recording...' : audioPhase === 'stopping' ? 'Finishing recording...' : audioPhase === 'recorded' ? 'Recording ready' : 'Tap to record'}</p>
        </div>
        <footer><button type="button" onClick={closeRecorder}>Cancel</button><button type="button" disabled={attachmentsDisabled || audioPhase !== 'recorded' || !audioBlob?.size} onClick={async () => {
          const file = new window.File([audioBlob], `recording-${Date.now()}.${audioBlob.type.startsWith('audio/mp4') ? 'm4a' : 'webm'}`, { type: audioBlob.type });
          if (await addFiles([file])) closeRecorder();
        }}>Use recording</button></footer>
      </section>
    </div>, document.body)}
    <form class="composer" onSubmit={submit}>
      {visibleOptions.length > 0 && <div id="composer-suggestions" class="command-picker" role="listbox" aria-label="Composer suggestions">{visibleOptions.map((option, index) => <button key={`${option.value}-${index}`} id={`composer-option-${index}`} type="button" role="option" aria-selected={index === activeOption} tabIndex={-1} onMouseEnter={() => setActiveOption(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => choose(option)}><strong>{option.label}</strong><small>{option.description ?? option.type}</small></button>)}</div>}
      {showOptionsStatus && <div class="command-picker"><div class="command-picker-status" role="status">{loadingOptions && <i class="ri-loader-4-line spinning" />}{loadingOptions ? 'Searching...' : 'No matches'}</div></div>}
      {attachments.length > 0 && <div class="composer-markers">{attachments.map((attachment) => <span key={attachment.id}><i class={attachment.markerType === 'skill' ? 'ri-sparkling-line' : attachment.markerType === 'workflow' ? 'ri-flow-chart' : attachment.mime?.startsWith('audio/') ? 'ri-mic-line' : attachment.mime?.startsWith('video/') ? 'ri-video-line' : 'ri-file-line'} />{attachment.kind === 'image_url' && attachment.dataUrl?.startsWith('data:image/') && <img src={attachment.dataUrl} alt={attachment.name} width="32" height="32" />}<span>{attachment.name}</span><button type="button" disabled={busy || pasting} aria-label={`Remove ${attachment.name}`}  onClick={() => setAttachments((current) => current.filter((item) => item.id !== attachment.id))}><i class="ri-close-line" /></button></span>)}</div>}
      <textarea role="combobox" aria-label="Message Avi" aria-autocomplete="list" aria-haspopup="listbox" aria-controls={visibleOptions.length ? 'composer-suggestions' : undefined} aria-expanded={visibleOptions.length > 0} aria-activedescendant={visibleOptions.length ? `composer-option-${activeOption}` : undefined} placeholder={runningBot ? 'Message the bot to interrupt its run' : workMode === 'goal' ? 'Describe the Goal...' : workMode === 'plan' ? 'Describe your task to generate a plan...' : ultraMode ? 'Describe the objective for the Ultra team...' : 'Message Avi...  @ files  $ skills  / commands'} value={text} disabled={busy || pasting || Boolean(rewriting)} onPaste={async (event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (!files.length) return;
        event.preventDefault();
        await addFiles(files);
      }} onInput={(event) => {
        const value = event.currentTarget.value;
        setSuggestionsDismissed(false);
        const draft = { ...latestDraftRef.current, draftText: value };
        latestDraftRef.current = draft;
        dirtyRef.current = true;
        draftCache.set(conversation.id, { draft, dirty: true });
        setText(value);
      }} onKeyDown={(event) => {
        if (event.isComposing) return;
        if (visibleOptions.length && ['ArrowDown', 'ArrowUp'].includes(event.key)) { event.preventDefault(); setActiveOption((current) => (current + (event.key === 'ArrowDown' ? 1 : -1) + visibleOptions.length) % visibleOptions.length); }
        else if (visibleOptions.length && ['Enter', 'Tab'].includes(event.key)) { event.preventDefault(); choose(visibleOptions[activeOption]); }
        else if (invocation && event.key === 'Escape') { event.preventDefault(); setSuggestionsDismissed(true); setOptions([]); setActiveOption(0); }
        else if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          submitMode.current = event.ctrlKey ? (messageDeliveryMode === 'steer' ? 'queue' : 'steer') : messageDeliveryMode;
          event.currentTarget.form.requestSubmit();
        }
      }} />
      <input ref={fileInput} type="file" multiple hidden aria-label="Attach files" disabled={attachmentsDisabled} onChange={handleFileChange} />
      {mobile && <>
        <input ref={photoInput} type="file" accept="image/*,video/*" multiple hidden aria-label="Photo library" disabled={attachmentsDisabled} onChange={handleFileChange} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden aria-label="Take photo" disabled={attachmentsDisabled} onChange={handleFileChange} />
        <input ref={videoInput} type="file" accept="video/*" capture="environment" hidden aria-label="Record video" disabled={attachmentsDisabled} onChange={handleFileChange} />
      </>}
      <footer>
        <div class="composer-controls">
          <div class="composer-menu-holder"><button ref={plusTriggerRef} type="button" class="round-control" aria-label="Composer actions" aria-haspopup="menu" aria-expanded={openMenu === 'plus'} onClick={() => setOpenMenu(openMenu === 'plus' ? null : 'plus')}><i class="ri-add-line" /></button>{openMenu === 'plus' && <div class="composer-menu plus-menu" role="menu"><button type="button" role="menuitem" disabled={busy || pasting || !supportsMethod(discovery, METHODS.send)} title="Attach files (up to 10 MB per file)" onClick={() => { fileInput.current?.click(); setOpenMenu(null); }}><i class="ri-attachment-2" />Attach files</button>{mobile && <>
            <button type="button" role="menuitem" disabled={attachmentsDisabled} onClick={() => { photoInput.current?.click(); setOpenMenu(null); }}><i class="ri-image-line" />Photo library</button>
            <button type="button" role="menuitem" disabled={attachmentsDisabled} onClick={() => { cameraInput.current?.click(); setOpenMenu(null); }}><i class="ri-camera-line" />Take photo</button>
            <button type="button" role="menuitem" disabled={attachmentsDisabled} onClick={() => { videoInput.current?.click(); setOpenMenu(null); }}><i class="ri-video-line" />Record video</button>
            {canRecordAudio && <button type="button" role="menuitem" disabled={attachmentsDisabled} onClick={() => { setOpenMenu(null); root.current?.querySelector('textarea')?.blur(); setAudioOpen(true); }}><i class="ri-mic-line" />Record audio</button>}
          </>}<button type="button" role="menuitemcheckbox" aria-checked={ultraMode} onClick={() => { setUltraMode(!ultraMode); setWorkMode(null); setOpenMenu(null); }}><i class="ri-flashlight-line" />Ultra</button><button type="button" role="menuitemcheckbox" aria-checked={workMode === 'goal'} onClick={() => { setWorkMode(workMode === 'goal' ? null : 'goal'); setUltraMode(false); setOpenMenu(null); }}><i class="ri-focus-3-line" />Goal</button><button type="button" role="menuitemcheckbox" aria-checked={workMode === 'plan'} onClick={() => { setWorkMode(workMode === 'plan' ? null : 'plan'); setUltraMode(false); setOpenMenu(null); }}><i class="ri-list-check-3" />Plan</button><button type="button" role="menuitem" disabled={!supportsMethod(discovery, METHODS.createSideChat)} onClick={() => { setOpenMenu(null); Promise.resolve().then(onSideChat).catch(onError); }}><i class="ri-chat-new-line" />Side chat</button><span class="mobile-permission-label">Permission</span><div class="mobile-permission-options">{PERMISSION_OPTIONS.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === permissionMode} onClick={() => { setPermissionMode(item.id); setOpenMenu(null); }}><i class={item.icon} /><span><strong>{item.label}</strong><small>{item.description}</small></span></button>)}</div></div>}</div>
          <div class="composer-menu-holder permission-control"><button type="button" class="control-chip" aria-haspopup="menu" aria-expanded={openMenu === 'permission'} onClick={() => setOpenMenu(openMenu === 'permission' ? null : 'permission')}><i class={permission.icon} /><span>{permission.label}</span><i class="ri-arrow-down-s-line" /></button>{openMenu === 'permission' && <div class="composer-menu permission-menu" role="menu">{PERMISSION_OPTIONS.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === permissionMode} onClick={() => { setPermissionMode(item.id); setOpenMenu(null); }}><i class={item.icon} /><span><strong>{item.label}</strong><small>{item.description}</small></span></button>)}</div>}</div>
          {workMode && <button type="button" class="mode-chip" onClick={() => setWorkMode(null)}><i class={workMode === 'goal' ? 'ri-focus-3-line' : 'ri-list-check-3'} />{workMode === 'goal' ? 'Goal' : 'Plan'}<i class="ri-close-line" /></button>}
          {ultraMode && <button type="button" class="mode-chip" onClick={() => setUltraMode(false)}><i class="ri-flashlight-line" />Ultra<i class="ri-close-line" /></button>}
        </div>
        <div class="composer-submit-row">
          <span class={`composer-save-status is-${saveStatus}`} role="status">{pasting ? 'Reading attachments...' : rewriting ? rewriting === METHODS.translatePrompt ? 'Translating prompt...' : 'Optimizing prompt...' : busy ? client.status?.status === 'online' ? 'Sending...' : 'Waiting for connection...' : saveStatus === 'saving' ? 'Saving...' : saveStatus === 'saved' ? 'Saved' : saveStatus === 'unsynced' ? 'Not synced; keep this tab open' : saveStatus === 'pending' ? 'Waiting to sync' : 'Draft only in this tab'}{!busy && !pasting && saveStatus === 'unsynced' && <button type="button" class="composer-save-retry" onClick={retrySave}>Retry</button>}</span>
          <div class="composer-menu-holder model-menu-holder">
            <button ref={modelTriggerRef} type="button" class="model-chip" aria-haspopup={mobile || hasModelSlider ? 'dialog' : 'menu'} aria-expanded={mobile ? modelSheetOpen : openMenu === 'model'} onClick={() => {
              if (mobile) { root.current?.querySelector('textarea')?.blur(); setOpenMenu(null); setModelSheetOpen(true); }
              else setOpenMenu(openMenu === 'model' ? null : 'model');
              setModelSubmenu(null); setAdvancedPickerOpen(false);
            }}><span class="model-chip-label"><i class="ri-cpu-line" /><strong>{selectedModel?.name ?? model}</strong>{reasoningEffort && <small>{reasoningEffort}</small>}</span><i class="ri-arrow-down-s-line" /></button>
            {!mobile && openMenu === 'model' && hasModelSlider && !advancedPickerOpen && <div class="composer-menu model-menu intelligence-menu" role="dialog" aria-label="Choose intelligence level" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setOpenMenu(null); root.current?.querySelector('.model-chip')?.focus(); } }}>
              {intelligenceSlider}
              <button type="button" class="model-reasoning-trigger" onClick={() => setAdvancedPickerOpen(true)}><span>Advanced</span><i class="ri-arrow-right-s-line" /></button>
            </div>}
            {!mobile && openMenu === 'model' && (!hasModelSlider || advancedPickerOpen) && <div class="composer-menu model-menu" role="menu" aria-label="Advanced model settings" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); setOpenMenu(null); setModelSubmenu(null); } }}>
              <header class="advanced-menu-header"><span>Advanced</span><i class="ri-arrow-down-s-line" /></header>
              <div ref={modelHolderRef} class="model-submenu-holder" onMouseEnter={() => setModelSubmenu('model')} onMouseLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setModelSubmenu(null); }} onFocus={() => setModelSubmenu('model')} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setModelSubmenu(null); }} onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); setModelSubmenu('model'); queueMicrotask(() => event.currentTarget.querySelector('.model-reasoning-submenu button')?.focus()); } else if (event.key === 'ArrowLeft') { event.preventDefault(); setModelSubmenu(null); event.currentTarget.querySelector('.model-reasoning-trigger')?.focus(); } }}>
                <button type="button" class="model-reasoning-trigger" role="menuitem" aria-label="Choose model" aria-haspopup="menu" aria-expanded={modelSubmenu === 'model'} onClick={() => setModelSubmenu(modelSubmenu === 'model' ? null : 'model')}><span>Model</span><span>{selectedModel?.name ?? model}<i class="ri-arrow-right-s-line" /></span></button>
                {modelSubmenu === 'model' && <div ref={modelSubmenuRef} class="composer-menu model-reasoning-submenu" role="menu" aria-label="Models">{models.map((item) => <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === model} onClick={() => { setModel(item.id); setReasoningEffort(item.reasoning?.includes('medium') ? 'medium' : item.reasoning?.[0] ?? ''); setOpenMenu(null); setModelSubmenu(null); }}><span>{item.name ?? item.id}</span>{item.id === model && <i class="ri-check-line" />}</button>)}</div>}
              </div>
              {selectedModel?.reasoning?.length > 0 && <div ref={effortHolderRef} class="model-submenu-holder" onMouseEnter={() => setModelSubmenu('effort')} onMouseLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setModelSubmenu(null); }} onFocus={() => setModelSubmenu('effort')} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setModelSubmenu(null); }} onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); setModelSubmenu('effort'); queueMicrotask(() => event.currentTarget.querySelector('.model-reasoning-submenu button')?.focus()); } else if (event.key === 'ArrowLeft') { event.preventDefault(); setModelSubmenu(null); event.currentTarget.querySelector('.model-reasoning-trigger')?.focus(); } }}>
                <button type="button" class="model-reasoning-trigger effort-trigger" role="menuitem" aria-label="Choose effort" aria-haspopup="menu" aria-expanded={modelSubmenu === 'effort'} onClick={() => setModelSubmenu(modelSubmenu === 'effort' ? null : 'effort')}><span>Effort</span><span>{reasoningEffort || 'Default'}<i class="ri-arrow-right-s-line" /></span></button>
                {modelSubmenu === 'effort' && <div ref={effortSubmenuRef} class="composer-menu model-reasoning-submenu effort-submenu" role="menu" aria-label="Reasoning effort">{selectedModel.reasoning.map((effort) => <button key={effort} type="button" role="menuitemradio" aria-checked={effort === reasoningEffort} onClick={() => { setReasoningEffort(effort); setOpenMenu(null); setModelSubmenu(null); }}><span>{effort}</span>{effort === reasoningEffort && <i class="ri-check-line" />}</button>)}</div>}
              </div>}
            </div>}
          </div>
          {state.run.active && !busy && !(runningBot && hasDraft) ? <button type="button" class="send" aria-label="Stop" disabled={!supportsMethod(discovery, METHODS.stop)} onClick={() => Promise.resolve(onStop()).catch(onError)}><i class="ri-stop-fill" /></button> : <button type="submit" class={`send${busy ? ' is-sending' : ''}`} aria-label={runningBot ? 'Send and interrupt bot' : 'Send'} title={!supportsMethod(discovery, METHODS.send) ? 'Sending is not available on this Avi instance.' : runningBot ? 'Send and interrupt bot' : undefined} disabled={busy || pasting || !supportsMethod(discovery, METHODS.send) || !hasDraft || !model}><i class={busy ? 'ri-loader-4-line spinning' : 'ri-arrow-up-line'} /></button>}
        </div>
      </footer>
    </form>
    <div class="composer-meta"><span title={conversation.projectPath}><i class="ri-folder-line" />{conversation.projectDisplayPath ?? conversation.projectPath}</span>{conversation.gitBranch && <span><i class="ri-git-branch-line" />{conversation.gitBranch}</span>}<span class="context-indicator" title={state.contextUsage.limit ? `${state.contextUsage.tokens.toLocaleString()} of ${state.contextUsage.limit.toLocaleString()} input tokens used` : 'Context limit unavailable'}><i class="ri-speed-up-line" />{contextPercent === null ? '—' : `${contextPercent}%`}</span></div>
  </section>;
}
