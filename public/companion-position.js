const storageKey = 'leafdraft-companion-position';
const inset = 8;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function mountCompanionPosition({ page, anchor, trigger }) {
  let saved;
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) {
      saved = { x: clamp(value.x, 0, 1), y: clamp(value.y, 0, 1) };
    }
  } catch {}
  let drag;
  let suppressClick = false;

  function range() {
    return {
      x: Math.max(0, page.clientWidth - anchor.offsetWidth - 2 * inset),
      y: Math.max(0, page.clientHeight - anchor.offsetHeight - 2 * inset),
    };
  }

  function place(x, y) {
    anchor.classList.add('has-placement');
    anchor.style.left = `${x}px`;
    anchor.style.top = `${y}px`;
  }

  function restore() {
    if (!saved || drag || !page.clientWidth) return;
    const bounds = range();
    place(inset + saved.x * bounds.x, inset + saved.y * bounds.y);
  }

  trigger.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    anchor.dataset.grabbing = 'true';
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: anchor.offsetLeft, top: anchor.offsetTop };
    trigger.setPointerCapture(event.pointerId);
  });
  trigger.addEventListener('pointermove', event => {
    if (event.pointerId !== drag?.id) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    const bounds = range();
    place(clamp(drag.left + dx, inset, inset + bounds.x), clamp(drag.top + dy, inset, inset + bounds.y));
  });

  function end(event) {
    if (event.pointerId !== drag?.id) return;
    if (drag.moved) {
      suppressClick = true;
      const bounds = range();
      saved = {
        x: clamp((anchor.offsetLeft - inset) / Math.max(1, bounds.x), 0, 1),
        y: clamp((anchor.offsetTop - inset) / Math.max(1, bounds.y), 0, 1),
      };
      try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch {}
    }
    drag = undefined;
    delete anchor.dataset.grabbing;
  }

  trigger.addEventListener('pointerup', end);
  trigger.addEventListener('pointercancel', end);
  trigger.addEventListener('lostpointercapture', end);
  trigger.addEventListener('click', event => {
    if (!suppressClick || event.detail === 0) return;
    event.preventDefault();
    suppressClick = false;
  });

  new ResizeObserver(restore).observe(page);
  restore();
}
