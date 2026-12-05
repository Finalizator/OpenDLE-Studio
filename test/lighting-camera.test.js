import test from 'node:test';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { LIGHTING_DEFAULTS, LIGHTING_MODES, normalizeLighting, sunDirection, surfaceLighting, lightingSummary } from '../shared/lighting.js';
import { cameraSettings, cameraVerticalFov, clipPlanes, orthogonalExtent, cameraSeesLayer, cameraSummary,
  CAMERA_PROJECTIONS, CAMERA_KEEP_ASPECT } from '../shared/camera-settings.js';
import { applyTool, toolDefinitions } from '../server/tools.js';
import { readInstanceProperty } from '../shared/instance-properties.js';

const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;

test('lighting defaults are off, so a project that never touches them renders as before', () => {
  const settings = normalizeLighting(undefined);
  assert.equal(settings.mode, 'none');
  assert.equal(settings.ambient.intensity, 0);
  assert.equal(settings.sky.intensity, 0);
  assert.equal(settings.indirect, 0);
  assert.equal(settings.sun.enabled, false);
  assert.equal(settings.exposure, 1);
  assert.deepEqual(surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, surfaceLight: 1, lighting: undefined }).colour,
    [0, 0, 0], 'an untouched setting adds a black nothing');
  assert.equal(lightingSummary(undefined), 'Sector light only');
});

test('the sun direction points at the sun, in the same space the sky disc is drawn in', () => {
  assert.deepEqual(sunDirection({ azimuth: 0, elevation: 0 }), { x: 1, y: 0, z: 0 });
  const up = sunDirection({ azimuth: 135, elevation: 90 });
  assert.ok(near(up.y, 1) && near(up.x, 0, 1e-9));
  const horizontal = sunDirection({ azimuth: 90, elevation: 0 });
  assert.ok(near(horizontal.z, 1) && near(horizontal.x, 0, 1e-9));
  const lower = sunDirection({ azimuth: 135, elevation: -30 });
  assert.ok(lower.y < 0, 'a sun below the horizon shines upwards, which the shading then refuses');
});

test('sun, ambient and sky fill add only the surfaces that face them', () => {
  const sunUp = { mode: 'ambient', sun: { enabled: true, elevation: 90, intensity: 1, color: '#ffffff' } };
  const up = surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, lighting: sunUp });
  const down = surfaceLighting({ normal: { x: 0, y: -1, z: 0 }, lighting: sunUp });
  assert.deepEqual(up.colour, [1, 1, 1]);
  assert.deepEqual(down.colour, [0, 0, 0], 'the underside of a floor is not lit by a sun overhead');

  const sky = { mode: 'ambient', sky: { color: '#ffffff', ground: '#000000', intensity: 1 } };
  assert.ok(surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, lighting: sky }).colour[0] > .9, 'up keeps the sky colour');
  assert.ok(surfaceLighting({ normal: { x: 0, y: -1, z: 0 }, lighting: sky }).colour[0] < .1, 'down keeps the ground colour');
  assert.ok(near(surfaceLighting({ normal: { x: 0, y: 0, z: 1 }, lighting: sky }).colour[0], .5, .01), 'and sideways is halfway');
});

test('the indirect bounce scales with the sector light, which is the point of it', () => {
  const lighting = { mode: 'bounce', indirect: .5, ambient: { color: '#ffffff', intensity: 0 } };
  const dark = surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, surfaceLight: 0, lighting }).colour[0];
  const bright = surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, surfaceLight: 1, lighting }).colour[0];
  assert.equal(dark, 0, 'a black sector lights nothing back');
  assert.ok(near(bright, .5, .01), 'a full-bright sector adds half a unit at 0.5 bounce');
  const ambientMode = surfaceLighting({ normal: { x: 0, y: 1, z: 0 }, surfaceLight: 1,
    lighting: { ...lighting, mode: 'ambient' } }).colour[0];
  assert.equal(ambientMode, 0, 'ambient mode does not bounce');
});

test('lighting settings are clamped, never trusted', () => {
  const clamped = normalizeLighting({ mode: 'nonsense', ambient: { color: 'red', intensity: 99 },
    sky: { intensity: -5 }, indirect: 10, exposure: 0, sun: { elevation: 400, intensity: 1e9 } });
  assert.equal(clamped.mode, 'none');
  assert.equal(clamped.ambient.color, LIGHTING_DEFAULTS.ambient.color);
  assert.equal(clamped.ambient.intensity, 8);
  assert.equal(clamped.sky.intensity, 0);
  assert.equal(clamped.indirect, 2);
  assert.equal(clamped.exposure, .1);
  assert.equal(clamped.sun.elevation, 90);
  assert.equal(clamped.sun.intensity, 8);
});

test('a project validates only sane lighting and refuses nonsense', () => {
  const project = createProject();
  validateProject(project, {});
  project.environment.lighting = { mode: 'bounce', indirect: 1, ambient: { color: '#203040', intensity: 2 },
    sun: { enabled: true, azimuth: 200, elevation: 25, color: '#ffddaa', intensity: 3, shadows: true } };
  validateProject(project);
  for (const bad of [{ mode: 'bounce', indirect: 9 }, { mode: 'glow' },
    { sun: { color: 'orange' } }, { ambient: { intensity: -1 } }, { exposure: 50 }]) {
    const next = structuredClone(project);
    next.environment.lighting = bad;
    assert.throws(() => validateProject(next), /Lighting|Sun/, JSON.stringify(bad));
  }
});

test('godot-style camera settings fill in defaults and respect the authored ones', () => {
  const defaults = cameraSettings({});
  assert.equal(defaults.projection, 'perspective');
  assert.equal(defaults.near, 4);
  assert.equal(defaults.far, 32768);
  assert.equal(defaults.keepAspect, 'height');
  assert.equal(defaults.exposure, 1);
  assert.deepEqual(defaults.cullLayers, []);
  const authored = cameraSettings({ cameraProjection: 'orthogonal', cameraSize: 640, cameraNear: 1,
    cameraFar: 9000, cameraKeepAspect: 'width', cameraExposure: 2, cameraRoll: 15, cameraCullLayers: ['sky', 'floor'] });
  assert.equal(authored.projection, 'orthogonal');
  assert.equal(authored.size, 640);
  assert.deepEqual(authored.cullLayers, ['sky', 'floor']);
  // A far plane before the near plane is corrected rather than inverting the projection.
  const inverted = cameraSettings({ cameraNear: 500, cameraFar: 10 });
  assert.ok(inverted.far > inverted.near);
  assert.equal(clipPlanes(inverted).far, inverted.far);
});

test('keep-aspect decides which axis the field of view names', () => {
  const height = cameraSettings({ cameraFov: 90, cameraKeepAspect: 'height' });
  assert.equal(cameraVerticalFov(height, 2), 90, 'keeping the height leaves the vertical angle alone');
  const width = cameraSettings({ cameraFov: 90, cameraKeepAspect: 'width' });
  const vertical = cameraVerticalFov(width, 2);
  // tan(h/2) / aspect = tan(45)/2 = 0.5 → 2*atan(0.5) ≈ 53.13°
  assert.ok(Math.abs(vertical - 53.130102) < .001, String(vertical));
});

test('an orthogonal projection spans the authored size on its kept axis', () => {
  const height = cameraSettings({ cameraProjection: 'orthogonal', cameraKeepAspect: 'height', cameraSize: 600 });
  assert.deepEqual(orthogonalExtent(height, 2), { halfWidth: 600, halfHeight: 300 });
  const width = cameraSettings({ cameraProjection: 'orthogonal', cameraKeepAspect: 'width', cameraSize: 600 });
  assert.deepEqual(orthogonalExtent(width, 2), { halfWidth: 300, halfHeight: 150 });
});

test('a camera cull list only hides layers it names; an empty list draws everything', () => {
  const every = cameraSettings({});
  assert.equal(cameraSeesLayer(every, 'default'), true);
  assert.equal(cameraSeesLayer(every, 'anything'), true);
  const only = cameraSettings({ cameraCullLayers: ['sky'] });
  assert.equal(cameraSeesLayer(only, 'sky'), true);
  assert.equal(cameraSeesLayer(only, 'default'), false);
  assert.match(cameraSummary({ cameraProjection: 'orthogonal', cameraSize: 512, cameraActive: true }), /orthogonal 512.*current/);
});

test('the camera fields exist in the property vocabulary and on a project', () => {
  const project = createProject();
  project.map.entities.push({ id: 'cam', name: 'Intro', type: 'camera', x: 0, y: 0, angle: 0,
    cameraProjection: 'orthogonal', cameraSize: 700, cameraNear: 2, cameraFar: 5000, cameraExposure: 1.5 });
  validateProject(project);
  const camera = project.map.entities.at(-1);
  assert.equal(readInstanceProperty(project, null, camera, 'cameraSize'), 700);
  assert.equal(readInstanceProperty(project, null, camera, 'cameraProjection'), 'orthogonal');
  assert.equal(readInstanceProperty(project, null, camera, 'cameraNear'), 2);
  const broken = structuredClone(project);
  broken.map.entities.at(-1).cameraFar = 1;
  assert.throws(() => validateProject(broken), /far plane/);
  const badProjection = structuredClone(project);
  badProjection.map.entities.at(-1).cameraProjection = 'isometric';
  assert.throws(() => validateProject(badProjection), /projection/);
});

test('the lighting tool writes a normalised record and reports what it did', () => {
  const project = createProject();
  const result = applyTool(project, 'environment_set_lighting', { mode: 'bounce', indirect: 1.25,
    ambient: { intensity: 1 }, sun: { enabled: true, azimuth: 90, elevation: 10 } });
  assert.equal(result.changed, true);
  assert.equal(result.project.environment.lighting.mode, 'bounce');
  assert.equal(result.project.environment.lighting.indirect, 1.25);
  assert.equal(result.project.environment.lighting.ambient.intensity, 1);
  assert.equal(result.project.environment.lighting.ambient.color, LIGHTING_DEFAULTS.ambient.color, 'untouched fields keep their values');
  assert.equal(result.project.environment.lighting.sun.enabled, true);
  assert.match(result.report.summary, /bounce 1.25/);
  // A second call only changes what it names.
  const second = applyTool(result.project, 'environment_set_lighting', { sun: { intensity: 0 } });
  assert.equal(second.project.environment.lighting.indirect, 1.25);
  assert.equal(second.project.environment.lighting.sun.intensity, 0);
  assert.ok(toolDefinitions.some(tool => tool.name === 'environment_set_lighting'));
});

test('the camera tool configures one camera and keeps a single current view', () => {
  let project = applyTool(createProject(), 'map_add_entity', { type: 'camera', name: 'Intro', x: 0, y: 0 }).project;
  project = applyTool(project, 'map_add_entity', { type: 'camera', name: 'Chase', x: 64, y: 0 }).project;
  const result = applyTool(project, 'camera_update', { camera: 'Intro', projection: 'orthogonal', size: 800,
    keepAspect: 'width', current: true, cullLayers: ['default'] });
  assert.equal(result.changed, true);
  const intro = result.project.map.entities.find(entity => entity.name === 'Intro');
  assert.equal(intro.cameraProjection, 'orthogonal');
  assert.equal(intro.cameraSize, 800);
  assert.equal(intro.cameraActive, true);
  assert.deepEqual(intro.cameraCullLayers, ['default']);
  const chase = applyTool(result.project, 'camera_update', { camera: 'Chase', current: true, fov: 60 });
  assert.equal(chase.project.map.entities.find(entity => entity.name === 'Chase').cameraActive, true);
  assert.equal(chase.project.map.entities.find(entity => entity.name === 'Intro').cameraActive, undefined,
    'only one camera is current');
  assert.throws(() => applyTool(project, 'camera_update', { camera: 'Nope', fov: 60 }), /Unknown camera/);
  assert.throws(() => applyTool(project, 'camera_update', { camera: 'Intro', near: 500, far: 100 }), /far plane/);
});

test('every lighting mode and projection the tools accept is one the renderer knows', () => {
  assert.deepEqual([...LIGHTING_MODES], ['none', 'ambient', 'bounce']);
  assert.deepEqual([...CAMERA_PROJECTIONS], ['perspective', 'orthogonal']);
  assert.deepEqual([...CAMERA_KEEP_ASPECT], ['width', 'height']);
});
