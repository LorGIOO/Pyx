import { createSignal } from 'solid-js';

/**
 * A dialog that moves by its title bar. `start` goes on the title bar's
 * onPointerDown (a press on its close button is left alone); `style()` goes on
 * the modal: nothing until the first drag, then its position.
 */
export function useDialogDrag() {
  const [pos, setPos] = createSignal(null);
  const start = (e) => {
    if (e.target.closest('.cfg-close')) return;
    e.preventDefault();
    const rect = e.currentTarget.parentElement.getBoundingClientRect();
    const offX = e.clientX - rect.left, offY = e.clientY - rect.top;
    const move = (ev) => setPos({ x: ev.clientX - offX, y: ev.clientY - offY });
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const style = () => (pos() ? { left: `${pos().x}px`, top: `${pos().y}px`, transform: 'none' } : undefined);
  return { start, style };
}
