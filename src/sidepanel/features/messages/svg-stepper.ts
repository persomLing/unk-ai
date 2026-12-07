export type SvgStepMode = number | 'all';

// Keep all dependencies within the factory so the offline HTML can embed the same runtime.
export function createSvgStepper() {
  const MAX_SVG_STEPS = 20;
  const SAY_OVERLAP_TOLERANCE_PX = 24;

  function parseStepRange(value: unknown) {
    const match = /^\s*(\d{1,2})\s*(?:-\s*(\d{1,2})\s*)?$/.exec(String(value ?? ''));
    if (!match) return null;
    const start = Number(match[1]);
    const hasEnd = match[2] !== undefined;
    const end = hasEnd ? Number(match[2]) : Infinity;
    if (!Number.isInteger(start) || start < 1 || start > MAX_SVG_STEPS) return null;
    if (hasEnd && (!Number.isInteger(end) || end < start || end > MAX_SVG_STEPS)) return null;
    return { start, end, finiteEnd: hasEnd ? end : start, normalized: hasEnd ? `${start}-${end}` : `${start}` };
  }

  function parseSayStep(value: unknown) {
    const match = /^\s*(\d{1,2})\s*$/.exec(String(value ?? ''));
    if (!match) return null;
    const step = Number(match[1]);
    if (!Number.isInteger(step) || step < 1 || step > MAX_SVG_STEPS) return null;
    return { step, normalized: `${step}` };
  }

  function normalizeStepMode(modeOrStep: unknown, totalSteps: number): SvgStepMode {
    if (modeOrStep === 'all') return 'all';
    const num = Math.trunc(Number(modeOrStep) || 1);
    return Math.max(1, Math.min(totalSteps, num));
  }

  function parseTranslateY(transformText: unknown) {
    let totalY = 0;
    const re = /translate\(\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[\s,]+([-+]?(?:\d+\.?\d*|\.\d+)))?\s*\)/gi;
    let match;
    while ((match = re.exec(String(transformText || ''))) !== null) {
      if (match[1] !== undefined) {
        const num = Number(match[1]);
        if (Number.isFinite(num)) totalY += num;
      }
    }
    return totalY;
  }

  function ancestorTranslateY(el: Element, stopAt: Element) {
    let offset = 0;
    let cur: Element | null = el;
    while (cur && cur !== stopAt) {
      if (typeof cur.getAttribute === 'function') {
        offset += parseTranslateY(cur.getAttribute('transform'));
      }
      cur = cur.parentElement;
    }
    return offset;
  }

  function extractSayVerticalBand(el: Element, svgRoot: Element) {
    const ys = [];
    const textNodes = [];
    if (String(el.tagName || '').toLowerCase() === 'text') textNodes.push(el);
    if (typeof el.querySelectorAll === 'function') {
      for (const node of el.querySelectorAll('text')) textNodes.push(node);
    }
    for (const node of textNodes) {
      const rawY = node.getAttribute?.('y');
      if (rawY !== null && rawY !== undefined && rawY !== '') {
        const firstNum = Number(String(rawY).trim().split(/[\s,]+/)[0]);
        if (Number.isFinite(firstNum)) {
          const baseY = firstNum + ancestorTranslateY(node, svgRoot);
          const tspans = typeof node.querySelectorAll === 'function' ? node.querySelectorAll('tspan').length : 0;
          ys.push(baseY, baseY + Math.max(0, tspans - 1) * 18);
        }
      }
    }
    if (!ys.length) return null;
    return { minY: Math.min(...ys), maxY: Math.max(...ys) };
  }

  function hasOverlappingSayNodes(svgNode: Element) {
    const entries = [];
    for (const el of svgNode.querySelectorAll('[data-say]')) {
      const say = parseSayStep(el.getAttribute('data-say'));
      if (!say) continue;
      entries.push({ step: say.step, band: extractSayVerticalBand(el, svgNode), parent: el.parentElement || svgNode });
    }
    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const a = entries[i]!;
        const b = entries[j]!;
        if (a.step === b.step) continue;
        if (a.band && b.band) {
          if (a.band.minY <= b.band.maxY + SAY_OVERLAP_TOLERANCE_PX && b.band.minY <= a.band.maxY + SAY_OVERLAP_TOLERANCE_PX) {
            return true;
          }
        } else if (!a.band && !b.band && a.parent === b.parent) {
          return true;
        }
      }
    }
    return false;
  }

  function applySvgStepToNode(svgNode: Element, totalSteps: number, modeOrStep: unknown) {
    const mode = normalizeStepMode(modeOrStep, totalSteps);
    for (const el of svgNode.querySelectorAll('[data-step]')) {
      const range = parseStepRange(el.getAttribute('data-step'));
      if (!range) continue;
      if (mode === 'all') {
        el.setAttribute('data-step-state', range.end < totalSteps ? 'hidden' : 'shown');
      } else if (mode < range.start || mode > range.end) {
        el.setAttribute('data-step-state', 'hidden');
      } else {
        el.setAttribute('data-step-state', mode === range.start ? 'enter' : 'shown');
      }
    }
    const overlappingSay = hasOverlappingSayNodes(svgNode);
    const sayEls = [...svgNode.querySelectorAll('[data-say]')];
    let maxSayStep = 0;
    for (const el of sayEls) {
      const say = parseSayStep(el.getAttribute('data-say'));
      if (say && say.step > maxSayStep) maxSayStep = say.step;
    }
    for (const el of sayEls) {
      const say = parseSayStep(el.getAttribute('data-say'));
      if (!say) continue;
      if (el.getAttribute('data-step-state') === 'hidden') {
        el.setAttribute('data-say-state', 'hidden');
        continue;
      }
      if (overlappingSay) {
        if (mode === 'all') {
          el.setAttribute('data-say-state', say.step === maxSayStep ? 'shown' : 'hidden');
        } else {
          el.setAttribute('data-say-state', mode === say.step ? 'active' : 'hidden');
        }
        continue;
      }
      if (mode === 'all') {
        el.setAttribute('data-say-state', 'shown');
      } else if (mode < say.step) {
        el.setAttribute('data-say-state', 'hidden');
      } else {
        el.setAttribute('data-say-state', mode === say.step ? 'active' : 'past');
      }
    }
    return mode;
  }

  function syncStepperControls(container: Element, totalSteps: number, mode: SvgStepMode) {
    container.setAttribute('data-svg-step', String(mode));
    container.setAttribute('data-svg-total-steps', String(totalSteps));
    const countEl = container.querySelector('.svg-vis-step-count');
    if (countEl) {
      countEl.textContent = mode === 'all' ? `全图 · ${totalSteps} 步` : `${mode} / ${totalSteps}`;
    }
    const prevBtn = container.querySelector<HTMLButtonElement>('[data-action="svg-step-prev"]');
    if (prevBtn) prevBtn.disabled = mode === 1;
    const nextBtn = container.querySelector<HTMLButtonElement>('[data-action="svg-step-next"]');
    if (nextBtn) {
      nextBtn.disabled = mode !== 'all' && mode >= totalSteps;
      const label = nextBtn.querySelector('span');
      if (label) label.textContent = mode === 'all' ? '重看分步' : '下一步';
    }
    const allBtn = container.querySelector('[data-action="svg-step-all"]');
    if (allBtn) {
      allBtn.setAttribute('aria-pressed', mode === 'all' ? 'true' : 'false');
    }
    for (const dot of container.querySelectorAll('[data-action="svg-step-goto"]')) {
      const stepIndex = Number(dot.getAttribute('data-step-index'));
      const isActive = mode !== 'all' && stepIndex === mode;
      const isDone = mode === 'all' || stepIndex < mode;
      if (isActive) {
        dot.classList.add('is-active');
        dot.setAttribute('aria-current', 'step');
      } else {
        dot.classList.remove('is-active');
        dot.removeAttribute('aria-current');
      }
      if (isDone) dot.classList.add('is-done');
      else dot.classList.remove('is-done');
    }
  }

  function resolveNextStepMode(currentMode: SvgStepMode, totalSteps: number, action?: string | null, stepIndex?: string | null): SvgStepMode {
    if (action === 'svg-step-prev') {
      if (currentMode === 'all') return totalSteps;
      return Math.max(1, Number(currentMode) - 1);
    }
    if (action === 'svg-step-next') {
      if (currentMode === 'all') return 1;
      return Math.min(totalSteps, Number(currentMode) + 1);
    }
    if (action === 'svg-step-goto') {
      return normalizeStepMode(stepIndex, totalSteps);
    }
    if (action === 'svg-step-all') {
      return currentMode === 'all' ? totalSteps : 'all';
    }
    return currentMode;
  }

  function applySvgStep(card: Element | null, modeOrStep: unknown) {
    const svgNode = card?.querySelector?.('.svg-vis-stage svg');
    const totalSteps = Number(card?.getAttribute?.('data-svg-total-steps') || 0);
    if (!svgNode || totalSteps < 2) return null;
    const mode = applySvgStepToNode(svgNode, totalSteps, modeOrStep);
    syncStepperControls(card!, totalSteps, mode);
    return mode;
  }

  function handleStepButton(button: HTMLButtonElement | null) {
    const action = button?.getAttribute?.('data-action');
    if (!['svg-step-prev', 'svg-step-next', 'svg-step-goto', 'svg-step-all'].includes(action!)) return false;
    const card = button!.closest('.svg-vis-card.is-stepped');
    const totalSteps = Number(card?.getAttribute('data-svg-total-steps') || 0);
    if (totalSteps < 2 || button!.disabled || button!.closest('[inert]')) return false;
    const currentMode = normalizeStepMode(card!.getAttribute('data-svg-step'), totalSteps);
    const stepIndex = button!.getAttribute('data-step-index');
    return applySvgStep(card, resolveNextStepMode(currentMode, totalSteps, action, stepIndex)) !== null;
  }

  return { MAX_SVG_STEPS, parseStepRange, parseSayStep, normalizeStepMode, applySvgStepToNode,
    syncStepperControls, resolveNextStepMode, applySvgStep, handleStepButton };
}
