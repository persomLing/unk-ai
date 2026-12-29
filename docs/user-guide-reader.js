(() => {
  const toc = document.querySelector('.toc');
  const disclosure = toc.querySelector('.toc-disclosure');
  const summary = toc.querySelector('.toc-toggle');
  const currentTitle = toc.querySelector('.toc-current');
  const mobile = window.matchMedia('(max-width: 840px)');
  const chapters = [...toc.querySelectorAll('nav a')].map(link => ({ link, heading: document.getElementById(link.hash.slice(1)) }));
  const note = document.querySelector('#guide-note');
  const noteContent = note.querySelector('.note-content');
  const closeButton = note.querySelector('.note-close');
  const viewer = document.querySelector('.viewer');
  const canvas = viewer.querySelector('.viewer-scroll');
  const sizeButton = viewer.querySelector('.viewer-size');
  let activeLink = null;
  let activeHotspot = null;
  let pinned = false;
  let restoreFocus = false;
  let hideTimer = 0;
  let renderFrame = 0;

  function updateChapter() {
    let nextLink = null;
    const offset = (parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0) + 24;
    for (const { link, heading } of chapters) {
      if (heading.getBoundingClientRect().top > offset) break;
      nextLink = link;
    }
    if (nextLink !== activeLink) {
      activeLink?.removeAttribute('aria-current');
      activeLink = nextLink;
      activeLink?.setAttribute('aria-current', 'location');
      currentTitle.textContent = activeLink?.textContent || '';
      if (activeLink && !mobile.matches) {
        const menu = toc.getBoundingClientRect();
        const entry = activeLink.getBoundingClientRect();
        if (entry.bottom > menu.bottom) toc.scrollTop += entry.bottom - menu.bottom;
        if (entry.top < menu.top) toc.scrollTop -= menu.top - entry.top;
      }
    }
  }

  function positionNote() {
    if (!activeHotspot) return;
    const bounds = activeHotspot.getBoundingClientRect();
    const outer = 12;
    const gap = 10;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    const visibleTop = mobile.matches ? toc.getBoundingClientRect().bottom : 0;
    if (bounds.bottom <= visibleTop || bounds.top >= viewportHeight || bounds.right <= 0 || bounds.left >= viewportWidth) {
      hideNote();
      return;
    }
    const minTop = Math.max(0, visibleTop) + outer;
    note.style.maxHeight = `${viewportHeight - minTop - outer}px`;
    const { width, height } = note.getBoundingClientRect();
    let left = bounds.left + (bounds.width - width) / 2;
    let top = bounds.bottom + gap;
    if (viewportWidth - bounds.right >= width + outer + gap) {
      left = bounds.right + gap;
      top = bounds.top - 8;
    } else if (bounds.left >= width + outer + gap) {
      left = bounds.left - width - gap;
      top = bounds.top - 8;
    } else if (viewportHeight - bounds.bottom < height + outer + gap && bounds.top >= height + minTop + gap) {
      top = bounds.top - height - gap;
    }
    note.style.left = `${Math.max(outer, Math.min(viewportWidth - width - outer, left))}px`;
    note.style.top = `${Math.max(minTop, Math.min(viewportHeight - height - outer, top))}px`;
  }

  function scheduleLayout() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      updateChapter();
      positionNote();
    });
  }

  function clearHideTimer() { clearTimeout(hideTimer); }

  function hideNote(returnFocus = false) {
    clearHideTimer();
    const button = activeHotspot;
    button?.setAttribute('aria-expanded', 'false');
    activeHotspot = null;
    pinned = false;
    note.hidden = true;
    if (returnFocus && button) {
      restoreFocus = true;
      button.focus({ preventScroll: true });
      restoreFocus = false;
    }
  }

  function openNote(button, keepOpen = false) {
    clearHideTimer();
    if (activeHotspot !== button) {
      activeHotspot?.setAttribute('aria-expanded', 'false');
      activeHotspot = button;
      const explanation = document.getElementById(button.dataset.hotspot);
      noteContent.replaceChildren(explanation.content.cloneNode(true));
      note.scrollTop = 0;
    }
    button.setAttribute('aria-expanded', 'true');
    pinned = keepOpen;
    note.hidden = false;
    positionNote();
  }

  function dismissLater(event) {
    if (pinned || !activeHotspot) return;
    if (activeHotspot.contains(event.relatedTarget) || note.contains(event.relatedTarget)) return;
    clearHideTimer();
    hideTimer = setTimeout(() => {
      if (!note.matches(':hover, :focus-within') && !activeHotspot?.matches(':hover, :focus-visible')) hideNote();
    }, 170);
  }

  function resizeImage(original, point) {
    const img = canvas.firstElementChild;
    const rect = img.getBoundingClientRect();
    const x = point ? (point.clientX - rect.left) / rect.width : 0;
    const y = point ? (point.clientY - rect.top) / rect.height : 0;
    canvas.classList.toggle('original', original);
    sizeButton.textContent = original ? '适应窗口' : '原图大小';
    canvas.scrollTo(original ? x * img.naturalWidth - canvas.clientWidth / 2 : 0,
      original ? y * img.naturalHeight - canvas.clientHeight / 2 : 0);
  }
  for (const button of document.querySelectorAll('.figure-zoom')) {
    button.addEventListener('click', () => {
      hideNote();
      const source = button.querySelector('img');
      const image = new Image();
      image.alt = source.alt;
      image.src = source.src;
      canvas.replaceChildren(image);
      viewer.querySelector('#viewer-title').textContent = button.closest('figure').querySelector('figcaption').textContent;
      viewer.showModal();
      resizeImage(false);
    });
  }
  sizeButton.addEventListener('click', () => resizeImage(!canvas.classList.contains('original')));
  canvas.addEventListener('click', event => {
    if (event.target === canvas.firstElementChild) resizeImage(!canvas.classList.contains('original'), event);
  });
  viewer.querySelector('.viewer-close').addEventListener('click', () => viewer.close());
  viewer.addEventListener('click', event => { if (event.target === viewer) viewer.close(); });
  viewer.addEventListener('close', () => canvas.replaceChildren());

  for (const button of document.querySelectorAll('[data-hotspot]')) {
    button.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch' && !pinned) openNote(button);
    });
    button.addEventListener('pointerleave', dismissLater);
    button.addEventListener('focus', () => {
      if (!restoreFocus && activeHotspot !== button) openNote(button);
    });
    button.addEventListener('focusout', dismissLater);
    button.addEventListener('click', () => {
      if (pinned && activeHotspot === button) hideNote();
      else openNote(button, true);
    });
  }
  note.addEventListener('pointerenter', clearHideTimer);
  note.addEventListener('pointerleave', dismissLater);
  note.addEventListener('focusout', dismissLater);
  closeButton.addEventListener('click', () => hideNote(true));
  document.addEventListener('pointerdown', event => {
    if (activeHotspot && !note.contains(event.target) && !event.target.closest('[data-hotspot]')) hideNote();
    if (mobile.matches && disclosure.open && !toc.contains(event.target)) disclosure.open = false;
  });
  document.addEventListener('focusin', event => {
    if (activeHotspot && !note.contains(event.target) && !event.target.closest('[data-hotspot]')) hideNote();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || viewer.open) return;
    if (activeHotspot) {
      event.preventDefault();
      hideNote(note.contains(document.activeElement));
    } else if (mobile.matches && disclosure.open) {
      event.preventDefault();
      disclosure.open = false;
      summary.focus({ preventScroll: true });
    }
  });
  function syncLayout() {
    disclosure.open = !mobile.matches;
    scheduleLayout();
  }
  toc.addEventListener('click', event => {
    if (activeHotspot) hideNote();
    if (mobile.matches && event.target.closest('a[href^="#"]')) disclosure.open = false;
  });
  window.addEventListener('scroll', scheduleLayout, { passive: true });
  window.addEventListener('hashchange', scheduleLayout);
  window.addEventListener('resize', scheduleLayout);
  window.addEventListener('load', scheduleLayout, { once: true });
  mobile.addEventListener('change', syncLayout);
  document.documentElement.classList.add('toc-ready');
  syncLayout();
})();
