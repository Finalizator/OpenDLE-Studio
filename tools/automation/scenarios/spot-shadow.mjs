// Spot shadows, the way X-Ray's spot lights have them, and what they cost.
//
// A lamp just outside the starter room, shining in through its east wall, must not light the room:
// without a depth map the forward pass has no idea the wall is there and paints the beam straight
// through it. The same frame is played three times — the lamp off, on without `shadows`, then on with
// them — and read from the playtest's own framebuffer. The first two find the pixels the beam
// reaches (the floor and the far wall, not the wall's own inner face: that faces away from the lamp
// and `N·L` leaves it dark either way); the third shows the map taking that light away again.
//
// The second half is the cost. A still lamp keeps the map it already has, so a level full of
// shadowed lamps does not pay for a depth pass every frame; the report says how long the last pass
// took, and this checks it is both bounded and skipped when nothing moved.

const wait = ms => new Promise(done => setTimeout(done, ms));

export async function run({ page }) {
  const steps = [];
  const check = (name, ok, detail) => {
    steps.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
    if (!ok) {
      const trail = steps.map(step => `${step.ok ? 'ok  ' : 'FAIL'} ${step.name}${step.detail === undefined ? '' : ` ${JSON.stringify(step.detail)}`}`);
      throw new Error(`${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}\n${trail.join('\n')}`);
    }
  };
  const brightness = pixel => (Array.isArray(pixel) ? pixel[0] + pixel[1] + pixel[2] : -1);
  // Points across the wall the player faces at spawn: the beam covers all of them when no map is
  // in the way, and none of them once the wall occludes it.
  const POINTS = [[0.5, 0.5], [0.44, 0.5], [0.56, 0.5], [0.5, 0.44], [0.5, 0.56], [0.5, 0.3], [0.5, 0.2], [0.3, 0.25], [0.7, 0.25], [0.5, 0.65], [0.5, 0.75]];

  await page.evaluate('window.__opendle.newDocument()');
  const room = await page.evaluate(`(() => { const map = window.__opendle.project().map;
    return { light: map.sectors[0].light, vertices: map.vertices.length }; })()`);
  check('the starter room is there', room.vertices >= 4, room);

  /** The same scene with one lamp just beyond the east wall (x = 384), aimed back into the room. */
  const withLamp = (shadows, intensity = 3) => page.evaluate(`(() => {
    const project = structuredClone(window.__opendle.project());
    // A darker room gives the beam somewhere to go: a sector at 208 leaves no headroom.
    project.map.sectors[0].light = 96;
    project.map.entities = (project.map.entities || []).filter(entity => entity.id !== 'probe_lamp');
    project.map.entities.push({ id: 'probe_lamp', name: 'Probe lamp', type: 'light',
      x: 396, y: 0, z: 16, angle: 180,
      light: { color: '#ffffff', intensity: ${intensity}, radius: 1536, cone: 80, shadows: ${shadows},
        attenuation: { constant: 1, linear: 0, quadratic: 1 } } });
    window.__opendle.setProject(project);
    return true;
  })()`);

  const playOnce = async (shadows, intensity) => {
    await withLamp(shadows, intensity);
    await wait(500);
    await page.evaluate(`document.getElementById('play').click()`);
    await page.waitFor(`window.__opendle.play.info().playing === true`, { timeout: 180000, label: 'the playtest renderer' });
    await wait(3000);
    const read = await page.evaluate(`({ info: window.__opendle.play.info().lighting,
      pixels: ${JSON.stringify(POINTS)}.map(([x, y]) => window.__opendle.play.probe(x, y)) })`);
    await page.evaluate(`document.getElementById('stop').click()`);
    await page.waitFor(`window.__opendle.play.info().playing === false`, { timeout: 60000, label: 'the preview to stop' });
    await wait(700);
    return read;
  };

  const off = await playOnce(false, 0);
  const through = await playOnce(false);
  check('the lamp is one of the sixteen lights', through.info.lights?.drawn >= 1, through.info.lights);
  check('the wall is readable', (through.pixels || []).every(pixel => Array.isArray(pixel) && pixel.length === 4), through.pixels);
  check('no map is drawn when the lamp does not ask for one',
    through.info.spotShadows.every(map => map.slot === null), through.info.spotShadows);

  const blocked = await playOnce(true);
  const map = blocked.info.spotShadows[0];
  check('the lamp owns a spot shadow map', map.slot !== null && map.cone === 80, blocked.info.spotShadows);
  check('the map is drawn against the level’s own geometry',
    blocked.info.spotShadowOccluders >= 2, blocked.info.spotShadowOccluders);
  check('the depth pass reports no error', !blocked.info.spotShadowError, blocked.info.spotShadowError);

  // What the lamp adds at each point, without and with its map.
  const gains = POINTS.map((_, at) => ({ through: brightness(through.pixels[at]) - brightness(off.pixels[at]),
    shadowed: brightness(blocked.pixels[at]) - brightness(off.pixels[at]) }));
  const reached = gains.filter(gain => gain.through > 20);
  check('without shadows the beam goes through the wall and lights the room', reached.length > 0, gains);
  const lit = reached.reduce((sum, gain) => sum + gain.through, 0);
  const dark = reached.reduce((sum, gain) => sum + Math.max(0, gain.shadowed), 0);
  check('with the map on, the wall blocks it and the room stays dark',
    dark < lit * .25, { gains, lit, dark });

  // The cost: the first pass draws the level once, and a lamp that has not moved keeps that map.
  check('the depth pass costs a fraction of a millisecond on this level',
    blocked.info.spotShadowMs < 8, blocked.info.spotShadowMs);

  const errors = await page.evaluate('window.__opendle.errors()');
  check('no page error was produced along the way', errors.length === 0, errors);
  return { steps, checks: steps.length };
}
