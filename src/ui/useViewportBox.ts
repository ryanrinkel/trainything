/**
 * The review screen is exactly the visible viewport (plan-queue-ui §4.1).
 *
 * `100dvh` follows the browser's toolbars, but not the on-screen keyboard on
 * iOS Safari, which shrinks the *visual* viewport and scrolls the layout one
 * underneath. So the visual viewport's height and offset are mirrored into
 * `--vvh` and `--vvt`, and the screen is pinned to them: when the note's
 * keyboard comes up, the card gives up the height -- not the prompt.
 */
import { useEffect } from 'react';

export function useViewportBox(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const update = (): void => {
      root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.style.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
    };
    update();
    vv.addEventListener('resize', update);
    vv.addEventListener('scroll', update);
    return () => {
      vv.removeEventListener('resize', update);
      vv.removeEventListener('scroll', update);
      root.style.removeProperty('--vvh');
      root.style.removeProperty('--vvt');
    };
  }, []);
}
