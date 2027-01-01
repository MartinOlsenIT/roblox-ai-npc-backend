// The Worker's source files, for the tests that run the real Worker in
// Miniflare. The first one is the entry point. A new file in src/ goes here too.
import { fileURLToPath } from 'node:url';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

export const workerModules = ['index.js', 'common.js', 'mind-routes.js', 'minds.js', 'lib.js', 'world.js', 'news.js', 'deeds.js', 'powers.js', 'world-routes.js', 'nights.js', 'repute.js', 'gatherings.js', 'book.js', 'evening.js', 'evening-routes.js', 'telling.js', 'errands.js', 'story-errands.js', 'story-routes.js', 'village.js', 'saves.js', 'deaths.js', 'feuds.js', 'voices.js', 'voice-routes.js', 'lore.js', 'own.js', 'whims.js', 'case.js', 'case-routes.js']
  .map((name) => ({ type: 'ESModule', path: SRC + name }));
