import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { LIGHT_DEFAULTS, MAX_AUTHORED_LIGHTS, MAX_DRAWN_LIGHTS, attenuationAt, attenuationCoefficients,
  lightDirection, lightEmittance, lightPosition, lightSettings, coneFactor, fadeLight, fadeFactor, selectLights,
  lightIllumination,
  UNITS_PER_METRE } from '../shared/dynamic-lights.js';

const near = (a, b, tolerance = 1e-4) => Math.abs(a - b) <= tolerance;

test('a light reaches its full strength at the lamp and exactly zero at its radius', () => {
  const light = lightSettings({ radius: 192 });
  assert.ok(near(attenuationAt(light, 0), 1), String(attenuationAt(light, 0)));
  assert.equal(attenuationAt(light, 192), 0, 'the radius is where the light stops');
  assert.equal(attenuationAt(light, 500), 0, 'and it never comes back past it');
  const half = attenuationAt(light, 96);
  assert.ok(half > .1 && half < .5, `half way is dimmer but not dark: ${half}`);
  // Monotonic: a light cannot get brighter as you walk away from it.
  let previous = Infinity;
  for (let distance = 0; distance <= 192; distance += 8) {
    const value = attenuationAt(light, distance);
    assert.ok(value <= previous + 1e-9, `attenuation rose at ${distance}`);
    previous = value;
  }
});

test('attenuation is evaluated in metres, so a Doom-unit lamp keeps a usable falloff', () => {
  const light = lightSettings({ radius: 64 });
  // The derived falloff zeroes it at one metre, which is 64 map units.
  assert.equal(attenuationAt(light, 64), 0);
  assert.ok(attenuationAt(light, 32) > .2);
  const coefficients = attenuationCoefficients(light);
  assert.ok(near(coefficients.falloff, 1 / (1 * (1 + 1))), String(coefficients.falloff));
});

test('the authored attenuation terms change the shape, and intensity scales it', () => {
  const linear = lightSettings({ radius: 192, attenuation: { constant: 1, linear: 4, quadratic: 0 } });
  const quadratic = lightSettings({ radius: 192, attenuation: { constant: 1, linear: 0, quadratic: 1 } });
  assert.ok(attenuationAt(linear, 96) !== attenuationAt(quadratic, 96));
  const bright = lightSettings({ radius: 192, intensity: 3 });
  assert.ok(near(attenuationAt(bright, 48), attenuationAt(lightSettings({ radius: 192 }), 48) * 3, 1e-3));
  assert.equal(attenuationAt(lightSettings({ intensity: 0 }), 10), 0, 'a zero-intensity lamp lights nothing');
});

test('a narrow cone turns the lamp into a spotlight with a soft edge', () => {
  const spot = lightSettings({ cone: 45 });
  const wide = lightSettings({ cone: 180 });
  assert.equal(coneFactor(wide, 0), 1, 'a point light has no cone');
  assert.equal(coneFactor(spot, 1), 1);
  const edge = Math.cos(45 * Math.PI / 180);
  assert.equal(coneFactor(spot, edge), 0, 'the rim is where the cone ends');
  assert.equal(coneFactor(spot, 0), 0);
  const middle = coneFactor(spot, (1 + edge) / 2);
  assert.ok(middle > 0 && middle < 1, `between is partial, not a hard cut: ${middle}`);
});

test('defaults are the ones the inspector and the shader assume', () => {
  const settings = lightSettings(undefined);
  assert.equal(settings.color, LIGHT_DEFAULTS.color);
  assert.equal(settings.radius, LIGHT_DEFAULTS.radius);
  assert.equal(settings.cone, 180);
  assert.deepEqual(settings.attenuation, { constant: 1, linear: 0, quadratic: 1 });
  assert.equal(lightSettings({ radius: -4 }).radius, 1, 'a nonsense radius is clamped, not trusted');
  assert.equal(lightSettings({ cone: 900 }).cone, 180);
  assert.equal(lightSettings({ intensity: 99 }).intensity, 10);
});

test('light placement matches the renderer: authored height wins, else floor plus elevation', () => {
  assert.deepEqual(lightPosition({ x: 10, y: 20, elevation: 32 }, 0), { x: 10, y: 80, z: 20 });
  assert.deepEqual(lightPosition({ x: 0, y: 0, z: 100, elevation: 32 }, 0), { x: 0, y: 148, z: 0 });
  const east = lightDirection({ angle: 90 });
  assert.ok(near(east.x, 0, 1e-9) && near(east.z, 1) && east.y === 0, JSON.stringify(east));
});

test('a tilted light aims where the pitch says, the same way the camera does', () => {
  const level = lightDirection({ angle: 0, modelTilt: { pitch: 0, roll: 0 } });
  assert.ok(near(level.x, 1) && near(level.y, 0) && near(level.z, 0), JSON.stringify(level));
  const up = lightDirection({ angle: 0, modelTilt: { pitch: 60, roll: 0 } });
  assert.ok(near(up.x, .5) && near(up.y, Math.sin(Math.PI / 3)) && near(up.z, 0), JSON.stringify(up));
  const down = lightDirection({ angle: 0, pitch: -90 });
  assert.ok(near(down.y, -1) && near(down.x, 0, 1e-6), 'straight down is a beam, not a fold-back: ' + JSON.stringify(down));
  // Past vertical the yaw would fold back on itself, so the tilt stops at it.
  const over = lightDirection({ angle: 0, pitch: 200 });
  assert.ok(near(over.y, 1), JSON.stringify(over));
});

test('importance ranks a bright near light above a dim far one, and the budget keeps the top few', () => {
  const lights = [];
  for (let index = 0; index < 30; index++) {
    lights.push({ id: `light_${index}`, position: { x: index * 40, y: 0, z: 0 },
      settings: lightSettings({ radius: 800, intensity: 1 + index / 10 }) });
  }
  const selected = selectLights(lights, { observer: { x: 0, y: 0, z: 0 } });
  assert.equal(selected.length, MAX_DRAWN_LIGHTS);
  for (let index = 1; index < selected.length; index++)
    assert.ok(selected[index - 1].importance >= selected[index].importance, 'sorted by importance');
  assert.ok(selected[0].importance > selected.at(-1).importance);

  // A light nobody can reach is never even considered, which is the cheapest saving of all.
  const far = [{ id: 'far', position: { x: 100000, y: 0, z: 0 }, settings: lightSettings({ radius: 64 }) }];
  assert.deepEqual(selectLights(far, { observer: { x: 0, y: 0, z: 0 } }), []);
  // And the frustum test is respected when the caller has one.
  const hidden = selectLights([{ id: 'a', position: { x: 10, y: 0, z: 0 }, settings: lightSettings({ radius: 400 }) }],
    { observer: { x: 0, y: 0, z: 0 }, isVisible: () => false });
  assert.deepEqual(hidden, []);
});

test('a light fades in and out instead of popping when the selection changes', () => {
  let state = { test: 0, energy: 0 };
  const rise = [];
  for (let frame = 0; frame < 30; frame++) { state = fadeLight(state, 1, 1 / 60); rise.push(fadeFactor(state)); }
  assert.ok(rise[0] < .02, 'the first frame is barely lit');
  assert.ok(rise.every((value, index) => index === 0 || value >= rise[index - 1] - 1e-9), 'monotonic rise');
  assert.ok(fadeFactor(state) > .1 && fadeFactor(state) < 1, 'and it is still on its way after half a second');
  for (let frame = 0; frame < 240; frame++) state = fadeLight(state, 1, 1 / 60);
  assert.ok(fadeFactor(state) > .95, 'settles at full strength');

  let leaving = state;
  const decay = [];
  for (let frame = 0; frame < 30; frame++) { leaving = fadeLight(leaving, 0, 1 / 60); decay.push(fadeFactor(leaving)); }
  assert.ok(decay.every((value, index) => index === 0 || value <= decay[index - 1] + 1e-9), 'monotonic decay');
  assert.ok(decay.at(-1) < decay[0], 'a light that leaves the selection dims');
  for (let frame = 0; frame < 600; frame++) leaving = fadeLight(leaving, 0, 1 / 60);
  assert.equal(fadeFactor(leaving), 0, 'and eventually costs nothing');
});

test('the emittance compares colours by their average channel, like X-Ray', () => {
  assert.equal(lightEmittance(lightSettings({ color: '#ffffff', intensity: 2 })), 2);
  assert.ok(lightEmittance(lightSettings({ color: '#ff0000', intensity: 1 })) < .4);
  assert.equal(UNITS_PER_METRE, 64, 'the project states 64 map units to the metre');
});

test('a project accepts many lights but keeps the drawn budget small', () => {
  const project = createProject();
  assert.ok(MAX_AUTHORED_LIGHTS > MAX_DRAWN_LIGHTS);
  for (let index = 0; index < MAX_AUTHORED_LIGHTS; index++) {
    project.map.entities.push({ id: `lamp_${index}`, name: `Lamp ${index}`, type: 'light', x: index, y: 0, angle: 0,
      light: { color: '#ffddaa', intensity: 1, radius: 200 } });
  }
  validateProject(project);
  project.map.entities.push({ id: 'one_too_many', name: 'Extra', type: 'light', x: 0, y: 0, angle: 0,
    light: { color: '#ffddaa', intensity: 1, radius: 200 } });
  assert.throws(() => validateProject(project), /64 dynamic lights/);
});

test('light records are validated: cone, shadows and attenuation terms', () => {
  const project = createProject();
  project.map.entities.push({ id: 'spot', name: 'Spot', type: 'light', x: 0, y: 0, angle: 0,
    light: { color: '#ffddaa', intensity: 2, radius: 300, cone: 40, shadows: false,
      attenuation: { constant: 1, linear: 0, quadratic: 1 } } });
  validateProject(project);
  for (const bad of [{ cone: 0 }, { cone: 400 }, { shadows: 'yes' }, { attenuation: { quadratic: -1 } }]) {
    const next = createProject();
    next.map.entities.push({ id: 'spot', name: 'Spot', type: 'light', x: 0, y: 0, angle: 0,
      light: { color: '#ffddaa', intensity: 1, radius: 200, ...bad } });
    assert.throws(() => validateProject(next), /Light|light/, JSON.stringify(bad));
  }
});

test('a picture inside the beam is lit and a picture outside it is not', () => {
  const settings = lightSettings({ color: '#ffffff', intensity: 2, radius: 640, cone: 30 });
  const lamp = { settings, position: { x: 0, y: 0, z: 0 }, direction: { x: 1, y: 0, z: 0 },
    colour: { r: 2, g: 2, b: 2 }, factor: 1 };
  // Straight down the beam, and behind the lamp: the cone is what a point light would not have.
  const ahead = lightIllumination(lamp, { x: 100, y: 0, z: 0 });
  assert.ok(ahead && ahead.red > 0, 'a point 100 units down the beam is lit');
  assert.equal(lightIllumination(lamp, { x: -100, y: 0, z: 0 }), null, 'and one behind the lamp is not');
  assert.equal(lightIllumination(lamp, { x: 0, y: 0, z: 100 }), null, 'nor one to its side');
  // A cone reaches less far than a bare attenuation curve of the same lamp.
  const point = { ...lamp, settings: lightSettings({ color: '#ffffff', intensity: 2, radius: 640 }) };
  assert.ok(lightIllumination(point, { x: 0, y: 0, z: 100 }).red > 0, 'a point light lights its side');
  // Fading a lamp out fades what it contributes, and the brightness falls with distance.
  const near = lightIllumination(lamp, { x: 64, y: 0, z: 0 }).red;
  const far = lightIllumination(lamp, { x: 384, y: 0, z: 0 }).red;
  assert.ok(near > far && far > 0, `${near} > ${far}`);
  assert.ok(near <= 1 + 1e-9, 'and the contribution is the colour scaled by the curve');
  assert.ok(lightIllumination({ ...lamp, factor: 0 }, { x: 64, y: 0, z: 0 }) === null, 'a faded-out lamp contributes nothing');
});
