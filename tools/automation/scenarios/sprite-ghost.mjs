// The Spectre has to be drawn *through*, the way Doom draws it.
//
// Doom's ghosts (`MF_SHADOW`) share the Demon's own frames and are see-through only because of the
// class: the software renderer keeps about half the pixels at their **full** colour, drops the
// rest, and moves the pattern once a tic — that stipple is what makes a Spectre read as nearly
// absent. A flat half-alpha is a different picture (every pixel present, half as bright), and it
// looks like a pale solid Demon, which is what was reported.
//
// So this renders the same card twice — once as a ghost, once as a plain monster — and reads a grid
// of pixels inside it. A stipple leaves some pixels at the solid brightness and others at the
// background's; a uniform alpha leaves every one of them halfway.
export async function run({ page }) {
  const result = await page.evaluate(`(async () => {
    const { createPreview } = await import('/render.js');
    const { createRuntime } = await import('/shared/runtime.js');
    const { createProject } = await import('/shared/project.js');

    // A white square is the whole picture, so what a ghost drops is exactly the wall behind it.
    const picture = document.createElement('canvas');
    picture.width = 32; picture.height = 32;
    const context = picture.getContext('2d');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, 32, 32);
    const src = picture.toDataURL('image/png');

    const shot = async ghosted => {
      const project = createProject();
      project.events = [];
      project.map.sectors[0].floorHeight = 0;
      project.map.sectors[0].ceilingHeight = 256;
      project.map.sectors[0].light = 160;
      project.assets = [{ id: 'sprite_ghost', name: 'GHOST', kind: 'sprite', width: 32, height: 32, src }];
      project.actors = [{ id: 'actor_ghost', name: 'Spectre', doomedNum: 58, radius: 20, height: 56, health: 20,
        mass: 100, alpha: ghosted ? 0.5 : 1, renderStyle: ghosted ? 'OptFuzzy' : 'Normal',
        flags: { MONSTER: true, SHOOTABLE: true, SOLID: true, ...(ghosted ? { SHADOW: true } : {}) },
        states: { frames: [], labels: {} } }];
      project.map.entities = [
        { id: 'player', type: 'player', name: 'Player', x: -68, y: 0, angle: 0 },
        { id: 'ghost', type: 'enemy', name: 'Spectre', actorId: 'actor_ghost', actorName: 'Spectre',
          doomType: 58, x: 0, y: 0, angle: 180, health: 20, radius: 20, height: 56, spriteAsset: 'sprite_ghost',
          spriteScale: 4 },
      ];
      const state = createRuntime(project);
      state.player.angle = 0;
      state.player.pitch = 0;
      const canvas = document.createElement('canvas');
      canvas.width = 160; canvas.height = 120;
      canvas.style.cssText = 'position:fixed;left:0;top:0;width:160px;height:120px;z-index:99999';
      document.body.append(canvas);
      try {
        const preview = await createPreview(canvas, project, state, {});
        await new Promise(done => setTimeout(done, 350));
        let material = null;
        preview.scene.traverse(node => {
          if (node.isSprite && node.userData?.selection?.id === 'ghost') material = {
            opacity: node.material.opacity, transparent: node.material.transparent,
            alphaTest: node.material.alphaTest, stippled: Boolean(node.material.opacityNode), visible: node.visible };
        });
        // A grid inside the card, away from its edges, always on the same tic so the pattern is
        // the one the frame shows.
        const pixels = [];
        for (let row = 0; row < 11; row++) for (let column = 0; column < 13; column++) {
          state.time = 0;
          pixels.push(preview.probePixel(.28 + column * .04, .26 + row * .05, state));
        }
        return { material, pixels };
      } finally { canvas.remove(); }
    };
    return { solid: await shot(false), ghost: await shot(true) };
  })()`);
  const channel = probe => (probe.pixels || []).map(pixel => (Array.isArray(pixel) ? pixel[0] : null));
  const solid = channel(result.solid), ghost = channel(result.ghost);
  const pairs = solid.map((value, index) => ({ solid: value, ghost: ghost[index] }))
    .filter(pair => pair.solid !== null && pair.ghost !== null);
  // Only the pixels the solid card actually covers say anything about the ghost: the wall behind it
  // is the same in both renders.
  const brightest = Math.max(0, ...pairs.map(pair => pair.solid));
  const inside = pairs.filter(pair => pair.solid >= brightest * .9);
  const detail = { material: { solid: result.solid.material, ghost: result.ghost.material }, inside: inside.slice(0, 24) };
  if (inside.length < 20) throw new Error(`the picture was not drawn: ${JSON.stringify({ ...detail, solidRaw: result.solid.pixels.slice(0, 3), ghostRaw: result.ghost.pixels.slice(0, 3) })}`);
  // Pixels the ghost kept are at the solid brightness; pixels it dropped are at the wall's. A flat
  // alpha leaves none of them bright, which is the picture that was reported as "highly visible".
  // A stipple is *two populations*: pixels that kept the sprite's own brightness and pixels that
  // are the wall. A uniform alpha puts every one of them at the same halfway value, so the spread
  // is what separates the two pictures.
  const kept = inside.filter(pair => pair.ghost >= pair.solid * .95).length / inside.length;
  const dropped = inside.filter(pair => pair.ghost <= pair.solid * .8).length / inside.length;
  const average = inside.reduce((total, pair) => total + pair.ghost / pair.solid, 0) / inside.length;
  const values = inside.map(pair => pair.ghost);
  const spread = Math.max(...values) - Math.min(...values);
  detail.kept = Math.round(kept * 100) / 100;
  detail.dropped = Math.round(dropped * 100) / 100;
  detail.average = Math.round(average * 100) / 100;
  detail.spread = spread;
  if (!(spread > brightest * .15))
    throw new Error(`the ghost is a flat see-through wash, not Doom's stipple (spread ${spread} of ${brightest}): ${JSON.stringify(detail)}`);
  if (!(kept > .2 && dropped > .2))
    throw new Error(`the ghost's stipple is not leaving whole pixels at either end (kept ${kept.toFixed(2)}, dropped ${dropped.toFixed(2)}): ${JSON.stringify(detail)}`);
  if (!(average < .9)) throw new Error(`the ghost is too visible (average ${average.toFixed(2)} of the solid pixel): ${JSON.stringify(detail)}`);
  return detail;
}
