// This handler is shared with offline HTML exports and has no module dependencies.
export function handleQuizOptionClick(event) {
  const target = event?.target;
  const element = target?.nodeType === 3 ? target.parentElement : target;
  const button = element?.closest?.('[data-quiz-option]');
  if (!button || button.closest('[inert]')) return;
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

  const feedback = card.querySelector('.reading-quiz-feedback');
  if (feedback) {
    feedback.hidden = false;
    feedback.classList.toggle('is-correct', isCorrect);
    feedback.classList.toggle('is-wrong', !isCorrect);
    feedback.textContent = isCorrect ? '回答正确，直觉很准！' : '差一点，可重新选择或展开下方解析查看：';
  }

  const reveal = card.querySelector('.reading-reveal');
  if (reveal && isCorrect) {
    reveal.open = true;
    reveal.setAttribute('open', '');
  }
}
