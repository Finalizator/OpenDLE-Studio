/**
 * What a world layer does when it is drawn, and the defaults a project that never touched them
 * implies.
 *
 * This lives apart from `shared/world-tools.js` because the expression evaluator reads the same
 * defaults and world-tools reaches `shared/project.js` — importing it from there closed a cycle
 * that broke the module graph before anything loaded.
 */
export const LAYER_DEFAULTS = Object.freeze({ parallaxX: 1, parallaxY: 1, elevation: 0, opacity: 1,
  scrollX: 0, scrollY: 0, scale: 1, blend: 'normal', ui: false });
/** How a layer blends with what is already drawn. */
export const LAYER_BLEND_MODES = Object.freeze(['normal', 'add', 'multiply', 'screen']);
