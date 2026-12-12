// A world layer's parallax, measured from the nodes the 3D view actually drew — the objects and
// the level's own brush geometry.
//
// The layer transform is easy to get backwards and invisible when it is wrong: the sprite still
// draws, just in the wrong place. So the check is arithmetic on numbers the renderer reports —
// with the camera moved twice, a member of a parallax-1 layer keeps its world position while a
// member of a parallax-0 layer carries the camera's whole travel and lands at the same place in
// view.

const wait = ms => new Promise(done => setTimeout(done, ms));
const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance;

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  /** The camera and every drawn sprite, read in the same task so they belong to one frame. */
  const snapshot = () => page.evaluate(`(() => ({ camera: window.__opendle.sceneStats().position,
    sprites: window.__opendle.spritePositions(), brushes: window.__opendle.brushPositions() }))()`);
  const find = (shot, id) => shot.sprites.find(sprite => sprite.id === id);
  const to3d = async () => {
    await page.evaluate('window.__opendle.view("3d")');
    await wait(1800);
  };

  await page.evaluate('window.__opendle.newDocument()');
  // A room to stand the test on: brushes are the level's own geometry, and a layer has to carry
  // them too or a 2D scene can only be laid over objects floating in nothing.
  await page.evaluate('window.__opendle.view("2d")');
  await wait(400);
  await page.evaluate('window.__opendle.projection("xy")');
  await page.evaluate('window.__opendle.tool("room")');
  await wait(250);
  const from = await page.evaluate('window.__opendle.worldToScreen(-200, -160)');
  const to = await page.evaluate('window.__opendle.worldToScreen(120, 120)');
  await page.drag(from, to, { steps: 10 });
  await wait(500);
  const brushes = await page.evaluate('window.__opendle.brushes().length');
  check('a room was drawn to carry the layer', brushes === 1, brushes);

  // Put the pickup and the brush on a layer that does not scroll with the camera, and rebuild the
  // view so the renderer reads the edited layer list.
  await page.evaluate(`(() => {
    const project = window.__opendle.project();
    project.worldLayers = [...(project.worldLayers || []), { id: 'back', name: 'Back', visible: true,
      parallaxX: 0, parallaxY: 0, scrollX: 0, scrollY: 0, elevation: 0, opacity: 1, scale: 1, ui: false }];
    project.map.entities.find(entity => entity.id === 'pickup').worldLayerId = 'back';
    project.map.brushes[0].layerId = 'back';
  })()`);
  await page.evaluate('window.__opendle.view("2d")');
  await wait(400);
  await to3d();

  const first = await snapshot();
  check('both objects are drawn', first.sprites.length === 2, first.sprites.length);

  await page.evaluate('window.__opendle.focus({ x: 400, y: 200, z: 0 }, { distance: 700 })');
  await wait(1200);
  const second = await snapshot();

  const camera = shot => ({ x: shot.camera[0], y: shot.camera[2] });
  const moved = { x: camera(second).x - camera(first).x, y: camera(second).y - camera(first).y };
  check('the camera moved, or nothing is being measured', Math.abs(moved.x) > 50 && Math.abs(moved.y) > 50, moved);

  const player = [find(first, 'player'), find(second, 'player')];
  check('an object on the world layer keeps its place as the camera moves',
    near(player[0].x, player[1].x) && near(player[0].z, player[1].z), { before: player[0], after: player[1] });

  const pinned = [find(first, 'pickup'), find(second, 'pickup')];
  // A layer that does not scroll with the camera has to carry the camera's travel itself, or it
  // would appear to move at all. The drawn position is the map position plus that travel.
  check('an object on a parallax-0 layer follows the camera instead',
    near(pinned[1].x - pinned[0].x, moved.x) && near(pinned[1].z - pinned[0].z, moved.y),
    { before: pinned[0], after: pinned[1], moved, expected: moved });

  // Where it sits on screen is the world position minus the camera, which is what "does not move
  // with the camera" means: the same place in view, a different place in the level.
  check('and lands at the same place in view',
    near(pinned[0].x - camera(first).x, pinned[1].x - camera(second).x),
    { before: pinned[0].x - camera(first).x, after: pinned[1].x - camera(second).x });

  // The brush geometry takes the same offset, in the level's own axes: the renderer draws the level
  // as (x, z, y), so the group's y stays the elevation and its z follows the camera's own y.
  const geometry = shot => (shot.brushes.find(group => group.layer === 'back') || null);
  const before = geometry(first), after = geometry(second);
  check('the level geometry on the layer moves with it', Boolean(before && after), { before, after });
  check('the brush group carries the camera travel too',
    near(after.x - before.x, moved.x) && near(after.z - before.z, moved.y),
    { before, after, moved });
  check('and sits at no offset on the world layer',
    first.brushes.some(group => group.layer === 'back') &&
      !first.brushes.some(group => group.layer === 'default' && (group.x || group.y || group.z)),
    first.brushes);

  return { steps };
}
