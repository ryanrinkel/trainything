/**
 * Video item (design 7.4): the browser's own player, but playing the moment
 * the card appears -- a reviewer judging a four-second clip should not have
 * to find the play button six times in a row (design 4.3: nothing interrupts
 * the loop). Loops, so a short clip can be watched twice without a gesture.
 *
 * Plays with sound when the browser allows it (it does once the reviewer has
 * clicked Start), otherwise falls back to muted; the controls stay visible so
 * either can be undone by hand. Waveforms and Space-to-play are post-prototype.
 */
import { useEffect, useRef } from 'react';
import type { ReviewerItem } from '../../core/model.js';

export function VideoItem({ item }: { item: ReviewerItem & { media_url: string } }) {
  const ref = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    let unmounted = false;
    el.play().catch(() => {
      if (unmounted) return;
      el.muted = true;
      el.play().catch(() => {
        // Autoplay refused even muted: the controls are there.
      });
    });
    return () => {
      unmounted = true;
    };
  }, [item.media_url]);

  return (
    <div className="av-stage">
      <video ref={ref} controls loop playsInline preload="auto" src={item.media_url} />
    </div>
  );
}
