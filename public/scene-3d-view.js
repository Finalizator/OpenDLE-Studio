// The scene object editor's 3D viewport: a real renderer, not a picture.
//
// Godot's 3D view draws the scene itself, and so does this: imported models are the
// actual meshes with their materials, sprites are camera-facing billboards, lights are
// point lights that light the models, and the node under the pointer is picked with a
// ray against what is drawn. The 2D blueprint view keeps its 2D canvas; this module only
// owns the 3D canvas, so the two never fight over a rendering context.
//
// Coordinates: a scene object lives in Doom map space (x, y on the floor, z up) while
// Three is y-up. Node groups are Z-up children of a Y/Z-swapped world group, so their
// transforms stay readable; only raycast results and the camera are converted, by
// `toMap` and `toThree`.
import * as THREE from 'three/webgpu';
import { createBrowserRenderer } from './renderer-backend.js';
import { GLTFLoader } from '/vendor/three-addons/loaders/GLTFLoader.js';
import { clone as cloneModel } from '/vendor/three-addons/utils/SkeletonUtils.js';
import { ConvexGeometry } from '/vendor/three-addons/geometries/ConvexGeometry.js';
import { readModel, validateModelDocument } from '/shared/gltf.js';
import { modelPayload } from '/shared/model-payload.js';
import { settleModelMaterials } from '/shared/model-materials.js';
import { PANEL_DEFAULTS } from '/shared/panel.js';
import { WEDGE_INDICES, wedgeCorners } from '/shared/ramp.js';
import { compileGLSLEffect } from './shader-effects.js';
import { mix, output, screenUV, uniform, uv, vec4, viewportUV } from 'three/tsl';
import { buildGizmo, buildFaceArrows, disposeHandles, handleKey, paintHandles } from './gizmo.js';
import { actorIndex, actorForThing, actorSpriteLook } from '/shared/actors.js';
import { axisAmount, ringDegrees, scaleFactorFromDrag, GIZMO_LENGTH } from '/shared/gizmo-math.js';
import { sceneNodeDimensions, sceneNodePivot, sceneNodeSupportsTilt } from '/shared/scene-nodes.js';
import { modelOrientation } from '/shared/entity-visuals.js';
import { createWorldNodeObject, setWorldNodePose } from './world-media.js';
import { registerSpecularGlossinessExtension } from './specular-glossiness.js';

const MODEL_LIGHTING = { fill: .9, key: 2.8, rim: .6 };
/** A generated collision mesh is drawn in one colour no artwork uses, so it never reads as a model. */
const COLLISION_COLOR = '#f2a65a';
/** A hull is built from these many sampled vertices; a scan with a million of them needs no more. */
const COLLISION_HULL_POINTS = 4096;
/** Doom sprites are one pixel to the unit, so artwork with no size still draws. */
const DEFAULT_SPRITE = { width: 32, height: 40 };

/** Map space -> Three space. */
export function toThree(point) {
  return { x: point.x, y: point.z || 0, z: point.y };
}

/** Three space -> map space. */
export function toMap(point) {
  return { x: point.x, y: point.z, z: point.y };
}

export async function createScene3dView(canvas, { loadModel = null } = {}) {
  const { renderer } = await createBrowserRenderer(THREE.WebGPURenderer, canvas);
  renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#1f2024');
  const camera = new THREE.PerspectiveCamera(70, 1, .5, 60000);
  camera.up.set(0, 1, 0);

  // Studio lighting for imported models; the sprite billboards keep their own colour.
  scene.add(new THREE.HemisphereLight('#e8f0ff', '#454c58', MODEL_LIGHTING.fill));
  const key = new THREE.DirectionalLight('#fff3e2', MODEL_LIGHTING.key);
  key.position.set(.55, 1, .35).normalize().multiplyScalar(2048);
  const rim = new THREE.DirectionalLight('#93b7ff', MODEL_LIGHTING.rim);
  rim.position.set(-.5, .4, -.8).normalize().multiplyScalar(2048);
  scene.add(key, key.target, rim, rim.target);

  // The floor grid and the invisible ground plane the drop ray and ground drags use.
  const grid = new THREE.GridHelper(4096, 64, '#3b3f48', '#2b2d33');
  grid.material.transparent = true;
  grid.material.opacity = .55;
  scene.add(grid);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(120000, 120000), new THREE.MeshBasicMaterial({ visible: false }));
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // Nodes live in map space inside this group, so their transforms read like the data.
  const world = new THREE.Group();
  world.rotation.x = -Math.PI / 2;
  world.scale.y = -1;
  scene.add(world);

  const loader = new GLTFLoader();
  registerSpecularGlossinessExtension(loader, THREE);
  const modelCache = new Map(), textureCache = new Map();
  const groups = new Map();
  const mediaEntries = new Map(), videos = new Map();
  const usedVideos = new Set();
  let active = true;
  const gizmo = new THREE.Group();
  world.add(gizmo);
  let tool = 'move', handleMeshes = [], handleSignature = '';
  // Sprite nodes are billboards: quads that are turned towards the camera every frame,
  // which a mesh does reliably with either renderer backend.
  const billboards = new Set();
  // Per-object shaders, compiled once per shader id and shared by every object using it.
  const effectTime = uniform(0);
  const shaderEffects = new Map();
  let shadersById = new Map();
  // What is drawn behind an effect that samples the screen: a plastic strip or a pane of
  // glass refracts what is behind it instead of only being see-through.
  const screenTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
  const screenSize = new THREE.Vector2();
  // `iResolution` for Shadertoy effects: one uniform shared by every compiled effect.
  const effectResolution = uniform(new THREE.Vector2(1280, 720));
  // Groups whose material samples the screen; they sit out the background pass.
  const screenGroups = new Set();
  // `fromMaterial` may hand back a fresh material, so the samplers are tracked here.
  const screenMaterials = new WeakSet();

  // The key includes the source, so editing a shader recompiles instead of drawing the old one.
  function shaderSignature(shader) {
    return [shader.id, shader.source, JSON.stringify(shader.uniforms ?? {})].join('\u0000');
  }
  function effectFor(id) {
    const shader = id ? shadersById.get(id) : null;
    if (!shader) return null;
    const key = shaderSignature(shader);
    if (!shaderEffects.has(key)) {
      let compiled = null;
      try { compiled = compileGLSLEffect(shader, { screen: screenTarget.texture, resolution: effectResolution }); }
      catch (error) { compiled = null; canvas.dataset.shaderError = `scene-3d-view.js: ${error.message}`; console.warn(`Shader ${shader.name} failed to compile:`, error); }
      shaderEffects.set(key, compiled);
    }
    return shaderEffects.get(key);
  }

  /** Wraps a material with the object's own shader, when it has one. */
  function withShader(material, entity) {
    const effect = effectFor(entity?.shaderId);
    if (!effect) return material;
    try {
      const wrapped = renderer.library.fromMaterial(material);
      if (!wrapped) return material;
      wrapped.outputNode = mix(output, effect.effect(output, uv(), effectTime, screenUV), 1);
      if (effect.usesScreen) screenMaterials.add(wrapped);
      return wrapped;
    } catch (error) {
      // A shader that cannot wrap this material must not hide the object, and the edit
      // must not be silent either: the reason is reported on the canvas and in the log.
      canvas.dataset.shaderError = `${entity?.name || 'node'}: ${error.message}`;
      console.warn(`Shader on ${entity?.name || 'node'} failed: ${error.message}`);
      return material;
    }
  }
  /**
   * A panel's material. A panel with a shader is drawn through a node material whose
   * colour *is* what the shader returned, so a screen sample lands on screen instead of
   * being folded into a lit surface (which drew translucent panels as nothing at all).
   */
  function panelMaterial(panel, entity) {
    const effect = effectFor(entity?.shaderId);
    const color = panel.color || PANEL_DEFAULTS.color;
    const opacity = panel.opacity ?? PANEL_DEFAULTS.opacity;
    if (effect) {
      const shaded = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
      const tint = new THREE.Color(color);
      shaded.colorNode = effect.effect(vec4(tint.r, tint.g, tint.b, opacity), uv(), effectTime, viewportUV, effectResolution);
      if (effect.usesScreen) screenMaterials.add(shaded);
      return shaded;
    }
    const material = new THREE.MeshPhysicalMaterial({
      color, transparent: true, opacity,
      roughness: panel.roughness ?? PANEL_DEFAULTS.roughness, metalness: 0,
      emissive: new THREE.Color(color).multiplyScalar(.10),
      clearcoat: 1, clearcoatRoughness: .08, reflectivity: .8,
      transmission: 1, thickness: Math.max(6, (panel.thickness || 2) * 6), ior: 1.5,
      attenuationColor: new THREE.Color(color), attenuationDistance: 24,
      side: THREE.DoubleSide, depthWrite: false,
    });
    return withShader(material, entity);
  }







  // The selected node is framed by a box, so a translucent panel or an unlit sprite still
  // says which node is selected when a tint alone cannot be seen.
  const selectionOutline = new THREE.Box3Helper(new THREE.Box3(), 0xffc46b);
  selectionOutline.visible = false;
  selectionOutline.name = 'selection-outline';
  scene.add(selectionOutline);
  // Joint links: a dashed line through the anchor plus a marker where it pivots.
  const joints = new THREE.Group();
  world.add(joints);
  let assetsById = new Map(), entities = [], selectionId = null, selectedIds = new Set(), disposed = false;
  // The actor table decides how a class is drawn, not its artwork: a Spectre uses the Demon's
  // frames and is still a ghost.
  let actorLookup = null;

  function nodeHeight(entity) {
    if (entity.physics?.body && entity.physics.body !== 'none') return entity.physics.height || 32;
    if (entity.type === 'enemy') return 56;
    if (entity.type === 'light') return 8;
    return entity.height || 32;
  }

  function modelFor(asset) {
    let pending = modelCache.get(asset.id);
    if (!pending) {
      pending = (async () => {
        // A saved model's bytes are fetched for this view and dropped once parsed.
        const bytes = modelPayload(asset) || await loadModel?.(asset);
        if (!bytes) throw new Error(`Model ${asset.name} is not loaded yet`);
        const { json, binary } = readModel(bytes, asset.format);
        validateModelDocument(json, binary?.length);
        const loaded = await loader.parseAsync(asset.format === 'glb' ? bytes.buffer : new TextDecoder().decode(bytes), '');
        if (!loaded.scene) throw new Error(`Model ${asset.name} has no default scene`);
        settleModelMaterials(loaded.scene);
        return loaded;
      })();
      // A model that failed to parse must not poison the cache: the next edit retries it.
      pending.catch(() => { if (modelCache.get(asset.id) === pending) modelCache.delete(asset.id); });
      modelCache.set(asset.id, pending);
    }
    return pending;
  }

  function spriteTexture(asset) {
    let texture = textureCache.get(asset.id);
    if (!texture) {
      texture = new THREE.TextureLoader().load(asset.src);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      textureCache.set(asset.id, texture);
    }
    return texture;
  }

  function disposeCachedModel(pending) {
    pending.then(loaded => {
      const textures = new Set();
      loaded.scene.traverse(node => {
        const materials = node.material ? Array.isArray(node.material) ? node.material : [node.material] : [];
        for (const material of materials) for (const value of Object.values(material)) {
          if (value?.isTexture) textures.add(value);
        }
      });
      disposeGroup(loaded.scene);
      for (const texture of textures) texture.dispose();
    }, () => { /* Failed loads were already reported by their nodes. */ });
  }

  function disposeGroup(group) {
    group.traverse(node => {
      node.geometry?.dispose?.();
      const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
      for (const material of list) material.dispose?.();
    });
    group.removeFromParent();
  }

  function nativeSpace(group) {
    // The map and native Three spaces swap Y/Z. Two reflections preserve native artwork.
    const native = new THREE.Group();
    native.rotation.x = Math.PI / 2;
    native.scale.z = -1;
    group.rotation.set(0, 0, 0);
    group.add(native);
    return native;
  }

  function mediaTexture(entity, group) {
    const id = entity.projector?.assetId || entity.spriteAsset;
    const asset = id && assetsById.get(id);
    if (!asset) return null;
    if (asset.kind !== 'video') return spriteTexture(asset);
    const key = `${entity.id}/${asset.id}`;
    usedVideos.add(key);
    let entry = videos.get(key);
    if (entry && (entry.src !== asset.src || entry.loop !== entity.projector.loop)) {
      disposeVideo(entry); videos.delete(key); entry = null;
    }
    if (!entry) {
      const video = document.createElement('video');
      video.muted = true; video.playsInline = true; video.loop = entity.projector.loop !== false;
      video.preload = 'auto'; video.src = asset.src;
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace;
      entry = { video, texture, src: asset.src, loop: entity.projector.loop, autoplay: entity.projector.autoplay !== false };
      video.addEventListener('error', () => {
        if (entry.disposed) return;
        entry.group.userData.error = `Video ${asset.name} could not decode (${video.error?.message || 'unsupported media'})`;
        canvas.dataset.mediaError = entry.group.userData.error;
        console.warn(canvas.dataset.mediaError); report();
      });
      videos.set(key, entry);
    }
    entry.group = group;
    entry.autoplay = entity.projector.autoplay !== false;
    if (!active || !entry.autoplay) entry.video.pause();
    else if (entry.video.paused) entry.video.play().catch(error => {
      if (entry.disposed || !active || !entry.autoplay || error.name === 'AbortError' && entry.video.paused) return;
      canvas.dataset.mediaError = `Video ${asset.name}: ${error.message}`;
      console.warn(canvas.dataset.mediaError);
    });
    return entry.texture;
  }

  function disposeVideo(entry) {
    entry.disposed = true;
    entry.video.pause(); entry.video.removeAttribute('src'); entry.video.load(); entry.texture.dispose();
  }

  function setActive(value) {
    if (active === value) return;
    active = value;
    for (const entry of videos.values()) {
      if (!value) entry.video.pause();
      else if (entry.autoplay) entry.video.play().catch(error => {
        if (entry.disposed || !active || !entry.autoplay || error.name === 'AbortError' && entry.video.paused) return;
        canvas.dataset.mediaError = error.message; console.warn(`Scene video: ${error.message}`);
      });
    }
  }

  /**
   * A generated collision shape, drawn the way Godot draws debug collision.
   *
   * The shape is what the body is built from — a generated collision mesh when there is one, and
   * otherwise the parent's own geometry: its faces for a trimesh, the hull of those faces for a
   * convex shape, and the box the collider is for a bounding box. Nothing is drawn until the node's own
   * Show collision mesh is on — a shape that is always visible is a shape you cannot tell from
   * artwork.
   */
  function buildCollision(entity, group) {
    const collision = entity.collision;
    if (!collision.show) return group;
    const parent = entities.find(item => item.id === entity.parentId);
    // What is drawn is the collider: the simplified mesh when one was generated, or the model.
    const asset = (collision.asset && assetsById.get(collision.asset))
      || (parent?.modelAsset ? assetsById.get(parent.modelAsset) : null);
    const material = new THREE.MeshBasicMaterial({ color: COLLISION_COLOR, wireframe: true,
      transparent: true, opacity: .85, depthWrite: false });
    const scale = Math.max(.001, Number(parent?.modelScale) || 32);
    const native = nativeSpace(group);
    if (!asset || collision.mode === 'box') {
      // A bounding box, or a primitive node with no model: the size the node measured.
      const box = new THREE.Mesh(new THREE.BoxGeometry(collision.width, collision.height, collision.depth), material);
      box.position.set(0, collision.height / 2, 0);
      box.userData.collision = true;
      native.add(box);
      return group;
    }
    modelFor(asset).then(loaded => {
      if (group.userData.disposed) return;
      const object = cloneModel(loaded.scene);
      object.updateMatrixWorld(true);
      if (collision.mode === 'convex') {
        const points = [];
        object.traverse(node => {
          const attribute = node.geometry?.attributes?.position;
          if (!attribute) return;
          const stride = Math.max(1, Math.ceil(attribute.count / COLLISION_HULL_POINTS));
          const vertex = new THREE.Vector3();
          for (let index = 0; index < attribute.count; index += stride) {
            vertex.fromBufferAttribute(attribute, index).applyMatrix4(node.matrixWorld);
            points.push(vertex.clone());
          }
        });
        if (points.length < 4) return;
        const hull = new THREE.Mesh(new ConvexGeometry(points), material);
        hull.scale.setScalar(scale);
        hull.quaternion.fromArray(modelOrientation(parent));
        hull.userData.collision = true;
        native.add(hull);
      } else {
        object.traverse(node => { if (node.geometry) node.material = material; });
        object.scale.setScalar(scale);
        object.quaternion.fromArray(modelOrientation(parent));
        object.userData.collisionRoot = true;
        native.add(object);
      }
      report();
    }).catch(error => { group.userData.error = error.message; report(); });
    return group;
  }

  function buildEntity(entity) {
    const group = new THREE.Group();
    group.position.set(entity.x, entity.y, entity.z ?? entity.elevation ?? 0);
    group.rotation.z = (Number(entity.angle) || 0) * Math.PI / 180;
    group.userData.entityId = entity.id;
    if (entity.collision) return buildCollision(entity, group);
    const modelAsset = entity.modelAsset ? assetsById.get(entity.modelAsset) : null;
    if (entity.spritePlane || entity.projector || entity.terminal || entity.mesh) {
      const entry = createWorldNodeObject(THREE, entity, { texture: mediaTexture(entity, group),
        materialFactory: config => withShader(entity.mesh ? new THREE.MeshStandardMaterial(config) : new THREE.MeshBasicMaterial(config), entity) });
      setWorldNodePose(entry, { ...entity, x: 0, y: 0, z: 0, elevation: 0 }, 0, modelOrientation);
      nativeSpace(group).add(entry.object);
      if (entry.object.userData.billboard) billboards.add(entry.object);
      if (screenMaterials.has(entry.material)) screenGroups.add(group);
      mediaEntries.set(entity.id, entry);
      group.userData.media = entry.nodeKind;
    } else if (modelAsset) {
      const native = nativeSpace(group);
      // A box stands in until the model is parsed, so the node is never invisible.
      const placeholder = new THREE.Mesh(new THREE.BoxGeometry(32, 32, 32),
        new THREE.MeshStandardMaterial({ color: '#7b7f8c', transparent: true, opacity: .35 }));
      placeholder.userData.placeholder = true;
      group.add(placeholder);
      modelFor(modelAsset).then(loaded => {
        if (disposed || group.userData.disposed) return;
        const object = cloneModel(loaded.scene);
        object.userData.modelRoot = true;
        object.scale.setScalar(Number(entity.modelScale) || 32);
        object.quaternion.fromArray(modelOrientation(entity));
        object.traverse(node => {
          if (node.geometry) node.geometry = node.geometry.clone();
          if (!node.material) return;
          const wasArray = Array.isArray(node.material);
          const materials = wasArray ? node.material : [node.material];
          node.material = materials.map(source => {
            const material = source.clone();
            // Emissive is the selection tint, so remember what to restore it to.
            if (material.emissive) {
              material.userData.baseEmissive = material.emissive.getHex();
              material.emissive.setHex(selectedIds.has(entity.id) ? 0x4a4230 : 0);
            }
            return withShader(material, entity);
          });
          if (!wasArray) node.material = node.material[0];
          const assigned = Array.isArray(node.material) ? node.material : [node.material];
          if (assigned.some(material => screenMaterials.has(material))) screenGroups.add(group);
        });
        // Drop whatever stand-in the group still holds, then show the real mesh.
        for (const child of [...group.children]) {
          if (!child.userData.placeholder) continue;
          child.removeFromParent();
          child.geometry?.dispose?.();
          child.material?.dispose?.();
        }
        native.add(object);
        report();
      }).catch(error => { group.userData.error = error.message; report(); });
    } else if (entity.panel) {
      // A panel is drawn as the translucent slab it is, so a plastic strip curtain looks
      // like one and a rigid strip is a body you can push.
      const panel = entity.panel;
      const material = panelMaterial(panel, entity);
      // Inside the Z-up group local Z is up and local Y is map depth, so the slab's height
      // has to be its Z size; putting it on Y laid every strip flat on the floor.
      const slab = new THREE.Mesh(new THREE.BoxGeometry(panel.width, Math.max(.5, panel.thickness ?? 2), panel.height), material);
      slab.position.z = panel.height / 2;
      slab.userData.pickable = true;
      slab.userData.panel = true;
      group.userData.panel = true;
      if (screenMaterials.has(material)) screenGroups.add(group);
      group.add(slab);
    } else if (entity.spriteAsset) {
      const art = assetsById.get(entity.spriteAsset);
      const scale = Number(entity.spriteScale) || 1;
      const width = (art?.width || DEFAULT_SPRITE.width) * scale;
      const height = (art?.height || DEFAULT_SPRITE.height) * scale;
      const look = actorSpriteLook(actorLookup ? actorForThing(actorLookup, entity.doomType, entity.actorName) : null);
      const material = withShader(new THREE.MeshBasicMaterial({
        map: art?.src ? spriteTexture(art) : null, color: '#ffffff', side: THREE.DoubleSide,
        ...(look.blend === 'opaque'
          ? { transparent: false, alphaTest: .5 }
          : { transparent: true, alphaTest: 0, opacity: look.alpha, depthWrite: false }),
      }), entity);
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
      // Doom sprites hang from their bottom edge, so the quad is raised by half a height.
      quad.position.y = height / 2;
      quad.userData.pickable = true;
      quad.userData.billboard = true;
      billboards.add(quad);
      if (screenMaterials.has(material)) screenGroups.add(group);
      nativeSpace(group).add(quad);
    } else if (entity.physics?.shape === 'wedge') {
      // A ramp is drawn as the wedge it collides as, from the same six corners. The group is
      // Z-up here, so the ridge rises in local Z and the map's depth is local Y — the collider
      // uses Y-up, and this is that shape stood on end.
      const wedge = entity.physics;
      // The same six corners the collider uses, stood on end: this group is Z-up, so the map's
      // depth is local Y and the rise is local Z.
      const corners = wedgeCorners({ width: wedge.width, height: Math.max(.5, Number(wedge.height) || 0),
        depth: wedge.depth, facing: wedge.wedge?.facing });
      const positions = new Float32Array(corners.length * 3);
      corners.forEach((corner, index) => {
        positions[index * 3] = corner[0]; positions[index * 3 + 1] = corner[2]; positions[index * 3 + 2] = corner[1];
      });
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      // Swapping the depth and up axes mirrors the shape, which turns every face inside out, so
      // the triangles are wound the other way to keep them pointing outwards.
      const indices = [];
      for (let index = 0; index < WEDGE_INDICES.length; index += 3) {
        indices.push(WEDGE_INDICES[index], WEDGE_INDICES[index + 2], WEDGE_INDICES[index + 1]);
      }
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      // Deliberately not the room's orange: the default walls are orange, and a ramp the same
      // colour as the wall it leans on is a ramp you cannot pick out in the editor.
      const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({
        color: '#6f5bd0', transparent: true, opacity: .92, side: THREE.DoubleSide }));
      mesh.userData.pickable = true;
      group.add(mesh);
    } else if (entity.type === 'light' || entity.type === 'camera' || entity.sound || entity.nodeKind === 'node3d' || entity.nodeKind === 'marker' || entity.area) {
      const color = entity.type === 'light' ? '#ffd06b' : entity.type === 'camera' ? '#d8c4ff'
        : entity.sound ? '#88ccff' : '#b2a1e8';
      const dimension = sceneNodeDimensions(entity);
      const geometry = entity.area
        ? entity.area.shape === 'sphere' ? new THREE.SphereGeometry(dimension.width / 2, 16, 10)
          : entity.area.shape === 'capsule' ? new THREE.CapsuleGeometry(dimension.width / 2,
            Math.max(0, dimension.height - dimension.width), 4, 12).rotateX(Math.PI / 2)
            : new THREE.BoxGeometry(dimension.width, dimension.depth, dimension.height)
        : entity.type === 'light' ? new THREE.SphereGeometry(10, 12, 8)
          // A camera reads as a lens: a cone points where it is looking.
          : entity.type === 'camera' ? new THREE.ConeGeometry(12, 26, 12).rotateX(Math.PI / 2)
            : entity.sound ? new THREE.ConeGeometry(14, 24, 16) : new THREE.OctahedronGeometry(10);
      const wire = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color, wireframe: true }));
      wire.position.z = entity.area ? dimension.height / 2 : 12;
      group.add(wire);
    } else {
      const height = nodeHeight(entity);
      const geometry = entity.type === 'enemy' ? new THREE.CapsuleGeometry(12, Math.max(1, height - 24), 6, 12).rotateX(Math.PI / 2)
        : entity.type === 'pickup' ? new THREE.OctahedronGeometry(16) : new THREE.BoxGeometry(24, 24, height);
      const box = new THREE.Mesh(geometry,
        new THREE.MeshStandardMaterial({ color: entity.type === 'enemy' ? '#d87568' : entity.type === 'pickup' ? '#7ddbb1' : '#9aa0b4', transparent: true, opacity: .8 }));
      box.position.z = height / 2;
      box.userData.pickable = true;
      box.userData.placeholder = true;
      group.add(box);
    }
    if (entity.type === 'light' && entity.light) {
      group.add(new THREE.PointLight(entity.light.color || '#ffbd72', Number(entity.light.intensity) || 1,
        Number(entity.light.radius) || 192, 1.4));
    }
    return group;
  }

  function entityFor(object) {
    for (let node = object; node; node = node.parent) if (node.userData.entityId) return node.userData.entityId;
    return null;
  }
  function nodeScreenBounds() {
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    scene.updateMatrixWorld();
    const result = [];
    for (const [id, group] of groups) {
      const box = new THREE.Box3().setFromObject(group);
      if (box.isEmpty()) continue;
      const points = [];
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const point = new THREE.Vector3(x, y, z).project(camera);
          if (point.z < -1 || point.z > 1) continue;
          points.push({ x: (point.x + 1) * rect.width / 2, y: (1 - point.y) * rect.height / 2 });
        }
      if (!points.length) continue;
      result.push({ id, left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
        top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)) });
    }
    return result;
  }

  /** Frames the selected node, padded so the box does not sit inside its faces. */
  function outlineSelection() {
    const box = new THREE.Box3();
    for (const id of selectedIds) {
      const group = groups.get(id);
      if (group) box.union(new THREE.Box3().setFromObject(group));
    }
    if (box.isEmpty()) { selectionOutline.visible = false; return; }
    const padding = Math.max(2, Math.min(24, box.getSize(new THREE.Vector3()).length() * 0.02));
    selectionOutline.box.copy(box.expandByScalar(padding));
    selectionOutline.visible = true;
  }

  function highlight() {
    outlineSelection();
    for (const [id, group] of groups) {
      const selected = selectedIds.has(id);
      group.traverse(node => {
        const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
        for (const material of list) {
          if (material.emissive && material.userData.baseEmissive !== undefined) {
            material.emissive.setHex(selected ? 0x4a4230 : material.userData.baseEmissive);
          }

          // A selected sprite is tinted, because a billboard has no faces to light up.
          if (node.userData.billboard && material.color) material.color.set(selected ? '#ffe9a8' : '#ffffff');
        }
      });
    }
  }

  function updateGizmo() {
    const entity = entities.find(item => item.id === selectionId);
    const dimensions = entity && sceneNodeDimensions(entity);
    gizmo.visible = Boolean(entity && tool !== 'select' && (tool !== 'form' || dimensions));
    if (!gizmo.visible) return;
    const axes = tool === 'rotate' && !sceneNodeSupportsTilt(entity) ? ['z'] : ['x', 'y', 'z'];
    const signature = `${tool}/${axes}/${tool === 'form' ? JSON.stringify(dimensions) : ''}`;
    if (signature !== handleSignature) {
      disposeHandles(handleMeshes);
      handleMeshes = tool === 'form' ? buildFaceArrows({ half: {
        width: dimensions.width / 2, height: dimensions.depth / 2, depth: dimensions.height / 2,
      } }) : buildGizmo(tool, axes);
      gizmo.add(...handleMeshes);
      handleSignature = signature;
    }
    const pivot = tool === 'rotate' ? sceneNodePivot(entity)
      : { x: entity.x, y: entity.y, z: (entity.z ?? entity.elevation ?? 0) + (tool === 'form' ? dimensions.height / 2 : 0) };
    gizmo.position.set(pivot.x, pivot.y, pivot.z);
    if (tool === 'form') {
      const q = modelOrientation(sceneNodeSupportsTilt(entity) ? entity : { angle: entity.angle });
      gizmo.quaternion.set(-q[0], -q[2], -q[1], q[3]);
    } else gizmo.rotation.set(0, 0, 0);
    const position = gizmo.getWorldPosition(new THREE.Vector3());
    const scale = Math.max(.1, camera.position.distanceTo(position) * Math.tan(camera.fov * Math.PI / 360) * 2 * 80 /
      Math.max(1, canvas.clientHeight) / GIZMO_LENGTH);
    gizmo.scale.setScalar(tool === 'form' ? 1 : scale);
    if (tool === 'form') for (const handle of handleMeshes) handle.scale.setScalar(scale);
    gizmo.updateMatrixWorld(true);
    const project = point => {
      const projected = point.project(camera);
      return `${Math.round((projected.x + 1) * canvas.clientWidth / 2)},${Math.round((1 - projected.y) * canvas.clientHeight / 2)}`;
    };
    canvas.dataset.gizmoOrigin = project(position.clone());
    if (tool === 'form') {
      canvas.dataset.gizmoTips = handleMeshes.filter(mesh => mesh.userData.part === 'tip')
        .map(mesh => `${handleKey(mesh)}:${project(mesh.localToWorld(new THREE.Vector3(0, 38, 0)))}`).join(';');
    } else {
      canvas.dataset.gizmoTips = axes.map(axis => {
        const values = ['x', 'y', 'z'].map(key => tool === 'rotate'
          ? key === axis ? 0 : GIZMO_LENGTH * .95 / Math.SQRT2
          : key === axis ? GIZMO_LENGTH * (tool === 'scale' ? .8 : 1) : 0);
        return `${axis}:${project(gizmo.localToWorld(new THREE.Vector3(...values)))}`;
      }).join(';');
    }
    canvas.dataset.transformMode = tool;
  }

  /** Draws one dashed link per joint, from each object to the joint's anchor. */
  function buildJoints(jointList) {
    for (const child of [...joints.children]) {
      child.geometry?.dispose?.();
      child.material?.dispose?.();
      joints.remove(child);
    }
    if (!jointList?.length) return;
    const byId = new Map(entities.map(entity => [entity.id, entity]));
    const positions = [], anchorPoints = [];
    for (const joint of jointList) {
      const anchor = joint.anchor || { x: 0, y: 0, z: 0 };
      anchorPoints.push(anchor.x, anchor.y, (anchor.z || 0) + 2);
      for (const side of [joint.a, joint.b]) {
        const entity = byId.get(side);
        if (!entity) continue;
        const height = (entity.physics?.height || 32) / 2;
        positions.push(entity.x, entity.y, (entity.elevation || 0) + height, anchor.x, anchor.y, anchor.z || 0);
      }
    }
    if (positions.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      const material = new THREE.LineDashedMaterial({ color: '#78d6ff', dashSize: 8, gapSize: 6, transparent: true, opacity: .9 });
      const lines = new THREE.LineSegments(geometry, material);
      lines.computeLineDistances();
      joints.add(lines);
    }
    if (anchorPoints.length) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(anchorPoints, 3));
      const material = new THREE.PointsMaterial({ color: '#78d6ff', size: 6, sizeAttenuation: false });
      joints.add(new THREE.Points(geometry, material));
    }
  }

  /** Replaces what the viewport draws, keeping the loaded models and textures. */
  function setScene(sceneEntities, assets, jointList = [], shaderList = [], actors = []) {
    entities = sceneEntities || [];
    actorLookup = actors?.length ? actorIndex(actors) : null;
    const nextAssets = new Map((assets || []).map(asset => [asset.id, asset]));
    for (const [id, texture] of textureCache) if (nextAssets.get(id)?.src !== assetsById.get(id)?.src) {
      texture.dispose(); textureCache.delete(id);
    }
    for (const [id, pending] of modelCache) {
      const next = nextAssets.get(id), previous = assetsById.get(id);
      if (!next || next.src !== previous?.src || next.format !== previous?.format) {
        modelCache.delete(id); disposeCachedModel(pending);
      }
    }
    assetsById = nextAssets;
    const wantedShaders = new Map((shaderList || []).map(shader => [shader.id, shader]));
    // A different shader set means the cached wrappers are stale.
    for (const key of [...shaderEffects.keys()]) if (!wantedShaders.has(key.split('\u0000')[0])) shaderEffects.delete(key);
    shadersById = wantedShaders;
    screenGroups.clear();
    for (const entry of mediaEntries.values()) entry.terminal?.dispose();
    mediaEntries.clear();
    usedVideos.clear();
    for (const group of groups.values()) { group.userData.disposed = true; disposeGroup(group); }
    groups.clear();
    billboards.clear();
    for (const entity of entities) {
      const group = buildEntity(entity);
      groups.set(entity.id, group);
      world.add(group);
    }
    for (const [key, entry] of videos) if (!usedVideos.has(key)) { disposeVideo(entry); videos.delete(key); }
    // One grid square is 64 units, and the grid grows with the scene.
    const span = Math.max(512, ...entities.map(entity => Math.max(Math.abs(entity.x), Math.abs(entity.y)) * 2));
    grid.scale.setScalar(Math.max(1, Math.round(span / 4096 * 8) / 8));
    buildJoints(jointList);
    highlight();
    report();
  }

  function resize() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return false;
    const ratio = renderer.getPixelRatio();
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    screenSize.set(Math.round(width * ratio), Math.round(height * ratio));
    return true;
  }

  /** True while a group whose material reads the screen is actually on screen. */
  function needsScreenPass() {
    for (const group of screenGroups) {
      let shown = group.visible;
      for (let node = group.parent; node && shown; node = node.parent) shown = node.visible;
      if (shown) return true;
    }
    return false;
  }

  function render(dt = 0) {
    if (disposed || !resize()) return;
    updateGizmo();
    effectTime.value += Math.min(.1, Math.max(0, dt));
    // Billboards keep their height and turn towards the camera, like a Doom sprite.
    for (const quad of billboards) if (quad.parent) quad.lookAt(camera.position);
    effectResolution.value.set(screenSize.x, screenSize.y);
    canvas.dataset.screenGroups = String(screenGroups.size);
    canvas.dataset.screenPass = String(needsScreenPass());
    // What is actually drawn per node kind, so an invisible node can be told apart from
    // one that was never built.
    let panelGroups = 0;
    for (const group of groups.values()) if (group.children.some(child => child.userData.panel)) panelGroups++;
    canvas.dataset.panels = String(panelGroups);
    for (const kind of ['mesh', 'spritePlane', 'projector', 'terminal']) {
      canvas.dataset[kind] = String([...mediaEntries.values()].filter(entry => entry.nodeKind === kind).length);
    }
    // What is behind a refractive object has to be drawn before the object itself, so
    // the screen-sampling panels are drawn into a target with themselves hidden.
    renderer.render(scene, camera);
    // The background for the *next* frame is captured after this one is drawn, never
    // during: sampling a target that is being written in the same pass leaves the strip
    // with no fragment output at all, which is what made the curtain invisible.
    if (needsScreenPass()) {
      if (screenTarget.width !== screenSize.x || screenTarget.height !== screenSize.y) screenTarget.setSize(screenSize.x, screenSize.y);
      const hidden = [];
      for (const group of screenGroups) if (group.visible) { hidden.push(group); group.visible = false; }
      renderer.setRenderTarget(screenTarget);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      for (const object of hidden) object.visible = true;
    }
  }

  /** Counts the drawn node kinds, the way the layout view reports its world parts. */
  function report() {
    let models = 0, sprites = 0, boxes = 0, failed = 0;
    for (const group of groups.values()) {
      if (group.userData.error) failed++;
      // A model group also holds a temporary placeholder until the mesh arrives, so the
      // count walks every child instead of trusting the first one.
      const children = [];
      group.traverse(child => { if (!child.isLight) children.push(child); });
      if (!children.length) continue;
      if (children.some(child => child.userData.billboard)) sprites++;
      else if (children.some(child => child.userData.modelRoot)) models++;
      if (children.some(child => child.userData.placeholder)) boxes++;
    }
    canvas.dataset.nodes = String(groups.size);
    canvas.dataset.models = String(models);
    canvas.dataset.sprites = String(sprites);
    canvas.dataset.placeholders = String(boxes);
    canvas.dataset.failed = String(failed);
    canvas.dataset.selection = selectionId || '';
    canvas.dataset.selectionCount = String(selectedIds.size);
  }

  function pointerRay(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, camera);
    return raycaster;
  }

  /** The node under the pointer, in map space, or null over empty space. */
  function pickNode(clientX, clientY) {
    for (const hit of pointerRay(clientX, clientY).intersectObjects(world.children, true)) {
      const id = entityFor(hit.object);
      if (id) return { id, point: toMap(hit.point) };
    }
    return null;
  }

  /** Where the pointer meets the floor, for drops and ground drags. */
  function groundPoint(clientX, clientY) {
    const hit = pointerRay(clientX, clientY).intersectObject(ground, false)[0];
    return hit ? toMap(hit.point) : null;
  }

  function hitHandle(clientX, clientY) {
    if (!gizmo.visible) return null;
    const hit = pointerRay(clientX, clientY).intersectObjects(handleMeshes, false)[0];
    const key = hit && handleKey(hit.object);
    paintHandles(handleMeshes, key || null);
    canvas.dataset.gizmoHover = key || '';
    return hit ? { axis: hit.object.userData.face?.axis || hit.object.userData.axis,
      side: hit.object.userData.face?.side || 1 } : null;
  }

  function beginTransform(clientX, clientY, handle) {
    const position = gizmo.getWorldPosition(new THREE.Vector3()), view = camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(view, position);
    const point = pointerRay(clientX, clientY).ray.intersectPlane(plane, new THREE.Vector3());
    const origin = position.clone().project(camera), rect = canvas.getBoundingClientRect();
    return { ...handle, plane, press: point ? toMap(point) : null,
      direction: toMap(new THREE.Vector3(handle.axis === 'x' ? 1 : 0, handle.axis === 'y' ? 1 : 0,
        handle.axis === 'z' ? 1 : 0).transformDirection(gizmo.matrixWorld)),
      centre: [rect.left + (origin.x + 1) * rect.width / 2, rect.top + (1 - origin.y) * rect.height / 2],
      view: toMap(view), reference: GIZMO_LENGTH * gizmo.scale.x, startX: clientX, startY: clientY };
  }

  function transformDelta(drag, clientX, clientY) {
    const point = pointerRay(clientX, clientY).ray.intersectPlane(drag.plane, new THREE.Vector3());
    const current = point && toMap(point), axis = [drag.direction.x, drag.direction.y, drag.direction.z];
    const amount = axisAmount(current && [current.x, current.y, current.z],
      drag.press && [drag.press.x, drag.press.y, drag.press.z], axis);
    const from = Math.atan2(drag.startY - drag.centre[1], drag.startX - drag.centre[0]);
    const to = Math.atan2(clientY - drag.centre[1], clientX - drag.centre[0]);
    return { [drag.axis]: amount, amount, axis: drag.axis, side: drag.side,
      angle: (drag.axis === 'z' ? -1 : 1) * ringDegrees({ axis, viewDirection: [drag.view.x, drag.view.y, drag.view.z], from, to }),
      scale: scaleFactorFromDrag({ amount, reference: drag.reference }) };
  }

  /** Aims the camera from a map-space eye and forward vector. */
  function aimCamera(eye, forward) {
    const position = toThree(eye), direction = toThree(forward);
    camera.position.set(position.x, position.y, position.z);
    camera.up.set(0, 1, 0);
    camera.lookAt(position.x + direction.x, position.y + direction.y, position.z + direction.z);
    camera.updateMatrixWorld();
  }

  /** Moves one node's group without rebuilding the scene, so a drag follows the pointer. */
  function setNodePosition(id, x, y) {
    const group = groups.get(id);
    if (group) group.position.set(x, y, group.position.z);
  }

  function select(id, ids = id ? [id] : []) {
    const next = new Set(ids);
    if (id === selectionId && next.size === selectedIds.size && [...next].every(value => selectedIds.has(value))) return;
    selectionId = id;
    selectedIds = next;
    highlight();
    updateGizmo();
    report();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    screenGroups.clear();
    for (const entry of mediaEntries.values()) entry.terminal?.dispose();
    mediaEntries.clear();
    for (const entry of videos.values()) disposeVideo(entry);
    videos.clear();
    disposeHandles(handleMeshes);
    screenTarget.dispose();
    for (const group of groups.values()) { group.userData.disposed = true; disposeGroup(group); }
    groups.clear();
    billboards.clear();
    for (const texture of textureCache.values()) texture.dispose();
    textureCache.clear();
    for (const pending of modelCache.values()) disposeCachedModel(pending);
    modelCache.clear();
    renderer.dispose();
  }

  return { scene, camera, renderer, setScene, render, resize, pickNode, nodeScreenBounds, groundPoint, aimCamera, setNodePosition, select, dispose,
    setTool(value) { tool = value; updateGizmo(); }, hitHandle, beginTransform, transformDelta, setActive };
}
