// This handler is shared with offline HTML exports and has no module dependencies.
export function handleQuizOptionClick(event: Pick<Event, "target"> | null | undefined): void {
  const target = event?.target as Node | null | undefined;
  const element = target?.nodeType === 3 ? target.parentElement : target as Element | null | undefined;
  const button = element?.closest?.('[data-quiz-option]');
  if (!button || button.closest('[inert]')) return;
  const selection = button.ownerDocument?.getSelection?.();
  if (selection && !selection.isCollapsed && button.contains(selection.anchorNode) && button.contains(selection.focusNode)) return;
  const card = button.closest('.reading-quiz-card');
  if (!card) return;

  const options = [...card.querySelectorAll('[data-quiz-option]')];
  for (const opt of options) {
    opt.classList.remove('is-selected', 'is-correct', 'is-wrong');
    opt.setAttribute('aria-pressed', 'false');
  }
  button.classList.add('is-selected');
  button.setAttribute('aria-pressed', 'true');
  const isCorrect = button.getAttribute('data-quiz-correct') === 'true';
  button.classList.add(isCorrect ? 'is-correct' : 'is-wrong');

  const feedback = card.querySelector<HTMLElement>('.reading-quiz-feedback');
  if (feedback) {
    feedback.hidden = false;
    feedback.classList.toggle('is-correct', isCorrect);
    feedback.classList.toggle('is-wrong', !isCorrect);
    feedback.textContent = isCorrect ? '回答正确，直觉很准！' : '差一点，可重新选择或展开下方解析查看：';
  }

  const reveal = card.querySelector<HTMLDetailsElement>('.reading-reveal');
  if (reveal && isCorrect) {
    reveal.open = true;
    reveal.setAttribute('open', '');
  }
}
