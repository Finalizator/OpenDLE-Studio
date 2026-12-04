import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createProject, validateProject } from '../shared/project.js';
import { createRuntime, stepRuntime } from '../shared/runtime.js';
import {
  AREA_SHAPES, DEFAULT_AREA, PLAYER_CYLINDER, ZONE_AREA, areaBounds, areaContains, areaEntered, areaSpec, areaVolume,
  areaYaw, overlayVolumes, physicsVolume, suggestedArea,
} from '../shared/areas.js';
import { captureScene, instantiateScene, sceneOrigin, MAX_SCENE_ENTITIES } from '../shared/scenes.js';

const SPHERE = { shape: 'sphere', width: 64, height: 64, depth: 64, radius: 96 };
const BOX = { shape: 'box', width: 128, height: 96, depth: 64, radius: 32 };
const CAPSULE = { shape: 'capsule', width: 32, height: 160, depth: 32, radius: 32 };

test('curved interaction areas exclude the empty corners around their rounded caps', () => {
  for (const shape of ['sphere', 'capsule']) {
    const project = createProject();
    const entity = project.map.entities[1];
    entity.area = { shape, radius: 64, width: 128, depth: 128, height: shape === 'sphere' ? 128 : 192 };
    project.map.sectors[0].ceilingHeight = 512;
    project.events = [{ id: 'inside', enabled: true, once: false,
      condition: { type: 'playerInArea', entityId: entity.id },
      actions: [{ type: 'setVariable', variable: 'score', value: 17 }] }];
    validateProject(project);
    const volume = areaVolume(entity, 0), top = volume.center.z + volume.half.height;
    assert.equal(areaContains(volume, { x: entity.x + 64 + PLAYER_CYLINDER.radius - 1, y: entity.y,
      z: top + PLAYER_CYLINDER.halfHeight - 1 }), false, `${shape} must not behave like its bounding cylinder`);
    assert.equal(areaContains(volume, { x: entity.x + 64 + PLAYER_CYLINDER.radius - 1,
      y: entity.y, z: volume.center.z }), true, `${shape} still includes its equator`);
    const state = createRuntime(project);
    Object.assign(state.player, { x: entity.x + 64 + PLAYER_CYLINDER.radius - 1, y: entity.y, z: top - 1 });
    stepRuntime(project, state, .01, new Set());
    assert.equal(state.variables.score, 0, `${shape} does not fire the area rule outside its cap`);
    state.player.z = volume.center.z - PLAYER_CYLINDER.halfHeight;
    stepRuntime(project, state, .01, new Set());
    assert.equal(state.variables.score, 17, `${shape} fires the same rule beside its equator`);
  }
});
const player = (x, y, z = 0) => ({ x, y, z });

test('interaction areas normalise their shape and sizes', () => {
  assert.deepEqual(AREA_SHAPES, ['box', 'sphere', 'capsule']);
  assert.equal(areaSpec(undefined), null);
  assert.deepEqual(areaSpec({ shape: 'sphere', radius: 40 }), { shape: 'sphere', width: DEFAULT_AREA.width, height: DEFAULT_AREA.height, depth: DEFAULT_AREA.depth, radius: 40 });
  assert.deepEqual(areaSpec({ shape: 'blob', width: -4 }).shape, 'box');
  assert.equal(areaSpec({ shape: 'box', width: -4 }).width, DEFAULT_AREA.width);
  assert.deepEqual(suggestedArea({}), DEFAULT_AREA);
  assert.deepEqual(suggestedArea({ physics: { body: 'dynamic', shape: 'ball', width: 8, height: 16, depth: 8, radius: 8 } }),
    { shape: 'sphere', width: 8, height: 16, depth: 8, radius: 8 });
});

test('area volumes sit on the sector floor like colliders do', () => {
  const entity = { x: 100, y: -40, angle: 0, elevation: 24, area: BOX };
  const volume = areaVolume(entity, 64);
  assert.deepEqual(volume.center, { x: 100, y: -40, z: 64 + 24 + 48 });
  assert.deepEqual(volume.half, { width: 64, depth: 32, height: 48 });
  assert.deepEqual(areaBounds(volume), { min: { x: 36, y: -72, z: 88 }, max: { x: 164, y: -8, z: 184 } });
  assert.equal(areaVolume({ x: 0, y: 0 }, 0), null);
  // A turned volume is drawn, outlined and tested in its own frame: one turn for all three, or a
  // zone ends up selected by a box that is not the box the rule tests.
  assert.equal(areaYaw({ angle: 90 }), -Math.PI / 2);
  assert.equal(areaYaw({ angle: -45 }), Math.PI / 4);
  assert.equal(areaYaw({}), 0);
  assert.equal(areaYaw(undefined), 0);
  // A sphere is centred on its radius, a capsule on half its height.
  assert.deepEqual(areaVolume({ x: 0, y: 0, area: SPHERE }, 0).center.z, 96);
  assert.deepEqual(areaVolume({ x: 0, y: 0, area: CAPSULE }, 0).center.z, 80);
  const physics = physicsVolume({ x: 0, y: 0, physics: { body: 'dynamic', shape: 'ball', width: 24, height: 24, depth: 24, radius: 12 } }, 0);
  assert.deepEqual(physics.center.z, 12);
  assert.equal(physicsVolume({ x: 0, y: 0, physics: { body: 'none' } }, 0), null);
});

test('overlays describe the volumes the 3D view draws', () => {
  const entities = [
    { id: 'player', type: 'player', name: 'Player', x: 0, y: 0 },
    { id: 'crate', type: 'decoration', name: 'Crate', x: 64, y: 0, area: SPHERE, physics: { body: 'fixed', shape: 'box', width: 32, height: 32, depth: 32 } },
    { id: 'plain', type: 'decoration', name: 'Plain', x: 128, y: 0 },
  ];
  const floor = () => 16;
  assert.deepEqual(overlayVolumes(entities, {}, floor), []);
  const areas = overlayVolumes(entities, { areas: true }, floor);
  assert.deepEqual(areas.map(plan => [plan.kind, plan.id, plan.shape]), [['area', 'crate', 'sphere']]);
  const physics = overlayVolumes(entities, { physics: true, player: true }, floor);
  // The player capsule shows where an interaction area has to be to catch it.
  assert.deepEqual(physics.map(plan => [plan.kind, plan.id]), [['player', 'player'], ['physics', 'crate']]);
  assert.deepEqual(physics[0].center, { x: 0, y: 0, z: 16 + PLAYER_CYLINDER.halfHeight });
  assert.deepEqual(physics[0].half, { width: 12, depth: 12, height: PLAYER_CYLINDER.halfHeight });
  assert.deepEqual(overlayVolumes(entities, { areas: true, physics: true, player: true }, floor, 'crate').map(plan => plan.selected),
    [false, true, true]);
});

test('the area test reacts to the player body, not a single point', () => {
  const volume = areaVolume({ x: 0, y: 0, area: BOX }, 0);
  const centre = PLAYER_CYLINDER.halfHeight;
  assert.equal(areaContains(volume, player(0, 0, centre)), true);
  // Standing at the edge plus the player's own radius still counts.
  assert.equal(areaContains(volume, player(64 + 11, 0, centre)), true);
  assert.equal(areaContains(volume, player(64 + 13, 0, centre)), false);
  assert.equal(areaContains(volume, player(0, 0, 200)), false);
  const sphere = areaVolume({ x: 0, y: 0, area: SPHERE }, 0);
  assert.equal(areaContains(sphere, player(96 + 11, 0, 96)), true);
  assert.equal(areaContains(sphere, player(96 + 13, 0, 96)), false);
  assert.equal(areaContains(sphere, player(0, 0, 96 + 96 + 29)), false);
  // A capsule reaches high above its base but no wider than its radius.
  const capsule = areaVolume({ x: 0, y: 0, area: CAPSULE }, 0);
  assert.equal(areaContains(capsule, player(0, 0, 140)), true);
  assert.equal(areaContains(capsule, player(45, 0, 40)), false);
});

test('entering an area fires once until the player leaves', () => {
  const entries = new Set();
  assert.equal(areaEntered(entries, 'event', true), true);
  assert.equal(areaEntered(entries, 'event', true), false);
  assert.equal(areaEntered(entries, 'event', false), false);
  assert.equal(areaEntered(entries, 'event', true), true);
  assert.equal(areaEntered(entries, 'other', true), true);
});

test('playerInArea and playerEnteredArea drive events from the object area', () => {
  for (const shape of ['box', 'sphere', 'capsule']) {
    const project = createProject();
    const target = project.map.entities.find(entity => entity.type !== 'player');
    target.x = 0; target.y = 0;
    target.area = { ...DEFAULT_AREA, shape, radius: 128, height: 128 };
    project.map.entities.find(entity => entity.type === 'player').x = 0;
    project.map.entities.find(entity => entity.type === 'player').y = 0;
    project.events = [
      { id: 'event_inside', name: 'inside', enabled: true, once: false, condition: { type: 'playerInArea', entityId: target.id },
        conditions: [], actions: [{ type: 'setGameSetting', setting: 'brightness', value: 1.5 }] },
      { id: 'event_entered', name: 'entered', enabled: true, once: false, condition: { type: 'playerEnteredArea', entityId: target.id },
        conditions: [], actions: [{ type: 'setGameSetting', setting: 'brightness', value: 1.2 }] },
    ];
    validateProject(project);
    const state = createRuntime(project);
    stepRuntime(project, state, .016, new Set());
    assert.equal(state.settings.brightness, 1.2, `${shape}: entering sets the entered action`);
    // Move the player far away: the predicate stops but nothing fires again.
    const playerEntity = project.map.entities.find(entity => entity.type === 'player');
    state.player.x = 4000; state.player.y = 4000;
    stepRuntime(project, state, .016, new Set());
    state.settings.brightness = 1;
    state.player.x = 0; state.player.y = 0;
    stepRuntime(project, state, .016, new Set());
    assert.equal(state.settings.brightness, 1.2, `${shape}: re-entering fires again`);
    void playerEntity;
  }
});

test('an area condition on an object without an area is reported, not ignored', () => {
  const project = createProject();
  const target = project.map.entities.find(entity => entity.type !== 'player');
  project.events = [{ id: 'event_area', name: 'area', enabled: true, once: false, condition: { type: 'playerInArea', entityId: target.id },
    conditions: [], actions: [{ type: 'setGameSetting', setting: 'brightness', value: 1.5 }] }];
  const state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, .016, new Set()), /has none/);
});

test('scenes capture objects with their events and place copies with fresh ids', () => {
  const project = createProject();
  const first = project.map.entities.find(entity => entity.type !== 'player');
  const second = { ...first, id: 'second', name: 'Second' };
  project.map.entities.push(second);
  first.x = 100; first.y = 200; first.angle = 0;
  second.x = 300; second.y = 200; second.angle = 90;
  second.modelScale = 2;
  project.events = [
    { id: 'event_a', name: 'toggle', enabled: true, once: true, ownerId: first.id, condition: { type: 'onStart' },
      conditions: [], actions: [{ type: 'setGameSetting', setting: 'muted', value: true }] },
    { id: 'event_other', name: 'other', enabled: true, once: true, ownerId: project.map.entities.find(entity => entity.type === 'player').id,
      condition: { type: 'onStart' }, conditions: [], actions: [] },
  ];
  const scene = captureScene(project, [first.id, second.id], { name: 'Console' });
  assert.equal(scene.name, 'Console');
  assert.deepEqual(sceneOrigin(scene), { x: 200, y: 200 });
  assert.deepEqual(scene.entities.map(entity => [entity.x, entity.y]), [[-100, 0], [100, 0]]);
  assert.deepEqual(scene.events.map(event => event.id), ['event_a']);
  assert.ok(scene.id.startsWith('scene_'));

  project.scenes = [scene];
  validateProject(project);

  const placed = instantiateScene(scene, { x: 500, y: 500, angle: 0, prefix: 'instance_1' });
  assert.deepEqual(placed.entities.map(entity => [entity.id, entity.x, entity.y]), [['instance_1_' + first.id, 400, 500], ['instance_1_' + second.id, 600, 500]]);
  assert.equal(placed.entities[1].angle, 90);
  assert.equal(placed.entities[1].modelScale, 2);
  assert.equal(placed.events[0].ownerId, `instance_1_${first.id}`);
  assert.equal(placed.events[0].id, 'instance_1_event_a');

  // A quarter turn rotates the layout and the objects with it.
  const turned = instantiateScene(scene, { x: 0, y: 0, angle: 90, prefix: 'instance_2' });
  assert.deepEqual(turned.entities.map(entity => [entity.x, entity.y]), [[0, -100], [0, 100]]);
  assert.equal(turned.entities[1].angle, 180);

  project.map.entities.push(...placed.entities);
  project.events.push(...placed.events);
  validateProject(project);
});

test('scenes reject empty capture, the player and oversized captures', () => {
  const project = createProject();
  const player = project.map.entities.find(entity => entity.type === 'player');
  assert.throws(() => captureScene(project, []), /at least one object/);
  assert.throws(() => captureScene(project, [player.id]), /player/);
  assert.throws(() => captureScene(project, ['missing']), /no longer exists/);
  const many = Array.from({ length: MAX_SCENE_ENTITIES + 1 }, (_, index) => ({ ...project.map.entities[1], id: `many_${index}` }));
  project.map.entities.push(...many);
  assert.throws(() => captureScene(project, many.map(entity => entity.id)), /at most/);
});

test('a zone is a volume: an object with no artwork that events can ask about', () => {
  const project = createProject();
  const player = project.map.entities.find(entity => entity.type === 'player');
  // A zone's birth state: the volume is the object, so it is created with one.
  const zone = { id: 'zone_guard', name: 'Guard room', type: 'zone', x: player.x, y: player.y, angle: 0, area: { ...ZONE_AREA } };
  project.map.entities.push(zone);
  validateProject(project);
  assert.equal(zone.spriteAsset, undefined, 'a zone has no artwork to draw');

  project.events = [
    { id: 'event_in_zone', name: 'in zone', enabled: true, once: false, condition: { type: 'playerInZone', zoneId: zone.id },
      conditions: [], actions: [{ type: 'setGameSetting', setting: 'brightness', value: 1.5 }] },
    { id: 'event_entered_zone', name: 'entered zone', enabled: true, once: false, condition: { type: 'playerEnteredZone', zoneId: zone.id },
      conditions: [], actions: [{ type: 'setGameSetting', setting: 'brightness', value: 1.2 }] },
  ];
  validateProject(project);
  const state = createRuntime(project);
  stepRuntime(project, state, .016, new Set());
  assert.equal(state.settings.brightness, 1.2, 'entering fires the entry action');
  state.player.x += 4000;
  stepRuntime(project, state, .016, new Set());
  state.settings.brightness = 1;
  state.player.x -= 4000;
  stepRuntime(project, state, .016, new Set());
  assert.equal(state.settings.brightness, 1.2, 'leaving and re-entering fires again');
});

test('a zone condition names a zone, and says so when it cannot', () => {
  const project = createProject();
  const player = project.map.entities.find(entity => entity.type === 'player');
  project.map.entities.push({ id: 'zone_a', name: 'Zone A', type: 'zone', x: player.x, y: player.y, angle: 0, area: { ...ZONE_AREA } });
  project.events = [{ id: 'missing', name: 'missing zone', enabled: true, once: false, condition: { type: 'playerInZone', zoneId: 'zone_gone' },
    conditions: [], actions: [] }];
  assert.throws(() => validateProject(project), /existing zone/);
  let state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, .016, new Set()), /no longer exists/);

  // Pointing a zone rule at an ordinary object is a mistake worth reporting, not a silent false.
  project.events[0].condition = { type: 'playerInZone', zoneId: project.map.entities[1].id };
  project.events[0].name = 'not a zone';
  assert.throws(() => validateProject(project), /existing zone/);
  state = createRuntime(project);
  assert.throws(() => stepRuntime(project, state, .016, new Set()), /is a pickup/);
});

test('the zone conditions are offered as a zone picker, not a list of every object', () => {
  const engine = readFileSync(new URL('../shared/engine-script.js', import.meta.url), 'utf8');
  assert.match(engine, /type: 'playerInZone', label: 'Player: inside a zone', zone: true/);
  assert.match(engine, /type: 'playerEnteredZone', label: 'Player: entered a zone', zone: true/);
  // The field builder lives in shared/ now, so the picker is asserted there.
  const fields = readFileSync(new URL('../shared/command-fields.js', import.meta.url), 'utf8');
  assert.match(fields, /definition\.zone \? \[\{ name: 'zoneId', label: 'Zone', options: zones \}\]/);
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /zones: project\.map\.entities\.filter\(entity => entity\.type === 'zone'\)/);
  // The object type exists and is offered where objects are created.
  // The type list lives in a leaf module so the event catalogue can name a type without importing
  // the project; `ENTITY_TYPES` is re-exported from where it has always been.
  assert.match(readFileSync(new URL('../shared/instance-properties.js', import.meta.url), 'utf8'),
    /INSTANCE_TYPES = Object\.freeze\(\[[^\]]*'zone'[^\]]*\]\)/);
  assert.match(readFileSync(new URL('../shared/project.js', import.meta.url), 'utf8'),
    /export const ENTITY_TYPES = INSTANCE_TYPES/);
  assert.match(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /<option>zone<\/option>/);
});

test('a rotated zone catches the player where its outline is drawn', () => {
  const zone = { id: 'z', name: 'Z', type: 'zone', x: 0, y: 0, angle: 0,
    area: { shape: 'box', width: 400, height: 128, depth: 40, radius: 20 } };
  const long = areaVolume(zone, 0);
  // A point just off the long axis falls outside the thin box.
  const offAxis = { x: 0, y: 60, z: 12 };
  assert.equal(areaContains(long, offAxis), false, 'a thin zone does not reach sideways');
  // Turned 90 degrees the same box is thin the other way, so the point is inside and a point
  // along the old long axis is outside.
  zone.angle = 90;
  const turned = areaVolume(zone, 0);
  assert.equal(turned.angle, 90);
  assert.equal(areaContains(turned, offAxis), true, 'the turned zone reaches it');
  assert.equal(areaContains(turned, { x: 150, y: 0, z: 12 }), false, 'and no longer reaches along x');
  // Round shapes on the ground are unaffected by yaw.
  zone.angle = 45;
  zone.area = { shape: 'sphere', width: 64, height: 128, depth: 64, radius: 64 };
  assert.equal(areaContains(areaVolume(zone, 0), { x: 40, y: 40, z: 64 }), true);
  void ZONE_AREA;
});
