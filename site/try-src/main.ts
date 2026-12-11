/**
 * The demo at /try: the real reviewer UI on a five-card deck held in the page.
 * The build (vite.try.config.ts) swaps the reviewer's API client and its Done
 * screen for the ones in this folder; everything else is `src/ui` as shipped.
 */
import { EMBED } from './state.js';
import './try.css';

if (EMBED) document.documentElement.classList.add('embed');

// After the class is set, so the first paint is already the embedded one.
void import('../../src/ui/main.js');
