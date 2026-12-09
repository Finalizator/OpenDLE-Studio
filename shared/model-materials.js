/**
 * What an imported model's materials are changed to before they are drawn.
 *
 * Both fixes answer the same report — a car whose paint looked "lost" and half transparent — and
 * both come from glTF features three.js draws differently from the tool the model was made in.
 */

/** Texels fainter than this are dropped rather than blended, so they cannot hide what is behind them. */
export const BLEND_CUTOFF = .1;

/**
 * Settles every material under `root` (anything with `traverse`), and answers `root`.
 *
 * - `KHR_materials_transmission` makes a material see-through in three.js by rendering the scene
 *   behind it into a transmission target. Nothing here provides one, so it came out washed out and
 *   half transparent. A model that asks for it gets the opaque material its textures were made for.
 * - A glTF `BLEND` material is drawn with depth writes off. Sorting is per object, so one mesh drawn
 *   that way paints its own far side over its near side in whatever order its triangles come — the
 *   Sketchfab car's whole chassis is one such mesh, and its seat and dashboard showed holes. A
 *   material that blends only for a few glassy texels (its own opacity is whole) writes depth, and
 *   the faintest texels are cut so a window still shows what is behind it.
 */
export function settleModelMaterials(root) {
  root?.traverse?.(node => {
    const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    for (const material of list) {
      if (!material) continue;
      let changed = false;
      if (material.transmission > 0) { material.transmission = 0; changed = true; }
      if (material.transparent && material.depthWrite === false && !(material.opacity < .99)) {
        material.depthWrite = true;
        material.alphaTest = Math.max(material.alphaTest || 0, BLEND_CUTOFF);
        changed = true;
      }
      if (changed) material.needsUpdate = true;
    }
  });
  return root;
}
