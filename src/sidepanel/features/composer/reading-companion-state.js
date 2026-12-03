const activities = {
  reading: 'reading', 'reading-index': 'reading', 'reading-related': 'reading',
  'reading-deep': 'reading', 'checking-evidence': 'reading', 'reading-network': 'reading',
  researching: 'reading', 'web-research': 'reading', 'checking-research': 'reading',
  'scanning-video': 'reading', 'recognizing-video': 'reading',
  preparing: 'thinking', saving: 'thinking', 'collecting-context': 'thinking',
  compressing: 'thinking', 'waiting-model': 'thinking', reasoning: 'thinking',
  answering: 'writing', 'generating-image': 'drawing',
};

// Only the live runner can give a stored streaming message a working pose.
// A terminal reaction requires the same bound reply to have been visible.
export function projectCompanion(previous, { conversationId, assistant, user, run, pageRead, terminal }) {
  const ref = run?.ref;
  const matches = owner => owner && assistant && conversationId && owner.conversationId === conversationId
    && owner.assistantId === assistant.id && owner.runId === assistant.runId && owner.turnId === assistant.turnId;
  const owner = matches(ref) && assistant.status === 'streaming' ? ref : null;
  let activity = 'idle', reaction = null, mode = null;
  if (owner) {
    activity = activities[run.phaseName] || 'thinking';
    const question = user?.id === owner.userId && user?.turnId === owner.turnId ? user : null;
    if (assistant.videoNotesVersion === 1) mode = 'video';
    else if (assistant.fundMode === true || question?.fundMode === true) mode = 'fund';
  }
  else if (conversationId && pageRead?.status === 'reading' && pageRead.target.conversationId === conversationId) activity = 'reading';
  else if (assistant?.terminalRunId && assistant.terminalRunId === assistant.runId && assistant.status === 'complete') {
    const illustration = [assistant.illustration, assistant.videoIllustration].find(item => item?.status === 'generating');
    if (illustration) activity = illustration.phase === 'generate' ? 'drawing'
      : illustration.phase === 'capture' ? 'reading' : 'thinking';
    if (illustration && illustration === assistant.videoIllustration) mode = 'video';
  }
  if (!owner && matches(previous?.owner)) {
    if (matches(terminal) && ['failed', 'cancelled'].includes(terminal.status)) reaction = 'sigh';
    else if (assistant.terminalRunId === assistant.runId) {
      if (assistant.status === 'complete') reaction = 'done';
      if (assistant.status === 'error' || assistant.status === 'stopped') reaction = 'sigh';
    }
  }
  return { conversationId, owner, activity, reaction, mode, busy: activity !== 'idle' || Boolean(run && !ref) };
}

export const IDLE_BREAK_MS = Object.freeze({ lookAround: 4200, hum: 3000, drink: 3600 });
export const MIN_AWAKE_IDLE_GAP = 45000;
const breakKeys = Object.keys(IDLE_BREAK_MS);
const idlePauses = {
  first: [30000, 42000],
  between: [12000, 22000],
  beforeSleep: [16000, 26000],
  sleepOnly: [45000, 55000],
  awake: [MIN_AWAKE_IDLE_GAP, 90000],
};

export function idleBreakDelay(stage, random = Math.random) {
  const [min, max] = idlePauses[stage];
  return min + (max - min) * random();
}

export function planIdleRound(dozeEnabled, lastPlayed = null, random = Math.random) {
  // Sleep ends each dozing round. Draw how many awake moves lead up to it.
  const minimum = dozeEnabled ? 0 : 1;
  const count = minimum + Math.floor(random() * (breakKeys.length - minimum + 1));
  const round = [];
  const remaining = [...breakKeys];
  while (round.length < count) {
    const choices = round.length ? remaining : remaining.filter(key => key !== lastPlayed);
    const next = choices[Math.floor(random() * choices.length)];
    round.push(next);
    remaining.splice(remaining.indexOf(next), 1);
  }
  return round;
}

export function idleBreakStrength(key, age) {
  const progress = age / IDLE_BREAK_MS[key];
  const edge = Math.max(0, Math.min(1, progress / 0.36, (1 - progress) / 0.35));
  return edge * edge * (3 - 2 * edge);
}

export const COMPANION_GESTURES = Object.freeze({
  shy: 1700, turnPage: 980, bookmark: 1400, done: 1150, sigh: 1100, pet: 1250, receive: 1050, notice: 1350,
});
const priority = { shy: 5, turnPage: 4, bookmark: 3, done: 2, sigh: 2, pet: 1, receive: 1, notice: 0 };

export function advanceGesture(current, now) {
  if (!current || now - current.start < COMPANION_GESTURES[current.key]) return current;
  return current.pending ? { key: current.pending, start: now } : null;
}

export function requestGesture(current, key, now) {
  current = advanceGesture(current, now);
  if (current && priority[key] <= priority[current.key]) {
    if ((key === 'done' || key === 'sigh') && current.key !== key) return { ...current, pending: key };
    return current;
  }
  return { key, start: now, pending: current?.pending };
}

export function whisperReady(lastWhisper, now) {
  return now - lastWhisper >= 10000;
}

// One horizontal sweep and a return across painted hair, measured in design pixels.
export function strokeHair(stroke, x, y, now) {
  if (x < 42 || x > 120 || y < 10 || y > 36) return null;
  if (!stroke || now - stroke.start > 800) return { start: now, origin: x, edge: x, direction: 0 };
  const direction = stroke.direction || (Math.abs(x - stroke.origin) >= 13 ? Math.sign(x - stroke.origin) : 0);
  const edge = direction > 0 ? Math.max(x, stroke.edge) : direction < 0 ? Math.min(x, stroke.edge) : x;
  return { ...stroke, edge, direction, rubbed: direction * (edge - x) >= 11 };
}
