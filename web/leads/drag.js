// Drag cards onto anything marked data-stage. Uses pointer events rather than native
// drag-and-drop so it also works by touch (press and hold) and the card follows smoothly.
function enableCardDrag({ board, onDrop }) {
  let d = null; // the press or drag in progress
  let swallowClick = false;

  function begin() {
    const r = d.card.getBoundingClientRect();
    d.active = true;
    d.dx = d.startX - r.left; d.dy = d.startY - r.top;
    d.ghost = d.card.cloneNode(true);
    d.ghost.removeAttribute("tabindex");
    d.ghost.classList.add("ghost");
    d.ghost.style.width = `${r.width}px`;
    document.body.append(d.ghost);
    d.card.classList.add("lifted");
    document.body.classList.add("dragging-card");
    move();
    d.raf = requestAnimationFrame(edgeScroll);
  }

  function move() {
    d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px)`;
    const over = document.elementFromPoint(d.x, d.y)?.closest("[data-stage]") || null;
    if (over === d.over) return;
    d.over?.classList.remove("over");
    d.over = over;
    if (over && over !== d.from) over.classList.add("over");
  }

  // On narrow screens, holding a card near the edge brings the next column in
  function edgeScroll() {
    if (!d?.active) return;
    const r = board.getBoundingClientRect(), edge = 48;
    const step = d.x > r.right - edge ? 1 : d.x < r.left + edge ? -1 : 0;
    if (step) { board.scrollLeft += step * 10; move(); }
    d.raf = requestAnimationFrame(edgeScroll);
  }

  function end(commit) {
    if (!d) return;
    const done = d;
    d = null;
    clearTimeout(done.hold);
    if (!done.active) return;
    cancelAnimationFrame(done.raf);
    const rect = done.ghost.getBoundingClientRect();
    done.ghost.remove();
    done.card.classList.remove("lifted");
    done.over?.classList.remove("over");
    document.body.classList.remove("dragging-card");
    swallowClick = true;
    setTimeout(() => { swallowClick = false; }, 0);
    if (commit && done.over && done.over !== done.from) onDrop(done.card.dataset.id, done.over.dataset.stage, rect);
  }

  board.addEventListener("pointerdown", (e) => {
    const card = e.target.closest(".card");
    if (!card || e.button !== 0 || !e.isPrimary) return;
    d = { card, from: card.closest("[data-stage]"), id: e.pointerId, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, touch: e.pointerType === "touch" };
    if (d.touch) d.hold = setTimeout(begin, 280);
  });
  document.addEventListener("pointermove", (e) => {
    if (!d || e.pointerId !== d.id) return;
    d.x = e.clientX; d.y = e.clientY;
    if (d.active) return move();
    if (Math.hypot(d.x - d.startX, d.y - d.startY) < (d.touch ? 10 : 5)) return;
    d.touch ? end(false) : begin(); // a finger that moves before the hold is scrolling
  });
  document.addEventListener("pointerup", (e) => { if (e.pointerId === d?.id) end(true); });
  document.addEventListener("pointercancel", (e) => { if (e.pointerId === d?.id) end(false); });
  window.addEventListener("blur", () => end(false));
  document.addEventListener("touchmove", (e) => { if (d?.active) e.preventDefault(); }, { passive: false });
  board.addEventListener("contextmenu", (e) => { if (d?.touch) e.preventDefault(); });
  board.addEventListener("dragstart", (e) => e.preventDefault());
  // Capture phase, so letting go over a link or card doesn't also open it
  document.addEventListener("click", (e) => { if (swallowClick) { e.preventDefault(); e.stopPropagation(); } }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && d?.active) { e.stopImmediatePropagation(); end(false); } }, true);
}
