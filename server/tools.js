import { z } from 'zod';
import { addRoom, newId, validateProject, ENTITY_TYPES } from '../shared/project.js';
import { ENGINE_ACTIONS, ENGINE_CONDITIONS, installEngineScripts } from '../shared/engine-script.js';
import { installWallWalkDemo } from '../scriptlets/wall-walking.js';
import { eventBranch, removeEventBranch, setEventObjectContext, setEventParent } from '../shared/events.js';
import { installDefaultHUD, hudElement } from '../shared/hud.js';
import { parseHUDCSS } from '../shared/hud-style.js';
import { PLAYER_STATS, WEAPONS, KEYS, AMMO_TYPES } from '../shared/player-state.js';
import { installGameMenu, attachMenuElement } from '../shared/game-menu.js';
import { selectGameLevel } from '../shared/game-levels.js';
import { scriptListing, scriptSummary, collectSpecials, programFor } from '../shared/map-scripts.js';
import { unsupportedSpecials, specialName } from '../shared/line-specials.js';
import { unsupportedActorActions, usedActors } from '../shared/actor-runtime.js';
import { addRamp, bindRampPath, normalizeRamp, syncRampModels } from '../shared/ramp.js';
import { PROFILE_FIELDS, CORNER_STYLES, MAX_PROFILE_VERTICES } from '../shared/ramp-profile.js';
import { cutLevelGeometry, MAX_CUT_POINTS } from '../shared/geometry-cut.js';
import { INSTANCE_PICKABLE_TYPES } from '../shared/instance-properties.js';
import { weaponScriptRules } from '../shared/weapon-script.js';
import { normalizeLighting, lightingSummary, LIGHTING_MODES } from '../shared/lighting.js';
import { CAMERA_PROJECTIONS, CAMERA_KEEP_ASPECT, cameraSettings, cameraSummary } from '../shared/camera-settings.js';
import { catalogEntry, searchToolNames } from './tool-catalog.js';
import { SCRIPT_PATTERNS, applyScriptPattern, patternCatalogue } from './script-patterns.js';
import { retrievePayload } from './payload-compact.js';

const coordinate = z.number().min(-65536).max(65536);
const cutPointShape = z.object({ x: coordinate, y: coordinate, z: z.number().min(-32768).max(32767).optional() });
const rampProfileShape = {
  profile: z.enum(['single', 'ridge', 'custom']).optional(),
  topWidth: z.number().min(0).max(4096).optional(), footWidth: z.number().min(0).max(4096).optional(),
  baseThickness: z.number().min(0).max(4096).optional(),
  edgeStyle: z.enum(CORNER_STYLES).optional(), edgeSize: z.number().min(0).max(4096).optional(),
  toeStyle: z.enum(CORNER_STYLES).optional(), toeSize: z.number().min(0).max(4096).optional(),
  roundSegments: z.number().int().min(1).max(16).optional(),
  vertices: z.array(z.object({ x: z.number().min(-4096).max(4096), z: z.number().min(-4096).max(4096),
    style: z.enum(CORNER_STYLES).optional(), size: z.number().min(0).max(4096).optional() })).min(3).max(MAX_PROFILE_VERTICES).optional(),
};
/** Linedef specials with their Hexen names and whether the runtime performs them. */
function wallSpecials(project) {
  return (project.map.walls || []).filter(wall => wall.special).map(wall => {
    // Binary Doom lines use Doom's numbering; UDMF/Hexen lines use Hexen's.
    const format = wall.specialFormat === 'zdoom' ? 'zdoom' : 'classic';
    return { wall: wall.id, special: wall.special, name: specialName(wall.special, format), format,
      tag: wall.tag || 0, args: wall.args || null, modes: wall.activationModes || ['use'],
      supported: !unsupportedSpecials([wall.special], { format }).length };
  });
}

function scriptSpecials(project) {
  const program = programFor(project);
  return program ? collectSpecials(program) : [];
}

export const toolDefinitions = [
  { name: 'geometry_cut', description: 'Modify actual sector geometry, transactionally. mode cut: a,b must lie exactly on opposite edges/vertices of one sector (no hole crossing). mode shape: sectorId and points (2..128) define a freeform surface outline; closed defaults true and needs 3+ points, false joins two points on the same boundary loop by a bent cut. Concave outlines and enclosed holes work; outlines must not self-intersect or leave the chosen sector. Heights/materials remain unchanged so the new sector can be edited independently. mode stairs/tunnel: a,b define the starting width edge and end defines perpendicular depth, clipped to mapped sectors. Stairs use steps 1..64, startHeight (default a.z) and endHeight (default end.z); each tread advances toward the end height. Tunnel uses endHeight/end.z as floor and clearance as headroom, preserving an overhead slab where the original raised floor is high enough. No overlapping boxes; linedefs are split/welded, textures and tags retained, edited brush portals opened. Existing solid 3D-floor intersections fail explicitly. All points use map coordinates.', shape: {
    mode: z.enum(['cut', 'shape', 'stairs', 'tunnel']), a: cutPointShape.optional(), b: cutPointShape.optional(), end: cutPointShape.optional(),
    sectorId: z.string().min(1).max(80).optional(), points: z.array(cutPointShape).min(2).max(MAX_CUT_POINTS).optional(), closed: z.boolean().optional(),
    steps: z.number().int().min(1).max(64).optional(),
    startHeight: z.number().min(-32768).max(32767).optional(), endHeight: z.number().min(-32768).max(32767).optional(),
    clearance: z.number().min(8).max(4096).optional(),
  } },
  { name: 'paths_set', description: 'Replace layout paths. Each path: id,name,closed,points[{id,x,y,z,curve,handleIn?,handleOut?,steps?}], optional mode (straight/smooth/bezier/sine), softness 0..1, steps 1..256 default face density, sine{amplitude,height,cycles,phase}. Point steps overrides density of its outgoing span. Handles are x/y/z offsets. Linked ramps rebuild automatically; references must remain valid.', shape: {
    paths: z.array(z.record(z.unknown())).max(128),
  } },
  { name: 'ramp_generate', description: 'Create a live surf ramp along a layout path, or rebind/update an existing ramp by id. length is cross-slope run per face, NOT path distance. Profiles: single, ridge, custom. Supports flat tops/feet, beveled/rounded top edges and soft toes. Corner size trims that many map units along each adjacent edge; trims must not overlap. Custom vertices: closed simple polygon [{x,z,style?,size?}], implicitly closed. Exact static mesh collision. Edit paths_set to reshape the spine.', shape: {
    pathId: z.string().min(1).max(80), id: z.string().min(1).max(80).optional(),
    name: z.string().min(1).max(80).optional(), ...rampProfileShape,
    slope: z.number().min(1).max(89).optional(), length: z.number().min(1).max(4096).optional(),
    facing: z.enum(['left', 'right']).optional(),
  } },
  { name: 'ramp_set_profile', description: 'Edit an existing standalone or path ramp cross-section without moving/rebinding it. single/ridge presets support topWidth, footWidth, baseThickness (below spine; defaults to 8 with a foot), edgeStyle/edgeSize for the top, toeStyle/toeSize for slope-to-flat transitions and roundSegments 1..16. profile custom uses 3..32 vertices [{x,z,style?,size?}] in map units, either winding, implicit closure. Vertex styles sharp/bevel/round; size is distance trimmed along adjacent edges. Concave outlines allowed, crossings/collapsed edges/overlapping corner trims rejected transactionally. This changes real mesh faces and collision.', shape: {
    id: z.string().min(1).max(80), ...rampProfileShape,
  } },
  // Reading is paged and compact: a campaign is megabytes, and an assistant that asks for one
  // record should not be handed the whole map. `project_get` stays for a deliberate full read.
  { name: 'project_overview', description: 'Structure and sizes of the active project: title, format, per-type object and event counts, assets by kind, event sheets, world layers, HUD and campaign levels. Start here, then map_query / events_query / assets_query for the records you need.', shape: {} },
  { name: 'map_query', description: 'Page through map records with compact fields and no geometry. kind entity|wall|sector|brush|path; optional type, id, search (case-insensitive name/id text), sectorId, tag, limit (1-50, default 25) and offset. Returns {records, total, offset}, so a large map is read in pages instead of whole.', shape: {
    kind: z.enum(['entity', 'wall', 'sector', 'brush', 'path']),
    type: z.string().max(40).optional(), id: z.string().max(80).optional(), search: z.string().max(80).optional(),
    sectorId: z.string().max(80).optional(), tag: z.number().int().min(0).max(65535).optional(),
    limit: z.number().int().min(1).max(50).default(25), offset: z.number().int().min(0).default(0) } },
  { name: 'events_query', description: 'Page through visual rules with their condition and action types only (no parameter detail beyond the type list). Filter by ownerId, sheetId, groupId or text, then read one rule with events_get before editing it. Returns {records, total, offset}.', shape: {
    ownerId: z.string().max(80).optional(), sheetId: z.string().max(80).optional(), groupId: z.string().max(80).optional(),
    search: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(50).default(25), offset: z.number().int().min(0).default(0) } },
  { name: 'events_get', description: 'Read one visual rule in full by id, including its parameter records, so an edit can be made precisely.', shape: { id: z.string().max(80) } },
  { name: 'events_catalogue', description: 'Search the engine condition/action catalogue: type, label, whether it targets an object, and field names with their kinds. Use it before writing a rule instead of guessing command shapes.', shape: {
    search: z.string().max(60).optional(), kind: z.enum(['condition', 'action']).optional(),
    limit: z.number().int().min(1).max(60).default(20) } },
  { name: 'assets_query', description: 'Page through asset metadata (kind, name, format, dimensions, ids) without the embedded bytes. kind is a real asset kind, "image" for every picture (texture, flat, sky, sprite, weapon) or all; filter further by text. Used to find the ids a visual edit needs.', shape: {
    kind: z.enum(['all', 'image', 'texture', 'flat', 'sky', 'sprite', 'weapon', 'sound', 'music', 'video', 'font', 'model']).default('all'),
    search: z.string().max(80).optional(),
    limit: z.number().int().min(1).max(60).default(30), offset: z.number().int().min(0).default(0) } },
  { name: 'hud_query', description: 'Read the HUD structure: canvas size, scale mode, fonts, animations and elements (id, type, name, binding, parent, anchors) without style or sprite detail.', shape: {} },
  { name: 'project_get', description: 'Read the complete active OpenDLE project.', shape: {} },
  { name: 'game_level_select', description: 'Select an imported game level for editing by its ID. Preserves the current level edits, shared assets and every other level. Read project_get.game.levels first. Does not run or reset gameplay.', shape: { levelId: z.string().min(1).max(80) } },
  { name: 'game_level_set_routes', description: 'Edit campaign entry or a level normal/secret exit destination. null ends the campaign. References must exist. Does not alter maps or visual scripts.', shape: {
    levelId: z.string(), next: z.string().nullable().optional(), secretNext: z.string().nullable().optional(), entry: z.boolean().optional() } },
  { name: 'game_menu_install', description: 'Install editable title/pause/settings HUDs and interface-phase visual rules on a project without game menus. Imported WAD/PK3 menus are installed by their importer; this explicit tool adds the no-artwork fallback. Does not overwrite existing menus. User settings are browser-local, not authored project variables.', shape: {} },
  { name: 'actor_list', description: 'List the actor table this project runs (imported DECORATE/ZScript definitions or built-in classic Doom data): names, editor numbers, stats, flags and whether the actor is a monster or weapon. Read this before editing actors.', shape: {} },
  { name: 'actor_get', description: 'Read one actor by name, including its compiled state frames, labels and action functions, so gameplay can be inspected and edited precisely.', shape: { name: z.string().min(1).max(80) } },
  { name: 'actor_update', description: 'Edit one imported actor. Changes are validated and transactional: stats (health, speed, damage, painChance, radius, height, mass, reactionTime) and flags can be changed, states can be replaced with a compiled frame list, and sounds can be set. Entity behaviour in Play comes from this data, not from hidden code.',
    shape: {
      name: z.string().min(1).max(80),
      stats: z.record(z.number().finite()).optional(),
      flags: z.record(z.boolean()).optional(),
      sounds: z.record(z.string().max(80)).optional(),
      labels: z.record(z.array(z.union([z.string().max(120), z.number()]))).optional(),
      translation: z.array(z.string().max(120)).max(8).nullable().optional(),
    } },
  { name: 'actor_reset', description: 'Clear an actor table that was emptied here. Actor edits cannot be undone in place: the imported table is not kept, so restoring the imported actors needs a re-import, and this tool refuses rather than deleting the table.', shape: {} },
  { name: 'actor_unsupported', description: 'Report the actor action functions the active level\'s actors and weapons call that this runtime cannot execute. Each entry names the function, how many state frames call it and which actors use it, so an imported mod behaviour gap can be diagnosed instead of guessed. Read this before claiming a mod\'s weapon or monster behaviour is complete.', shape: {} },
  { name: 'script_list', description: 'List the ACS map scripts running in the active level: number or name, trigger kind (open/enter/line), argument count, string table size and what the level uses line specials for. Read this before editing or debugging imported map logic.', shape: {} },
  { name: 'script_get', description: 'Read one ACS map script as a disassembly listing (p-code, operands, resolved string indexes) so map logic can be inspected without the original source. Use script_list for the available selectors.', shape: { script: z.string().min(1).max(80) } },
  { name: 'script_specials', description: 'Report every linedef special the active level uses, whether the native runtime performs it, and which of those are only reachable from scripts.', shape: {} },
  { name: 'playtest_log_list', description: 'List saved playtest error logs: one entry per play session with its start time, level, error and warning counts, and file size. Read the logs before guessing why a map misbehaved; playtest_log_read returns the records.', shape: {} },
  { name: 'playtest_log_read', description: 'Read one playtest log by session id from playtest_log_list. Returns the normalised error records (severity, category, message, details, repeat counts) with a summary, newest failures included.', shape: { session: z.string().min(1).max(64), limit: z.number().int().min(1).max(2000).optional() } },
  { name: 'variables_set', description: 'Replace global or object-local initial variables with a complete record of numbers, text or booleans. Omit entityId for globals. Existing script/expression references are validated; types stay fixed during Play.',
    shape: { entityId: z.string().optional(), variables: z.record(z.union([z.number().finite(), z.string().max(4096), z.boolean()])) } },
  { name: 'signals_set', description: 'Declare the named signals emitted by an existing layout object. Names start with a letter/underscore, followed by letters, digits or underscores, max80. onSignal(entityId,signal) is the first condition of a top-level AND rule; emitSignal(entityId,signal,value) sends one primitive payload. Existing connections are validated transactionally. Terminal submitSignal is also declared by its component.',
    shape: { entityId: z.string(), signals: z.array(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,79}$/)).max(32) } },
  { name: 'shaders_set', description: 'Replace portable GLSL effect definitions [{id,name,language:"glsl",source,uniforms:{name:number}}] and optionally select shaderId (null disables). Source defines vec4 effect(vec4 color, vec2 uv, float time); numeric uniform declarations are supplied by the engine. This portable GLSL subset is compiled for WebGPU/WebGL; unsupported syntax and broken references are rejected. Shader visual actions setShaderUniform(uniform,value) and setShaderEnabled(enabled:yes|no) remain editable.',
    shape: { shaders: z.array(z.record(z.unknown())), shaderId: z.string().nullable().optional() } },
  { name: 'postfx_set',
    description: 'Set the shader engine stack: {enabled:boolean, passes:[{kind, enabled?, params?:{name:number}}]} in draw order. Kinds and parameter ranges are the Shader Engine catalogue: blinnPhong, normalMapping, gamma, blur, bloom, outline, dilation, cel, posterize, pixelization, sharpen, chromaticAberration, lut, fog, depthOfField, motionBlur, ssao, ssr, ssrRefraction, fresnel, rim, flow, foam, filmGrain. Unknown techniques, unknown parameters and out-of-range values are rejected. Visual commands setPostFxStack, setPostFxPass and setPostFxParam change the same stack while the game runs.',
    shape: { postFx: z.record(z.unknown()) } },
  { name: 'hud_install_default', description: 'Explicitly install the original editable FPS HUD and visual feedback rules. Refuses to overwrite an authored HUD.', shape: {} },
  { name: 'hud_set_layout', description: 'Set a complete portable HUD: {width,height,scaleMode:fit|stretch|integer,elements:[],fonts:[],animations:[],styles?:[]}. Read project_get first. Elements have globally unique IDs, type panel|text|image|bar|button, name, anchors:{left,top,right,bottom} (0..1), pivotX/Y (0..1), x/y,width/height,z,opacity,scale,rotation,visible,interactive,display:always|game|cursor,text,binding,value,maximum,frame,fontSize,align:left|center|right,color/background:#rrggbb[aa], optional parentId (parent precedes child), assetId, fontId, styleClass, slice:{left,top,right,bottom} in source pixels or sprite:{columns,rows}. hud_element_add supplies defaults. Binding: health|armor|bullets|message|var:NAME or empty. Text supports {binding}. Fonts: {id,name,type:web,assetId} or {id,name,type:bitmap,assetId,cellWidth,cellHeight,columns,chars}. Web assets use kind:font and embedded data:font/woff|woff2|ttf|otf;base64. Animations: {id,name,duration,loop,autoPlay,tracks:[{elementId,property:x|y|width|height|opacity|scale|rotation|value|frame|fontSize,easing:linear|step|easeInOut,keys:[{time,value},...]}]}. Scoped styles: [{name,properties:{CSS-property:value}}]. All references are validated.',
    shape: { hud: z.record(z.unknown()) } },
  { name: 'hud_element_add', description: 'Add a HUD element with complete defaults. Optional properties override defaults; ID is generated. Requires an installed HUD. Attach visual scripts with hudClicked(elementId), hudAnimationFinished(animationId), hudStatChanged(stat,direction); actions setHUDVisible/Text/Property, play/stopHUDAnimation, setHUDCursor. Read project_get to obtain generated IDs.',
    shape: { type: z.enum(['text', 'panel', 'image', 'bar', 'button']), name: z.string().min(1).max(100), properties: z.record(z.unknown()).optional(), screen: z.string().optional() } },
  { name: 'hud_element_update', description: 'Update HUD element properties by ID. Deleting referenced elements requires editing their rules/tracks first; use hud_set_layout for structural removal.',
    shape: { id: z.string(), properties: z.record(z.unknown()) } },
  { name: 'hud_animation_set', description: 'Add or replace an animation by its globally unique ID. Supply complete clip metadata and keyframed tracks as documented by hud_set_layout.',
    shape: { animation: z.record(z.unknown()) } },
  { name: 'hud_import_css', description: 'Import scoped .class { visual-property:value; } HUD CSS. Supports colors, borders, shadows, text styling and padding, not URLs, @rules or page/layout selectors. Assign styleClass on HUD elements.',
    shape: { css: z.string().max(131072) } },
  { name: 'project_set_title', description: 'Rename the project.', shape: { title: z.string().min(1).max(100) } },
  { name: 'engine_install_starter', description: 'Explicitly opt a legacy project into editable FPS starter sheets (NOT complete Doom compatibility). Preserves existing events. Adds Input/Player/Combat/Weapons/Enemies/Pickups/World/HUD sheets and event-driven controls. Throws if Engine sheets already exist.',
    shape: {} },
  { name: 'weapons_translate', description: 'Write the imported weapons into the Weapons event sheet as editable rules: one rule per weapon with the ammo its DECORATE states spend, the shot they fire (hitscan or the mod\'s own projectile class) and the cadence its frame durations add up to. Rules already translated are left alone, and a weapon whose states cannot be expressed as one rule is reported rather than dropped.',
    shape: {} },
  { name: 'engine_add_wall_walk_demo', description: 'Add (or reinstall) the "Wall walking (experiment)" event sheet: jump at a wall or ceiling to rotate the player gravity onto it and walk on that surface, touch a floor or hold F to return to normal gravity. Only that sheet\'s rules are replaced; everything else is preserved. Uses the playerTouchingSurface and playerAirborne conditions with the setPlayerGravity action.',
    shape: {} },
  { name: 'event_sheet_add', description: 'Create an editable Engine or Game sub-event sheet. Interface-phase rules run while paused; beforePhysics and afterPhysics rules run only during gameplay.',
    shape: { name: z.string().min(1).max(100), section: z.enum(['engine', 'game']).default('game'),
      phase: z.enum(['beforePhysics', 'afterPhysics', 'interface']).default('afterPhysics') } },
  { name: 'event_sheet_update', description: 'Rename, enable/disable or change the section/phase of an existing event sheet. Moving input commands out of beforePhysics is rejected.',
    shape: { id: z.string(), name: z.string().min(1).max(100).optional(), section: z.enum(['engine', 'game']).optional(),
      phase: z.enum(['beforePhysics', 'afterPhysics', 'interface']).optional(), enabled: z.boolean().optional() } },
  { name: 'event_group_add', description: 'Add a collapsible event group in a sheet, optionally active by default. Assign rules with groupId; runtime commands can test or change group activity.',
    shape: { name: z.string().min(1).max(100), sheetId: z.string().optional(), enabled: z.boolean().default(true),
      description: z.string().max(2000).optional() } },
  { name: 'event_group_update', description: 'Edit the title, description and initial activity of an event group. Collapse is editor-only; disabled groups skip execution.',
    shape: { id: z.string(), name: z.string().min(1).max(100).optional(), enabled: z.boolean().optional(), description: z.string().max(2000).optional() } },
  { name: 'map_add_room', description: 'Add a rectangular closed room. Existing walls are not joined or removed.',
    shape: { x: coordinate, y: coordinate, width: z.number().min(32).max(8192), depth: z.number().min(32).max(8192),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#597b9a') } },
  { name: 'map_add_entity', description: 'Place an entity, or move the single player start.',
    shape: { type: z.enum(ENTITY_TYPES), name: z.string().min(1).max(100), x: coordinate, y: coordinate,
      angle: z.number().min(-3600).max(3600).default(0), health: z.number().min(0).max(1000000).optional() } },
  { name: 'map_update_wall', description: 'Edit the color, height or collision of an existing wall.',
    shape: { id: z.string(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
      height: z.number().min(8).max(4096).optional(), solid: z.boolean().optional(),
      assetId: z.string().nullable().optional(), right: z.record(z.unknown()).optional(), left: z.record(z.unknown()).optional() } },
  { name: 'sector_update', description: 'Edit a sector or override an automatically detected door/elevator. Native activation preserves imported triggers and locks; proximity, manual and event-only replace them. Null removes an override and restores imported behavior. Door and Elevator event commands accept detected or configured movers.',
    shape: { id: z.string(), floorHeight: z.number().min(-32768).max(32767).optional(), ceilingHeight: z.number().min(-32768).max(32767).optional(),
      floorAsset: z.string().nullable().optional(), ceilingAsset: z.string().nullable().optional(),
      light: z.number().min(0).max(255).optional(), sky: z.boolean().optional(),
      door: z.object({ initial: z.enum(['native', 'open', 'closed']), activation: z.enum(['native', 'proximity', 'manual', 'event-only']),
        radius: z.number().min(1).max(8192).optional(), openHeight: z.number().min(-32768).max(32767).optional(),
        closedHeight: z.number().min(-32768).max(32767).optional(), speed: z.number().min(.1).max(4096).optional() }).nullable().optional(),
      elevator: z.object({ initial: z.enum(['native', 'lower', 'upper']), activation: z.enum(['native', 'proximity', 'manual', 'event-only']),
        radius: z.number().min(1).max(8192).optional(), lowerHeight: z.number().min(-32768).max(32767).optional(),
        upperHeight: z.number().min(-32768).max(32767).optional(), speed: z.number().min(.1).max(4096).optional(),
        moveCeiling: z.boolean().optional() }).nullable().optional() } },
  { name: 'entity_set_visual', description: 'Assign an existing sprite or GLB/glTF model asset, scale, floor-relative elevation and initial animation (clip,speed,loop,autoPlay) to an object, or configure a light. A model replaces the sprite; default modelScale=32 map units per glTF unit. animation:null clears clip settings. A light takes colour, intensity, radius, an optional cone (degrees; 180 is a point light, narrower is a spotlight) and X-Ray-style attenuation {constant,linear,quadratic}; the falloff is derived so it reaches zero at that radius. At most 64 authored lights, 16 drawn per frame by importance.',
    shape: { id: z.string(), spriteAsset: z.string().nullable().optional(), spriteScale: z.number().min(.05).max(16).optional(),
      modelAsset: z.string().nullable().optional(), modelScale: z.number().min(.001).max(4096).optional(), elevation: z.number().min(-32768).max(32767).optional(),
      animation: z.object({ clip: z.string(), speed: z.number().min(.01).max(10), loop: z.boolean(), autoPlay: z.boolean() }).nullable().optional(),
      light: z.object({ color: z.string().regex(/^#[0-9a-fA-F]{6}$/), intensity: z.number().min(0).max(10),
        radius: z.number().min(1).max(8192), cone: z.number().min(1).max(180).optional(),
        shadows: z.boolean().optional(),
        attenuation: z.object({ constant: z.number().min(0).max(1000).optional(),
          linear: z.number().min(0).max(1000).optional(), quadratic: z.number().min(0).max(1000).optional() }).optional() }).optional() } },
  { name: 'entity_set_physics', description: 'Configure a non-player Rapier rigid body with a primitive collider. 64 map units = 1 metre. height is total height; ball height must be 2*radius; capsule height >=2*radius. Player always uses its built-in capsule. Sensors fire the same contact conditions without blocking. body:none disables physics. All collider fields have defaults.',
    shape: { id: z.string(), body: z.enum(['none', 'fixed', 'dynamic', 'kinematic']), shape: z.enum(['box', 'ball', 'capsule']).default('box'),
      width: z.number().min(.1).max(4096).default(24), height: z.number().min(.1).max(4096).default(32), depth: z.number().min(.1).max(4096).default(24),
      radius: z.number().min(.1).max(4096).default(12), mass: z.number().min(.01).max(100000).default(1), friction: z.number().min(0).max(10).default(.7),
      restitution: z.number().min(0).max(1).default(0), sensor: z.boolean().default(false), lockRotation: z.boolean().default(true) } },
  { name: 'environment_set_visuals', description: 'Choose existing sky/weapon image IDs and sky projection. Optional weaponAssets maps weapon names to image IDs/null, so selected owned weapons use their own overlay (null/missing hides that weapon). weaponAsset is the fixed overlay when no mapping is present. Visuals do not supply firing rules; new Engine starters/imports install nine editable weapon rules separately. Use project_replace for six-face skybox configuration.',
    shape: { skyAsset: z.string().nullable().optional(), skyMode: z.enum(['doom', 'panorama']).optional(), weaponAsset: z.string().nullable().optional(),
      weaponAssets: z.record(z.string().nullable()).optional() } },
  { name: 'environment_set_lighting', description: 'Set the lighting a level draws with: global illumination mode (none/ambient/bounce), ambient fill, sky/ground hemisphere, the indirect bounce strength, tone-mapping exposure, and one sun (azimuth, elevation, colour, intensity, shadows). Every term defaults to off. `brush` is the light level a hand-drawn brush surface starts from (1 = its texture unchanged), because a brush belongs to no sector; lower it to build a dark room for lamps to light. Read the current values from project_overview or the Environment tab; unspecified fields are left alone and the result is validated and reported.', shape: {
    mode: z.enum(LIGHTING_MODES).optional(),
    ambient: z.object({ color: z.string().optional(), intensity: z.number().min(0).max(8).optional() }).optional(),
    sky: z.object({ color: z.string().optional(), ground: z.string().optional(), intensity: z.number().min(0).max(8).optional() }).optional(),
    indirect: z.number().min(0).max(2).optional(), exposure: z.number().min(.1).max(8).optional(),
    brush: z.number().min(0).max(1).optional(),
    sun: z.object({ enabled: z.boolean().optional(), azimuth: z.number().min(-360).max(360).optional(),
      elevation: z.number().min(-90).max(90).optional(), color: z.string().optional(),
      intensity: z.number().min(0).max(8).optional(), shadows: z.boolean().optional() }).optional() } },
  { name: 'camera_update', description: 'Configure a camera object the way a Camera3D is configured: id or name selects it. projection perspective|orthogonal, fov (vertical or horizontal per keepAspect), near/far planes, orthogonal size, keepAspect width|height, exposure, roll, and cullLayers (world layer ids; empty draws every layer). `current: true` makes it the view the level starts on. Only the fields given are changed.', shape: {
    camera: z.string().min(1).max(80),
    projection: z.enum(CAMERA_PROJECTIONS).optional(),
    fov: z.number().min(10).max(170).optional(), near: z.number().min(.01).max(4096).optional(),
    far: z.number().min(1).max(262144).optional(), size: z.number().min(1).max(262144).optional(),
    keepAspect: z.enum(CAMERA_KEEP_ASPECT).optional(), exposure: z.number().min(.05).max(32).optional(),
    roll: z.number().min(-180).max(180).optional(), pitch: z.number().min(-89).max(89).optional(),
    height: z.number().min(-32768).max(32768).optional(),
    cullLayers: z.array(z.string().max(80)).max(64).optional(), current: z.boolean().optional() } },
  { name: 'events_add_rule', description: 'Add an ordered visual rule with optional ownerId and AND conditions. Conditions: onStart, always, keyPressed(key), nearEntity(entityId,distance), playerGrounded, collisionStarted/collisionEnded/isTouching(entityId,otherId; otherId may be "$world"; both targets need physics), animationFinished(entityId). Actions: showMessage(message), setVariable/addVariable(variable,value), teleport(x,y,z? player), removeEntity(entityId), setEntityPosition(entityId,x,y,z? absolute height), rotateEntity(entityId,angle degrees), applyImpulse/applyForce/setVelocity(entityId,x,y,z; dynamic bodies only, SI units kg*m/s,N,m/s; x/y horizontal,z up; force lasts one simulation tick), playAnimation(entityId,clip,speed,loop), stopAnimation(entityId). "$self" resolves owner. Rules stop when owner is destroyed. References must exist.',
    shape: { name: z.string().min(1).max(100).optional(), sheetId: z.string().optional(), groupId: z.string().optional(), parentId: z.string().optional(),
      comment: z.string().max(2000).optional(), conditionMode: z.enum(['and', 'or']).optional(), forEachType: z.enum(INSTANCE_PICKABLE_TYPES).optional(),
      ownerId: z.string().optional(), condition: z.record(z.unknown()), conditions: z.array(z.record(z.unknown())).max(15).optional(),
      // A rule that belongs to a function: it runs only when a callFunction action calls it.
      functionId: z.string().max(80).optional(),
      actions: z.array(z.record(z.unknown())).max(32), once: z.boolean().default(false) } },
  { name: 'events_update_rule', description: 'Edit an existing visual rule, including Engine defaults: any field events_add_rule accepts may be changed here, so a rule can be re-parented, re-scoped or turned into a function body without being deleted and re-added. A field you leave out keeps its value; to replace a rule\'s additional conditions outright, send conditions: []. parentId moves a rule (with its sub-events) under another, "" or null makes it top level; ownerId/forEachType change the object scope for the whole branch. All references and commands are validated.',
    shape: { id: z.string(), name: z.string().min(1).max(100).optional(), enabled: z.boolean().optional(), once: z.boolean().optional(),
      sheetId: z.string().optional(), groupId: z.string().optional(), comment: z.string().max(2000).optional(),
      commentColor: z.string().max(40).optional(), conditionMode: z.enum(['and', 'or']).optional(),
      condition: z.record(z.unknown()).optional(), conditions: z.array(z.record(z.unknown())).max(15).optional(),
      actions: z.array(z.record(z.unknown())).max(32).optional(),
      forEachType: z.enum(INSTANCE_PICKABLE_TYPES).optional(), ownerId: z.string().optional(),
      functionId: z.string().max(80).optional(), includes: z.string().max(80).optional(), parentId: z.string().optional() } },
  { name: 'events_delete_rule', description: 'Delete a visual rule. Like the sheet\'s own delete, it takes the rule\'s sub-events with it; to keep them, re-parent them first with events_update_rule. Disabling a rule with events_update_rule is the reversible way to switch one off. Returns the ids that went.',
    shape: { id: z.string() } },
  { name: 'project_replace', description: 'Replace the full project after validation. First read project_get to preserve existing content.',
    shape: { project: z.record(z.unknown()) } },
  { name: 'addons_list', description: 'List the addons installed in this project and the event actions and conditions each one adds. '
    + 'An addon command is used in events_add_rule exactly like an engine command, with its declared fields. '
    + 'A switched-off addon keeps its commands in the catalogue of the project but its actions do nothing at runtime.', shape: {} },
  { name: 'functions_set', description: 'Replace the project\'s function declarations: [{id?,name,description?,returnType:none|number|text|any,asynchronous?,parameters:[{name,type:number|text|any,initial?}]}]. Send every field back when you edit one, including asynchronous: true — an asynchronous function continues after a wait, has no return value, and losing the flag changes what its body does. A function is a block of rules tagged with its id (rules carrying functionId); it runs only when a callFunction action calls it by name. Read the project first, then send the complete list. Rules inside a function read their arguments with parameter("name") and set a result with setReturnValue.',
    shape: { functions: z.array(z.record(z.unknown())).max(100) } },
  // Patterns are the authoring counterpart of the paged readers: one call with the numbers that
  // vary, instead of a model writing several hundred tokens of rule JSON for a shape the engine
  // already knows. Read the list first; anything not covered is still authored with events_add_rule.
  { name: 'events_pattern_list', description: 'List the ready-made visual-script patterns and the parameters each takes. Applying one is a single small call instead of writing rule JSON, so check this before authoring a common rule by hand: pickup, zone_damage, zone_message. Rules it writes are ordinary editable rules afterwards.', shape: {} },
  { name: 'events_pattern_apply', description: 'Apply one visual-script pattern to the active level and return the rule ids it created. params depend on the pattern: pickup{ownerId,gives,amount,maximum?,sound?}, zone_damage{zoneId,damage,everySeconds}, zone_message{zoneId,message,holdTime?}. gives is health, armor, an ammo name (bullets, shells, rockets, cells) or a weapon name. Read events_pattern_list for the current set. The rules are validated like any other and can be edited afterwards with events_update_rule.',
    shape: { pattern: z.enum(SCRIPT_PATTERNS.map(pattern => pattern.id)), params: z.record(z.unknown()).optional() } },
  // The two tools that keep the rest of the list out of every request: `tools_search` finds a
  // tool by what it does, and `payload_get` reads the uncompressed original of an answer that
  // arrived as a table (see server/payload-compact.js).
  { name: 'tools_search', description: 'Find the engine tools this turn was not handed. Search by what the tool does ("monster speed", "hud animation", "sector light") or name a domain: events, map, world, hud, actors, game, debug. Returns tool names with their arguments and a one-line purpose; a found tool can be called immediately. Every tool is listed in the system prompt index, so search when the name is not obvious.', shape: {
    query: z.string().max(120).optional(),
    domain: z.enum(['events', 'map', 'world', 'hud', 'actors', 'game', 'debug', 'other']).optional(),
    limit: z.number().int().min(1).max(20).default(8) } },
  { name: 'payload_get', description: 'Read the original of an answer that arrived compressed. A tool result whose records were collapsed into a table ({$cols,$rows}) carries a $ref; this returns the full uncompressed payload, or one JSON pointer into it (/records/2/name), so nothing is lost to compression.', shape: {
    ref: z.string().regex(/^p[0-9a-z]+$/),
    path: z.string().max(200).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(20000).optional() } },
];
// The full condition/action catalogue is a query, not a description: repeating it in every tool
// payload cost about 14,000 characters per request, while a chat that authors one rule only needs
// the handful of commands it is about to use.
export const COMMAND_TYPES = [...ENGINE_CONDITIONS.map(command => ({ ...command, kind: 'condition' })),
  ...ENGINE_ACTIONS.map(command => ({ ...command, kind: 'action' }))];

toolDefinitions.find(tool => tool.name === 'events_add_rule').description +=
  ' Call events_catalogue with a keyword ("sector", "hud", "player"…) to read the exact condition/action '
  + 'types and their fields before writing a rule. Expression values work in numeric and free-text fields. '
  + 'conditionMode is and|or; non-trigger conditions accept inverted:true; empty actions filter a parent. '
  + `Sub-events use parentId and must share the parent sheet, group and owner; a for-each rule may nest under a plain rule. Picking follows GDevelop: a pick condition narrows the rule, sub-events inherit it, an empty pick stops the rule, a spawned instance joins the pick. Inventory: weapons=${WEAPONS.join('|')}; keys=${KEYS.join('|')}; ammo=${AMMO_TYPES.join('|')}; player stats=${PLAYER_STATS.join('|')}.`;


/** Sizes and structure, so a caller knows what exists before asking for records. */
function projectOverview(project) {
  const entities = project.map?.entities || [];
  const byType = {};
  for (const entity of entities) byType[entity.type] = (byType[entity.type] || 0) + 1;
  const assetsByKind = {};
  for (const asset of project.assets || []) assetsByKind[asset.kind] = (assetsByKind[asset.kind] || 0) + 1;
  return {
    title: project.title, format: project.format, version: project.version,
    counts: {
      entities: entities.length, entitiesByType: byType,
      walls: (project.map?.walls || []).length, sectors: (project.map?.sectors || []).length,
      vertices: (project.map?.vertices || []).length, brushes: (project.map?.brushes || []).length,
      paths: (project.paths || []).length, events: (project.events || []).length,
      assets: (project.assets || []).length, assetsByKind,
      spriteClips: (project.spriteClips || []).length, actors: (project.actors || []).length,
      hudElements: (project.hud?.elements || []).length, scenes: (project.scenes || []).length,
    },
    eventSheets: (project.eventSheets || []).map(sheet => ({ id: sheet.id, name: sheet.name, section: sheet.section,
      phase: sheet.phase, enabled: sheet.enabled !== false,
      // A game-wide sheet runs on every level, so a rule added to it cannot name this map's objects.
      scope: sheet.scope === 'game' ? 'game' : 'level',
      rules: (project.events || []).filter(event => event.sheetId === sheet.id).length })),
    worldLayers: (project.worldLayers || []).map(layer => ({ id: layer.id, name: layer.name })),
    // Functions are declarations a rule calls by name, and their shape is what `functions_set`
    // replaces wholesale: reporting `asynchronous` here is what lets an agent send it back.
    functions: (project.functions || []).map(fn => ({ id: fn.id, name: fn.name,
      returnType: fn.returnType || 'none', ...(fn.asynchronous ? { asynchronous: true } : {}),
      // The writer's own shape, not a list of names: `functions_set` takes
      // `{name,type,initial}` records, and the reader used to answer names only — so sending a
      // declaration straight back failed with "Parameter name must be 1-40 characters".
      parameters: (fn.parameters || []).map(parameter => ({ name: parameter.name,
        type: parameter.type || 'any', ...(parameter.initial === undefined ? {} : { initial: parameter.initial }) })) })),
    dictionaries: Object.keys(project.dictionaries || {}),
    arrays: Object.keys(project.arrays || {}),
    hud: project.hud ? { width: project.hud.width, height: project.hud.height, scaleMode: project.hud.scaleMode,
      screens: (project.hud.screens || []).map(screen => screen.id), elements: (project.hud.elements || []).length } : null,
    campaign: project.game ? { entry: project.game.entry, active: project.game.active,
      levels: (project.game.levels || []).map(level => ({ id: level.id, name: level.name, next: level.next ?? null })) } : null,
    note: 'Use map_query, events_query, assets_query or hud_query for records; project_get reads everything and is rarely needed.',
  };
}

const entityRecord = entity => ({ id: entity.id, name: entity.name, type: entity.type, x: entity.x, y: entity.y,
  z: entity.z ?? entity.elevation ?? null, angle: entity.angle,
  ...(entity.worldLayerId ? { worldLayerId: entity.worldLayerId } : {}),
  ...(entity.doomType ? { doomType: entity.doomType } : {}),
  ...(entity.spriteAsset ? { spriteAsset: entity.spriteAsset } : {}),
  ...(entity.modelAsset ? { modelAsset: entity.modelAsset } : {}),
  ...(entity.groupId ? { groupId: entity.groupId } : {}) });
const wallRecord = wall => ({ id: wall.id, a: wall.a, b: wall.b, color: wall.color, height: wall.height,
  solid: wall.solid !== false, oneSided: !wall.left?.sectorId || !wall.right?.sectorId,
  sectors: [wall.right?.sectorId, wall.left?.sectorId].filter(Boolean),
  ...(wall.special ? { special: wall.special, tag: wall.tag || 0 } : {}),
  openings: (wall.openings || []).length });
const sectorRecord = sector => ({ id: sector.id, floorHeight: sector.floorHeight, ceilingHeight: sector.ceilingHeight,
  light: sector.light, sky: Boolean(sector.sky),
  ...(sector.tag ? { tag: sector.tag } : {}), ...(sector.surfaceMaterial ? { material: sector.surfaceMaterial } : {}) });
const brushRecord = brush => ({ id: brush.id, faces: (brush.faces || []).length,
  vertices: (brush.vertices || []).length, ...(brush.layerId ? { layerId: brush.layerId } : {}),
  ...(brush.solid === false ? { solid: false } : {}), ...(brush.mesh ? { editableMesh: true } : {}) });
const pathRecord = path => ({ id: path.id, name: path.name, closed: Boolean(path.closed),
  points: (path.points || []).map(point => ({ id: point.id, x: point.x, y: point.y, z: point.z })) });
/**
 * What `assets_query`'s `kind` filter means.
 *
 * An asset's own kind is the storage one — `texture`, `flat`, `sky`, `sprite`, `weapon`, `sound`,
 * `music`, `video`, `font`, `model` — while `image` is the group of them that is a picture. The
 * filter used to offer only `image` (which no asset ever has), so asking for the project's artwork
 * answered "nothing" and there was no way to ask for a texture or a sprite at all.
 */
const ASSET_KIND_GROUPS = { image: ['texture', 'flat', 'sky', 'sprite', 'weapon'] };
const assetMatchesKind = (asset, kind) => kind === 'all' || (ASSET_KIND_GROUPS[kind] || [kind]).includes(asset.kind);
const compactAsset = asset => ({ id: asset.id, name: asset.name, kind: asset.kind, format: asset.format,
  ...(asset.width ? { width: asset.width, height: asset.height } : {}),
  ...(asset.meshes !== undefined ? { meshes: asset.meshes, skins: asset.skins, animations: (asset.animations || []).length } : {}) });
const matchText = (search, ...values) => !search || values.some(value =>
  typeof value === 'string' && value.toLowerCase().includes(search.toLowerCase()));

/** One page of map records: compact fields only, never the geometry. */
function queryMap(project, input) {
  const search = input.search || '';
  const match = (item, type, record) => (!input.id || item.id === input.id)
    && (!input.type || type === input.type)
    && matchText(search, item.name, item.id, record.id)
    && (!input.sectorId || (item.right?.sectorId === input.sectorId || item.left?.sectorId === input.sectorId))
    && (input.tag === undefined || item.tag === input.tag);
  let records = [];
  switch (input.kind) {
    case 'entity':
      records = (project.map?.entities || []).filter(item => match(item, item.type, entityRecord(item)))
        .map(entityRecord);
      break;
    case 'wall':
      records = (project.map?.walls || []).filter(item => match(item, 'wall', wallRecord(item))).map(wallRecord);
      break;
    case 'sector':
      records = (project.map?.sectors || []).filter(item => match(item, 'sector', sectorRecord(item))
        && (!input.id || item.id === input.id)).map(sectorRecord);
      break;
    case 'brush':
      records = (project.map?.brushes || []).filter(item => match(item, 'brush', brushRecord(item))).map(brushRecord);
      break;
    case 'path':
      records = (project.paths || []).filter(item => match(item, 'path', pathRecord(item))).map(pathRecord);
      break;
  }
  return { records: records.slice(input.offset, input.offset + input.limit), total: records.length, offset: input.offset };
}

const commandTypes = event => {
  const commands = [event.condition, ...(event.conditions || []), ...(event.actions || [])].filter(Boolean);
  return commands.map(command => command.type).filter(Boolean);
};

/** One page of rules, as types rather than parameters: the detail is one events_get away. */
function queryEvents(project, input) {
  const records = (project.events || []).filter(event =>
    (!input.ownerId || event.ownerId === input.ownerId)
    && (!input.sheetId || event.sheetId === input.sheetId)
    && (!input.groupId || event.groupId === input.groupId)
    && matchText(input.search || '', event.name, event.id, ...commandTypes(event)))
    .map(event => ({ id: event.id, name: event.name, ownerId: event.ownerId ?? null,
      // An include row is a rule that runs another sheet; the model needs to see that, not a rule
      // whose only command is "always".
      ...(event.includes ? { includes: event.includes } : {}),
      sheetId: event.sheetId ?? null, groupId: event.groupId ?? null,
      // The tree: a sub-event's parent is what decides where it runs, and a function body is a
      // rule that only runs when called. `events_update_rule` can change both, so a reader that
      // hid them left the agent guessing where its own edit had landed.
      parentId: event.parentId ?? null,
      ...(event.functionId ? { functionId: event.functionId } : {}),
      enabled: event.enabled !== false, once: Boolean(event.once),
      conditionMode: event.conditionMode || 'and', forEachType: event.forEachType ?? null,
      commands: commandTypes(event) }));
  return { records: records.slice(input.offset, input.offset + input.limit), total: records.length, offset: input.offset };
}

function hudSummary(hud) {
  if (!hud) return { installed: false };
  return { installed: true, width: hud.width, height: hud.height, scaleMode: hud.scaleMode,
    screens: (hud.screens || []).map(screen => ({ id: screen.id, name: screen.name })),
    fonts: (hud.fonts || []).map(font => ({ id: font.id, name: font.name, type: font.type })),
    animations: (hud.animations || []).map(animation => ({ id: animation.id, name: animation.name,
      tracks: (animation.tracks || []).length })),
    elements: (hud.elements || []).map(element => ({ id: element.id, type: element.type, name: element.name,
      ...(element.parentId ? { parentId: element.parentId } : {}), ...(element.binding ? { binding: element.binding } : {}),
      ...(element.text ? { text: element.text } : {}), ...(element.screenId ? { screenId: element.screenId } : {}) })) };
}

export function applyTool(project, name, args, context = {}) {
  const definition = toolDefinitions.find(tool => tool.name === name);
  if (!definition) throw new Error(`Unknown tool: ${name}`);
  const input = z.object(definition.shape).strict().parse(args);
  // The catalog tools read the tool list and the payload cache, not the project, so they answer
  // before the document is cloned and validated.
  if (name === 'tools_search') {
    const found = searchToolNames(toolDefinitions, input.query || '', { domain: input.domain || '', limit: input.limit });
    return { report: { tools: found.map(toolName => catalogEntry(toolDefinitions.find(tool => tool.name === toolName))),
      note: found.length ? 'Call one directly; schemas are validated by the engine.' : 'No match; the system prompt index lists every tool.' }, changed: false };
  }
  if (name === 'payload_get') {
    const stored = retrievePayload(input.ref, { path: input.path, offset: input.offset, limit: input.limit });
    // A whole read is answered as data, so the original arrives as JSON rather than as JSON
    // encoded inside a string. A slice stays text, because half a document is not a document.
    if (!input.path && !input.offset && !input.limit) {
      const payload = JSON.parse(stored.text);
      return { report: payload, changed: false };
    }
    return { report: stored, changed: false };
  }
  if (name === 'events_pattern_list') return { report: { patterns: patternCatalogue() }, changed: false };
  let next = structuredClone(project), report = null;
  switch (name) {
    case 'project_overview': return { report: projectOverview(next), changed: false };
    case 'map_query': return { report: queryMap(next, input), changed: false };
    case 'events_query': return { report: queryEvents(next, input), changed: false };
    case 'events_get': {
      const event = (next.events || []).find(candidate => candidate.id === input.id);
      if (!event) throw new Error(`Unknown event: ${input.id}`);
      return { report: { event }, changed: false };
    }
    case 'events_catalogue': {
      const search = (input.search || '').toLowerCase();
      const matches = COMMAND_TYPES
        .filter(command => !input.kind || command.kind === input.kind)
        .filter(command => !search || command.type.toLowerCase().includes(search) || command.label.toLowerCase().includes(search)
          || command.fields.some(field => field.name.toLowerCase().includes(search)))
        .slice(0, input.limit)
        .map(command => ({ type: command.type, kind: command.kind, label: command.label,
          target: Boolean(command.target), fields: command.fields.map(field => ({ name: field.name, kind: field.kind,
            ...(field.min !== undefined ? { min: field.min } : {}), ...(field.max !== undefined ? { max: field.max } : {}),
            ...(field.hint ? { hint: field.hint } : {}) })) }));
      return { report: { commands: matches, total: COMMAND_TYPES.length }, changed: false };
    }
    case 'assets_query': {
      const assets = (next.assets || []).filter(asset => assetMatchesKind(asset, input.kind))
        .filter(asset => !input.search || asset.name.toLowerCase().includes(input.search.toLowerCase()));
      return { report: { records: assets.slice(input.offset, input.offset + input.limit).map(compactAsset),
        total: assets.length, offset: input.offset }, changed: false };
    }
    case 'hud_query': return { report: hudSummary(next.hud), changed: false };
    case 'project_get': return { project: next, changed: false };
    case 'addons_list': return { changed: false, addons: (next.addons || []).map(addon => ({
      id: addon.id, name: addon.name, version: addon.version, enabled: addon.enabled !== false,
      description: addon.description ?? null,
      actions: (addon.manifest?.provides?.actions || []).map(command => ({ type: command.type, label: command.label,
        fields: command.fields || [], target: Boolean(command.target) })),
      conditions: (addon.manifest?.provides?.conditions || []).map(command => ({ type: command.type, label: command.label,
        fields: command.fields || [], target: Boolean(command.target) })),
      requires: addon.manifest?.requires || [], source: addon.source?.url ?? null,
    })) }
    case 'game_level_select': selectGameLevel(next, input.levelId); break;
    case 'game_level_set_routes': {
      const level = next.game?.levels.find(level => level.id === input.levelId);
      if (!level) throw new Error(`Unknown game level ${input.levelId}`);
      for (const key of ['next', 'secretNext']) if (Object.hasOwn(input, key)) level[key] = input[key];
      if (input.entry) next.game.entry = input.levelId;
      else if (input.entry === false) throw new Error('entry must be true to select the campaign entry');
      break;
    }
    case 'game_menu_install':
      if (next.gameMenus) throw new Error('Game menus already exist; edit their HUD elements and interface events');
      installGameMenu(next); break;
    case 'hud_install_default': installDefaultHUD(next); break;
    case 'hud_set_layout': next.hud = input.hud; break;
    case 'hud_element_add': {
      if (!next.hud) throw new Error('Install a HUD first');
      const item = { ...hudElement('', input.type, input.name), ...input.properties, id: newId('hud') };
      next.hud.elements.push(item);
      if (input.screen) attachMenuElement(next, item, input.screen);
      break;
    }
    case 'hud_element_update': {
      const element = next.hud?.elements.find(element => element.id === input.id);
      if (!element) throw new Error('HUD element not found');
      Object.assign(element, input.properties); break;
    }
    case 'hud_animation_set': {
      if (!next.hud) throw new Error('Install a HUD first');
      const index = next.hud.animations.findIndex(clip => clip.id === input.animation.id);
      if (index < 0) next.hud.animations.push(input.animation); else next.hud.animations[index] = input.animation;
      break;
    }
    case 'hud_import_css': {
      if (!next.hud) throw new Error('Install a HUD first');
      next.hud.styles ||= [];
      for (const style of parseHUDCSS(input.css)) {
        const existing = next.hud.styles.find(item => item.name === style.name);
        if (existing) Object.assign(existing.properties, style.properties); else next.hud.styles.push(style);
      }
      break;
    }
    case 'project_set_title': next.title = input.title; break;
    case 'script_list': {
      const summary = scriptSummary(next);
      if (!summary) return { report: { scripts: [], note: 'This level has no ACS module (BEHAVIOR lump).' }, changed: false };
      return { report: { ...summary, lineSpecials: wallSpecials(next) }, changed: false };
    }
    case 'script_get': {
      return { report: { script: input.script, listing: scriptListing(next, input.script) }, changed: false };
    }
    case 'script_specials': {
      const linedefs = wallSpecials(next), fromScripts = scriptSpecials(next);
      return { report: { linedefs, fromScripts: fromScripts.map(special => ({ special, name: specialName(special) })),
        // Scripts call Hexen numbers; the linedefs keep their own map format.
        unsupported: [...new Set([
          ...unsupportedSpecials([...new Set(linedefs.filter(entry => entry.format === 'classic').map(entry => entry.special))], { format: 'classic' }),
          ...unsupportedSpecials([...new Set([...linedefs.filter(entry => entry.format === 'zdoom').map(entry => entry.special), ...fromScripts])]),
        ])],
        hasModule: Boolean(scriptSummary(next)) }, changed: false };
    }
    case 'playtest_log_list': {
      if (!context.playtestLogs) throw new Error('Playtest logs are not available in this session');
      return { report: context.playtestLogs.list(), changed: false };
    }
    case 'playtest_log_read': {
      if (!context.playtestLogs) throw new Error('Playtest logs are not available in this session');
      return { report: context.playtestLogs.read(input.session, { limit: input.limit ?? 200 }), changed: false };
    }
    case 'actor_unsupported': {
      const actions = unsupportedActorActions(next);
      return { report: { actions, total: actions.length, usedActors: usedActors(next).length,
        note: actions.length ? 'These action functions are skipped at the frame that calls them.' : 'Every action function this level needs is implemented.' }, changed: false };
    }
    case 'actor_list': return { report: { actors: (next.actors || []).map(actor => ({
      name: actor.name, doomedNum: actor.doomedNum, health: actor.health, speed: actor.speed,
      monster: Boolean(actor.flags?.MONSTER), weapon: Boolean(actor.flags?.WEAPON),
      frames: actor.states.frames.length, labels: Object.keys(actor.states.labels || {}),
    })) }, changed: false };
    case 'actor_get': {
      const actor = (next.actors || []).find(candidate => candidate.name.toLowerCase() === input.name.toLowerCase());
      if (!actor) throw new Error(`Unknown actor: ${input.name}`);
      return { report: { actor }, changed: false };
    }
    case 'actor_update': {
      const actor = (next.actors || []).find(candidate => candidate.name.toLowerCase() === input.name.toLowerCase());
      if (!actor) throw new Error(`Unknown actor: ${input.name}`);
      if (input.stats) {
        const allowed = ['health', 'speed', 'damage', 'painChance', 'radius', 'height', 'mass', 'reactionTime', 'fastSpeed'];
        for (const [key, value] of Object.entries(input.stats)) {
          if (!allowed.includes(key)) throw new Error(`Actor stat ${key} cannot be edited; use ${allowed.join(', ')}`);
          actor[key] = value;
        }
      }
      if (input.flags) {
        for (const [flag, value] of Object.entries(input.flags)) {
          if (!/^[A-Za-z0-9_.]+$/.test(flag)) throw new Error(`Invalid actor flag: ${flag}`);
          if (value) actor.flags[flag] = true; else delete actor.flags[flag];
        }
      }
      if (input.sounds) Object.assign(actor.sounds ||= {}, input.sounds);
      if (input.translation !== undefined) {
        // Specs are baked into sprite assets at import, so this edits the data the
        // next import (or a reimport) repaints from.
        if (input.translation === null || !input.translation.length) delete actor.translation;
        else actor.translation = input.translation;
        actor.edited = true;
      }
      if (input.labels) {
        // Replacing a label rebuilds the frame list in declaration order so
        // `goto`/`A_Jump` indexes stay consistent.
        const frames = [];
        const labels = {};
        for (const [label, entries] of Object.entries(input.labels)) {
          labels[label] = frames.length;
          for (const entry of entries) {
            if (typeof entry === 'number') { frames.push({ kind: 'frame', sprite: 'TNT1', letter: 'A', duration: entry, actions: [], label }); continue; }
            const match = /^([A-Za-z0-9_]{1,5})\s+([A-Za-z#-]+)\s+(-?\d+)(?:\s+([A-Za-z_]\w*))?$/.exec(entry.trim());
            if (!match) throw new Error(`Unreadable actor frame: ${entry}`);
            frames.push({ kind: 'frame', sprite: match[1].toUpperCase(), letter: match[2][0], duration: Number(match[3]),
              actions: match[4] ? [{ name: match[4], args: [], named: {} }] : [], label });
          }
        }
        actor.states = { frames, labels };
      }
      actor.edited = true;
      break;
    }
    case 'actor_reset': {
      // There is nothing to restore *from*: the studio keeps one actor table, the edited one, and
      // the imported table it came from is not retained. Deleting the table looked like a reset and
      // was a catastrophe — every monster, weapon and projectile in the level lost its state
      // machine, sounds and AI, the table disappeared from saves and exports, and nothing warned
      // because the "unknown actor reference" check is skipped when a project has no table.
      if (next.actors?.length) {
        throw new Error('Actor edits cannot be undone in place: the studio keeps only the edited actor table. ' +
          'Re-import the WAD to restore the actors it produced.');
      }
      break;
    }
    case 'variables_set': {
      if (input.entityId) {
        const entity = next.map.entities.find(entity => entity.id === input.entityId);
        if (!entity) throw new Error('Entity not found');
        entity.variables = input.variables;
      } else next.variables = input.variables;
      break;
    }
    case 'signals_set': {
      const entity = next.map.entities.find(entity => entity.id === input.entityId);
      if (!entity) throw new Error('Entity not found');
      entity.signals = input.signals;
      break;
    }
    case 'shaders_set':
      next.shaders = input.shaders;
      if (input.shaderId === null) delete next.environment.shaderId;
      else if (input.shaderId !== undefined) next.environment.shaderId = input.shaderId;
      break;
    case 'postfx_set': next.postFx = input.postFx; break;
    case 'engine_install_starter': installEngineScripts(next); break;
    case 'weapons_translate': {
      const sheet = next.eventSheets?.find(entry => entry.name === 'Weapons');
      if (!sheet) throw new Error('This project has no Weapons sheet; install the engine sheets first');
      const group = next.eventGroups?.find(entry => entry.sheetId === sheet.id);
      // Already-translated weapons are left as they are: an author may have edited them.
      const owned = new Set(next.events.filter(event => event.weaponActor).map(event => event.weaponActor));
      const translated = weaponScriptRules(next, { sheetId: sheet.id, groupId: group?.id });
      const fresh = translated.events.filter(event => !owned.has(event.weaponActor));
      next.events.push(...fresh);
      report = { translated: fresh.map(event => event.weaponActor), skipped: [
        ...translated.skipped, ...translated.events.filter(event => owned.has(event.weaponActor))
          .map(event => ({ name: event.weaponActor, reasons: ['already translated'] }))] };
      break;
    }
    case 'engine_add_wall_walk_demo': installWallWalkDemo(next); break;
    case 'event_sheet_add':
      next.eventSheets ||= [];
      next.eventSheets.push({ id: newId('sheet'), ...input, enabled: true });
      break;
    case 'event_group_add':
      next.eventGroups ||= [];
      next.eventGroups.push({ id: newId('group'), ...input });
      break;
    case 'event_group_update': {
      const group = next.eventGroups?.find(group => group.id === input.id);
      if (!group) throw new Error('Event group not found');
      Object.assign(group, input);
      break;
    }
    case 'event_sheet_update': {
      const sheet = next.eventSheets?.find(sheet => sheet.id === input.id);
      if (!sheet) throw new Error('Event sheet not found');
      Object.assign(sheet, input);
      break;
    }
    case 'events_update_rule': {
      const event = next.events.find(event => event.id === input.id);
      if (!event) throw new Error('Event not found');
      // The structural fields go through the same helpers the sheet's own drag and dialog use,
      // because assigning them in place would leave the list out of the order the runtime reads
      // (children must follow their parent's whole branch) and the project would fail validation.
      const { parentId, ownerId, forEachType, ...rest } = input;
      Object.assign(event, Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)));
      // The sheet stores "no additional conditions" as the absence of the field, so a tool call
      // that clears the list leaves the same document an editor edit would.
      if (Array.isArray(event.conditions) && !event.conditions.length) delete event.conditions;
      // An empty string means "none", which is what a JSON call can send where the sheet sends null.
      if (parentId !== undefined) setEventParent(next, input.id, parentId === '' || parentId === null ? null : parentId);
      if (ownerId !== undefined || forEachType !== undefined) {
        // An empty owner is "no owner": the object scope fields are what the sheet's picker sets.
        setEventObjectContext(next, input.id,
          { ownerId: ownerId || undefined, forEachType: forEachType || undefined });
      }
      break;
    }
    case 'map_add_room': addRoom(next, input); break;
    case 'map_add_entity':
      if (input.type === 'player') {
        const move = { ...input };
        // Moving the start relocates it; the shape's angle default 0 must not
        // silently re-point an existing player that was not asked to turn.
        if (!Object.hasOwn(args, 'angle')) delete move.angle;
        Object.assign(next.map.entities.find(entity => entity.type === 'player'), move);
      } else {
        const entity = { id: newId('entity'), ...input };
        // A light object is only a light when it carries its light settings: the
        // renderer skips an entity without them, and this tool has no light fields.
        if (entity.type === 'light') entity.light = { color: '#ffbd72', intensity: 1, radius: 192 };
        next.map.entities.push(entity);
      }
      break;
    case 'map_update_wall': {
      const wall = next.map.walls.find(item => item.id === input.id);
      if (!wall) throw new Error('Wall not found');
      Object.assign(wall, input);
      break;
    }
    case 'sector_update': {
      const sector = next.map.sectors?.find(sector => sector.id === input.id);
      if (!sector) throw new Error('Sector not found');
      const { door, elevator, ...fields } = input;
      Object.assign(sector, fields);
      if (door === null) delete sector.door;
      else if (door) sector.door = door;
      if (elevator === null) delete sector.elevator;
      else if (elevator) sector.elevator = elevator;
      break;
    }
    case 'entity_set_visual': {
      const entity = next.map.entities.find(entity => entity.id === input.id);
      if (!entity) throw new Error('Entity not found');
      if (input.light && entity.type !== 'light') throw new Error('Only light objects can emit a point light');
      Object.assign(entity, input);
      if (input.animation === null) delete entity.animation;
      break;
    }
    case 'entity_set_physics': {
      const entity = next.map.entities.find(entity => entity.id === input.id);
      if (!entity) throw new Error('Entity not found');
      if (input.shape === 'ball') {
        // A ball's height must be twice its radius, but the field defaults are
        // independent (height 32, radius 12), so a ball created with defaults was
        // invalid. Derive the dimension the caller did not supply.
        const explicitHeight = Object.hasOwn(args, 'height');
        const explicitRadius = Object.hasOwn(args, 'radius');
        if (!explicitHeight) input.height = input.radius * 2;
        else if (!explicitRadius) input.radius = input.height / 2;
      }
      const { id, ...physics } = input;
      entity.physics = physics;
      break;
    }
    case 'environment_set_lighting': {
      const current = normalizeLighting(next.environment.lighting);
      const merged = { ...current, ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) };
      for (const group of ['ambient', 'sky', 'sun'])
        if (input[group]) merged[group] = { ...current[group], ...input[group] };
      // Every scalar goes through the same clamp the panel and the renderer use, so a tool call
      // cannot store a value the shader would then have to guard against.
      next.environment.lighting = normalizeLighting(merged);
      report = { lighting: next.environment.lighting, summary: lightingSummary(next.environment.lighting) };
      break;
    }
    case 'camera_update': {
      const cameras = (next.map.entities || []).filter(entity => entity.type === 'camera');
      const camera = cameras.find(entity => entity.id === input.camera)
        || cameras.find(entity => entity.name.toLowerCase() === input.camera.toLowerCase());
      if (!camera) throw new Error(`Unknown camera: ${input.camera}`);
      if (input.projection !== undefined) camera.cameraProjection = input.projection;
      if (input.fov !== undefined) camera.cameraFov = input.fov;
      if (input.near !== undefined) camera.cameraNear = input.near;
      if (input.far !== undefined) camera.cameraFar = input.far;
      if (input.size !== undefined) camera.cameraSize = input.size;
      if (input.keepAspect !== undefined) camera.cameraKeepAspect = input.keepAspect;
      if (input.exposure !== undefined) camera.cameraExposure = input.exposure;
      if (input.roll !== undefined) camera.cameraRoll = input.roll;
      if (input.pitch !== undefined) camera.cameraPitch = input.pitch;
      if (input.height !== undefined) camera.cameraHeight = input.height;
      if (input.cullLayers !== undefined) camera.cameraCullLayers = [...input.cullLayers];
      // Only one camera starts current, so setting this clears the flag on the others.
      if (input.current !== undefined) {
        for (const other of cameras) delete other.cameraActive;
        if (input.current) camera.cameraActive = true;
      }
      if (camera.cameraNear !== undefined && camera.cameraFar !== undefined && camera.cameraFar <= camera.cameraNear)
        throw new Error('Camera far plane must be beyond the near plane');
      report = { camera: { id: camera.id, name: camera.name, ...cameraSettings(camera), summary: cameraSummary(camera) } };
      break;
    }
    case 'environment_set_visuals':
      Object.assign(next.environment, input);
      if (Object.hasOwn(input, 'skyAsset')) delete next.environment.skybox;
      break;
    case 'functions_set': {
      // Every declared field is carried, not just the ones the schema documents: an
      // asynchronous function sent back without its flag became a synchronous one, and its body's
      // `wait` then ran on the caller's frame with nothing to resume into.
      next.functions = (input.functions || []).map(fn => ({
        id: fn.id || newId('function'), name: fn.name, ...(fn.description ? { description: fn.description } : {}),
        returnType: fn.returnType || 'none',
        ...(fn.asynchronous ? { asynchronous: true } : {}),
        parameters: (fn.parameters || []).map(parameter => ({ name: parameter.name, type: parameter.type || 'any',
          ...(parameter.initial === undefined ? {} : { initial: parameter.initial }) })),
      }));
      report = { functions: next.functions.map(fn => `${fn.name}/${(fn.parameters || []).length} parameter(s)`) };
      break;
    }
    case 'events_pattern_apply': {
      const created = applyScriptPattern(next, input.pattern, input.params || {});
      report = { pattern: input.pattern, created: created.map(event => event.id), rules: created.map(event => event.name) };
      break;
    }
    case 'events_add_rule': {
      const event = { id: newId('event'), enabled: true, ...input };
      if (event.parentId) {
        if (!next.events.some(item => item.id === event.parentId)) throw new Error('Parent event not found');
        const ids = eventBranch(next.events, event.parentId);
        next.events.splice(next.events.findLastIndex(item => ids.has(item.id)) + 1, 0, event);
      } else next.events.push(event);
      break;
    }
    case 'events_delete_rule': {
      if (!next.events.some(event => event.id === input.id)) throw new Error('Unknown rule');
      const ids = eventBranch(next.events, input.id);
      removeEventBranch(next, input.id);
      report = `Deleted ${ids.size} rule${ids.size === 1 ? '' : 's'}.`;
      break;
    }
    case 'geometry_cut': cutLevelGeometry(next, input); break;
    case 'paths_set': next.paths = input.paths; break;
    case 'ramp_generate': {
      if (input.id) {
        const entity = next.map.entities.find(item => item.id === input.id);
        if (!entity || entity.type !== 'ramp') throw new Error('Ramp not found');
        const changes = Object.fromEntries(['slope', 'length', 'facing', ...PROFILE_FIELDS]
          .filter(key => input[key] !== undefined).map(key => [key, input[key]]));
        normalizeRamp(entity, changes);
        // Rebinding snaps the ramp onto the path's first waypoint and drops the object
        // offsets around it; editing the path it already uses must keep the placement.
        if (entity.ramp.pathId !== input.pathId)
          bindRampPath(next, entity, input.pathId, { profile: input.profile || entity.ramp.profile || 'ridge' });
        if (input.name) entity.name = input.name;
      } else addRamp(next, { ...input, length: input.length ?? 64 });
      break;
    }
    case 'ramp_set_profile': {
      const entity = next.map.entities.find(item => item.id === input.id);
      if (!entity || entity.type !== 'ramp') throw new Error('Ramp not found');
      normalizeRamp(entity, Object.fromEntries(PROFILE_FIELDS.filter(key => input[key] !== undefined).map(key => [key, input[key]])));
      break;
    }
    case 'project_replace': next = input.project; break;
  }
  validateProject(next);
  syncRampModels(next);
  validateProject(next);
  return { project: next, changed: true, ...(report ? { report } : {}) };
}

export function jsonSchemaForTool(tool) {
  // Zod v3 schemas are converted explicitly to keep the provider payload small.
  const properties = {};
  const required = [];
  for (const [key, original] of Object.entries(tool.shape)) {
    let schema = original;
    const optional = schema.isOptional();
    let nullable = false;
    while (['ZodOptional', 'ZodDefault', 'ZodNullable'].includes(schema._def.typeName)) {
      if (schema._def.typeName === 'ZodNullable') nullable = true;
      schema = schema._def.innerType;
    }
    const type = schema._def.typeName;
    let value;
    if (type === 'ZodString') value = { type: 'string' };
    else if (type === 'ZodNumber') value = { type: 'number' };
    else if (type === 'ZodBoolean') value = { type: 'boolean' };
    else if (type === 'ZodEnum') value = { type: 'string', enum: schema.options };
    else if (type === 'ZodArray') value = { type: 'array', items: { type: 'object', additionalProperties: true } };
    else value = { type: 'object', additionalProperties: true };
    if (nullable) value = { anyOf: [value, { type: 'null' }] };
    properties[key] = value;
    if (!optional) required.push(key);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}
