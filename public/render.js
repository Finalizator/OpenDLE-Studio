import * as THREE from 'three/webgpu';
import { uniform, float, vec2, vec3, vec4, attribute, varying, materialColor, positionWorld, positionGeometry, output, uv, screenUV, viewportUV, texture, sin, cos, cross, normalize, length, clamp, mix, fract, step,
  reference, materialRotation, modelWorldMatrix, cameraViewMatrix, cameraWorldMatrix, rotate } from 'three/tsl';
import { createBrowserRenderer, createRendererLease, createSurfaceGeometryCache } from './renderer-backend.js';
import { compileGLSLEffect } from './shader-effects.js';
import { createPostFxStack, toDisplaySpace } from './post-fx-pass.js';
import { LUT_SIZE, lutTableBytes, postFxParamDefault, postFxSignature } from '/shared/post-fx.js';
import { validateShaders } from '/shared/shaders.js';
import { sectorGeometry, createSectorIndex, entitySector, sectorShapes, sectorSurfaces, surfaceMaterials } from '/shared/sectors.js';
import { layerTransform } from '/shared/world-tools.js';
import { lowerTextureTop, wallQuadUv, flatUv, brushFaceUv } from '/shared/uv.js';
import { wallFaceTriangles } from '/shared/wall-openings.js';
import { brushGeometry, brushPolygonTriangles, isWaterBrush } from '/shared/brushes.js';
import { waterFaceDrawn, waterSettings } from '/shared/water.js';
import { WAVE_DEFAULTS, animateWaterSurface, buildWaterSurface, waterSurfaceData } from '/shared/water-surface.js';
import { wallScroll, TICRATE } from '/shared/scrollers.js';
import { surfaceBrightness } from '/shared/light-levels.js';
import { verticalFov } from '/shared/game-settings.js';
import { engineTweaks } from '/shared/engine-tweaks.js';
import { normalizeLighting, sunDirection, rgbOf, lightingSummary } from '/shared/lighting.js';
import { MAX_DRAWN_LIGHTS, selectLights, lightSettings, lightPosition, lightDirection, attenuationCoefficients,
  lightIllumination, fadeLight, fadeFactor, MAX_SHADOWED_LIGHTS } from '/shared/dynamic-lights.js';
import { flashlightBeam } from '/shared/flashlight.js';
import { lightContributionNode, viewFacingNormalNode } from './reference-water-lighting.js';
import { cameraSettings, cameraVerticalFov, clipPlanes, orthogonalExtent, cameraSeesLayer } from '/shared/camera-settings.js';
import { freeCameraView, wallSegments } from '/shared/runtime.js';
import { switchPairs } from '/shared/switches.js';
import { screenTint } from '/shared/player-state.js';
import { GLTFLoader } from '/vendor/three-addons/loaders/GLTFLoader.js';
import { clone as cloneModel } from '/vendor/three-addons/utils/SkeletonUtils.js';
import { RoomEnvironment } from '/vendor/three-addons/environments/RoomEnvironment.js';
import RAPIER from '/vendor/rapier/rapier.mjs';
import { createPhysics } from '/shared/physics.js';
import { eyePosition, upVector, viewDirection } from '/shared/gravity.js';
import { restoreCulling, restoreVisibility, revealForWarmup, uncullDrawables } from '/shared/render-warmup.js';
import { skyView } from '/shared/sky-view.js';
import { decodeSkyImage, skyImageFormat } from './sky-textures.js';
import { virtualMeshProjectKey } from '/shared/virtual-mesh.js';
import { canvasSource, fitModelTextures } from '/shared/model-texture-fit.js';
import { settleModelMaterials } from '/shared/model-materials.js';
import { retryUnreadable } from '/shared/model-load-retry.js';
import { encodeVmesh2 } from '/shared/virtual-mesh.js';
import { createSkyMaterial, panoramaSkyNode } from './sky-material.js';
import { normalizeSkybox, coverageWindow, skyboxSignature, SKY_LAYER_DRAW_LIMIT, animationFrameAt, activeSkybox, SKY_FACES } from '/shared/skybox.js';
import { liveProjectPlan, entityRepresentation, entityMediaSignature, modelOrientation, modelWorldBox, modelPivotOffset as entityModelPivotOffset,
  modelScalePivotOffset as entityModelScalePivotOffset, entityOrigin, spriteWorldBox, spritePlacement } from '/shared/entity-visuals.js';
import { renderBufferSize } from '/shared/render-resolution.js';
import { readModel, validateModelDocument } from '/shared/gltf.js';
import { embeddedPayload, fetchPayload, modelPayload, modelPayloadKey, modelPayloadReady } from '/shared/model-payload.js';
import { registerSpecularGlossinessExtension } from './specular-glossiness.js';
import { PANEL_DEFAULTS } from '/shared/panel.js';
import { cloneNodeMaterial } from '/shared/node-material.js';
import { areaVolume, areaYaw } from '/shared/areas.js';
import { gameView, viewNeedsScissor } from '/shared/game-view.js';
import { gameLevelAssetIds } from '/shared/game-levels.js';
import { skyAssetFor, skyRequestName } from '/shared/sky.js';
import { createSpriteIndex } from '/shared/sprite-animation.js';
import { actorIndex, actorForThing, actorSpriteLook } from '/shared/actors.js';
import { createFrameStats, createDatasetWriter } from '/shared/perf.js';
import { createSurfaceBatcher, mergePiece } from '/shared/surface-batch.js';
import { materialById, materialDisplay, materialScale, wallSideMaterial } from '/shared/materials.js';
import { viewBob, weaponBob } from '/shared/player-motion.js';
import { WEDGE_INDICES, wedgeCorners } from '/shared/ramp.js';
import { createWorldNodeObject, createWorldTerminalController, gameplayCrosshairVisible, setWorldNodePose } from './world-media.js';
import { chunkFoliage, chunkVisible, foliageInstanceCount, foliageOf, instanceTransform, transformQuaternion } from '../shared/foliage.js';
import { brushFaceRecord } from '/shared/brush-batch.js';
import { MODEL_TEXTURE_LIMITS, MODEL_TEXTURE_MIN_SCALE, fitScaleForShare, fittedTextureSize, modelTexturePixels,
  reportedDeviceMemoryGB, textureBudgetPixels } from '/shared/model-texture-budget.js';
import { PHYSICS_SCALE } from '/shared/physics.js';
import { contactObjects, contactWaterDrops } from '/shared/reference-water-contact.js';
import { createReferenceWaterRuntime } from './reference-water-runtime.js';
import { createReferenceWaterScene } from './reference-water-scene.js';
import { createReferenceWaterPasses } from './reference-water-passes.js';
import { waterWorldLightNode } from './reference-water-lighting.js';

/**
 * A sprite that stands up, the way every Doom sprite does.
 *
 * `THREE.Sprite` always squares its quad to the *whole* camera basis, pitch included, so pitching
 * the view down laid the monsters and pickups flat on the floor as if the level were a sheet of
 * paper cut-outs. Doom billboards about the vertical axis only: a sprite turns to face the viewer
 * in yaw and stays standing, which is why a monster you look down on is a monster seen from above
 * and not one lying on its back. This material does exactly that — the quad is placed in world
 * space, its horizontal axis taken from the camera's own right vector flattened onto the floor
 * (which is never a zero-length projection, whatever the pitch) and its vertical axis from the
 * world's up. Everything else — `center`, `scale`, rotation, size attenuation — behaves as before.
 */
export class UprightSpriteMaterial extends THREE.SpriteNodeMaterial {
  get isUprightSpriteMaterial() { return true; }
  constructor(parameters = {}) {
    super(parameters);
    // A sprite always faces the camera, so which side of its quad counts as "front" means nothing —
    // and a mirrored rotation view is a *negative* scale, which reverses the winding. With the
    // default `FrontSide` every flipped frame was culled: the picture was not mirrored, it was gone.
    this.side = THREE.DoubleSide;
  }
  setupPositionView(builder) {
    const { object } = builder;
    const { positionNode, rotationNode, scaleNode, sizeAttenuation } = this;
    const worldPosition = modelWorldMatrix.mul(vec4(positionNode || vec3(0), 1));
    // The object's own x and y basis, **sign included**: `length()` threw a negative scale away, and
    // a negative one is how a mirrored rotation view is expressed (`spritePlacement`'s `drawWidth`).
    // A mirrored quad keeps its UVs, so flipping the geometry flips the picture: without this, a
    // Zombieman's mirrored views 2/8, 3/7 and 4/6 drew the *same* picture as their unmirrored twins
    // and a monster walking right looked like a monster walking left.
    let scale = vec2(modelWorldMatrix[0].x, modelWorldMatrix[1].y);
    if (scaleNode !== null) scale = scale.mul(vec2(scaleNode));
    let aligned = positionGeometry.xy;
    if (object.center && object.center.isVector2 === true) {
      aligned = aligned.sub(reference('center', 'vec2', object).sub(0.5));
    }
    aligned = rotate(aligned.mul(scale), float(rotationNode || materialRotation));
    // Size attenuation that is off scales by the distance along the view axis, so the picture
    // keeps one size on screen however far away it is.
    if (builder.camera.isPerspectiveCamera && sizeAttenuation === false) aligned = aligned.mul(cameraViewMatrix.mul(worldPosition).z.negate());
    const right = normalize(vec3(cameraWorldMatrix[0].x, 0, cameraWorldMatrix[0].z));
    return cameraViewMatrix.mul(vec4(worldPosition.xyz.add(vec3(right.x.mul(aligned.x), aligned.y, right.z.mul(aligned.x))), 1));
  }
}

/** A camera's own field of view, or null when it has none a projection can be built from. */
function validFov(value) {
  return Number.isFinite(value) && value > 1 && value < 179 ? value : null;
}

export const entityColors = { player: '#70ddba', enemy: '#ed8b83', pickup: '#efd17a', light: '#a9beff', decoration: '#a6a4bc', ramp: '#c98b4b', zone: '#5ce1c6', camera: '#d8c4ff' };
// Imported models are shaded as physical surfaces instead of Doom's flat light
// levels: the environment only adds reflections and a little fill, a hemisphere
// light lifts the shadows predictably, the key light separates faces and the rim
// picks them out of the background. Tuned against a dark Blockbench texture (mean
// sRGB 0.22) so a lit face lands near its authored tone instead of washing out to
// mid grey. Sector light still tints a model down to `ambientFloor`.
export const MODEL_LIGHTING = { environment: .18, fill: .9, key: 2.8, rim: .6, ambientFloor: .25 };

/**
 * The outward normal of a batch record's first triangle.
 *
 * World surfaces are merged without normals; the sun and the sky fill need one, and deriving it
 * from the vertices the record already carries means every caller — walls, floors, ceilings,
 * glows and mid-textures — gets the right normal without passing it. A degenerate triangle (a
 * zero-area sliver a map can legitimately contain) answers "straight up", which leaves it lit by
 * the sky fill rather than by an arbitrary direction.
 */
function faceNormal(positions, indices) {
  const at = index => [positions[index * 3], positions[index * 3 + 1], positions[index * 3 + 2]];
  const [a, b, c] = [at(indices[0] || 0), at(indices[1] || 1), at(indices[2] || 2)];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const length = Math.hypot(...n);
  return length > 1e-9 ? n.map(value => value / length) : [0, 1, 0];
}
let rapierReady;

/** A pixel count as a person reads it: 314M, 1.2G. */
const megapixels = pixels => (pixels >= 1e9
  ? `${Math.round(pixels / 1e8) / 10} billion pixels` : `${Math.round(pixels / 1e5) / 10} million pixels`);

/**
 * Model scenes decoded once per renderer and shared by the previews that use it.
 *
 * A project holding a 206 MB model costs 216 MB of decoded GLB plus 264 MB of decoded textures every
 * time a preview loads it — and Play is a second preview of the same level while the editor's 3D view
 * is still open. Without sharing, pressing Play decoded the model twice and the renderer ran out of
 * memory with no error, which is what "hit play and it crashed" was.
 *
 * A preview borrows the parsed scene and clones it; the clone shares geometry, materials and
 * textures, so nothing is decoded or uploaded twice. The scene is disposed when the last preview
 * using it lets go, and no preview ever disposes an object the cache owns (`sharedOwnedObjects`).
 */
const sharedModels = new WeakMap();
const sharedImages = new WeakMap();
const sharedSurfaceGeometries = new WeakMap();
/** How much picture data a preview sends to the GPU before it waits for the queue to take it. */
const UPLOAD_BATCH_BYTES = 32 * 1024 * 1024;
/** Objects a cached model owns. A preview that borrowed them must not dispose them. */
const sharedOwnedObjects = new Set();

/** Everything one cached scene owns, so borrowing previews know what not to dispose. */
function modelResources(scene) {
  const owned = { geometries: new Set(), materials: new Set(), textures: new Set() };
  scene?.traverse?.(node => {
    if (node.geometry) owned.geometries.add(node.geometry);
    const list = node.material ? (Array.isArray(node.material) ? node.material : [node.material]) : [];
    for (const material of list) {
      owned.materials.add(material);
      for (const value of Object.values(material)) if (value?.isTexture) owned.textures.add(value);
    }
  });
  return owned;
}

/**
 * Frees the decoded pictures of a cached model once every preview holding it has uploaded them.
 *
 * three keeps `texture.image` for the life of the texture, so a model's textures were held twice:
 * once on the GPU, where they are drawn from, and once in the renderer as decoded RGBA — 1.6 GB for
 * a 217 MB village model, at idle, for pixels nothing reads again. After the upload only the size is
 * kept. A later preview can borrow the model only on this same renderer, where its uploaded
 * textures remain available even though their CPU pixels have gone.
 */
function releaseUploadedPixels(entry) {
  if (entry.released || entry.users < 1 || entry.uploaded.size < entry.users) return;
  entry.released = true;
  const sources = new Set([...entry.owned.textures].map(texture => texture.source).filter(Boolean));
  for (const source of sources) releaseSourcePixels(source);
}

/** Lets go of the decoded picture behind a texture three has already uploaded. */
function releaseSourcePixels(source) {
  const image = source.data;
  if (!image || image.released) return;
  const width = image.width ?? 0, height = image.height ?? 0, depth = image.depth ?? 1;
  try {
    if (typeof image.close === 'function') image.close();
    else if (typeof image.getContext === 'function') { image.width = 0; image.height = 0; }
  } catch { /* a picture the browser already let go of */ }
  // The size stays: three reads it to describe the texture it has already created.
  source.data = { width, height, depth, data: null, released: true };
}

/** Lets go of every cached scene this preview used, disposing the ones nobody else holds. */
function releaseSharedModels(cache, used, token) {
  for (const entry of used.values()) {
    entry.users -= 1;
    entry.uploaded.delete(token);
    if (entry.users > 0) { releaseUploadedPixels(entry); continue; }
    const versions = cache.get(entry.assetId);
    if (versions?.get(entry.source) === entry) {
      versions.delete(entry.source);
      if (!versions.size) cache.delete(entry.assetId);
    }
    for (const set of [entry.owned.geometries, entry.owned.materials, entry.owned.textures]) {
      for (const object of set) { try { object.dispose(); } catch { /* already gone */ } sharedOwnedObjects.delete(object); }
    }
  }
  used.clear();
}

export async function createPreview(canvas, project, state, options = {}) {
  if (!options.editor) {
    rapierReady ||= RAPIER.init();
    await rapierReady;
  }
  const rendererLease = options.sharedRenderer?.borrow(canvas, THREE.CanvasTarget)
    || createRendererLease(await createBrowserRenderer(THREE.WebGPURenderer, canvas));
  try {
    return await createPreviewWithLease(canvas, project, state, options, rendererLease);
  } catch (error) {
    rendererLease.release();
    throw error;
  }
}

async function createPreviewWithLease(canvas, project, state, options, rendererLease) {
  const { editor = false, onMediaError = () => {}, virtualMeshSettings = {}, engineSettings = null } = options;
  const { renderer, status: rendererStatus, gpuDevice, gpuContext } = rendererLease;
  let modelCache = sharedModels.get(renderer);
  if (!modelCache) { modelCache = new Map(); sharedModels.set(renderer, modelCache); }
  let imageCache = sharedImages.get(renderer);
  if (!imageCache) { imageCache = new Map(); sharedImages.set(renderer, imageCache); }
  let surfaceCache = sharedSurfaceGeometries.get(renderer);
  if (!surfaceCache) { surfaceCache = createSurfaceGeometryCache(); sharedSurfaceGeometries.set(renderer, surfaceCache); }
  state.rendererStatus = rendererStatus;
  const defaultEngineTweaks = engineTweaks(virtualMeshSettings);
  let virtualMeshDrawing = false, virtualMeshRenderer = null, virtualMeshCamera = null;
  let virtualMeshPostProcessor = null, virtualMeshColor = null, virtualMeshCompositeTarget = null;
  let virtualMeshCompositePipeline = null, virtualMeshCompositeLayout = null;
  let virtualMeshModule = null, virtualMeshSceneKey = '', virtualMeshWantedKey = '';
  let virtualMeshBuildPromise = null, virtualMeshDebounce = null, virtualMeshFailedKey = '';
  let collectVirtualMeshBakePayload = null;
  let virtualMeshLatestState = state;
  let virtualMeshDirtyVersion = 0, virtualMeshLastRevision = '';
  let virtualMeshWidth = 0, virtualMeshHeight = 0;
  const virtualMeshCanvasFormat = gpuDevice && navigator.gpu?.getPreferredCanvasFormat?.();
  function setVirtualMeshStatus(message) {
    canvas.dataset.virtualMeshStatus = message;
    window.dispatchEvent(new CustomEvent('opendle-virtual-mesh-status', { detail: message }));
  }
  function destroyVirtualMeshRuntime() {
    virtualMeshRenderer?.destroy();
    virtualMeshPostProcessor?.destroy();
    virtualMeshColor?.destroy();
    virtualMeshCompositeTarget?.dispose();
    virtualMeshRenderer = virtualMeshCamera = virtualMeshPostProcessor = virtualMeshColor = virtualMeshCompositeTarget = null;
    virtualMeshSceneKey = '';
    virtualMeshWidth = virtualMeshHeight = 0;
  }
  function virtualMeshKey(state) {
    if (!gpuDevice || !virtualMeshCanvasFormat ||
      defaultEngineTweaks.virtualMeshEnabled === false) return '';
    return JSON.stringify([
      project.title,
      Number(state.worldRevision) || 0,
      virtualMeshDirtyVersion,
      defaultEngineTweaks.virtualMeshMemoryBudgetMB,
    ]);
  }
  async function buildVirtualMeshRuntime(state, key) {
    if (!collectVirtualMeshBakePayload) throw new Error('The active renderer is not ready to bake static surfaces.');
    const payload = await collectVirtualMeshBakePayload();
    if (!payload) throw new Error('This level has no eligible opaque static surfaces for virtual-mesh LOD.');
    payload.sky = project.environment.sky;
    payload.projectKey = virtualMeshProjectKey(project);
    let result = null;
    const packaged = await fetch('/virtual-mesh-cache/scene.json');
    if (packaged.ok) {
      const cached = await packaged.json();
      if (cached.projectKey === payload.projectKey) result = cached;
    }
    if (!result) {
      const sessionResponse = await fetch('/api/session');
      if (!sessionResponse.ok) throw new Error(`Could not read the local bake service token: HTTP ${sessionResponse.status}`);
      const session = await sessionResponse.json();
      const response = await fetch('/api/virtual-mesh/bake', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.token}` },
        body: JSON.stringify(payload),
      });
      result = await response.json();
      if (!response.ok) throw new Error(result.error || `Virtual-mesh bake failed: HTTP ${response.status}`);
    }
    virtualMeshModule ||= await import('/vendor/virtual-mesh/engine.js');
    virtualMeshModule.setStaticBasePath(result.staticBasePath);
    const candidate = new virtualMeshModule.VirtualMeshSceneRenderer(gpuDevice, result);
    try {
      await candidate.load(defaultEngineTweaks.virtualMeshMemoryBudgetMB);
      if (virtualMeshWantedKey !== key) {
        candidate.destroy();
        return;
      }
      const postProcessor = new virtualMeshModule.HdrPostProcessor(gpuDevice, virtualMeshCanvasFormat);
      destroyVirtualMeshRuntime();
      virtualMeshRenderer = candidate;
      virtualMeshPostProcessor = postProcessor;
      virtualMeshCamera = new virtualMeshModule.OrbitCamera();
      virtualMeshSceneKey = key;
      virtualMeshFailedKey = '';
      setVirtualMeshStatus(`ready · ${result.assets.length} streamed assets`);
    } catch (error) {
      candidate.destroy();
      throw error;
    }
  }
  function queueVirtualMeshBuild(key) {
    if (virtualMeshBuildPromise || virtualMeshDebounce || virtualMeshFailedKey === key || !key) return;
    virtualMeshDebounce = setTimeout(() => {
      virtualMeshDebounce = null;
      if (virtualMeshBuildPromise || virtualMeshFailedKey === key || virtualMeshWantedKey !== key) return;
      virtualMeshBuildPromise = buildVirtualMeshRuntime(virtualMeshLatestState, key)
        .catch(error => {
          if (virtualMeshWantedKey !== key) return;
          virtualMeshFailedKey = key;
          setVirtualMeshStatus(`fallback · ${error.message}`);
        })
        .finally(() => {
          virtualMeshBuildPromise = null;
          if (virtualMeshWantedKey && virtualMeshSceneKey !== virtualMeshWantedKey) {
            queueVirtualMeshBuild(virtualMeshWantedKey);
          }
        });
    }, 500);
  }
  function requestVirtualMesh(state) {
    virtualMeshLatestState = state;
    const key = virtualMeshKey(state);
    if (!key) {
      virtualMeshWantedKey = '';
      virtualMeshDrawing = false;
      if (defaultEngineTweaks.virtualMeshEnabled === false) {
        destroyVirtualMeshRuntime();
        setVirtualMeshStatus('disabled');
      }
      else setVirtualMeshStatus(rendererStatus.backend === 'webgpu'
        ? 'unavailable · WebGPU canvas format is missing' : `fallback · ${rendererStatus.fallbackReason}`);
      return;
    }
    if (key !== virtualMeshLastRevision) {
      destroyVirtualMeshRuntime();
      virtualMeshLastRevision = key;
      virtualMeshWantedKey = key;
      clearTimeout(virtualMeshDebounce);
      setVirtualMeshStatus('baking · normal rendering remains active');
    }
    queueVirtualMeshBuild(key);
    virtualMeshDrawing = virtualMeshSceneKey === key && Boolean(virtualMeshRenderer);
  }
  function ensureVirtualMeshTargets(width, height) {
    if (width === virtualMeshWidth && height === virtualMeshHeight) return;
    virtualMeshCompositeTarget?.dispose();
    virtualMeshColor?.destroy();
    const compositeDepth = new THREE.DepthTexture(width, height);
    compositeDepth.format = THREE.DepthFormat;
    compositeDepth.minFilter = THREE.NearestFilter;
    compositeDepth.magFilter = THREE.NearestFilter;
    virtualMeshCompositeTarget = new THREE.RenderTarget(width, height, {
      format: THREE.RGBAFormat, type: THREE.HalfFloatType, depthBuffer: true, depthTexture: compositeDepth,
      stencilBuffer: false,
    });
    postStackSignature = '';
    renderer.setRenderTarget(virtualMeshCompositeTarget);
    renderer.clear();
    renderer.setRenderTarget(null);
    virtualMeshColor = gpuDevice.createTexture({
      label: 'OpenDLE virtual-mesh color',
      size: { width, height },
      format: virtualMeshCanvasFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    virtualMeshWidth = width;
    virtualMeshHeight = height;
  }
  function createVirtualMeshCompositor(depthFormat) {
    if (virtualMeshCompositePipeline) return;
    const shader = gpuDevice.createShaderModule({ code: `
@group(0) @binding(0) var threeColor: texture_2d<f32>;
@group(0) @binding(1) var threeDepth: texture_depth_2d;
@group(0) @binding(2) var virtualColor: texture_2d<f32>;
@group(0) @binding(3) var virtualDepth: texture_depth_2d;
struct VertexOut { @builtin(position) position: vec4<f32> };
struct FragmentOut { @location(0) color: vec4<f32>, @builtin(frag_depth) depth: f32 };
@vertex fn vs(@builtin(vertex_index) index: u32) -> VertexOut {
  var out: VertexOut;
  let x = f32((index << 1u) & 2u);
  let y = f32(index & 2u);
  out.position = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  return out;
}
@fragment fn fs(@builtin(position) position: vec4<f32>) -> FragmentOut {
  let pixel = vec2<i32>(position.xy);
  let normalDepth = textureLoad(threeDepth, pixel, 0);
  let virtualDepthValue = textureLoad(virtualDepth, pixel, 0);
  let virtualPixel = textureLoad(virtualColor, pixel, 0);
  let normalPixel = textureLoad(threeColor, pixel, 0);
  let useVirtual = virtualDepthValue < 0.999999 && virtualDepthValue <= normalDepth + 0.00001;
  var output: FragmentOut;
  output.color = select(normalPixel, virtualPixel, useVirtual);
  output.depth = select(normalDepth, virtualDepthValue, useVirtual);
  return output;
}` });
    virtualMeshCompositeLayout = gpuDevice.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'unfilterable-float' } },
      { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
    ] });
    virtualMeshCompositePipeline = gpuDevice.createRenderPipeline({
      layout: gpuDevice.createPipelineLayout({ bindGroupLayouts: [virtualMeshCompositeLayout] }),
      vertex: { module: shader, entryPoint: 'vs' },
      fragment: { module: shader, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
      depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'always' },
      primitive: { topology: 'triangle-list' },
    });
  }
  function renderVirtualMeshAndComposite(state, dt, width, height) {
    ensureVirtualMeshTargets(width, height);
    const gpuTextureFor = texture => renderer.backend.get(texture)?.texture;
    const outputColor = gpuTextureFor(virtualMeshCompositeTarget.texture);
    const outputDepth = gpuTextureFor(virtualMeshCompositeTarget.depthTexture);
    if (!outputColor || !outputDepth) throw new Error('The active renderer did not expose a compositing target');
    createVirtualMeshCompositor(outputDepth.format);
    const eye = camera.getWorldPosition(new THREE.Vector3());
    const direction = camera.getWorldDirection(new THREE.Vector3());
    const target = eye.clone().add(direction);
    virtualMeshCamera.near = camera.near;
    virtualMeshCamera.far = camera.far;
    virtualMeshCamera.setDirectLookAt(
      [eye.x, eye.y, eye.z], [target.x, target.y, target.z],
      [camera.up.x, camera.up.y, camera.up.z], camera.fov,
    );
    const encoder = gpuDevice.createCommandEncoder({ label: 'OpenDLE virtual-mesh frame' });
    virtualMeshRenderer.renderFrame(
      encoder, virtualMeshCamera, width, height, dt, false,
      {
        errorThresholdPx: defaultEngineTweaks.virtualMeshErrorThresholdPx,
        memoryBudgetMB: defaultEngineTweaks.virtualMeshMemoryBudgetMB,
        visMode: 0, enableFrustumCulling: true, enableBackfaceCulling: true,
        enableOcclusionCulling: true, enablePrefetchFrustum: true, freezeLodCamera: false,
        netSim: { delayMs: 0, kbps: 0 },
      },
      virtualMeshPostProcessor, virtualMeshColor.createView(), Number(state.time) || 0, null, false,
    );
    const threeColor = gpuTextureFor(postTarget.texture);
    const threeDepth = gpuTextureFor(postTarget.depthTexture);
    const virtualColor = virtualMeshPostProcessor.targets?.hdrView;
    const virtualDepth = virtualMeshRenderer.targets?.depthView;
    if (!threeColor || !threeDepth || !virtualColor || !virtualDepth || !outputColor) {
      throw new Error('The active renderer did not expose color/depth textures for depth composition');
    }
    const bindGroup = gpuDevice.createBindGroup({
      layout: virtualMeshCompositeLayout,
      entries: [
        { binding: 0, resource: threeColor.createView() },
        { binding: 1, resource: threeDepth.createView() },
        { binding: 2, resource: virtualColor },
        { binding: 3, resource: virtualDepth },
      ],
    });
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: outputColor.createView(), loadOp: 'clear', storeOp: 'store',
        clearValue: { r: 0, g: 0, b: 0, a: 1 } }],
      depthStencilAttachment: { view: outputDepth.createView(), depthLoadOp: 'clear',
        depthStoreOp: 'store', depthClearValue: 1 },
    });
    pass.setPipeline(virtualMeshCompositePipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    gpuDevice.queue.submit([encoder.finish()]);
  }
  let shaderCompileError = '';
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    shaderCompileError = [gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment)].filter(Boolean).join('\n') || 'GPU shader compilation failed';
    canvas.dataset.shaderError = shaderCompileError;
  };
  renderer.setSize(800, 450, false);
  renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.info.autoReset = false;
  // The map's own lighting model (`lightmode` in MAPINFO), which decides how a sector's light
  // number becomes a brightness. Doom's mode crushes it; the standard mode does not. It is a `let`
  // because the editor keeps one preview across `switchLevel`: a level with a different mode used
  // to keep drawing the first level's curve for the whole session.
  let lightMode = Number(project.environment.lightMode) || 0;
  // What the author asked for beyond Doom's per-sector light: ambient fill, a sky/ground
  // hemisphere, the indirect bounce and one sun. All of it defaults to off, so a project that
  // never opened the lighting panel draws exactly what it drew before these settings existed.
  const lighting = normalizeLighting(project.environment.lighting);
  const sunVector = sunDirection(lighting.sun);
  const ambientColour = rgbOf(lighting.ambient.color), skyColour = rgbOf(lighting.sky.color), groundColour = rgbOf(lighting.sky.ground);
  const sunColour = rgbOf(lighting.sun.color);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(project.environment.sky);
  const camera = new THREE.PerspectiveCamera(70, 800 / 450, 1, 40000);
  // An orthogonal projection is a second camera kept in step with the first: three.js cannot change
  // a camera's projection type in place, and everything that looks at the view reads position and
  // orientation — which the two share — so only the render call has to choose between them.
  const orthoCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 40000);
  let projectionCamera = camera;
  const mediaRaycaster = new THREE.Raycaster(), mediaPointer = new THREE.Vector2();
  let geometry = editor ? sectorGeometry(project) : state.sectors;
  const textures = new Map();
  const borrowedImages = new Map();
  /** Skies decoded to float pixels (EXR, HDR): uploaded and freed once the level has loaded. */
  const decodedSkies = new Set();
  const worldNodes = new Map(), worldNodeList = [];
  const videoPlayers = new Map();
  let terminalController = null;
  function closeWorldTerminal() {
    return terminalController?.close() || false;
  }
  let assetMap = new Map((project.assets || []).map(asset => [asset.id, asset]));
  // A picture that belongs to a PBR material is drawn with its other maps too. The editor draws
  // the preview set and the game the baked one, which is what `materialDisplay` decides.
  const pbrByBaseColor = new Map(), pbrTextures = new Map();
  for (const record of project.materials || []) {
    const display = materialDisplay(record, { editor });
    if (!display.baseColor) continue;
    pbrByBaseColor.set(display.baseColor, { record, display });
    for (const id of [display.normal, display.roughness, display.metallic]) if (id) pbrTextures.set(id, null);
  }
  // Textures the engine draws itself, for marks no imported artwork exists for. A bullet hole
  // is the size of a thumbprint on a wall, and shipping a one-pixel idea as an asset would put
  // it in every project's library; a canvas drawn once and cached is enough.
  const builtinTextures = new Map();
  function builtinTexture(id) {
    let texture = builtinTextures.get(id);
    if (texture) return texture;
    const size = 32, canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const context = canvas.getContext('2d'), centre = size / 2;
    const ring = context.createRadialGradient(centre, centre, 0, centre, centre, centre);
    ring.addColorStop(0, 'rgba(4, 3, 2, 0.98)');
    ring.addColorStop(.30, 'rgba(10, 8, 6, 0.92)');
    ring.addColorStop(.52, 'rgba(46, 40, 34, 0.72)');
    ring.addColorStop(.70, 'rgba(150, 142, 130, 0.34)');
    ring.addColorStop(1, 'rgba(0, 0, 0, 0)');
    context.fillStyle = ring;
    context.fillRect(0, 0, size, size);
    // A few cracks, so the same mark at the same rotation does not read as a printed dot.
    context.strokeStyle = 'rgba(12, 10, 8, 0.45)'; context.lineWidth = 1;
    for (const angle of [.4, 1.9, 3.6, 5.2]) {
      context.beginPath();
      context.moveTo(centre + Math.cos(angle) * 2.5, centre + Math.sin(angle) * 2.5);
      context.lineTo(centre + Math.cos(angle) * 10, centre + Math.sin(angle) * 10);
      context.stroke();
    }
    texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    builtinTextures.set(id, texture);
    return texture;
  }
  function imageTexture(id) {
    if (!id) return null;
    if (id.startsWith('builtin:')) return builtinTexture(id);
    const result = textures.get(id);
    if (!result) throw new Error(`Preview image ${assetMap.get(id)?.name || id} (${id}) was not loaded`);
    return result;
  }
  /**
   * A picture that may legitimately be missing.
   *
   * Everything the level itself needs is loaded before the first frame, and a gap there is a real
   * import fault worth failing loudly. A *thing* can appear later than that — a monster's dropped
   * clip, an item a script spawns — and one absent picture must not end the game, which is what
   * "Preview failed: Preview image CLIPA0 was not loaded" did to a run that had just killed a
   * zombieman. Such a thing is drawn as nothing and reported once.
   */
  const missingPictures = new Set();
  function spriteTexture(id) {
    if (!id) return null;
    if (id.startsWith('builtin:')) return builtinTexture(id);
    const result = textures.get(id);
    if (result) return result;
    missingPictures.add(id);
    return null;
  }
  function modelBoundsForAsset(id) {
    const bounds = modelBounds.get(id);
    return bounds && !bounds.isEmpty() ? { min: bounds.min.toArray(), max: bounds.max.toArray() } : null;
  }
  function modelPivotForEntity(id, anchor, measure) {
    const entity = project.map.entities.find(candidate => candidate.id === id);
    const bounds = entity && modelBoundsForAsset(entity.modelAsset);
    if (!entity || !bounds) return null;
    return measure(entity, bounds, anchor);
  }
  const materials = new Set(), geometries = new Set();
  const batchGeometryEntries = new Map();
  /** Cached model scenes this preview borrowed, released when it is disposed (see `sharedModels`). */
  const borrowedModels = new Map();
  /** Who this preview is to the model cache, which counts the previews that have uploaded a model. */
  const previewToken = {};
  // Painted foliage: one InstancedMesh per chunk per layer, built once and culled per frame.
  const foliageGroup = new THREE.Group();
  foliageGroup.name = 'foliage';
  scene.add(foliageGroup);
  const foliageChunks = [];
  const foliageSignature = { value: null };
  // Which wall textures are see-through, and how. Doom draws a picture's transparent pixels as
  // holes (alpha test), while a texture that is *partly* transparent everywhere — Lullaby's sky
  // glow, its panes of glass — is blended instead. Testing those away erases them completely.
  const alphaModes = new Map();
  function alphaModeFor(image) {
    // The artwork's own pixels decide the mode, so the sample must not be smoothed: a
    // silhouette has hard edges, and averaging them on the way down to a small canvas turns
    // every edge pixel into partial alpha. Lullaby's mountains (0.002% partial at full size)
    // then looked like a glow and were blended with the depth test off, which erased the
    // ridges behind them.
    const sourceWidth = image.naturalWidth || image.width || 0, sourceHeight = image.naturalHeight || image.height || 0;
    if (!sourceWidth || !sourceHeight || !canvasSource(image)) return 'opaque';
    const scale = Math.min(1, 256 / Math.max(sourceWidth, sourceHeight));
    const width = Math.max(1, Math.round(sourceWidth * scale)), height = Math.max(1, Math.round(sourceHeight * scale));
    const surface = document.createElement('canvas');
    surface.width = width; surface.height = height;
    const context = surface.getContext('2d', { willReadFrequently: true });
    context.imageSmoothingEnabled = false;
    context.drawImage(image, 0, 0, width, height);
    const data = context.getImageData(0, 0, width, height).data;
    let transparent = 0, partial = 0;
    for (let at = 3; at < data.length; at += 4) {
      if (data[at] === 255) continue;
      transparent++;
      if (data[at] !== 0) partial++;
    }
    if (!transparent) return 'opaque';
    // A silhouette has a few anti-aliased edge pixels; a glow has thousands of them.
    return partial > width * height * 0.01 ? 'translucent' : 'masked';
  }
  // Dynamic lights, laid out the way `shared/dynamic-lights.js` describes: position and colour,
  // then the four attenuation numbers, the spot direction and the cone edges. Sixteen slots, but
  // which sixteen is decided per frame by importance rather than by authoring order.
  const lightPositions = Array.from({ length: MAX_DRAWN_LIGHTS }, () => new THREE.Vector3());
  const lightColors = Array.from({ length: MAX_DRAWN_LIGHTS }, () => new THREE.Color(0));
  const lightShapes = Array.from({ length: MAX_DRAWN_LIGHTS }, () => new THREE.Vector4(1, 0, 1, 0));
  const lightCones = Array.from({ length: MAX_DRAWN_LIGHTS }, () => new THREE.Vector4(0, 0, 1, -1));
  const lightEdges = Array.from({ length: MAX_DRAWN_LIGHTS }, () => new THREE.Vector2(1, 0));
  // Shadow maps, the way X-Ray does spot lights: one depth map per shadowed lamp, drawn from the
  // lamp's own point of view, and the fragment compares its own depth against it. X-Ray's deferred
  // `accum` pass shades only the pixels a light volume covers, which a forward renderer gets for
  // free — every surface evaluates the cone and a pixel outside it costs one multiply. What it must
  // pay for is the depth pass, so only the level's static geometry is drawn into it — the merged
  // world buffers and the brushes, culled against the lamp's own frustum — and only while a lamp
  // actually asks for shadows, and only when that lamp has moved since the map was drawn.
  const shadowMaps = Array.from({ length: MAX_SHADOWED_LIGHTS }, () => {
    const size = 1024;
    const depth = new THREE.DepthTexture(size, size);
    // A comparison sampler with linear filtering: every fetch is a hardware 2x2 PCF, which is what
    // X-Ray's `shadow_hw` relies on for its soft edge at four fetches a pixel.
    depth.compareFunction = THREE.LessEqualCompare;
    depth.minFilter = THREE.LinearFilter;
    depth.magFilter = THREE.LinearFilter;
    return {
      size, depth,
      target: new THREE.RenderTarget(size, size, { depthBuffer: true, depthTexture: depth }),
      camera: new THREE.PerspectiveCamera(90, 1, 8, 1024),
      // World position to (u, v, depth) in the map, texture adjustment included.
      matrix: uniform(new THREE.Matrix4()),
      // The map's angular texel size: a texel spans `distance * texel` world units.
      texel: uniform(0),
      caster: null,
    };
  });
  // A small constant depth bias on top of the depth pass's slope-scaled polygon offset.
  const shadowBias = uniform(.0001);
  // Shadow-map texels the sample moves along the surface normal (scaled by its distance from the
  // lamp), which removes acne on surfaces nearly parallel to the beam.
  const shadowOffset = uniform(1.5);
  const shadowStep = uniform(1 / 1024);
  // NDC to texture space: x and y from -1..1 to 0..1 with v running down (three's texture
  // convention on both backends), depth to 0..1 — WebGL's clip depth is -1..1, WebGPU's is 0..1.
  const shadowTexgen = new THREE.Matrix4();
  // One flag per slot *and* map: the map itself is shared, but only the lamp it was drawn for may
  // be shadowed by it, or a second lamp in the same room would multiply by a stranger's shadow.
  const lightShadowEnable = Array.from({ length: MAX_DRAWN_LIGHTS }, () => shadowMaps.map(() => uniform(0)));
  const lightNodes = lightPositions.map((position, index) => ({
    position: uniform(position), color: uniform(lightColors[index]),
    shape: uniform(lightShapes[index]), cone: uniform(lightCones[index]), edge: uniform(lightEdges[index]),
    shadows: lightShadowEnable[index], shadowMatrices: shadowMaps.map(map => map.matrix),
    shadowMaps: shadowMaps.map(map => map.depth), shadowTexels: shadowMaps.map(map => map.texel),
    shadowBias, shadowOffset, shadowStep,
  }));
  // Two maps at most (X-Ray's own budget is a small list), shared by all sixteen slots: a slot knows
  // which maps are its own through `light.shadows` and `light.shadowMatrices`.
  let shadowDrawnAt = -1, frameSerial = 0, shadowFailed = false, shadowMs = 0, shadowPasses = 0;
  const shadowScene = new THREE.Scene();
  // The rasterizer's slope-scaled depth bias, as X-Ray's `ps_r2_ls_depth_slope`: a face at a grazing
  // angle to the lamp is pushed back by as much as its depth changes across a texel, so it cannot
  // shadow itself, and a face square to the lamp is barely moved and still casts a tight shadow.
  const shadowOccluderMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 2 });
  const shadowOccluders = new Map();
  // Bumped whenever the set of occluders changes, so a map that was drawn against the old geometry
  // is drawn again.
  let occludersBuilt = 0;
  // Fade state per light id, so a lamp entering or leaving the sixteen fades instead of popping.
  const lightFades = new Map();
  let lightAuthored = 0;
  // Reused every frame for the light cull: allocating a frustum per frame is how a renderer turns
  // into a garbage collector.
  const lightFrustum = new THREE.Frustum(), lightProjection = new THREE.Matrix4(), lightBoundsSphere = new THREE.Sphere();
  const effectTime = uniform(0), effectEnabled = uniform(1);
  // Doom's fuzz clock: a ghost's stipple moves one step per tic, not once per drawn frame.
  const fuzzClock = uniform(0);
  // The light-amp visor lifts every surface to full brightness while its clock runs, which is the
  // whole of what it does in Doom. Zero leaves the sector lighting exactly as it is.
  const lightBoost = uniform(0);
  // The world shader adds these after the sector light has been gamma-mapped, so an untouched
  // setting adds a black nothing and the Doom palette keeps its exact brightness.
  const sunUniform = uniform(new THREE.Vector3(sunVector.x * lighting.sun.intensity,
    sunVector.y * lighting.sun.intensity, sunVector.z * lighting.sun.intensity));
  const sunTint = uniform(new THREE.Color(lighting.sun.enabled
    ? new THREE.Color().setRGB(...sunColour) : new THREE.Color(0, 0, 0)));
  const ambientFill = uniform(new THREE.Color().setRGB(
    ambientColour[0] * lighting.ambient.intensity, ambientColour[1] * lighting.ambient.intensity,
    ambientColour[2] * lighting.ambient.intensity));
  const skyFill = uniform(new THREE.Color().setRGB(skyColour[0] * lighting.sky.intensity,
    skyColour[1] * lighting.sky.intensity, skyColour[2] * lighting.sky.intensity));
  const groundFill = uniform(new THREE.Color().setRGB(groundColour[0] * lighting.sky.intensity,
    groundColour[1] * lighting.sky.intensity, groundColour[2] * lighting.sky.intensity));
  const bounceFill = uniform(lighting.mode === 'bounce' ? lighting.indirect : 0);
  // A brush has no sector, so this is the level its surfaces start from before lamps and the sun
  // are added. One keeps the texture exactly as bright as it has always been drawn.
  const brushFill = uniform(lighting.brush);
  // The pictures a map's scrollers slide, each with the speed its line gives it. A scrolled
  // surface gets its own copy of the texture so its offset can move without dragging every
  // other surface that samples the same artwork along with it.
  const scrolledTextures = new Map();
  // Height at which ceilings are cut away: the editor raises it while the camera is
  // below a room's ceiling so the room can be looked into from above. Far away means
  // "draw every ceiling", which is what gameplay wants.
  // Everything above the cut stays: a ceiling below the camera is cut away so the room
  // it covers can be looked into from above. -1e30 draws every ceiling.
  const ceilingCut = uniform(-1e30);
  let ceilingsHidden = false;
  let shaderEffect = null;
  // Everything drawn behind an effect that samples the screen, so a plastic strip or a
  // pane of glass refracts the level instead of merely being see-through. It only costs
  // a second scene pass while such an object is on screen.
  const screenTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true });
  // The Shader Engine's frame: the level is drawn here, its depth is kept, and the pass
  // chain turns it into the picture on screen. A forward renderer has no position or normal
  // buffer, so the screen-space passes rebuild both from this depth.
  // The depth attachment is sized by hand: `RenderTarget.setSize` does not resize a
  // depth texture in this build, and a colour attachment larger than its depth attachment
  // is an incomplete framebuffer — which renders as an empty, black frame.
  const postDepth = new THREE.DepthTexture(1, 1);
  const postTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: true, depthTexture: postDepth });
  function sizePostTarget(width, height) {
    if (postTarget.width === width && postTarget.height === height) return;
    postDepth.image.width = width; postDepth.image.height = height; postDepth.needsUpdate = true;
    postTarget.setSize(width, height);
    postTarget.dispose();
  }
  const postHistory = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  const postScene = new THREE.Scene();
  // Near -1 puts the quad at z=0 inside the frustum: with near 0 it sits exactly on the
  // near plane and is clipped away, which leaves the canvas cleared and nothing drawn.
  const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const postQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false }));
  postQuad.frustumCulled = false;
  postScene.add(postQuad);
  const postCopyScene = new THREE.Scene();
  const postCopyQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false }));
  postCopyQuad.frustumCulled = false;
  postCopyScene.add(postCopyQuad);
  const savedViewport = new THREE.Vector4(), savedScissor = new THREE.Vector4();
  const postNear = uniform(0.1), postFar = uniform(2000);
  const postProjection = uniform(new THREE.Vector2(1, 1));
  const postResolution = uniform(new THREE.Vector2(1, 1));
  const postTime = uniform(0);
  let postStack = null, postStackSignature = '', postUniforms = {}, postLut = null, postLutPreset = -1;
  // Zero for the first frame after the motion-blur trail (re)starts: a fresh target holds
  // nothing, and blending that in was a one-frame flash of nonsense.
  const postHistoryReady = uniform(1);
  const screenSize = new THREE.Vector2();
  // `iResolution` for Shadertoy effects: one uniform shared by every compiled effect.
  const effectResolution = uniform(new THREE.Vector2(1280, 720));
  const screenObjects = new Set();
  const referenceWaters = new Set();
  let referenceScene = null;
  let referenceSkySignature = '';
  // True once the water-free picture the screen-space reflection reads holds a drawn frame.
  let referenceScreenReady = false;
  const referenceSkyResources = [];
  function disposeReferenceSky() {
    for (const resource of referenceSkyResources.splice(0)) {
      resource.geometry.dispose(); resource.material.dispose();
      for (const cube of resource.cubes) cube.dispose();
    }
  }
  function invalidateReferenceWater() {
    for (const entry of referenceWaters) {
      entry.passes?.dispose();
      entry.passes = null;
    }
    referenceScene?.dispose(); referenceScene = null;
    referenceSkySignature = '';
    disposeReferenceSky();
  }
  function referenceWaterFor(id) {
    const shader = project.shaders?.find(entry => entry.id === id);
    return shader?.language === 'reference-water' ? shader.water : null;
  }
  /**
   * A dial being dragged, before it is committed to the project.
   *
   * The look window has to answer the pointer while it moves — judging a reflection setting means
   * watching it change — so the live value lives here instead of in the project, and the undo step
   * stays the one the slider's `change` writes.
   */
  const referenceWaterDials = new Map();
  function setReferenceWaterDial(shaderId, name, value) {
    if (typeof name !== 'string' || !name) throw new TypeError('A water dial needs a name');
    if (!Number.isFinite(value)) throw new RangeError('A water dial must be a finite number');
    const dials = referenceWaterDials.get(shaderId) || {};
    dials[name] = value;
    referenceWaterDials.set(shaderId, dials);
  }
  function clearReferenceWaterDial(shaderId, name) {
    const dials = referenceWaterDials.get(shaderId);
    if (!dials || !(name in dials)) return;
    delete dials[name];
    if (!Object.keys(dials).length) referenceWaterDials.delete(shaderId);
  }
  /** The dials of the native water shader a surface is drawn with, project values plus live ones. */
  function referenceWaterSettings(shaderId) {
    const shader = project.shaders?.find(entry => entry.id === shaderId);
    if (shader?.language !== 'reference-water') return {};
    return { ...(shader.uniforms || {}), ...(referenceWaterDials.get(shaderId) || {}) };
  }
  function registerReferenceWater(mesh, kind, frame, shaderId = '') {
    const entry = { mesh, kind, frame, shaderId, runtime: createReferenceWaterRuntime(renderer, { kind }),
      passes: null, contacts: new Map(), screenSpace: false };
    mesh.userData.referenceWater = true;
    referenceWaters.add(entry);
    invalidateReferenceWater();
    return () => {
      if (!referenceWaters.delete(entry)) return;
      entry.passes?.dispose(); entry.runtime.dispose();
      entry.contacts.clear();
      invalidateReferenceWater();
    };
  }
  function includeWaterScene(object) {
    for (let parent = object; parent && parent !== scene; parent = parent.parent) {
      if (parent.userData.referenceWater || parent.userData.waterRayExclude) return false;
    }
    return !object.isLine && !object.isPoints;
  }
  function referenceSky(direction) {
    const sky = activeSkybox(state, project);
    if (sky && (sky.layers.some(layer => layer.assetId || layer.faces) || sky.shape === 'procedural')) {
      const built = createSkyMaterial(sky, textures, { direction });
      referenceSkyResources.push(built);
      const background = new THREE.Color(project.environment.sky);
      return mix(vec3(background.r, background.g, background.b), built.fragment.rgb, built.fragment.a);
    }
    const id = backgroundScene.userData.skyAssetId;
    const asset = assetMap.get(id);
    const panorama = backgroundScene.userData.panorama;
    if (asset && textures.has(id) && panorama) {
      return panoramaSkyNode(textures.get(id), direction, panorama.userData.panoramaUniforms.scroll,
        { doom: project.environment.skyMode === 'doom', width: asset.width || 1024, height: asset.height || 240 }).rgb;
    }
    const color = new THREE.Color(project.environment.sky);
    return vec3(color.r, color.g, color.b);
  }
  function renderReferenceWaters() {
    if (!referenceWaters.size) {
      delete canvas.dataset.referenceWater;
      delete canvas.dataset.referenceWaterKinds;
      return;
    }
    canvas.dataset.referenceWaterPhase = 'capture';
    const skySignature = JSON.stringify([activeSkybox(state, project), backgroundScene.userData.skyAssetId]);
    if (referenceSkySignature && skySignature !== referenceSkySignature) invalidateReferenceWater();
    if (referenceScene?.structureChanged()) invalidateReferenceWater();
    if (!referenceScene) {
      referenceScene = createReferenceWaterScene(scene, { camera, include: includeWaterScene, opticalPasses: 'separate' });
      referenceSkySignature = skySignature;
    } else referenceScene.update();
    const skybox = activeSkybox(state, project);
    const azimuth = (skybox?.sun?.azimuth ?? 135) * Math.PI / 180;
    const elevation = (skybox?.sun?.elevation ?? 40) * Math.PI / 180;
    const sun = new THREE.Vector3(Math.cos(elevation) * Math.cos(azimuth), Math.sin(elevation),
      Math.cos(elevation) * Math.sin(azimuth));
    const waterTime = engineWaterTime();
    // One list of what could touch any surface this frame, and only when some surface asks for it:
    // a map with no native water never pays for walking the physics bodies.
    let contacts = null;
    let rayPasses = 0;
    for (const entry of referenceWaters) {
      if (!entry.mesh.visible || !entry.mesh.parent) continue;
      const dials = referenceWaterSettings(entry.shaderId);
      const screenSpace = Number(dials.screenSpaceReflections) >= 0.5;
      const objectWaves = Number(dials.objectWaves ?? 1);
      if (Number.isFinite(Number(dials.idleWaves))) entry.runtime.setIdleWaves(Number(dials.idleWaves));
      const n = new THREE.Vector3(...entry.frame.normal), u = new THREE.Vector3(...entry.frame.tangentU);
      const v = new THREE.Vector3(...entry.frame.tangentV);
      const localSun = new THREE.Vector3(sun.dot(u), Math.max(0.001, sun.dot(n)), sun.dot(v)).normalize();
      canvas.dataset.referenceWaterPhase = 'simulation';
      entry.runtime.update(waterTime, localSun.toArray());
      if (objectWaves > 0) {
        contacts ||= contactObjects(state, { physicsScale: PHYSICS_SCALE });
        const touched = contactWaterDrops({ objects: contacts, frame: entry.frame, previous: entry.contacts,
          time: Math.max(0, waterTime), intensity: objectWaves });
        entry.contacts = touched.contacts;
        for (const drop of touched.drops) entry.runtime.surfaceDrop(drop.u, drop.v, drop.radius, drop.strength);
        entry.drops = (entry.drops || 0) + touched.drops.length;
      } else entry.contacts.clear();
      if (!entry.passes) {
        entry.passes = createReferenceWaterPasses(renderer, {
          kind: entry.kind, runtime: entry.runtime, scene: referenceScene, frame: entry.frame,
          sun: sun.clone(), sky: referenceSky, screen: screenTarget.texture, screenSpaceReflections: screenSpace,
          shade: (sample, hit, point, triangle) => sample.rgb.mul(waterWorldLightNode(triangle.light, point, lightBoost, lightNodes)),
        });
        entry.mesh.material = entry.passes.material;
      }
      entry.passes.setScreenSpaceReflections(screenSpace);
      entry.passes.setScreenReady(referenceScreenReady);
      entry.screenSpace = screenSpace;
      entry.passes.setSun(sun);
      for (const built of referenceSkyResources) {
        built.uniforms.skyTime.value = Number(state?.skyClock) || 0;
        for (const layer of built.layers) {
          const index = animationFrameAt(layer.layer.animation, built.uniforms.skyTime.value);
          const asset = index < 0 ? null : layer.layer.animation.frames[index]?.assetId;
          if (asset && textures.has(asset)) layer.sampler.value = textures.get(asset);
        }
      }
      canvas.dataset.referenceWaterPhase = 'rays';
      rayPasses += entry.passes.renderRays(entry.mesh, camera) || 0;
    }
    // Two passes per surface when the rays are traced, none when both come from the screen: the
    // number a report needs to tell the expensive look from the one turned on to save frames.
    canvas.dataset.referenceWaterRayPasses = String(rayPasses);
    canvas.dataset.referenceWater = String(referenceWaters.size);
    canvas.dataset.referenceWaterKinds = [...new Set([...referenceWaters].map(entry => entry.kind))].join(',');
    // Which half of the work each surface is doing: a report can tell a slow frame with reflection
    // rays from one that only samples the screen.
    canvas.dataset.referenceWaterReflections = [...referenceWaters].some(entry => entry.screenSpace) ? 'screen' : 'rays';
    // How many waves the world has raised on the water so far: a report can tell "the pool ignores
    // the player" from "nobody has been near it yet".
    canvas.dataset.referenceWaterDrops = String([...referenceWaters].reduce((total, entry) => total + (entry.drops || 0), 0));
    canvas.dataset.referenceWaterPhase = 'ready';
  }
  /**
   * The clock a water surface rides.
   *
   * The game uses its own clock, which is the clock the shader on it uses, so the geometry and the
   * shading are one wave and the surface cannot shear. The editor does not step the level, so it
   * uses the window's — which is what makes water move while it is being authored instead of
   * standing still like a picture of water.
   */
  const engineWaterTime = () => (editor ? performance.now() / 1000
    : (Number.isFinite(state.time) ? state.time : 0));
  function needsScreenPass() {
    for (const object of screenObjects) if (object.visible) return true;
    // A surface reflecting the screen needs that picture drawn every frame, with itself hidden.
    for (const entry of referenceWaters) if (entry.screenSpace && entry.mesh.visible) return true;
    return false;
  }
  // Objects can carry their own shader; compile each one once and reuse it. The key holds
  // the source too, so editing a shader rebuilds its effect instead of drawing a stale one.
  const entityEffects = new Map();
  /**
   * The compiled effect a shader id is already drawing with, or null.
   *
   * Never compiles: a panel asks for this to turn a dial on a surface that is on screen, and a
   * shader nothing is drawing has nothing to turn.
   */
  function effectOf(id) {
    const shader = (project.shaders || []).find(entry => entry.id === id);
    if (!shader) return null;
    return entityEffects.get([shader.id, shader.source, JSON.stringify(shader.uniforms ?? {})].join('\u0000')) || null;
  }
  function effectFor(id) {
    if (!id) return null;
    const shader = (project.shaders || []).find(entry => entry.id === id);
    if (!shader) return null;
    const key = [shader.id, shader.source, JSON.stringify(shader.uniforms ?? {})].join('\u0000');
    if (!entityEffects.has(key)) {
      let compiled = null;
      try { compiled = compileGLSLEffect(shader, { screen: screenTarget.texture, resolution: effectResolution }); }
      catch (error) { compiled = null; canvas.dataset.shaderError = `render.js: ${error.message}`; console.warn(`Shader ${shader.name} failed to compile:`, error); }
      entityEffects.set(key, compiled);
    }
    return entityEffects.get(key);
  }
  function effectMaterial(material, effect) {
    const result = renderer.library.fromMaterial(material);
    if (!result) throw new Error(`Shader effects do not support material ${material.type}`);
    result.outputNode = mix(output, effect.effect(output, uv(), effectTime, screenUV), effectEnabled);
    if (effect.usesScreen) screenMaterials.add(result);
    return result;
  }
  // `fromMaterial` may hand back a fresh material, so the ones that read the screen are
  // remembered here rather than by a flag on the material they came from.
  const screenMaterials = new WeakSet();
  /** Remembers an object whose material reads the screen, so the pass is only paid for then. */
  function trackScreen(object, material) {
    if (screenMaterials.has(material)) screenObjects.add(object); else screenObjects.delete(object);
    return object;
  }
  function withEffect(material) {
    if (!shaderEffect) return material;
    return effectMaterial(material, shaderEffect);
  }
  /**
   * A panel's material.
   *
   * A panel that refracts is drawn as a basic node material whose colour *is* the effect:
   * replacing a physical material's output node with a screen sample left the draw with no
   * fragment output (a blank strip), so the refraction gets a material built for it.
   */
  function panelMaterial(panel, entity) {
    const effect = effectFor(entity?.shaderId);
    const color = panel.color || PANEL_DEFAULTS.color;
    const opacity = panel.opacity ?? PANEL_DEFAULTS.opacity;
    const material = new THREE.MeshPhysicalMaterial({
      color, transparent: true, opacity,
      roughness: panel.roughness ?? PANEL_DEFAULTS.roughness, metalness: 0,
      emissive: new THREE.Color(color).multiplyScalar(.10),
      clearcoat: 1, clearcoatRoughness: .08, reflectivity: .8,
      transmission: 1, thickness: Math.max(6, (panel.thickness || 2) * 6), ior: 1.5,
      attenuationColor: new THREE.Color(color), attenuationDistance: 24,
      side: THREE.DoubleSide, depthWrite: false,
    });
    if (effect) {
      // The shader *is* the look of the strip, so it is drawn as a node material of its
      // own: folding it into a lit surface's output node left translucent panels with no
      // fragment output at all (an invisible strip), while this draws exactly what the
      // effect returned.
      const shaded = new THREE.MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false });
      const tint = new THREE.Color(color);
      shaded.colorNode = effect.effect(vec4(tint.r, tint.g, tint.b, opacity), uv(), effectTime, viewportUV, effectResolution);
      if (effect.usesScreen) screenMaterials.add(shaded);
      return shaded;
    }
    return material;
  }







  /** The object's own shader wins over the level-wide one. */
  function withEffectFor(material, entity) {
    const effect = effectFor(entity?.shaderId);
    return effect ? effectMaterial(material, effect) : withEffect(material);
  }
  const loader = new THREE.TextureLoader();
  let physics = null, environmentTarget = null;
  const models = new Map(), modelList = [], mixers = new Set(), pointLights = [];
  /**
   * What the world layer an object belongs to does to it: parallax, elevation and whether the
   * layer is an interface laid over the 3D view. `null` for the common case — a project whose
   * layers are all at their defaults pays one lookup per node per frame, not a transform.
   *
   * The offset has to be worked out every frame, because it depends on where the camera is; only
   * the table of ids and the decision that a layer needs one are kept, and both are rebuilt when
   * an edit replaces the layer list.
   */
  let layerTable = null;
  const layersById = () => {
    if (layerTable?.source !== project.worldLayers) {
      const map = new Map((project.worldLayers || []).map(layer => [layer.id, layer]));
      const looked = new Map();
      for (const [id, layer] of map) looked.set(id, Boolean(layer.parallaxX !== undefined || layer.parallaxY !== undefined ||
        layer.elevation || layer.opacity !== undefined || layer.scrollX || layer.scrollY || layer.ui));
      layerTable = { source: project.worldLayers, map, looked };
    }
    return layerTable;
  };
  const layerFor = item => {
    if (!project.worldLayers?.length) return null;
    const table = layersById();
    const id = item?.worldLayerId || 'default';
    if (!table.map.has(id)) return null;
    return table.looked.get(id) ? layerTransform(table.map.get(id), cameraInMap(camera), item) : null;
  };
  /** The view camera's position in map units (x east, y south, z up). */
  const cameraInMap = view => ({ x: view.position.x, y: view.position.z, z: view.position.y });
  // The authored sun's shadow casters, and which objects a layer-limited camera hid so the
  // player's own view can show them again.
  const sunLights = [];
  const hiddenByCull = new Set();
  const projectileMeshes = new Map();
  // Camera-texture render targets, filled with live views each frame.
  const cameraViews = new Map();
  // Never rendered: it only exists so compileAsync can build every preview pipeline
  // while the level loads instead of the first time a surface becomes visible.
  const warmupScene = new THREE.Scene();
  const backgroundScene = new THREE.Scene(), backgroundCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const overlayScene = new THREE.Scene(), overlayCamera = new THREE.OrthographicCamera(0, 320, 200, 0, -1, 1);
  const crosshair = new THREE.Group();
  crosshair.position.set(160, 100, 0);
  crosshair.visible = false;
  const crosshairResources = [];
  for (const [width, height, color, order] of [[7, 2, '#111111', 900], [2, 7, '#111111', 900],
    [6, .7, '#ffffff', 901], [.7, 6, '#ffffff', 901]]) {
    const geometry = new THREE.PlaneGeometry(width, height);
    const material = new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false });
    const part = new THREE.Mesh(geometry, material);
    part.renderOrder = order;
    crosshair.add(part);
    crosshairResources.push(geometry, material);
  }
  overlayScene.add(crosshair);
  // A script's `FadeTo` covers the world, the weapon and the sky, and sits under the menu:
  // one quad in the overlay, in the same 320x200 space the weapon uses.
  const fadeGeometry = new THREE.PlaneGeometry(320, 200);
  const fadeMaterial = new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false, fog: false });
  const fadeMesh = new THREE.Mesh(fadeGeometry, fadeMaterial);
  fadeMesh.position.set(160, 100, 1);
  fadeMesh.renderOrder = 1000;
  fadeMesh.visible = false;
  overlayScene.add(fadeMesh);
  let disposed = false;
  const disposers = [];
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(virtualMeshDebounce);
    virtualMeshWantedKey = '';
    virtualMeshDrawing = false;
    destroyVirtualMeshRuntime();
    invalidateReferenceWater();
    for (const entry of referenceWaters) entry.runtime.dispose();
    referenceWaters.clear();
    terminalController?.dispose();
    for (const resource of crosshairResources) resource.dispose();
    for (const release of disposers.splice(0)) { try { release(); } catch { /* already gone */ } }
    // Projectile meshes share pooled geometries and materials tracked by the sets below.
    projectileMeshes.clear();
    for (const view of cameraViews.values()) for (const target of view.targets) target.dispose();
    physics?.dispose(); state.physics = null;
    for (const entry of videoPlayers.values()) {
      entry.video.pause();
      entry.video.removeAttribute('src');
      entry.video.load?.();
    }
    videoPlayers.clear();
    mixers.forEach(mixer => mixer.stopAllAction());
    scene.traverse(object => { if (object.isSkinnedMesh) object.skeleton.dispose(); });
    environmentTarget?.dispose();
    screenTarget.dispose();
    postTarget.dispose();
    postHistory.dispose();
    postLut?.dispose?.();
    postQuad.material.dispose(); postQuad.geometry.dispose();
    postCopyQuad.material.dispose(); postCopyQuad.geometry.dispose();
    const images = new Set();
    const sharedTextures = new Set([...borrowedImages.values()].flatMap(entry => [entry.texture, entry.dataTexture]));
    for (const texture of textures.values()) {
      if (sharedOwnedObjects.has(texture) || sharedTextures.has(texture)) continue;
      images.add(texture.image);
      texture.dispose();
    }
    for (const image of images) image?.close?.();
    for (const [id, entry] of borrowedImages) {
      if (--entry.users) continue;
      entry.dataTexture?.dispose();
      entry.texture.dispose();
      entry.texture.image?.close?.();
      const entries = imageCache.get(id);
      entries.splice(entries.indexOf(entry), 1);
      if (!entries.length) imageCache.delete(id);
    }
    borrowedImages.clear();
    for (const material of materials) if (!sharedOwnedObjects.has(material)) material.dispose();
    for (const entry of batchGeometryEntries.values()) {
      geometries.delete(entry.geometry);
      surfaceCache.release(entry);
    }
    batchGeometryEntries.clear();
    for (const geometry of geometries) if (!sharedOwnedObjects.has(geometry)) geometry.dispose();
    // The models this preview decoded or borrowed go last: the last one to let go disposes them.
    releaseSharedModels(modelCache, borrowedModels, previewToken);
    rendererLease.release();
  }
  try {
    const shaderErrors = validateShaders(project);
    if (shaderErrors.length) throw new Error(shaderErrors.join('; '));
    const selectedShader = project.shaders?.find(shader => shader.id === project.environment.shaderId);
    if (selectedShader) {
      try { shaderEffect = compileGLSLEffect(selectedShader, { screen: screenTarget.texture, resolution: effectResolution }); }
      catch (error) { canvas.dataset.shaderError = error.message; throw new Error(`Shader ${selectedShader.name}: ${error.message}`); }
    }
    canvas.dataset.shaderId = selectedShader?.id || '';
    canvas.dataset.shaderError = '';
    // Load sequential batches to bound temporary decoded-image memory.
    const levelAssets = project.game ? new Set(gameLevelAssetIds(project)) : null;
    const assets = (project.assets || []).filter(asset => !['model', 'font', 'sound', 'music', 'video'].includes(asset.kind) &&
      // A material's maps are part of the level that draws it, even in a campaign where the
      // level's own asset list is what decides: a normal map lives nowhere else.
      (!levelAssets || levelAssets.has(asset.id) || pbrTextures.has(asset.id)));
    // A switch shows the other half of its pair only after it is pressed, so the level never
    // names that picture. Decoding it now is what keeps the first press from failing to find
    // the image; only the partners of pictures this level uses are loaded.
    const loadedIds = new Set(assets.map(asset => asset.id));
    for (const [off, on] of switchPairs(project).on) {
      const partner = loadedIds.has(off) ? on : loadedIds.has(on) ? off : null;
      const asset = partner && assetMap.get(partner);
      if (!asset || loadedIds.has(asset.id)) continue;
      loadedIds.add(asset.id); assets.push(asset);
    }
    for (let offset = 0; offset < assets.length; offset += 16) {
      const results = await Promise.allSettled(assets.slice(offset, offset + 16).map(async asset => {
        // A sky may need a decoder that ordinary image elements cannot read.
        const format = asset.kind === 'sky' ? skyImageFormat(asset) : null;
        const source = asset.src || asset.file;
        let entry = imageCache.get(asset.id)?.find(item => item.source === source && item.kind === asset.kind
          && item.format === format && item.width === asset.width && item.height === asset.height);
        if (entry) {
          entry.users++;
          borrowedImages.set(asset.id, entry);
          alphaModes.set(asset.id, entry.alphaMode);
          textures.set(asset.id, entry.texture);
          return;
        }
        let texture, alphaMode;
        if (format && !['png', 'jpeg'].includes(format)) {
          // A stored HDR sky is fetched for this decode only.
          const bytes = embeddedPayload(asset) ? null : await fetchPayload(asset);
          const decoded = await decodeSkyImage({ src: asset.src, bytes, format, name: asset.name }, { THREE });
          texture = decoded.texture;
          alphaMode = 'opaque';
          if (decoded.texture.isDataTexture) decodedSkies.add(decoded.texture);
        } else {
          texture = await loader.loadAsync(asset.src);
          if (texture.image.width !== asset.width || texture.image.height !== asset.height) {
            texture.dispose(); throw new Error(`Asset ${asset.name} dimensions do not match its image`);
          }
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.magFilter = THREE.NearestFilter; texture.minFilter = THREE.NearestFilter;
          texture.wrapS = THREE.RepeatWrapping; texture.wrapT = THREE.RepeatWrapping;
          alphaMode = alphaModeFor(texture.image);
        }
        entry = { source, kind: asset.kind, format, width: asset.width, height: asset.height,
          texture, alphaMode, dataTexture: null, users: 1 };
        if (!imageCache.has(asset.id)) imageCache.set(asset.id, []);
        imageCache.get(asset.id).push(entry);
        borrowedImages.set(asset.id, entry);
        alphaModes.set(asset.id, alphaMode);
        textures.set(asset.id, texture);
      }));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    // A normal or roughness map is data, not a picture: it must not be sRGB-decoded, and a
    // nearest-neighbour filter on a normal map turns every lit surface into a mosaic.
    for (const id of pbrTextures.keys()) {
      const loaded = textures.get(id);
      if (!loaded) continue;
      const entry = borrowedImages.get(id);
      if (!entry.dataTexture) {
        entry.dataTexture = loaded.clone();
        entry.dataTexture.colorSpace = THREE.NoColorSpace;
        entry.dataTexture.magFilter = entry.dataTexture.minFilter = THREE.LinearFilter;
        entry.dataTexture.needsUpdate = true;
      }
      pbrTextures.set(id, entry.dataTexture);
    }
    // Camera textures: ANIMDEFS reserves a surface no image backs. Rendering its
    // live view into a render target and pointing the asset's texture at it makes
    // every material that names it show the feed. Two targets alternate because a
    // pass may not sample the surface it is drawing into.
    for (const definition of project.cameraTextures || []) {
      if (cameraViews.size >= 8) break;
      const placeholder = [...assetMap.values()].find(asset => asset.name.toUpperCase() === definition.name.toUpperCase());
      if (!placeholder || !textures.has(placeholder.id)) continue;
      const targets = [0, 1].map(() => {
        const target = new THREE.RenderTarget(definition.width, definition.height, { depthBuffer: true });
        target.texture.colorSpace = THREE.SRGBColorSpace;
        target.texture.magFilter = THREE.NearestFilter; target.texture.minFilter = THREE.NearestFilter;
        target.texture.wrapS = THREE.RepeatWrapping; target.texture.wrapT = THREE.RepeatWrapping;
        target.texture.generateMipmaps = false;
        return target;
      });
      const view = new THREE.PerspectiveCamera(90, definition.width / definition.height, 4, 32768);
      cameraViews.set(definition.name, { definition, targets, flip: 0, camera: view, assetId: placeholder.id,
        sampled: targets[1].texture, materials: null, materialsAt: -1, error: false });
      textures.set(placeholder.id, targets[1].texture);
    }
    const manager = new THREE.LoadingManager();
    const resourceErrors = new Set();
    manager.onError = url => { resourceErrors.add(url); (globalThis.__loadErrors ??= []).push(String(url).slice(0, 80)); };
    manager.setURLModifier(url => {
      if (!url.startsWith('data:') && !url.startsWith('blob:')) throw new Error('Model attempted to load a non-embedded resource');
      return url;
    });
    const modelLoader = new GLTFLoader(manager);
    registerSpecularGlossinessExtension(modelLoader, THREE);
    /**
     * How many pixels of texture a model declares, read from the picture headers alone.
     *
     * This is what `modelTexturePixels` would report once everything is decoded, without decoding
     * anything: it is the number the budget has to be applied to, and it arrives before the loader
     * has spent a gigabyte of RGBA finding out.
     */
    function declaredTexturePixels(json, binary) {
      let total = 0;
      const views = json?.bufferViews || [];
      for (const image of json?.images || []) {
        if (image.bufferView === undefined || !binary?.length) continue;
        const view = views[image.bufferView];
        if (!view) continue;
        const start = view.byteOffset || 0;
        const size = imageSize(binary.subarray(start, start + view.byteLength));
        if (size && size.width > 0 && size.height > 0) total += size.width * size.height;
      }
      return total;
    }

    /**
     * Below this share of the model's own size, the pictures are decoded straight to size.
     *
     * A large picture decoded at full size and then redrawn is two copies alive at once: the village
     * in this workspace declares 314 MP of pictures, which is 1.26 GB of RGBA at full size, and the
     * renderer held both copies until the fitting pass replaced the first. A picture a little over
     * the budget is cheaper to decode whole and redraw.
     */
    const DECODE_SCALE_FLOOR = .9;

    /** The size a PNG or a JPEG in the model's binary chunk declares, or null. */
    function imageSize(bytes) {
      if (!bytes || bytes.length < 24) return null;
      if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        return { width: view.getUint32(16), height: view.getUint32(20), mime: 'image/png' };
      }
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
      for (let at = 2; at + 9 < bytes.length;) {
        if (bytes[at] !== 0xff) { at++; continue; }
        const marker = bytes[at + 1];
        const length = (bytes[at + 2] << 8) | bytes[at + 3];
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: (bytes[at + 7] << 8) | bytes[at + 8], height: (bytes[at + 5] << 8) | bytes[at + 6], mime: 'image/jpeg' };
        }
        if (length < 2) return null;
        at += 2 + length;
      }
      return null;
    }

    /**
     * Shrinks a model's pictures before the loader decodes them.
     *
     * A scanned scene can declare hundreds of millions of pixels of texture — the village model in
     * this workspace declares 314 million, which is 1.25 GB of RGBA decoded at full size — and the
     * budget used to be applied *after* that: every picture was decoded whole, then redrawn smaller.
     * `createImageBitmap` decodes straight to the size asked for, so the bytes the level cannot
     * afford are never materialised. Only the pictures are replaced; the geometry stays in the
     * model's own binary, which the loader still reads.
     *
     * Answers the JSON to parse (with `uri`s) plus the URLs to revoke, or null when the model needs
     * no shrinking or holds an image this cannot read.
     */
    async function shrinkModelImages(json, binary, scale) {
      if (!Array.isArray(json.images) || !json.images.length || !binary?.length) return null;
      if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
      const sources = [];
      for (const image of json.images) {
        if (image.bufferView === undefined) return null;
        const view = json.bufferViews?.[image.bufferView];
        if (!view) return null;
        const start = view.byteOffset || 0;
        const data = binary.subarray(start, start + view.byteLength);
        const size = imageSize(data);
        if (!size) return null;
        const fit = fittedTextureSize(Math.round(size.width * scale), Math.round(size.height * scale));
        if (!fit) return null;
        sources.push({ ...image, data, size, fit });
      }
      const urls = [], images = new Array(sources.length);
      const shrinkOne = async (source, index) => {
        const bitmap = await createImageBitmap(new Blob([source.data], { type: source.size.mime }),
          { resizeWidth: source.fit.width, resizeHeight: source.fit.height, resizeQuality: 'high' });
        const surface = document.createElement('canvas');
        surface.width = source.fit.width; surface.height = source.fit.height;
        surface.getContext('2d').drawImage(bitmap, 0, 0);
        bitmap.close?.();
        const blob = await new Promise(resolve => surface.toBlob(resolve, 'image/webp', 0.92));
        if (!blob) throw new Error('A model texture could not be re-encoded smaller');
        const url = URL.createObjectURL(blob);
        urls.push(url);
        images[index] = { name: source.name, mimeType: 'image/webp', uri: url };
      };
      // A few at a time: a scanned scene has hundreds of pictures, and encoding them one after
      // another is the difference between a second and ten.
      for (let at = 0; at < sources.length; at += 6) {
        await Promise.all(sources.slice(at, at + 6).map((source, offset) => shrinkOne(source, at + offset)));
      }
      return { json: { ...json, images }, urls };
    }

    const modelAssets = new Map();
    // Model-space bounds per asset, used by the editor to box an object exactly
    // without waiting for a frame to place its instance.
    const modelBounds = new Map();
    // Model textures only: a level's own walls and flats are not part of this budget.
    // The budget this machine can hold, and an equal share of it for every model the level places:
    // the models are loaded one at a time, so without the share the first one spends everything and
    // the rest are drawn at 0% — which is exactly what a level with three large models used to do.
    const reportedDeviceMemory = reportedDeviceMemoryGB();
    // The Model texture budget engine setting is in megapixels; it overrides what the machine
    // reports. The 3D editor loads its models before any setting is applied to it, so the caller
    // hands the tweaks in as well.
    const configuredMegapixels = Number(engineSettings?.modelTextureBudgetMP ?? state.settings?.modelTextureBudgetMP);
    const modelTextureBudget = Number.isFinite(configuredMegapixels) && configuredMegapixels > 0
      ? Math.round(configuredMegapixels * 1024 * 1024) : textureBudgetPixels(reportedDeviceMemory);
    // Accounting must not keep an uploaded model's original decoded images alive.
    const modelTextureAccounting = { seen: new WeakSet(), pixels: 0 };
    // Painted foliage can name a model the level places nowhere, so its art has to be loaded too.
    const paintedFoliage = foliageOf(project);
    const foliageModelIds = paintedFoliage.layers
      .filter(layer => layer.kind === 'model' && layer.assetId).map(layer => layer.assetId);
    const usedModels = new Set([...project.map.entities.map(entity => entity.modelAsset).filter(Boolean),
      ...foliageModelIds.filter(id => assetMap.has(id))]);
    const modelOrder = [...usedModels];
    // Upload and release each model before decoding the next, reusing bounded GPU staging space.
    async function uploadModelTextures(entry) {
      if (entry.released || entry.uploaded.has(previewToken)) return;
      const queue = renderer.backend.device?.queue;
      let staged = 0;
      for (const texture of entry.owned.textures) {
        const image = texture.image;
        renderer.initTexture(texture);
        staged += image?.data?.byteLength ?? (image?.width || 0) * (image?.height || 0) * 4;
        if (queue && staged >= UPLOAD_BATCH_BYTES) { staged = 0; await queue.onSubmittedWorkDone(); }
      }
      if (queue && staged) await queue.onSubmittedWorkDone();
      entry.uploaded.add(previewToken);
      releaseUploadedPixels(entry);
    }
    /**
     * Loads one model into this preview: decode, fit, share or own, and record what to release.
     *
     * Called for every model the level places when the scene is built, and again when an edit puts
     * a model in the scene that was not there before — a new object must not cost the whole level
     * being decoded again, which is what a full rebuild did.
     *
     * Answers false when the bytes have not arrived yet, which leaves the model undrawn until the
     * next build rather than failing the scene.
     */
    async function loadModelAsset(id, { reserved = 0, total = 1, last = false } = {}) {
      const asset = assetMap.get(id), sourceKey = modelPayloadKey(asset);
      let loaded = null, entry = modelCache.get(id)?.get(sourceKey), sharedScene = null;
      if (entry) {
        // Decoded by an earlier preview — cloned so this one owns its own node tree; geometry,
        // materials and textures stay the objects the cache holds.
        sharedScene = cloneModel(entry.scene);
        loaded = { scene: sharedScene, animations: entry.animations };
        entry.users += 1;
        borrowedModels.set(id, entry);
      } else {
        // A saved model's bytes are fetched before a scene is built (`public/model-payloads.js`);
        // one that has not arrived is drawn as its marker until the next build.
        const bytes = modelPayload(asset);
        if (!bytes) return false;
        const { json, binary } = readModel(bytes, asset.format);
        validateModelDocument(json, binary?.length);
        // The budget, decided from the sizes the model declares rather than from what the loader
        // has already decoded: four times over it is cheaper to decode the pictures small.
        const declared = declaredTexturePixels(json, binary);
        const earlyScale = fitScaleForShare(declared,
          { remaining: modelTextureBudget - modelTextureAccounting.pixels, reserved });
        // The scale the fitting pass below would apply, so the pictures are decoded at the size
        // they are going to be drawn instead of decoded whole and then redrawn smaller.
        const decodeScale = earlyScale < DECODE_SCALE_FLOOR ? earlyScale : 1;
        const source = asset.format === 'glb' ? bytes.buffer : new TextDecoder().decode(bytes);
        /**
         * One parse of this model, with the pictures re-encoded smaller when the budget is far
         * over. A retry runs the whole thing again so the browser gets fresh URLs to work with.
         */
        const parseOnce = async () => {
          if (decodeScale < 1) {
            const shrunk = await shrinkModelImages(json, binary || new Uint8Array(), decodeScale);
            if (shrunk) {
              // The geometry still comes from the model's own binary; only the pictures changed.
              const binaryUrl = URL.createObjectURL(new Blob([binary]));
              try {
                return await modelLoader.parseAsync(JSON.stringify({ ...shrunk.json,
                  buffers: [{ byteLength: binary.length, uri: binaryUrl }] }), '');
              } finally {
                URL.revokeObjectURL(binaryUrl);
                for (const url of shrunk.urls) URL.revokeObjectURL(url);
              }
            }
          }
          return modelLoader.parseAsync(source, '');
        };
        // A picture the browser refuses to decode — usually a transient under the memory a second
        // preview brings — is worth one more try, and after that it is a warning: refusing the
        // whole level over a few textures is what "Start level did nothing" looked like.
        const attempt = await retryUnreadable(async () => {
          resourceErrors.clear();
          const value = await parseOnce();
          return { value, unreadable: resourceErrors.size };
        });
        loaded = attempt.value;
        if (!loaded?.scene) throw new Error(`Model ${asset.name} has no default scene`);
        settleModelMaterials(loaded.scene);
        if (attempt.unreadable) onMediaError(`Model ${asset.name}: ${attempt.unreadable} of its resources could not be read, `
          + 'so those are drawn empty. The level still plays; re-export the model if it looks wrong.');
        entry = { assetId: id, source: sourceKey, scene: loaded.scene, animations: loaded.animations || [], users: 1,
          owned: modelResources(loaded.scene), uploaded: new Set(), released: false };
        if (!modelCache.has(id)) modelCache.set(id, new Map());
        modelCache.get(id).set(sourceKey, entry);
        borrowedModels.set(id, entry);
        for (const set of [entry.owned.geometries, entry.owned.materials, entry.owned.textures]) {
          for (const object of set) sharedOwnedObjects.add(object);
        }
        sharedScene = loaded.scene;
      }
      sharedScene.traverse(node => {
        if (node.geometry) geometries.add(node.geometry);
        const list = node.material ? Array.isArray(node.material) ? node.material : [node.material] : [];
        for (const material of list) {
          materials.add(material);
          for (const value of Object.values(material)) if (value?.isTexture) textures.set(value.uuid, value);
        }
      });
      // The budget decides how big this model's textures are drawn, not whether the level loads: a
      // model over it is fitted to the room that is left and the editor says so. Refusing the model
      // failed the whole preview, which is what "the 3D view crashes" looked like from the outside.
      const own = modelTexturePixels(loaded.scene, { pixels: 0 }).pixels;
      const scale = entry.released ? 1 : fitScaleForShare(own,
        { remaining: modelTextureBudget - modelTextureAccounting.pixels, reserved });
      fitModelTextures(loaded.scene, { scale });
      Object.assign(modelTextureAccounting, modelTexturePixels(loaded.scene, modelTextureAccounting));
      if (scale < 1) onMediaError(`Model ${asset.name}: its textures are drawn at ${Math.max(1, Math.round(scale * 100))}% `
        + `so this level's ${total} models stay inside the ${megapixels(modelTextureBudget)} budgeted `
        + `(${configuredMegapixels > 0 ? 'Model texture budget, Engine Settings' : `${reportedDeviceMemory} GB reported`}).`);
      // One note per level, not one per model: a level over its budget says so once, after the last
      // model is in, so a message meant for the status bar is not overwritten by the next model.
      if (last && modelTextureAccounting.pixels > modelTextureBudget) {
        const floor = Math.round(MODEL_TEXTURE_MIN_SCALE * 100);
        onMediaError(`This level's model textures come to ${megapixels(modelTextureAccounting.pixels)}, over the `
          + `${megapixels(modelTextureBudget)} budgeted for this machine. They are drawn at no less than ${floor}% of their `
          + 'own size, because a model shrunk further than that is not worth drawing — raise the budget in Engine Settings '
          + '(Model texture budget) if this machine has the memory.');
      }
      // Only the scene and its clips: the loader's parser holds the whole GLB body and every
      // buffer view it sliced from it, which is the model's size again for as long as it is kept.
      modelAssets.set(id, { scene: loaded.scene, animations: loaded.animations || [] });
      const local = new THREE.Box3().setFromObject(loaded.scene);
      if (!local.isEmpty()) modelBounds.set(id, local);
      await uploadModelTextures(entry);
      return true;
    }
    for (const [modelIndex, id] of modelOrder.entries()) {
      const share = modelTextureBudget / Math.max(1, modelOrder.length);
      const reserved = share * (modelOrder.length - modelIndex - 1);
      await loadModelAsset(id, { reserved, total: modelOrder.length, last: modelIndex === modelOrder.length - 1 });
    }
    // The authored sun exists whether or not anything in the map is a model: a room of plain
    // surfaces is exactly what a mapper turns the sun on for. It is created once here and updated
    // by `setLighting`, so switching shadows on in the panel does not need a rebuilt scene.
    const sunLight = new THREE.DirectionalLight(lighting.sun.color, 0);
    sunLight.position.set(sunVector.x, sunVector.y, sunVector.z).multiplyScalar(4096);
    sunLight.target.position.set(0, 0, 0);
    sunLight.shadow.mapSize.set(2048, 2048);
    {
      const extent = 4096;
      sunLight.shadow.camera.left = -extent; sunLight.shadow.camera.right = extent;
      sunLight.shadow.camera.top = extent; sunLight.shadow.camera.bottom = -extent;
      sunLight.shadow.camera.near = 1; sunLight.shadow.camera.far = 16384;
      sunLight.shadow.bias = -0.0006;
    }
    if (lighting.sun.enabled) {
      sunLight.intensity = lighting.sun.intensity;
      sunLight.castShadow = Boolean(lighting.sun.shadows);
    }
    scene.add(sunLight, sunLight.target);
    sunLights.push(sunLight);
    renderer.toneMappingExposure = lighting.exposure;
    // Models are shaded physically, and so is a PBR material: both need the lights.
    if (usedModels.size || pbrByBaseColor.size) {
      const room = new RoomEnvironment(), generator = new THREE.PMREMGenerator(renderer);
      environmentTarget = generator.fromScene(room, .04);
      scene.environment = environmentTarget.texture;
      scene.environmentIntensity = MODEL_LIGHTING.environment;
      room.dispose(); generator.dispose();
      // Models and PBR surfaces are shaded physically, so they take the authored lighting where
      // there is any and the studio rig where there is none — a map with no lighting settings
      // must look exactly as it did, which is what `lighting.mode === 'none'` means.
      const authored = lighting.mode !== 'none';
      scene.add(new THREE.HemisphereLight(
        authored && lighting.sky.intensity ? lighting.sky.color : '#e8f0ff',
        authored && lighting.sky.intensity ? lighting.sky.ground : '#454c58',
        authored ? MODEL_LIGHTING.fill * Math.max(.15, lighting.sky.intensity + lighting.ambient.intensity) : MODEL_LIGHTING.fill));
      const key = new THREE.DirectionalLight(authored && lighting.sun.enabled ? lighting.sun.color : '#fff3e2',
        authored && lighting.sun.enabled ? MODEL_LIGHTING.key * lighting.sun.intensity : MODEL_LIGHTING.key);
      key.position.set(.55, 1, .35).normalize().multiplyScalar(2048);
      const rim = new THREE.DirectionalLight('#93b7ff', MODEL_LIGHTING.rim);
      rim.position.set(-.5, .4, -.8).normalize().multiplyScalar(2048);
      scene.add(key, key.target, rim, rim.target);
      scene.environmentIntensity = authored
        ? Math.max(.05, MODEL_LIGHTING.environment + lighting.ambient.intensity * .5 + lighting.indirect * .2)
        : MODEL_LIGHTING.environment;
      for (let i = 0; i < 16; i++) { const light = new THREE.PointLight('#ffffff', 0); scene.add(light); pointLights.push(light); }
    }
    // Static world surfaces are merged into a few shared buffers instead of one mesh
    // per wall face and per sector surface; see shared/surface-batch.js for why.
    const batcher = createSurfaceBatcher();
    const batchMaterials = new Map(), batchMeshes = new Map();
    let collecting = null;
    let worldParts = [], worldPartKeys = new Map();
    function releaseRecords(entry) {
      if (!entry.records?.length) return;
      for (const record of entry.records) batcher.remove(record);
      entry.records.length = 0;
    }
    function rebuildPart(entry) {
      releaseRecords(entry);
      collecting = entry.records;
      try { entry.build(); } finally { collecting = null; }
    }
    // Editing moves one wall or one sector at a time; rebuilding every wall in the
    // map for each pointer move is what made live dragging stutter. Parts carry a
    // signature of everything they are drawn from, so only parts that really
    // changed are rebuilt.
    function worldPart(key, sectorIds, signature, build) {
      const previous = worldPartKeys.get(key);
      let entry = previous;
      if (previous && previous.signature === signature) {
        previous.sectorIds = sectorIds; previous.build = build;
      } else {
        if (previous) disposePart(previous);
        entry = { key, sectorIds, signature, build, records: [] };
        worldPartKeys.set(key, entry);
        rebuildPart(entry);
        rebuiltParts++;
      }
      if (!worldParts.includes(entry)) worldParts.push(entry);
      return entry;
    }
    function disposePart(entry) {
      releaseRecords(entry);
      worldPartKeys.delete(entry.key);
    }
    /**
     * Uploads every merged buffer whose quads changed. Called once per world build and
     * once per rebuilt part, so a dragged wall costs one buffer copy, not a full rebuild.
     */
    function flushBatches() {
      for (const piece of batcher.drain()) {
        let mesh = batchMeshes.get(piece);
        if (!piece.records.size) {
          if (mesh) {
            scene.remove(mesh);
            const previous = batchGeometryEntries.get(mesh);
            batchGeometryEntries.delete(mesh);
            surfaceCache.release(previous);
            batchMeshes.delete(piece);
          }
          continue;
        }
        const merged = mergePiece(piece);
        const entry = surfaceCache.acquire(merged, () => {
          const geometry = new THREE.BufferGeometry();
          geometry.setAttribute('position', new THREE.BufferAttribute(merged.positions, 3));
          geometry.setAttribute('uv', new THREE.BufferAttribute(merged.uvs, 2));
          geometry.setAttribute('surfaceLight', new THREE.BufferAttribute(merged.lights, 1));
          geometry.setAttribute('normal', new THREE.BufferAttribute(merged.normals, 3));
          geometry.setIndex(new THREE.BufferAttribute(merged.index, 1));
          geometry.computeBoundingSphere();
          geometry.computeBoundingBox();
          return geometry;
        });
        if (!mesh) {
          const batchMaterial = batchMaterials.get(piece.key.split('@')[0]);
          mesh = new THREE.Mesh(entry.geometry, batchMaterial);
          if (batchMaterial?.userData?.pbrVariants) mesh.userData.pbrVariants = batchMaterial.userData.pbrVariants;
          materials.add(mesh.material);
          scene.add(mesh);
          batchMeshes.set(piece, mesh);
        } else {
          const previous = batchGeometryEntries.get(mesh);
          mesh.geometry = entry.geometry;
          surfaceCache.release(previous);
        }
        batchGeometryEntries.set(mesh, entry);
        mesh.userData.selectionRanges = merged.ranges;
        // Blended buffers are split into rings of radius (`blendedKey`), so their order in
        // the key is their order in depth: a larger ring is farther away and has to be drawn
        // first. Three.js cannot work this out itself, because every batch shares an origin.
        const ring = piece.key.indexOf('@');
        if (ring >= 0) mesh.renderOrder = -Number(piece.key.slice(ring + 1));
      }
    }
    function mesh(buffer, material, destination = scene) {
      geometries.add(buffer); materials.add(material);
      const result = new THREE.Mesh(buffer, material);
      destination.add(result);
      return result;
    }
    const materialCache = new Map();
    // Sector light is a per-vertex attribute rather than a per-material uniform: a map
    // with a couple of hundred light levels would otherwise need a material per level
    // per texture, and the renderer keeps a pipeline for every material it draws.
    function material(assetId, color = '#ffffff',
      { masked = false, oneSided = false, ceiling = false, scroll = null, materialId = null } = {}) {
      // A texture with soft alpha everywhere is a glow or a pane, not a silhouette: Doom's
      // shapes (and Lullaby's mountains) are cut with an alpha test, everything else is
      // blended. `masked` therefore only says the surface is not solid; the picture decides
      // how the holes are made.
      const alpha = (assetId && alphaModes.get(assetId)) || 'opaque';
      const blended = alpha === 'translucent' && !ceiling;
      const scrollKey = scroll ? `${scroll.u.toFixed(7)}/${scroll.v.toFixed(7)}` : '-';
      // The assigned material is part of the key: two materials may share a base colour and differ
      // in their normal, roughness or metalness maps, and a key that named only the picture would
      // hand the second one's surfaces the first one's material.
      const key = `${assetId}/${color}/${masked}/${oneSided}/${ceiling}/${alpha}/${scrollKey}/${materialId || ''}`;
      if (materialCache.has(key)) return materialCache.get(key);
      // Doom scrolls a wall by moving its texture offset (`xOffset`) and never its geometry, so
      // the picture slides across the surface and the alpha test cuts the hole where the picture
      // now is. Animating the texture's own offset keeps the whole standard map path — colour,
      // alpha test, wrapping — reading the moved picture; the offset is the same value GZDoom's
      // `GetTextureXOffset` reports, which on TITLEMAP advances by exactly 0.5 texels per tic.
      // Each scrolled material gets its own copy of the picture so its offset moves alone.
      // A picture the level did not reference when it was loaded comes from a *script* —
      // `setLineTexture` / `SetSectorFlat` naming artwork this level never used — and only the
      // level's own pictures are decoded up front. Throwing here ended the game and dropped the
      // player to the menu ("could not load textures"); the wall is drawn untextured and the miss is
      // reported instead, the same tolerance `spriteTexture` gives a thing's artwork.
      let map = spriteTexture(assetId);
      let scrolledMap = null;
      if (scroll && map) { scrolledMap = map = map.clone(); scrolledTextures.set(map, scroll); }
      // A surface drawn with a PBR material is lit instead of tinted: three's standard material
      // brings the normal, roughness and metalness response, and the sector light multiplies the
      // base colour underneath so a dark room still reads as dark. The lights it needs are added
      // whenever a project has a material at all (see the studio rig above).
      // A surface that names a material draws that material. Everything else falls back to the
      // material whose base colour is the picture it paints, which is how a bare texture that also
      // belongs to a material is still lit.
      const assigned = materialId ? materialById(project, materialId) : null;
      const pbr = assigned?.channels?.baseColor || assigned?.preview?.channels?.baseColor
        ? { record: assigned, display: materialDisplay(assigned, { editor }) }
        : assetId ? pbrByBaseColor.get(assetId) : null;
      if (pbr && map) {
        const scale = materialScale(pbr.record);
        // The clone that moves is the one the frame loop animates: cloning again here (which a
        // material whose base colour happens to be this picture does) left the scroller driving a
        // texture nothing draws, so a scrolled wall with a PBR material stood still.
        if (scrolledMap) {
          scrolledMap.repeat.set(scale.u, scale.v);
          scrolledMap.needsUpdate = true;
        } else {
          map = map.clone();
          map.repeat.set(scale.u, scale.v);
          map.needsUpdate = true;
        }
      }
      // The same surface at three levels of detail, chosen by distance every frame: the base colour
      // alone far away, base colour and normal in the middle, everything close up. A normal map and
      // a roughness map are a texture fetch each, and on a wall 2000 units away nobody can see them.
      const pbrVariant = details => withEffect(new THREE.MeshStandardNodeMaterial({
        map, color: '#ffffff',
        normalMap: details.normal ? pbrTextures.get(pbr.display.normal) || null : null,
        roughnessMap: details.detail ? pbrTextures.get(pbr.display.roughness) || null : null,
        metalnessMap: details.detail ? pbrTextures.get(pbr.display.metallic) || null : null,
        // With a map, the scalar is the multiplier the map is read against: 1 uses it as authored.
        roughness: details.detail && pbr.display.roughness ? 1 : .65,
        metalness: details.detail && pbr.display.metallic ? 1 : 0,
        side: oneSided ? THREE.FrontSide : THREE.DoubleSide,
        alphaTest: blended ? 0 : (masked || ceiling || alpha === 'masked' ? .5 : 0),
        transparent: blended,
        depthWrite: !blended,
      }));
      const result = pbr ? pbrVariant({ normal: true, detail: true }) : withEffect(new THREE.MeshBasicNodeMaterial({
        map, color: assetId ? '#ffffff' : color,
        side: oneSided ? THREE.FrontSide : THREE.DoubleSide,
        // A ceiling always keeps an alpha test: that is what cuts it away above the camera.
        alphaTest: blended ? 0 : (masked || ceiling || alpha === 'masked' ? .5 : 0),
        transparent: blended,
        // Blended surfaces must not write depth: a glow in front of a mountain is drawn
        // after it, and writing depth would erase the layers behind the next glow.
        depthWrite: !blended,
      }));
      result.userData.assetId = assetId;
      result.userData.batchKey = key;
      let illumination = varying(attribute('surfaceLight', 'float')).max(lightBoost).max(.03);
      const litNormal = viewFacingNormalNode(positionWorld);
      for (const light of lightNodes) illumination = illumination.add(lightContributionNode(light, positionWorld, litNormal));
      // Doom's light is a multiply on the *displayed* colour: its colormap scales palette entries,
      // so light 87 draws a colour at 87/255 of what it would be at full light. Three.js samples a
      // texture into linear space and converts back to sRGB on output, so multiplying the linear
      // value by 87/255 comes out roughly twice as bright as Doom draws it (a surface at light 136
      // measured 6.3 against GZDoom's 1.8 on the title screen). Raising the factor to 2.2 in
      // linear space is what makes the displayed result `colour x light`.
      const shade = illumination.max(.03).pow(2.2);
      // Global illumination as this renderer can afford it: a hemisphere fill for surfaces the
      // sector light leaves black, the sector's own light fed back as a bounce, and one sun with a
      // directional term from the face normal. It is added in display space on purpose — the
      // sector term above already carries Doom's colour curve, and mixing the two in linear space
      // made a lit wall darker than the palette allowed.
      const surfaceNormal = attribute('normal', 'vec3');
      const hemisphere = surfaceNormal.y.mul(.5).add(.5);
      const skyGround = mix(groundFill, skyFill, hemisphere);
      const bounce = varying(attribute('surfaceLight', 'float')).mul(bounceFill);
      const sunTerm = surfaceNormal.dot(sunUniform).max(0);
      const extraLight = skyGround.add(ambientFill).add(vec3(bounce, bounce, bounce)).add(sunTint.mul(sunTerm));
      const aboveCamera = positionWorld.y.greaterThan(ceilingCut).select(1, 0);
      const colour = materialColor;
      result.colorNode = vec4(colour.rgb.mul(shade.min(vec3(2))).add(colour.rgb.mul(extraLight)),
        ceiling ? colour.a.mul(aboveCamera) : colour.a);
      materials.add(result); materialCache.set(key, result); batchMaterials.set(key, result);
      if (pbr) {
        // The cheaper levels of detail share this one's colour node, so the sector light and the
        // point lights tint them exactly as they tint the full material.
        const variants = { full: result, normalOnly: pbrVariant({ normal: true, detail: false }),
          baseOnly: pbrVariant({ normal: false, detail: false }) };
        for (const variant of Object.values(variants)) {
          if (variant === result) continue;
          variant.userData.assetId = assetId; variant.userData.batchKey = key;
          variant.colorNode = result.colorNode;
          materials.add(variant);
        }
        result.userData.pbrVariants = variants;
      }
      return result;
    }
    /**
     * Switches each merged surface to the level of detail its distance allows.
     *
     * `Engine tweaks` owns the two distances: past the first a material is its base colour only,
     * past the second it keeps the normal map, and inside the second it is drawn in full. The
     * variants are built once per material, so this is a handful of distance comparisons a frame
     * and no pipeline changes — the same object, a different material.
     */
    function applySurfaceLod(settings) {
      const normalDistance = Number(settings?.materialNormalDistance ?? 1536);
      const detailDistance = Number(settings?.materialDetailDistance ?? 768);
      for (const mesh of [...batchMeshes.values(), ...brushPbrMeshes]) {
        const variants = mesh.userData.pbrVariants;
        if (!variants) continue;
        // The distance that matters is to the *nearest* part of the merged buffer, not to its
        // centre: a piece of a 3000-unit batch can be a wall 200 units away, and measuring to the
        // centre threw every surface of a big map onto the cheapest material, so the PBR sliders
        // acted as one global switch and detail popped as the player crossed a radius.
        const sphere = mesh.geometry.boundingSphere;
        const distance = sphere ? Math.max(0, camera.position.distanceTo(sphere.center) - (sphere.radius || 0)) : 0;
        const wanted = distance > normalDistance ? variants.baseOnly
          : distance > detailDistance ? variants.normalOnly : variants.full;
        if (mesh.material !== wanted) mesh.material = wanted;
      }
    }
    /**
     * A blended surface's buffer, by its distance from the middle of the level.
     *
     * Translucent surfaces have to be drawn back to front, and a merged buffer cannot be
     * sorted per surface — three.js sorts transparent objects by their origin, which is the
     * same point for every batch. Lullaby's title screen is rings of glow interleaved with
     * rings of black haze, so an arbitrary order lets the haze paint over the glow it sits
     * behind and the ridges lose their rim. Splitting by radius puts each surface in a
     * buffer that is entirely nearer or entirely farther than its neighbours, and the
     * buffers are then drawn farthest first.
     */
    const BLEND_RING = 192;
    function blendedKey(key, record, surfaceMaterial) {
      if (!surfaceMaterial.transparent) return key;
      const positions = record.positions, centre = levelCentreOf();
      let total = 0, count = 0;
      for (let at = 0; at < positions.length; at += 3) {
        total += Math.hypot(positions[at] - centre.x, positions[at + 2] - centre.z);
        count++;
      }
      // `@`, not `#`: a material key carries a hex colour, and `#rrggbb` would be mistaken
      // for the suffix.
      return `${key}@${count ? Math.min(255, Math.floor(total / count / BLEND_RING)) : 0}`;
    }
    let levelCentre = null;
    function levelCentreOf() {
      if (!levelCentre) {
        let x = 0, z = 0, count = 0;
        for (const sector of geometry) for (const ring of sector.rings || []) for (const vertex of ring) { x += vertex.x; z += vertex.y; count++; }
        levelCentre = count ? { x: x / count, z: z / count } : { x: 0, z: 0 };
      }
      return levelCentre;
    }
    /** Records one surface for the merged buffers, keeping it owned by the part that built it. */
    function surface(positions, uvs, indices, surfaceMaterial, light, selection) {
      // Doom's lighting is not linear: a map that asks for `lightmode = 2` gets GZDoom's
      // crushed curve, where light 136 is drawn at 87 rather than 136.
      const record = { positions, uvs, indices, light: surfaceBrightness(light, lightMode), selection,
        normal: faceNormal(positions, indices) };
      batcher.add(blendedKey(surfaceMaterial.userData.batchKey, record, surfaceMaterial), record);
      if (collecting) collecting.push(record);
      return record;
    }
    function plane(sector, height, assetId, ceiling, { light = sector.light, color, selection } = {}) {
      for (const shape of sectorShapes(sector.rings)) {
        const outer = shape.outer.map(vertex => new THREE.Vector2(vertex.x, vertex.y));
        const holes = shape.holes.map(ring => ring.map(vertex => new THREE.Vector2(vertex.x, vertex.y)));
        const indices = THREE.ShapeUtils.triangulateShape(outer, holes).flat();
        const points = [...outer, ...holes.flat()];
        const positions = [], uv = [];
        // Surface texture scale: one tile covers `scale` times the artwork's pixel size
        // in map units, which is how a floor can use a coarser or finer pixel density.
        const asset = assetMap.get(assetId), scale = sector.textureScale || 1;
        const textureWidth = asset?.width || 64, textureHeight = asset?.height || 64;
        for (const point of points) {
          positions.push(point.x, height, point.y);
          uv.push(...flatUv(point.x, point.y, { textureWidth, textureHeight, scale }));
        }
        surface(positions, uv, indices,
          material(assetId, color ?? (ceiling ? '#6d7680' : project.environment.floor), { ceiling }),
          light, selection ?? (sector.id ? { kind: 'sector', id: sector.id, surface: ceiling ? 'ceilingHeight' : 'floorHeight' } : null));
      }
    }
    let wallLines = [];
    function sectorSignature(sector) {
      return `${sector.floorHeight}/${sector.ceilingHeight}/${sector.floorAsset || ''}/${sector.ceilingAsset || ''}` +
        `/${sector.textureScale || 1}/${sector.light}/${sector.sky ? 1 : 0}/${JSON.stringify(sector.rings)}` +
        `/${JSON.stringify(sector.threeDFloors || null)}`;
    }
    function wallSignature(wall, sectors) {
      const side = value => value ? `${value.sectorId}/${value.upper || ''}/${value.middle || ''}/${value.lower || ''}` +
        `/${value.offsetX || 0}/${value.offsetY || 0}/${value.textureScale || 1}/${JSON.stringify(value.slots || null)}` : '-';
      const area = id => {
        const sector = id && sectors.get(id);
        return sector ? `${sector.floorHeight}/${sector.ceilingHeight}/${sector.light}/${sector.sky ? 1 : 0}` : '-';
      };
      return `${wall.start.x},${wall.start.y}/${wall.end.x},${wall.end.y}/${wall.height}/${wall.assetId || ''}` +
        `/${wall.color || ''}/${wall.solid ? 1 : 0}/${wall.flags || 0}/${wall.special || 0}/${JSON.stringify(wall.args || null)}` +
        `/${JSON.stringify(wall.openings || null)}` +
        `/${side(wall.right)}/${side(wall.left)}` +
        `/${area(wall.right?.sectorId)}/${area(wall.left?.sectorId)}`;
    }
    let rebuiltParts = 0;
    // Materials bake the environment colours and the GLSL effect, so a change to
    // either has to rebuild every part even though the map itself did not move.
    let worldInputs = JSON.stringify([project.environment, project.shaders || []]);
    function buildStaticWorld() {
    const seen = new Set();
    rebuiltParts = 0;
    worldParts = [];
    const sectorMap = new Map(geometry.map(sector => [sector.id, sector]));
    // A 3D floor's control sector is a closet outside the level: it exists to give the floor
    // its heights and textures, and GZDoom does not draw it, because nothing can see into it.
    const controlSectors = new Set();
    for (const sector of geometry) for (const floor of sector.threeDFloors || []) {
      if (floor.controlId) controlSectors.add(floor.controlId);
    }
    for (const sector of geometry) {
      // `continue`, not `return`: this loop is inside the world build, and returning here
      // stopped the whole level at the first closet — every sector and wall after it simply
      // was not built.
      if (controlSectors.has(sector.id)) continue;
      seen.add(`sector:${sector.id}`);
      worldPart(`sector:${sector.id}`, [sector.id], sectorSignature(sector), () => {
        const planes = sectorSurfaces(sector);
        if (planes.floor) plane(sector, sector.floorHeight, sector.floorAsset, false);
        if (planes.ceiling) plane(sector, sector.ceilingHeight, sector.ceilingAsset, true);
        // A 3D floor is two planes and an edge band copied from its control sector. They are
        // drawn as ordinary two-sided surfaces rather than as ceilings, because the alpha
        // test that hides a ceiling above the camera would cut a platform away as you walk
        // under it.
        for (const floor of sector.threeDFloors || []) {
          const selection = { kind: 'sector', id: sector.id, surface: 'threeDFloor' };
          plane(sector, floor.top, floor.topFlat, false, { light: floor.light, color: project.environment.floor, selection });
          plane(sector, floor.bottom, floor.bottomFlat, false, { light: floor.light, color: '#6d7680', selection });
          band(sector, floor);
        }
      });
    }
    // A sidedef's texture slots and its material slots are the same three surfaces under two names.
    const SLOT_PART = { mid: 'middle', top: 'upper', bottom: 'lower' };
    function wallQuad(wall, a, b, bottom, top, assetId, side, light, referenceTop, masked = false, flip = false, slot = 'mid') {
      if (top <= bottom) return;
      const length = Math.hypot(b.x - a.x, b.y - a.y), asset = assetMap.get(assetId);
      // A sidedef can offset and scale each texture slot on its own; `offsetx_mid` on a UDMF
      // map is how every wall of a ring gets its own slice of one picture. Fall back to the
      // sidedef-wide values when the map (or a classic SIDEDEFS record) has only those.
      const perSlot = side?.slots?.[slot];
      const offsetX = perSlot ? perSlot.offsetX : (side?.offsetX || 0);
      const offsetY = perSlot ? perSlot.offsetY : (side?.offsetY || 0);
      const scale = perSlot ? (perSlot.textureScale ?? 1) : (side?.textureScale ?? 1);
      // The scroller is attached to the line's *front* sidedef, so the back face never scrolls.
      const scroll = side === wall.right
        ? wallScroll(wall, { textureWidth: asset?.width, textureHeight: asset?.height, scale, slot })
        : null;
      // The tiled width, so the offset can be reported in texels rather than in UV units.
      if (scroll) scroll.texelWidth = (asset?.width || 64) * scale;
      const record = side ? wallSideMaterial(project, side, SLOT_PART[slot] || 'middle') : null;
      const surfaceMaterial = material(assetId, wall.color, { masked, oneSided: !editor, scroll, materialId: record?.id || null });
      if (!wall.openings?.length) {
        // Wall texture scale: one tile covers `scale` times its pixel size along the wall
        // and vertically, so the artwork's pixel density is per surface.
        const coords = wallQuadUv({ length, bottom, top, referenceTop, offsetX, offsetY,
          textureWidth: asset?.width || 64, textureHeight: asset?.height || 64, scale, flip });
        surface([a.x, bottom, a.y, b.x, bottom, b.y, b.x, top, b.y, a.x, top, a.y], coords, [0, 1, 2, 0, 2, 3],
          surfaceMaterial, light, { kind: 'wall', id: wall.id });
        return;
      }
      // A shaped aperture is subtracted from this face exactly, so the hole shows the sector
      // behind the line instead of a guessed rectangle of missing texture. Vertices keep the
      // same texture mapping the whole quad would have had, so nothing about the surviving
      // wall moves.
      const textureWidth = asset?.width || 64, textureHeight = asset?.height || 64;
      const tileWidth = textureWidth * scale, tileHeight = textureHeight * scale;
      for (const triangle of wallFaceTriangles(length, bottom, top, wall.openings, { flip })) {
        const positions = [], uvs = [];
        for (const point of triangle) {
          const distance = point.u;
          positions.push(a.x + (distance / length) * (b.x - a.x), point.z, a.y + (distance / length) * (b.y - a.y));
          uvs.push((offsetX + (flip ? length - distance : distance)) / tileWidth,
            1 - (referenceTop - point.z + offsetY) / tileHeight);
        }
        surface(positions, uvs, [0, 1, 2], surfaceMaterial, light, { kind: 'wall', id: wall.id });
      }
    }
    /**
     * The edge of a 3D floor: one quad per ring edge, between the control sector's planes.
     *
     * The texture is the special line's sidedef (middle by default), which is how a mapper
     * gives a platform its side. Nothing is drawn without one, matching GZDoom, where a
     * missing texture on a 3D floor side is simply not rendered.
     */
    function band(sector, floor) {
      if (!floor.side || floor.top <= floor.bottom) return;
      const asset = assetMap.get(floor.side);
      for (const ring of sector.rings || []) {
        for (let index = 0; index < ring.length; index++) {
          const a = ring[index], b = ring[(index + 1) % ring.length];
          const length = Math.hypot(b.x - a.x, b.y - a.y);
          if (length < 1e-6) continue;
          const coords = wallQuadUv({ length, bottom: floor.bottom, top: floor.top, referenceTop: floor.top,
            textureWidth: asset?.width || 64, textureHeight: asset?.height || 64 });
          surface([a.x, floor.bottom, a.y, b.x, floor.bottom, b.y, b.x, floor.top, b.y, a.x, floor.top, a.y],
            coords, [0, 1, 2, 0, 2, 3], material(floor.side, '#9aa3ab'),
            floor.light, { kind: 'sector', id: sector.id, surface: 'threeDFloor' });
        }
      }
    }
    /**
     * The picture a wall side is drawn with.
     *
     * A side that names a PBR material draws that material's base colour, and the surface builder
     * then finds the normal, roughness and metalness maps by that asset id. A side with no
     * material is exactly what it always was.
     */
    const sideAsset = (side, part, fallback) => {
      const record = wallSideMaterial(project, side, part);
      if (!record) return fallback;
      return materialDisplay(record, { editor }).baseColor || fallback;
    };
    // While a level is playing its walls come from the runtime, which owns the sidedefs a
    // switch press or a script's `ReplaceTextures` changes; the editor draws the project.
    wallLines = editor || !state.walls?.length ? wallSegments(project) : state.walls;
    for (const wall of wallLines) {
    seen.add(`wall:${wall.id}`);
    worldPart(`wall:${wall.id}`, [wall.right?.sectorId, wall.left?.sectorId],
      wallSignature(wall, sectorMap), () => {
      if (!wall.right && !wall.left) {
        if (wall.solid) {
          wallQuad(wall, wall.start, wall.end, 0, wall.height, wall.assetId, null, 255, wall.height, true);
          wallQuad(wall, wall.end, wall.start, 0, wall.height, wall.assetId, null, 255, wall.height, true, true);
        }
        return;
      }
      if (wall.right && !wall.left && controlSectors.has(wall.right.sectorId)) return;
      if (wall.left && !wall.right && controlSectors.has(wall.left.sectorId)) return;
      for (const [side, back, a, b, flip] of [[wall.right, wall.left, wall.start, wall.end, false], [wall.left, wall.right, wall.end, wall.start, true]]) {
        if (!side) continue;
        const frontSector = sectorMap.get(side.sectorId), backSector = sectorMap.get(back?.sectorId);
        const floor = frontSector.floorHeight, ceiling = frontSector.ceilingHeight, light = frontSector.light;
        if (!backSector || wall.solid && wall.openings?.length) {
          const middle = sideAsset(side, 'middle', side.middle || (backSector ? side.lower || side.upper : undefined));
          const asset = assetMap.get(middle);
          // Every wall texture is alpha-tested, as GZDoom does: a mountain silhouette is a
          // picture with holes, and drawing it opaque paints the sky black.
          wallQuad(wall, a, b, floor, ceiling, middle, side, light,
            wall.flags & 16 ? floor + (asset?.height || 128) : ceiling, true, flip, 'mid');
        } else {
          const upper = sideAsset(side, 'upper', side.upper), lower = sideAsset(side, 'lower', side.lower);
          const middle = sideAsset(side, 'middle', side.middle);
          if (!(frontSector.sky && backSector.sky)) wallQuad(wall, a, b, Math.max(floor, backSector.ceilingHeight), ceiling,
            upper, side, light, wall.flags & 8 ? ceiling : backSector.ceilingHeight + (assetMap.get(upper)?.height || 128), true, flip, 'top');
          // `ML_DONTPEGBOTTOM` pegs a lower texture's *bottom* to the front floor, so its top edge
          // sits one scaled texture height above that floor (GZDoom's `DoTexture` for
          // `RENDERWALL_BOTTOM` adds `renderHeight - (backfloor - frontfloor)` to the back floor,
          // which is the front floor plus the height). Pegging the top to the front *ceiling* put
          // the picture wherever the ceiling happened to be.
          const lowerSlot = side.slots?.bottom;
          wallQuad(wall, a, b, floor, Math.min(ceiling, backSector.floorHeight), lower, side, light,
            lowerTextureTop({ frontFloor: floor, backFloor: backSector.floorHeight, pegged: Boolean(wall.flags & 16),
              textureHeight: assetMap.get(lower)?.height || 128,
              scale: lowerSlot ? (lowerSlot.textureScale ?? 1) : (side.textureScale ?? 1) }), true, flip, 'bottom');
          if (middle) {
            const bottom = Math.max(floor, backSector.floorHeight), top = Math.min(ceiling, backSector.ceilingHeight);
            const height = assetMap.get(middle).height;
            const slot = side.slots?.mid;
            const rowOffset = slot ? slot.offsetY : (side.offsetY || 0);
            // GZDoom's `HWWall::DoTexture`: the Y offset moves the *picture*, so the band it is
            // clipped to is the picture's own span — `texturetop = min(ceilings) + rowoffset`, or
            // `texturebottom = max(floors) + rowoffset` when `ML_DONTPEGBOTTOM` pegs it at the
            // bottom — and the v mapping is anchored to the unshifted edge, where `wallQuad`
            // applies the sidedef's offset once. Shifting the band *and* letting the offset move
            // the uv inside it displaced the picture by twice the offset.
            const peg = wall.flags & 16 ? bottom + height : top;
            const anchor = peg + rowOffset;
            wallQuad(wall, a, b, Math.max(bottom, anchor - height), Math.min(top, anchor),
              middle, side, light, peg, true, flip, 'mid');
          }
        }
      }
    });
    }
    if (!geometry.length) {
      const fallback = { rings: [[{ x: -20000, y: -20000 }, { x: 20000, y: -20000 }, { x: 20000, y: 20000 }, { x: -20000, y: 20000 }]], light: 255 };
      seen.add('fallback');
      worldPart('fallback', [], 'fallback', () => plane(fallback, 0, null, false));
    }
    // Parts for walls or sectors that no longer exist must not linger in the scene.
    for (const [key, entry] of worldPartKeys) {
      if (seen.has(key)) continue;
      disposePart(entry);
      worldPartKeys.delete(key);
    }
    }
    buildStaticWorld();
    flushBatches();
    // Brushes are authored geometry, not imported sector geometry: they are drawn as their own
    // meshes so a box the mapper draws is a solid white surface in play as well as in the editor.
    const brushRoot = new THREE.Group();
    brushRoot.name = 'Brushes';
    scene.add(brushRoot);
    const brushTextureCache = new Map();
    const brushPlainTexture = (() => {
      const surface = document.createElement('canvas');
      surface.width = surface.height = 64;
      const paint = surface.getContext('2d');
      paint.fillStyle = '#ffffff'; paint.fillRect(0, 0, 64, 64);
      paint.fillStyle = '#e8e8e8'; paint.fillRect(0, 0, 32, 32); paint.fillRect(32, 32, 32, 32);
      const texture = new THREE.CanvasTexture(surface);
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.colorSpace = THREE.SRGBColorSpace;
      return texture;
    })();
    /**
     * A brush face drawn with a PBR material.
     *
     * A face that carries a material has no texture — assigning one takes the picture away, because
     * a surface draws one thing — so the brush path, which groups by `face.texture`, drew every
     * material face as the white filler. It gets the lit material the walls get, in the same three
     * levels of detail, so a brush far away costs one texture fetch like a wall does.
     */
    function brushMaterialForMaterial(materialId) {
      const record = (project.materials || []).find(item => item.id === materialId);
      const display = record && materialDisplay(record, { editor });
      if (!display?.baseColor) return null;
      const scale = materialScale(record);
      const tiled = (texture, repeat) => {
        if (!texture) return null;
        const copy = texture.clone();
        copy.repeat.set(repeat ? scale.u : 1, repeat ? scale.v : 1);
        copy.needsUpdate = true;
        return copy;
      };
      const mapOf = (id, isData) => id ? tiled(isData ? pbrTextures.get(id) : imageTexture(id), true) : null;
      const build = ({ normal, detail }) => {
        const base = mapOf(display.baseColor, false) || brushPlainTexture;
        return new THREE.MeshStandardMaterial({
          map: base, color: '#ffffff', side: THREE.DoubleSide,
          normalMap: normal ? mapOf(display.normal, true) : null,
          roughnessMap: detail ? mapOf(display.roughness, true) : null,
          metalnessMap: detail ? mapOf(display.metallic, true) : null,
          roughness: detail && display.roughness ? 1 : .65,
          metalness: detail && display.metallic ? 1 : 0,
        });
      };
      const full = build({ normal: true, detail: true });
      full.userData.pbrVariants = { full, normalOnly: build({ normal: true, detail: false }),
        baseOnly: build({ normal: false, detail: false }) };
      return full;
    }
    /**
     * A brush face's shading, which is a wall's shading without a sector light.
     *
     * A sector surface starts from Doom's per-sector light and adds the lamps and the sun on top.
     * A brush belongs to no sector, so it starts from the project's brush level instead — `1` at
     * the default, which draws the texture exactly as bright as it always was — and then adds the
     * same sixteen lamps by the same attenuation and cone, plus the sky/ground fill, the ambient
     * fill and the sun. Without this a lamp pointed at a hand-drawn wall did nothing at all: the
     * brush material was unlit, so the room could not be dark and a flashlight had nothing to cut.
     */
    function brushShading() {
      const surfaceNormal = attribute('normal', 'vec3');
      // The visor lifts a brush room too; `brushFill` is the level a hand-drawn face starts from.
      let shade = brushFill.max(lightBoost);
      const litNormal = viewFacingNormalNode(positionWorld);
      for (const light of lightNodes) shade = shade.add(lightContributionNode(light, positionWorld, litNormal));
      const hemisphere = surfaceNormal.y.mul(.5).add(.5);
      const extraLight = mix(groundFill, skyFill, hemisphere).add(ambientFill)
        .add(sunTint.mul(surfaceNormal.dot(sunUniform).max(0)));
      const colour = materialColor;
      return vec4(colour.rgb.mul(shade.min(vec3(2))).add(colour.rgb.mul(extraLight)), colour.a);
    }
    function brushMaterialFor(assetId) {
      if (brushTextureCache.has(assetId)) return brushTextureCache.get(assetId);
      let map = null;
      if (assetId) { try { map = imageTexture(assetId); } catch { map = null; } }
      const next = new THREE.MeshBasicNodeMaterial({ map: map || brushPlainTexture, color: '#ffffff', side: THREE.DoubleSide });
      next.colorNode = brushShading();
      if (assetId) brushTextureCache.set(assetId, next);
      return next;
    }
    /**
     * What one brush face is drawn with.
     *
     * A face is normally its texture or its PBR material. Two things change that: a shader names
     * a program instead of a picture, and a water body is see-through and coloured by its own
     * record. A shader on a brush is drawn the way a panel's shader is — as the look of the
     * surface, not as a tint laid over a lit one — because an effect writes the colour it wants
     * and has nothing to say about a normal map.
     */
    function brushSurface({ shaderId, base, water }) {
      const opacity = water ? Math.max(0, Math.min(1, Number(water.opacity) || 0)) : 1;
      const tint = water?.color || '#ffffff';
      const effect = shaderId ? effectFor(shaderId) : null;
      // The swells the geometry rides are the swells the shader shades. They are read off the
      // compiled effect's own uniforms rather than from a second set of numbers, so a mapper who
      // turns `waveHeight` up in the Environment tab moves the surface as well as its shading.
      // Read through the effect's own uniform boxes rather than copied out of them: a dial dragged in
      // the water look window moves the shading immediately, and the mesh has to move with it or a
      // mapper watches the highlights swim while the surface stays still.
      const waves = {
        get height() { return Number(effect?.uniforms?.waveHeight?.value ?? WAVE_DEFAULTS.height); },
        get speed() { return Number(effect?.uniforms?.waveSpeed?.value ?? WAVE_DEFAULTS.speed); },
      };
      if (!effect) {
        if (!water) return { material: base, waves };
        return { material: new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity,
          side: THREE.DoubleSide, depthWrite: false }), waves };
      }
      const colour = new THREE.Color(tint);
      const material = new THREE.MeshBasicNodeMaterial({ side: THREE.DoubleSide, transparent: true, depthWrite: false });
      material.colorNode = effect.effect(vec4(colour.r, colour.g, colour.b, opacity), uv(), effectTime, screenUV, effectResolution);
      if (effect.usesScreen) screenMaterials.add(material);
      return { material, waves };
    }
    const brushPbrMeshes = [];
    // One group per world layer a brush belongs to, so a layer's parallax moves its brushes as a
    // whole. The groups hold no geometry of their own.
    const brushLayerGroups = new Map();
    function brushGroupFor(layerId) {
      let group = brushLayerGroups.get(layerId);
      if (!group) {
        group = new THREE.Group();
        group.userData.brushLayerId = layerId;
        brushLayerGroups.set(layerId, group);
        brushRoot.add(group);
      }
      return group;
    }
    function rebuildBrushMeshes() {
      brushPbrMeshes.length = 0;
      brushLayerGroups.clear();
      for (const child of [...brushRoot.children]) {
        brushRoot.remove(child);
        // The meshes live inside a per-layer group now, so their resources are released here.
        child.traverse?.(node => {
          node.userData.disposeReferenceWater?.();
          if (node !== child) node.geometry?.dispose();
        });
        child.userData.disposeReferenceWater?.();
        child.geometry?.dispose();
      }
      if (typeof brushGeometry !== 'function') return;
      for (const brush of (project.map.brushes || [])) {
        if (brush.visible === false) continue;
        const layerGroup = brushGroupFor(brush.layerId || 'default');
        let shapes;
        try { shapes = brushGeometry(brush); } catch { continue; }
        const byMaterial = new Map();
        const waterBrush = isWaterBrush(brush);
        for (const entry of shapes.faces) {
          if (entry.points.length < 3) continue;
          // A pool's sides and underside are inside the floor, and each one is a full water
          // shader with a screen sample behind it: `surfaceOnly` stops paying for faces nobody sees.
          if (waterBrush && !waterFaceDrawn(brush, entry.plane.normal)) continue;
          const face = brush.faces?.[entry.index] || {};
          // Same frame as the editor and the `.map` importer (`/shared/uv.js`), so a brush's
          // texture is not projected one way while it is edited and another way while it plays.
          const flat = () => {
            const positions = [], uvs = [], index = [];
            const push = point => {
              positions.push(point[0], point[2], point[1]);
              uvs.push(...brushFaceUv(face, entry.plane.normal, point));
            };
            const triangles = brush.mesh ? brushPolygonTriangles(entry.points)
              : Array.from({ length: entry.points.length - 2 }, (_, index) => [0, index + 1, index + 2]);
            for (const triangle of triangles) {
              const base = positions.length / 3;
              for (const index of triangle) push(entry.points[index]);
              index.push(base, base + 1, base + 2);
            }
            return { positions, uvs, index };
          };
          // The top of a water body is a grid that rides the swells; the engine moves it every
          // frame with the same field the shader shades and refracts through. Everything else is
          // the flat fan it always was.
          const moving = isWaterBrush(brush) && entry.plane.normal[2] > .5;
          const shaderId = face.shaderId || brush.shaderId || '';
          const referenceWater = referenceWaterFor(shaderId);
          const record = referenceWater ? brushFaceRecord(brush, entry, { referenceWater }) : null;
          const piece = record ? { positions: record.positions, uvs: record.uvs, index: record.indices, frame: record.frame }
            // The grid indexes renderer coordinates; `brushFaceUv` projects in the project's own
            // axes, so the point goes back to `[x, depth, height]` before it is textured.
            : (moving && buildWaterSurface(entry.points.map(point => [point[0], point[2], point[1]]),
              { uvAt: point => brushFaceUv(face, entry.plane.normal, [point[0], point[2], point[1]]),
                water: waterSettings(brush) })) || flat();
          // A water body's own colour and transparency are part of the look, so they join the
          // batch key: two pools of different blues are two draws, not one average.
          const water = isWaterBrush(brush) ? waterSettings(brush) : null;
          // A moving surface and a still one cannot share a buffer, so the key says which it is.
          const key = [shaderId, face.material || face.texture || '', referenceWater ? entry.index : '',
            water ? `${water.color}/${water.opacity}/${moving ? 'moving' : 'still'}` : ''].join('|');
          if (!byMaterial.has(key)) {
            byMaterial.set(key, { positions: [], uvs: [], normals: [], index: [], shaderId, water,
              moving: moving && !referenceWater, referenceWater, frame: piece.frame,
              material: (face.material && brushMaterialForMaterial(face.material)) || brushMaterialFor(face.texture) });
          }
          const target = byMaterial.get(key);
          const base = target.positions.length / 3;
          target.positions.push(...piece.positions);
          target.uvs.push(...piece.uvs);
          // The face's own plane normal, turned into renderer space (map y becomes z). Deriving it
          // from the triangle winding instead put the west face of a box inside-out, which the sun,
          // the sky fill and the shadow offset all then read the wrong way round.
          const [nx, ny, nz] = entry.plane.normal;
          for (let vertex = 0; vertex < piece.positions.length / 3; vertex++) target.normals.push(nx, nz, ny);
          for (const value of piece.index) target.index.push(value + base);
        }
        for (const { positions, uvs, normals, index, material: baseMaterial, shaderId, water, moving, referenceWater, frame } of byMaterial.values()) {
          const { material: surfaceMaterial, waves } = referenceWater ? { material: baseMaterial, waves: null }
            : brushSurface({ shaderId, base: baseMaterial, water });
          const buffer = new THREE.BufferGeometry();
          buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
          buffer.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
          if (normals.length === positions.length) buffer.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
          else buffer.computeVertexNormals();
          buffer.setIndex(index);
          buffer.computeBoundingSphere();
          const mesh = new THREE.Mesh(buffer, surfaceMaterial);
          if (referenceWater) mesh.userData.disposeReferenceWater = registerReferenceWater(mesh, referenceWater, frame, shaderId);
          // The LOD switch walks these too, so a material's brush faces lose their normal and
          // detail maps with distance exactly as the walls do.
          if (surfaceMaterial.userData?.pbrVariants) {
            mesh.userData.pbrVariants = surfaceMaterial.userData.pbrVariants;
            brushPbrMeshes.push(mesh);
          }
          // A surface that reads what is behind it needs the background pass drawn, exactly as a
          // shader on an object does.
          if (screenMaterials.has(surfaceMaterial)) screenObjects.add(mesh);
          if (moving && water) {
            // On the geometry: the animator is handed a geometry so it never has to know what
            // kind of object is drawing it.
            buffer.userData.waterSurface = waterSurfaceData(positions, uvs, [0, 1, 0], waves);
            // Moved as it is drawn. A registry and a frame loop looked simpler and was wrong twice:
            // the editor's meshes are rebuilt by a different module, and a renderer that draws when
            // it is asked to — not on a loop of its own — never reached the loop's list. This way a
            // surface is never drawn flat, whoever asked for the frame.
            mesh.onBeforeRender = () => animateWaterSurface(buffer, engineWaterTime());
          }
          layerGroup.add(mesh);
        }
      }
    }
    /**
     * The world-layer offset for every brush, once a frame.
     *
     * A brush's faces are merged per material inside its own group, so moving the group is the whole
     * job — the same offset the sprites take, in the level's own axes (`layerTransform` speaks x/y,
     * the renderer draws x/z/y).
     */
    function applyBrushLayers() {
      if (!brushLayerGroups.size) return;
      for (const group of brushLayerGroups.values()) {
        const look = layerFor({ worldLayerId: group.userData.brushLayerId });
        if (!look) {
          if (group.position.x || group.position.y || group.position.z) group.position.set(0, 0, 0);
          continue;
        }
        const wanted = { x: look.dx, y: look.dz, z: look.dy };
        if (Math.abs(group.position.x - wanted.x) < 1e-4 && Math.abs(group.position.y - wanted.y) < 1e-4 &&
          Math.abs(group.position.z - wanted.z) < 1e-4) continue;
        group.position.set(wanted.x, wanted.y, wanted.z);
      }
    }
    if (!editor) rebuildBrushMeshes();
    // Three compiles a shader program the first time a material is drawn. Doors and
    // lifts reveal surfaces (the upper/lower/middle textures of the neighbouring
    // sector) that only exist once they move, so those materials get built and the
    // warm-up scene below compiles them during load instead of mid-game.
    const warmMaterials = new Set(), warmQuad = new THREE.PlaneGeometry(1, 1);
    // Starved of the vertex attribute the merged buffers carry, the warm-up quad would
    // shade black, so it gets one flat light value.
    warmQuad.setAttribute('surfaceLight', new THREE.Float32BufferAttribute(new Float32Array(warmQuad.attributes.position.count).fill(1), 1));
    geometries.add(warmQuad);
    function warmMaterial(assetId, color, masked) {
      if (assetId && !textures.has(assetId)) return;
      const surface = material(assetId, color, { masked, oneSided: true });
      if (warmMaterials.has(surface)) return;
      warmMaterials.add(surface);
      warmupScene.add(new THREE.Mesh(warmQuad, surface));
    }
    if (!editor) for (const surface of surfaceMaterials(geometry, wallLines, project.environment)) {
      warmMaterial(surface.assetId, surface.color, surface.masked);
    }
    // The picture a switch shows after it is pressed is not on any wall at load, so its
    // pipeline would be compiled the moment someone uses one. It is warmed with the colour of
    // the wall it will appear on, because the material cache is keyed by that too.
    if (!editor) {
      const pairs = switchPairs(project);
      for (const wall of wallLines) {
        for (const slot of ['upper', 'middle', 'lower']) {
          const on = wall.right?.[slot] && pairs.on.get(wall.right[slot]);
          if (on) warmMaterial(on, wall.color, true);
        }
      }
    }
    // The sky is rebuilt from the environment rather than set up inline, because a
    // script can change it while the level runs (ACS ChangeSky).
    let appliedSky = null, failedSky = null;
    function clearSky() {
      for (const child of [...backgroundScene.children]) {
        backgroundScene.remove(child);
        const childMaterials = Array.isArray(child.material) ? child.material : [child.material];
        for (const childMaterial of childMaterials) if (childMaterial) { materials.delete(childMaterial); childMaterial.dispose(); }
        if (child.geometry) { geometries.delete(child.geometry); child.geometry.dispose(); }
      }
      delete backgroundScene.userData.skybox;
      delete backgroundScene.userData.panorama;
      delete backgroundScene.userData.skyTexture;
      delete backgroundScene.userData.skyAssetId;
      // Cubes gathered from six separate face pictures belong to the material that was built
      // from them, not to the assets, so releasing the sky releases them.
      const drawn = backgroundScene.userData.sky;
      if (drawn) for (const cube of drawn.cubes) cube.dispose();
      delete backgroundScene.userData.sky;
    }
    /**
     * A sky made of layers: the Skybox tab's own record, drawn as one fragment program.
     *
     * The program itself lives in `public/sky-material.js`, shared with the Skybox tab's viewport,
     * so the tab cannot show a sky the game would not draw. What stays here is the editor's and the
     * engine's own plumbing: the mesh, the signature that decides a rebuild, and the diagnostic the
     * automation reads.
     */
    function buildLayeredSky(skybox) {
      const built = createSkyMaterial(skybox, textures);
      mesh(built.geometry, built.material, backgroundScene);
      backgroundScene.userData.sky = { ...built, signature: skyboxSignature(skybox) };
      appliedSky = 'skybox';
      failedSky = null;
      canvas.dataset.skyLayers = String(built.layers.length);
      return true;
    }

    function buildSky(environment, assetId = environment.skyAsset, { layered = true } = {}) {
      clearSky();
      const skyAsset = assetMap.get(assetId);
      const skybox = normalizeSkybox(environment.skybox);
      const drawn = layered && skybox &&
        (skybox.layers.some(layer => layer.assetId || layer.faces) || skybox.shape === 'procedural');
      if (drawn) {
        // A sky the author built must not fail silently: if the graph cannot be built the level
        // would fall back to no sky at all, and the reason is the one thing worth knowing.
        try { if (buildLayeredSky(skybox)) return; }
        catch (error) {
          console.error('The sky could not be built', error);
          canvas.dataset.skyError = `Sky: ${error.message}`;
        }
      }
      if (skyAsset && textures.has(skyAsset.id)) {
        // `float`, explicitly: `uniform(0)` infers an *int* from a whole number, and assigning
        // 0.05 radians to an int uniform truncates it to 0 — the sky then never turned with the
        // view or scrolled, however correct the number fed to it was.
        const heading = uniform(0, 'float'), pitch = uniform(0, 'float'), aspect = uniform(800 / 450),
          scroll = uniform(0, 'float');
        const fieldOfView = uniform(Math.tan(35 * Math.PI / 180));
        const p = uv().mul(2).sub(1).mul(fieldOfView);
        const forward = vec3(cos(pitch).mul(cos(heading)), sin(pitch), cos(pitch).mul(sin(heading)));
        const right = vec3(sin(heading).negate(), 0, cos(heading));
        const ray = normalize(forward.add(right.mul(p.x).mul(aspect)).add(cross(right, forward).mul(p.y)));
        const backgroundMaterial = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
        backgroundMaterial.vertexNode = vec4(positionGeometry.xy, 0, 1);
        // Keeping the sampler node lets ChangeSky swap the image without a rebuild.
        const skyTexture = panoramaSkyNode(textures.get(skyAsset.id), ray, scroll,
          { doom: environment.skyMode === 'doom', width: skyAsset.width || 1024, height: skyAsset.height || 240 });
        backgroundMaterial.fragmentNode = skyTexture;
        backgroundMaterial.userData.panoramaUniforms = { heading, pitch, aspect, fieldOfView, scroll };
        mesh(new THREE.PlaneGeometry(2, 2), backgroundMaterial, backgroundScene);
        backgroundScene.userData.panorama = backgroundMaterial;
        backgroundScene.userData.skyTexture = skyTexture;
        backgroundScene.userData.skyAssetId = skyAsset.id;
        appliedSky = skyAsset.name.toUpperCase();
      } else {
        appliedSky = null;
      }
      failedSky = null;
    }
    /**
     * Applies a sky change: an image swap normally, a rebuild when the sky itself changed.
     *
     * Two things can change it. ACS `ChangeSky` names a picture, which is a sampler swap. A rule
     * that applies a preset, moves a layer or narrows the window changes the *structure*, and the
     * program is rebuilt for that — which is why the signature is compared rather than the name.
     */
    let skyRevision = -1;
    /**
     * The editor's own 3D view has no runtime state, so a sky the author is designing is applied
     * here instead: the tab writes the record into the project and this rebuilds the sky when its
     * structure changed. Without it the preview kept whatever sky the viewport was created with,
     * and a designer could not see a single thing they changed.
     */
    let editorSkyTicks = 0;
    function syncEditorSky() {
      // The record is edited in place, so it is compared by signature rather than by identity —
      // eight times a second, which is far more often than a person can change a control and
      // rare enough that walking every layer costs nothing.
      if (editorSkyTicks++ % 8) return;
      const sky = normalizeSkybox(project.environment?.skybox);
      const signature = sky ? skyboxSignature(sky) : '';
      if (signature === editorSkySignature) return;
      editorSkySignature = signature;
      buildSky(project.environment);
      canvas.dataset.sky = appliedSky;
    }

    function applySky(state) {
      if (editor) return syncEditorSky();
      if (!state) return;
      // A sky action bumps the world revision, so the signature (which walks every layer) is only
      // built when something could have changed. ACS `ChangeSky` swaps a picture by name and is
      // checked below, every frame, which is two string compares.
      if (skyRevision !== state.worldRevision) {
        skyRevision = state.worldRevision;
        const sky = activeSkybox(state, project);
        const signature = sky ? skyboxSignature(sky) : '';
        const drawn = backgroundScene.userData.sky;
        if (drawn ? drawn.signature !== signature : Boolean(signature)) {
          buildSky({ ...project.environment, skybox: sky || project.environment.skybox }, project.environment.skyAsset);
          canvas.dataset.sky = appliedSky;
          return;
        }
      }
      const name = skyRequestName(state.skyRequest);
      if (!name || name.toUpperCase() === appliedSky) return;
      const asset = skyAssetFor(project, name);
      if (!asset || !textures.has(asset.id)) {
        if (failedSky !== name.toUpperCase()) {
          failedSky = name.toUpperCase();
          canvas.dataset.skyError = `ChangeSky: this project has no sky image named ${name.toUpperCase()}`;
        }
        return;
      }
      const skyTexture = backgroundScene.userData.skyTexture;
      if (skyTexture) {
        skyTexture.value = textures.get(asset.id);
        // A node graph keeps the sampler it was built with, so the material is
        // re-set up to read the new image; the pipeline itself is cached.
        backgroundScene.userData.panorama.needsUpdate = true;
        backgroundScene.userData.skyAssetId = asset.id;
        appliedSky = asset.name.toUpperCase();
        failedSky = null;
      } else {
        // `ChangeSky` names a picture, not a skybox: on a project whose Skybox tab holds layers the
        // rebuild kept drawing the layers (so `appliedSky` never became the requested name) and,
        // because the request stays until it is satisfied, rebuilt the whole sky every frame.
        buildSky(project.environment, asset.id, { layered: false });
      }
      canvas.dataset.sky = appliedSky;
      delete canvas.dataset.skyError;
    }
    buildSky(project.environment);
    // The viewport may be created long after the level was opened (the tab is switched, the 3D
    // view is entered), so what it is drawing is reported here as well as on every rebuild.
    canvas.dataset.sky = appliedSky;
    // `undefined` rather than `''` so a level with no sky at all is built once too.
    let editorSkySignature;
    const sprites = new Map(), spriteList = [], colliderBoxList = [];
    // One template per alpha mode: a sprite sheet with partial alpha is blended, a plain one
    // stays alpha-tested, and the mode is baked into the material.
    const spriteTemplates = new Map();
    // A Spectre shares the Demon's artwork, so what makes it a ghost is its class, not its
    // picture: the actor table is indexed once and asked per entity.
    const actors = project.actors?.length ? actorIndex(project.actors) : null;
    const actorFor = entity => (actors ? actorForThing(actors, entity.doomType, entity.actorName) : null);
    /**
     * Doom's partial invisibility, as the stipple it is.
     *
     * A ghost is not a pale solid thing: the software renderer keeps about half the pixels at
     * their *full* colour and drops the rest, with a pattern that jumps every tic, and that is
     * what makes a Spectre flicker and read as nearly absent instead of as a washed-out Demon.
     * A flat half-alpha is a different picture — every pixel present, half as bright — which is
     * exactly how the Spectres looked before this.
     */
    function fuzzStipple(amount) {
      const keep = Math.min(1, Math.max(0, Number(amount) || 0));
      // A hash of the pixel position: `fract(sin(x) * 43758)` is the classic one-line noise, and
      // adding the tic clock to it steps the whole pattern once per tic the way Doom does.
      const noise = fract(sin(screenUV.x.mul(91.7).add(screenUV.y.mul(311.3)).add(fuzzClock)).mul(43758.5453));
      return step(1 - keep, noise);
    }
    // Sprites and models are created on demand so runtime spawns appear without a
    // rebuild; removed entities are hidden instead of disposed (their objects can
    // be reused when an id comes back).
    function addSprite(entity) {
      if (sprites.has(entity.id)) return;
      if (!editor && !entity.spriteAsset) {
        // A grey billboard for an invisible marker is not a placeholder, it is a bug:
        // the MAP02 start has a teleport destination 68 units in front of the player.
        unrenderable.add(entity.id);
        if (withoutArtwork.length < 24) withoutArtwork.push({ id: entity.id, name: entity.name, type: entity.type, doomType: entity.doomType ?? null });
        return;
      }
      const asset = assetMap.get(entity.spriteAsset);
      const map = entity.spriteAsset ? spriteTexture(entity.spriteAsset) : null;
      const color = asset ? '#ffffff' : entityColors[entity.type] || '#ffffff';
      if (!asset) placeholder(entity, 'billboard', entity.spriteAsset ? `sprite ${entity.spriteAsset} is not in the project` : 'no sprite assigned');
      const style = { map, color, sizeAttenuation: true };
      // GZDoom blends a sprite texture that has partial alpha instead of testing it away.
      const spriteMode = (entity.spriteAsset && alphaModes.get(entity.spriteAsset)) || 'opaque';
      // A ghost is see-through because of its class (`MF_SHADOW`, `RenderStyle Fuzzy`, `Alpha`),
      // not because of its picture: the Spectre draws the Demon's own frames.
      const look = actorSpriteLook(actorFor(entity));
      const blendedSprite = spriteMode === 'translucent' || look.blend !== 'opaque';
      // A ghost's alpha is a *stipple* (see `fuzzStipple`), so its material stays at full opacity
      // and the dropped pixels come from the opacity node instead.
      const fuzz = look.blend === 'fuzz';
      if (blendedSprite) Object.assign(style, { transparent: true, alphaTest: 0, depthWrite: false,
        opacity: fuzz ? 1 : look.alpha });
      else Object.assign(style, { transparent: false, alphaTest: .5 });
      if (look.blend === 'add') style.blending = THREE.AdditiveBlending;
      // A shadered sprite cannot share the pre-wrapped template material.
      const templateKey = `${spriteMode}|${look.key}`;
      const template = spriteTemplates.get(templateKey);
      const material = entity.shaderId
        ? withEffectFor(new UprightSpriteMaterial(style), entity)
        : template ? cloneNodeMaterial(template) : withEffect(new UprightSpriteMaterial(style));
      if (template) { material.map = map; material.color.set(color); material.opacity = fuzz ? 1 : look.alpha; }
      else if (!entity.shaderId) spriteTemplates.set(templateKey, material);
      // Set on the material that is used, not on the template: a clone does not carry a node, and
      // every ghost shares one clock so they all shimmer together.
      if (fuzz) material.opacityNode = fuzzStipple(look.alpha);
      materials.add(material);
      const sprite = new THREE.Sprite(material);
      // A card whose picture was not loaded is a white rectangle if it is drawn at all, so it is
      // hidden from the first frame rather than from the first update.
      if (!map) sprite.visible = false;
      sprite.userData.selection = { kind: 'entity', id: entity.id };
      trackScreen(sprite, material);
      // The opacity the sprite was authored with; a layer multiplies it (see the update loop).
      sprite.userData.baseOpacity = material.opacity ?? 1;
      scene.add(sprite); sprites.set(entity.id, sprite);
      spriteList.push({ id: entity.id, sprite, frame: undefined, flip: false, scale: 0, red: 0, green: 0, blue: 0 });
    }
    /**
     * The box a solid object with no artwork should be drawn as, or null.
     *
     * The same three numbers the collider uses, so what is drawn is the thing that blocks.
     */
    function solidBoxFor(entity) {
      const config = entity.physics;
      if (!config || config.body === 'none' || config.sensor) return null;
      if (config.shape === 'box') return { width: config.width, height: config.height, depth: config.depth };
      if (config.shape === 'wedge') return { width: config.width, height: config.height, depth: config.depth,
        wedge: config.wedge?.facing === 'left' ? 'left' : 'right' };
      if (config.shape === 'capsule' || config.shape === 'cylinder' || config.shape === 'cone' || config.shape === 'ball') {
        const diameter = config.radius * 2;
        return { width: diameter, height: config.height || diameter, depth: diameter };
      }
      return null;
    }
    const colliderBoxes = new Map();
    // Zones: translucent volumes in the editor, nothing in play.
    const zoneMeshes = new Map(), zoneList = [];
    /**
     * Give a collider box the object's texture, tiled to its size.
     *
     * A ramp is drawn as its collider, so a texture on it has to go on that box, not replace the
     * object with a flat sprite — which is what assigning an image used to do: the ramp vanished
     * and a billboard appeared where it had been. The texture is cloned per object so its repeat
     * can follow this object's size without changing the tile for every other user of the asset.
     */
    function applyBoxTexture(material, entity, box) {
      const assetId = entity.spriteAsset || '';
      const signature = `${assetId}:${Math.round(box.width)}x${Math.round(box.depth)}`;
      if (material.userData.mapSignature === signature) return;
      material.userData.mapSignature = signature;
      const previous = material.map;
      const source = assetId ? spriteTexture(assetId) : null;
      if (!source) {
        material.map = null;
        if (previous) { textures.delete(previous.uuid); previous.dispose(); }
        material.needsUpdate = true;
        return;
      }
      const map = source.clone();
      map.wrapS = THREE.RepeatWrapping; map.wrapT = THREE.RepeatWrapping;
      map.repeat.set(Math.max(1, Math.round(box.width / 64)), Math.max(1, Math.round(box.depth / 64)));
      map.needsUpdate = true;
      textures.set(map.uuid, map);
      material.map = map;
      if (previous) { textures.delete(previous.uuid); previous.dispose(); }
      material.needsUpdate = true;
    }
    /** A wedge as a mesh, from the same six corners the collider is built from. */
    function wedgeGeometry(box) {
      // The corners are the collider's, from shared/ramp.js: the ramp the player is stopped by and
      // the ramp they see are one shape read twice, not two shapes kept in step by hand.
      const corners = wedgeCorners({ width: box.width, height: box.height, depth: box.depth, facing: box.wedge });
      const positions = new Float32Array(corners.flat());
      const low = corners[0][0];
      const uvs = new Float32Array(positions.length / 3 * 2);
      for (let i = 0; i < positions.length / 3; i++) {
        uvs[i * 2] = (positions[i * 3] - low) / Math.max(1, box.width);
        uvs[i * 2 + 1] = positions[i * 3 + 1] / Math.max(1, box.height);
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(WEDGE_INDICES);
      geometry.computeVertexNormals();
      return geometry;
    }
    /**
     * A zone: a volume that exists to be entered.
     *
     * In play it is nothing at all — drawing it would defeat the point of an invisible trigger
     * area, and it must not be reported as artwork-less either, because it is not missing
     * anything. In the editor it is a translucent box exactly the size of the volume the event
     * tests, so what you see is what "entered the zone" checks.
     */
    function addZone(entity) {
      if (zoneMeshes.has(entity.id)) return;
      const material = withEffect(new THREE.MeshBasicNodeMaterial({
        color: entityColors.zone, transparent: true, opacity: .18,
        side: THREE.DoubleSide, depthWrite: false,
      }));
      materials.add(material);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
      geometries.add(mesh.geometry);
      mesh.userData.selection = { kind: 'entity', id: entity.id };
      mesh.renderOrder = 209;
      scene.add(mesh);
      zoneMeshes.set(entity.id, mesh);
      zoneList.push({ id: entity.id, mesh });
    }
    function addColliderBox(entity) {
      if (colliderBoxes.has(entity.id)) return;
      const box = solidBoxFor(entity);
      const geometry = box.wedge ? wedgeGeometry(box) : new THREE.BoxGeometry(box.width, box.height, box.depth);
      const material = withEffect(new THREE.MeshBasicNodeMaterial({ color: entityColors[entity.type] || '#a6a4bc' }));
      applyBoxTexture(material, entity, box);
      if (!material.map) placeholder(entity, 'box', entity.spriteAsset || entity.modelAsset ? 'assigned artwork could not be drawn' : 'no artwork, only a collider');
      geometries.add(geometry); materials.add(material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.selection = { kind: 'entity', id: entity.id };
      scene.add(mesh);
      colliderBoxes.set(entity.id, mesh);
      colliderBoxList.push({ id: entity.id, mesh });
    }
    /**
     * The image assigned to an object, as its model's texture.
     *
     * The ramp tool generates a plain white mesh, so the picture dropped on a ramp is what gives
     * it a surface; an imported model keeps its own materials. This runs from the frame loop and
     * not only when the model is created, because a texture assigned to a ramp that is already on
     * screen used to wait for a reload that never came — one ramp showed its texture and the next
     * one did not.
     */
    function applyModelTexture(entry, entity) {
      if (entity.type !== 'ramp') return;
      const signature = entity.spriteAsset || '';
      if (entry.textureAsset === signature) return;
      entry.textureAsset = signature;
      const image = signature ? spriteTexture(signature) : null;
      for (const material of entry.tinted) {
        const previous = material.map;
        if (previous && material.userData.ownMap) { textures.delete(previous.uuid); previous.dispose(); }
        if (!image) {
          // Back to the model's own material, which carries no map.
          material.map = null; material.userData.ownMap = false; material.needsUpdate = true;
          continue;
        }
        const map = image.clone();
        map.wrapS = THREE.RepeatWrapping; map.wrapT = THREE.RepeatWrapping;
        // The generated mesh's UVs are already in map units over 64, so one repeat is one tile
        // per 64 units and a bigger ramp simply repeats more.
        map.repeat.set(1, 1);
        map.needsUpdate = true; textures.set(map.uuid, map);
        material.map = map; material.userData.ownMap = true; material.needsUpdate = true;
      }
    }
    /**
     * Whether a texture's picture is gone, so the model it belongs to can only draw black.
     *
     * A picture released after upload is fine — the GPU has it — and says so with `released`. One
     * that never decoded has no picture at all, and three uploads nothing for it: the mesh is
     * drawn black, which is indistinguishable from a model whose textures are missing.
     */
    function pictureMissing(material) {
      const texture = material?.map ?? material?.emissiveMap;
      if (!texture) return false;
      const source = texture.source?.data ?? texture.image;
      if (!source) return true;
      // Released after upload is fine: the GPU holds the picture and says so.
      if (source.released) return false;
      // A decoded picture, a canvas and a typed-array map all carry what three uploads; an empty
      // slot carries nothing, and three then draws the material as black.
      if ((source.width ?? 0) > 0 && (source.height ?? 0) > 0) return false;
      return !ArrayBuffer.isView(source.data);
    }
    function addModel(entity) {
      const loaded = modelAssets.get(entity.modelAsset);
      if (!loaded) throw new Error(`Model ${entity.modelAsset} was not loaded`);
      const object = cloneModel(loaded.scene), root = new THREE.Group(); root.add(object); scene.add(root);
      root.userData.selection = { kind: 'entity', id: entity.id };
      root.userData.samplesScreen = false;
      object.scale.setScalar(entity.modelScale ?? 32);
      const tinted = [];
      object.traverse(node => {
        if (node.geometry) geometries.add(node.geometry);
        if (node.material) {
          const copy = original => {
            const result = withEffectFor(cloneNodeMaterial(original), entity); materials.add(result);
            if (screenMaterials.has(result)) root.userData.samplesScreen = true;
            if (result.color) { result.userData.baseColor = result.color.clone(); tinted.push(result); }
            for (const value of Object.values(result)) if (value?.isTexture) textures.set(value.uuid, value);
            return result;
          };
          node.material = Array.isArray(node.material) ? node.material.map(copy) : copy(node.material);
        }
      });
      // A model whose pictures are not there is a black shape, and nothing else says so: the
      // editor rebuilds the scene once for it (which re-decodes the model) instead of leaving it.
      if (lostMaterials(object)) {
        options.onModelLost?.(entity.modelAsset,
          `The model of ${entity.name || entity.id} was drawn black: its textures have no picture.`);
      }
      const mixer = new THREE.AnimationMixer(object); mixers.add(mixer);
      mixer.addEventListener('finished', () => state.animationFinished.add(entity.id));
      if (root.userData.samplesScreen) screenObjects.add(root);
      const entry = { id: entity.id, assetId: entity.modelAsset, root, object, mixer, clips: loaded.animations, revision: -1, action: null, tinted, shade: -1,
        spin: entity.modelSpin || null,
        spinAxis: entity.modelSpin ? new THREE.Vector3(...(entity.modelSpin.rotationVector || [0, 1, 0])).normalize() : null };
      models.set(entity.id, entry); modelList.push(entry);
    }
    /** Whether anything this model draws has a picture missing, which draws as black. */
    function lostMaterials(object) {
      let missing = false;
      object.traverse(node => {
        if (missing || !node.material) return;
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          if (pictureMissing(material)) missing = true;
        }
      });
      return missing;
    }
    // Panels: plastic strips, glass and screens are real translucent slabs, so they can
    // be rigid bodies that the player pushes around.
    const panels = new Map(), panelList = [];
    function addPanel(entity) {
      if (panels.has(entity.id)) return;
      const panel = entity.panel;
      const geometry = new THREE.BoxGeometry(panel.width, panel.height, Math.max(.5, panel.thickness ?? 2));
      geometries.add(geometry);
      // A translucent slab with nothing lighting it reads as a flat grey bar, so the panel
      // carries a little of its own light and a clear coat that catches what the level has.
      const material = panelMaterial(panel, entity);
      materials.add(material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.userData.selection = { kind: 'entity', id: entity.id };
      trackScreen(mesh, material);
      scene.add(mesh); panels.set(entity.id, mesh);
      panelList.push({ id: entity.id, mesh, shade: -1 });
    }
    // Runtime spawns reuse the loaded model, fall back to the entity sprite, and are
    // otherwise skipped instead of failing the frame.
    const unrenderable = new Set();
    // Everything this view had to draw without artwork. A grey box is not a rendering
    // detail, it is a content gap, and the answer to "why does the map look wrong" is the
    // list of them: what each one is, where it stands and what it wanted.
    const placeholders = new Map();
    function placeholder(entity, drawn, reason) {
      if (!entity?.id || placeholders.has(`${drawn}:${entity.id}`)) return;
      // Objects are added before the sector index exists, so nothing here may look one up;
      // the report resolves the sector when it is read.
      placeholders.set(`${drawn}:${entity.id}`, {
        entity, id: entity.id, name: entity.name || '(unnamed)', type: entity.type, doomType: entity.doomType ?? null,
        x: Math.round(entity.x), y: Math.round(entity.y), z: Math.round(entity.z ?? 0), drawn, reason,
        asset: entity.spriteAsset ?? entity.modelAsset ?? null,
      });
    }
    // Things that carry no artwork. Doom draws nothing for them (TNT1, teleport
    // destinations, deathmatch starts), so a play preview must not either; the editor
    // still needs a placholder to select and move them.
    const withoutArtwork = [];
    const usesWorldNodeFactory = entity => entityRepresentation(entity) === 'media';
    function mediaError(message) {
      if (disposed) { globalThis.__staleRenders = (globalThis.__staleRenders || 0) + 1; return; }
      if (editor) renderer.toneMappingExposure = lighting.exposure;
      canvas.dataset.mediaError = message;
      onMediaError(message);
    }
    function projectorTexture(entity) {
      const projector = entity.projector;
      const asset = assetMap.get(projector.assetId);
      if (!asset) {
        if (projector.assetId) mediaError(`Projector ${entity.name || entity.id}: asset ${projector.assetId} is missing`);
        return null;
      }
      if (asset.kind !== 'video') return textures.get(asset.id) || null;
      let entry = videoPlayers.get(entity.id);
      if (entry?.assetId === asset.id) return entry.texture;
      if (entry) {
        entry.video.pause(); entry.texture.dispose();
        textures.delete(entry.textureKey);
      }
      const video = document.createElement('video');
      video.preload = 'auto'; video.playsInline = true; video.loop = projector.loop !== false;
      video.muted = projector.muted !== false; video.src = asset.src;
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter; texture.magFilter = THREE.LinearFilter;
      const textureKey = `video:${entity.id}`;
      textures.set(textureKey, texture);
      entry = { id: entity.id, assetId: asset.id, video, texture, textureKey, failed: false, requested: false };
      videoPlayers.set(entity.id, entry);
      video.addEventListener('error', () => {
        if (entry.failed) return;
        entry.failed = true;
        mediaError(`Projector ${entity.name || entity.id}: video ${asset.name} could not be decoded`);
      });
      video.load();
      return texture;
    }
    function addWorldNode(entity) {
      const nodeTexture = entity.projector
        ? projectorTexture(entity)
        : entity.spriteAsset ? spriteTexture(entity.spriteAsset) : null;
      const built = createWorldNodeObject(THREE, entity, {
        texture: nodeTexture,
        materialFactory: config => withEffectFor(new THREE.MeshBasicNodeMaterial(config), entity),
      });
      if (!built) return false;
      const object = built.object;
      object.userData.entityId = entity.id;
      object.userData.selection = { kind: 'entity', id: entity.id };
      scene.add(object);
      if (built.geometry) geometries.add(built.geometry);
      if (built.material) materials.add(built.material);
      const ownedTexture = built.terminal?.texture || null;
      const textureKey = ownedTexture ? `terminal:${entity.id}` : null;
      if (ownedTexture) textures.set(textureKey, ownedTexture);
      const entry = { ...built, id: entity.id, entity, textureKey, camera, signature: entityMediaSignature(entity) };
      worldNodes.set(entity.id, entry);
      worldNodeList.push(entry);
      return true;
    }
    function addEntity(entity) {
      if (usesWorldNodeFactory(entity)) {
        addWorldNode(entity);
        return;
      }
      // A generated collision shape is the body its parent gets, not artwork: it never draws in
      // play, and the node editor is where its wireframe is shown. Falling through would have
      // asked for a missing sprite and painted a placeholder where a collider is.
      if (entity.collision) return;
      if (entity.panel) { addPanel(entity); return; }
      // A zone is a volume, not a thing: no artwork in play, a translucent box while editing.
      if (entity.type === 'zone') { if (editor) addZone(entity); return; }
      // A camera is a point of view, not a thing: it films the level and is never part of it.
      // Without this it fell through to the sprite path and drew a missing-texture placeholder
      // wherever a cutscene had put its camera.
      if (entity.type === 'camera') return;
      // An object that only has a collider is a solid shape with no artwork: a surf ramp, a
      // blocking volume, a wall of a test map. Drawing nothing left it invisible in play — a
      // ramp you cannot see is a ramp you walk into and call an invisible wall — so its
      // collider is drawn, tilted exactly as the collider is.
      // A ramp is a shape, not a picture: it is always drawn as its collider, and a texture goes
      // on that shape. Letting it fall through to the sprite path turned it into a flat billboard.
      // A ramp is a model: the ramp tool generates its mesh, so it is drawn by the model path with
      // the texture on the mesh itself. Only a ramp saved before ramps were models falls through
      // to the collider box below.
      if (entity.type === 'ramp' && entity.modelAsset && modelAssets.has(entity.modelAsset)) { addModel(entity); return; }
      if (entity.type === 'ramp' && solidBoxFor(entity)) { addColliderBox(entity); return; }
      if (!entity.modelAsset && !entity.spriteAsset && solidBoxFor(entity)) { addColliderBox(entity); return; }
      if (!entity.modelAsset) { addSprite(entity); return; }
      if (modelAssets.has(entity.modelAsset)) { addModel(entity); return; }
      // In the editor an unloaded model means the project gained a model after the
      // preview started: setProject asks for a reload instead of drawing the sprite
      // again, which hid assigned models completely.
      if (editor) return;
      if (entity.spriteAsset) { addSprite(entity); return; }
      unrenderable.add(entity.id);
    }
    // A model and a sprite are separate objects, so switching between them (or
    // replacing one) has to drop the previous representation.
    function forgetPanel(id) {
      const mesh = panels.get(id);
      if (!mesh) return;
      mesh.removeFromParent();
      mesh.material.dispose();
      panels.delete(id);
      const index = panelList.findIndex(entry => entry.id === id);
      if (index >= 0) panelList.splice(index, 1);
    }
    function forgetEntity(id) {
      const media = worldNodes.get(id);
      if (media) {
        media.object.removeFromParent();
        worldNodes.delete(id);
        const index = worldNodeList.indexOf(media);
        if (index >= 0) worldNodeList.splice(index, 1);
        if (media.geometry) { geometries.delete(media.geometry); media.geometry.dispose(); }
        if (media.material) { materials.delete(media.material); media.material.dispose(); }
        if (media.textureKey) {
          const texture = textures.get(media.textureKey);
          textures.delete(media.textureKey); texture?.dispose();
        }
      }
      const video = videoPlayers.get(id);
      if (video) {
        video.video.pause(); video.video.removeAttribute('src'); video.video.load?.();
        textures.delete(video.textureKey); video.texture.dispose();
        videoPlayers.delete(id);
      }
      const sprite = sprites.get(id);
      if (sprite) {
        scene.remove(sprite);
        sprites.delete(id);
        const index = spriteList.findIndex(record => record.id === id);
        if (index >= 0) spriteList.splice(index, 1);
      }
      const model = models.get(id);
      if (model) {
        scene.remove(model.root);
        models.delete(id);
        mixers.delete(model.mixer);
        const index = modelList.indexOf(model);
        if (index >= 0) modelList.splice(index, 1);
      }
      const zone = zoneMeshes.get(id);
      if (zone) {
        zone.removeFromParent();
        zoneMeshes.delete(id);
        const index = zoneList.findIndex(entry => entry.id === id);
        if (index >= 0) zoneList.splice(index, 1);
      }
      const box = colliderBoxes.get(id);
      if (box) {
        box.removeFromParent();
        colliderBoxes.delete(id);
        const index = colliderBoxList.findIndex(entry => entry.id === id);
        if (index >= 0) colliderBoxList.splice(index, 1);
      }
      forgetPanel(id);
      unrenderable.delete(id);
      missingPictures.delete(id);
      // A placeholder is a report entry, not a drawing, but it names an object that is gone.
      for (const key of [...placeholders.keys()]) if (key.endsWith(`:${id}`)) placeholders.delete(key);
    }
    // World bounds of what is actually drawn for an object, so the editor's
    // selection box matches the model instead of guessing from its sprite. The box
    // is built from the model's own bounds and the object's transform, so it is
    // right even before the next frame places the instance.
    function boundsOfEntity(id) {
      const entity = project.map.entities.find(candidate => candidate.id === id);
      if (!entity) return null;
      const worldNode = worldNodes.get(id);
      if (worldNode) {
        setWorldNodePose(worldNode, entity, sectorIndex.at(entity.x, entity.y)?.floorHeight || 0, modelOrientation);
        worldNode.object.updateWorldMatrix(true, true);
        return new THREE.Box3().setFromObject(worldNode.object);
      }
      const local = entity.modelAsset && modelBounds.get(entity.modelAsset);
      if (local) {
        const sector = sectorIndex.at(entity.x, entity.y);
        const box = modelWorldBox({ min: local.min.toArray(), max: local.max.toArray() }, {
          scale: entity.modelScale ?? 32,
          position: entityOrigin(entity, sector?.floorHeight || 0),
          quaternion: modelOrientation(entity),
        });
        return new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max));
      }
      const model = models.get(id);
      if (model) return new THREE.Box3().setFromObject(model.root);
      if (sprites.has(id)) {
        // A sprite is a card that always faces the camera, so its own world box is flat, leans
        // with the view and is the unit box until the first frame has placed it. The card's
        // placement comes from the entity and the artwork instead — the same numbers it is drawn
        // with — so the box is the object's footprint and its height from the moment it is selected.
        const sector = sectorIndex.at(entity.x, entity.y);
        const placement = spritePlacement(entity, assetMap.get(entity.spriteAsset), sector?.floorHeight || 0);
        const box = spriteWorldBox(placement.centre, placement.drawWidth, placement.height);
        return new THREE.Box3(new THREE.Vector3(...box.min), new THREE.Vector3(...box.max));
      }
      return null;
    }
    /**
     * Painted foliage as instanced chunks.
     *
     * A layer of ten thousand tufts is not ten thousand objects: each chunk of the board is one
     * `InstancedMesh`, so the whole field costs a few dozen draws, each with the bounding sphere
     * its own chunk computed — which is what lets three cull a chunk behind the camera and lets
     * `cullFoliage` drop the ones past the distance budget.
     */
    const foliageGeometries = new Map();
    function foliageCrossGeometry(width, height) {
      const key = `${Math.round(width)}x${Math.round(height)}`;
      const cached = foliageGeometries.get(key);
      if (cached) return cached;
      const halfWidth = Math.max(1, width) / 2;
      const positions = [], uvs = [], indices = [];
      const quad = (ax, az, bx, bz) => {
        const at = positions.length / 3;
        positions.push(ax * halfWidth, 0, az * halfWidth, bx * halfWidth, 0, bz * halfWidth,
          bx * halfWidth, height, bz * halfWidth, ax * halfWidth, height, az * halfWidth);
        uvs.push(0, 0, 1, 0, 1, 1, 0, 1);
        indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
      };
      quad(-1, 0, 1, 0);
      quad(0, -1, 0, 1);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      geometries.add(geometry);
      foliageGeometries.set(key, geometry);
      return geometry;
    }

    function buildFoliageMeshes() {
      const field = foliageOf(project);
      for (const entry of foliageChunks) {
        foliageGroup.remove(entry.mesh);
        entry.mesh.dispose?.();
      }
      foliageChunks.length = 0;
      if (!field.layers.length) return;
      // Where the board sits in the level: the object the terrain was exported as.
      const originEntity = field.origin.entityId
        ? project.map.entities.find(entity => entity.id === field.origin.entityId) : null;
      const origin = { x: originEntity?.x ?? 0, y: originEntity?.y ?? 0,
        height: originEntity ? (originEntity.z ?? sectorIndex.at(originEntity.x, originEntity.y)?.floorHeight ?? 0) : 0 };
      const matrix = new THREE.Matrix4(), turn = new THREE.Quaternion(), scale = new THREE.Vector3();
      const position = new THREE.Vector3();
      // Degrees, which `instanceTransform` takes; the object's angle is in degrees in the map.
      const boardOrigin = { x: origin.x, z: origin.y, height: origin.height, yaw: originEntity?.angle || 0 };

      // The bounds need the artwork's size, which only the asset table knows: a 128-pixel sprite on
      // a 64-unit layer used to be measured as 64 tall, and its chunk was culled with its tips
      // still on screen.
      const foliageExtent = layer => {
        const asset = assetMap.get(layer.assetId);
        return asset ? { width: asset.width || 32, height: asset.height || 32 } : null;
      };
      for (const chunk of chunkFoliage(field, { extent: foliageExtent })) {
        const layer = field.layers.find(item => item.id === chunk.layerId);
        if (!layer?.assetId) continue;
        let geometry = null, material = null;
        if (layer.kind === 'model') {
          const loaded = modelAssets.get(layer.assetId);
          loaded?.scene?.traverse(node => {
            if (geometry || !node.geometry) return;
            geometry = node.geometry;
            material = Array.isArray(node.material) ? node.material[0] : node.material;
          });
        } else {
          const asset = assetMap.get(layer.assetId);
          const texture = spriteTexture(layer.assetId);
          if (!texture || !asset) continue;
          geometry = foliageCrossGeometry(asset.width || 32, asset.height || 32);
          material = withEffect(new THREE.MeshBasicNodeMaterial({ map: texture, transparent: true,
            alphaTest: .35, side: THREE.DoubleSide, depthWrite: false }));
          materials.add(material);
        }
        if (!geometry || !material) continue;
        const count = chunk.instances.length;
        const mesh = new THREE.InstancedMesh(geometry, material, count);
        mesh.name = `foliage ${chunk.key}`;
        mesh.frustumCulled = true;
        for (let index = 0; index < count; index++) {
          // One shared placement rule for both renderers, so the game draws the field the tab
          // showed. The board is turned with the object that carries it; its tufts follow.
          const placed = instanceTransform(chunk.instances[index], boardOrigin);
          const quaternion = transformQuaternion(placed);
          position.set(placed.position.x, placed.position.y, placed.position.z);
          turn.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
          scale.set(placed.scale, placed.scale, placed.scale);
          mesh.setMatrixAt(index, matrix.compose(position, turn, scale));
        }
        mesh.instanceMatrix.needsUpdate = true;
        // The chunk's own bounds, turned with the board, are the frustum test's sphere.
        const placedCentre = instanceTransform([chunk.centre.x, chunk.centre.y, chunk.centre.z, 0, 1, 0, 0], boardOrigin);
        const centre = new THREE.Vector3(placedCentre.position.x, placedCentre.position.y, placedCentre.position.z);
        mesh.boundingSphere = new THREE.Sphere(centre, chunk.radius);
        mesh.userData.chunk = { centre: { x: centre.x, z: centre.z }, radius: chunk.radius, instances: count };
        foliageGroup.add(mesh);
        foliageChunks.push({ mesh, chunk });
      }
      foliageSignature.value = `${field.chunkSize}|${field.layers.length}|${foliageChunks.length}`;
      writeDataset('foliageChunks', String(foliageChunks.length));
      writeDataset('foliageInstances', String(foliageInstanceCount(field)));
    }

    /** Hides the chunks past the distance budget; the frustum test is three's own. */
    const FOLIAGE_DISTANCE = 6000;
    function cullFoliage() {
      if (!foliageChunks.length) return;
      let drawn = 0;
      for (const entry of foliageChunks) {
        const visible = chunkVisible(entry.mesh.userData.chunk,
          { x: camera.position.x, z: camera.position.z, maxDistance: FOLIAGE_DISTANCE });
        entry.mesh.visible = visible;
        if (visible) drawn++;
      }
      writeDataset('foliageDrawn', String(drawn));
    }

    for (const entity of project.map.entities) if (editor || entity.type !== 'player') addEntity(entity);
    buildFoliageMeshes();
    const weaponOverlays = new Map();
    const weaponIds = new Set([project.environment.weaponAsset, ...Object.values(project.environment.weaponAssets || {}),
      ...project.events.flatMap(event => event.actions.filter(action => action.type === 'playWeaponClip')
        .flatMap(action => project.spriteClips?.find(clip => clip.id === action.clipId)?.frames || []))].filter(Boolean));
    // One psprite plane per asset. A weapon's muzzle flash is a separate psprite of its own
    // (Doom's `Flash` state), so it gets a plain of its own from the same code and the same
    // offsets, which is what puts it over the barrel of the gun.
    const overlayFor = weaponId => {
      const existing = weaponOverlays.get(weaponId);
      if (existing) return existing;
      const weapon = assetMap.get(weaponId);
      if (!weapon) return null;
      // A gun with no picture is left undrawn and reported. A plane with no map would be a white
      // rectangle over the whole view, and throwing would end a game that is otherwise fine —
      // the psprite is cosmetic, and a mod weapon can name a picture the level never shipped.
      const picture = spriteTexture(weapon.id);
      if (!picture) return null;
      const mat = new THREE.MeshBasicMaterial({ map: picture, transparent: true, depthTest: false, depthWrite: false });
      const overlay = mesh(new THREE.PlaneGeometry(weapon.width, weapon.height), mat, overlayScene);
      const left = weapon.offsetX === undefined ? 160 - weapon.width / 2 : -weapon.offsetX;
      // A psprite hangs from the top of the view window and its wrist runs **past** the bottom of
      // it: Doom draws the weapon inside the 168-of-200 view window and lets the status bar
      // cover whatever falls below, which is why the hand is cut off by the bar instead of
      // resting on it. The patch offsets describe that — `PISGA0` is 62 rows tall with the
      // anchor 106 rows down, so its last row lands on row 168 — and standing the sprite *on*
      // the bar instead leaves the wrist floating in mid-air above it. A weapon with no offsets
      // of its own is anchored the same way, to the bottom of the 200.
      const top = weapon.offsetY === undefined ? 200 - weapon.height : 32 - weapon.offsetY;
      overlay.position.set(left + weapon.width / 2, 200 - top - weapon.height / 2, 0);
      overlay.userData.restX = overlay.position.x;
      overlay.userData.restY = overlay.position.y;
      weaponOverlays.set(weaponId, overlay);
      return overlay;
    };
    for (const weaponId of editor ? [] : weaponIds) overlayFor(weaponId);
    const baseColors = new Map(project.map.entities.filter(entity => editor || entity.type !== 'player')
      .map(entity => [entity.id, new THREE.Color(entity.spriteAsset ? '#ffffff' : entityColors[entity.type])]));
    function baseColorFor(entity) {
      let color = baseColors.get(entity.id);
      if (!color) {
        color = new THREE.Color(entity.spriteAsset ? '#ffffff' : entityColors[entity.type] || '#ffffff');
        baseColors.set(entity.id, color);
      }
      return color;
    }
    // Projectile materials used to be built (and compiled) the moment a missile was
    // fired, which stalls the first shot while the driver compiles the shader. Warm
    // one template per kind up front and pool the instances afterwards.
    const projectileGeometry = new THREE.SphereGeometry(3, 8, 6), impactGeometry = new THREE.SphereGeometry(6, 8, 6);
    geometries.add(projectileGeometry); geometries.add(impactGeometry);
    const effectTexture = (project.assets || []).find(asset => textures.has(asset.id))?.id || null;
    const effectTemplates = {
      sprite: withEffect(new UprightSpriteMaterial({ map: effectTexture ? imageTexture(effectTexture) : null,
        transparent: true, alphaTest: .1, depthWrite: false })),
      mesh: withEffect(new THREE.MeshBasicNodeMaterial({ color: '#ffffff' })),
    };
    materials.add(effectTemplates.sprite); materials.add(effectTemplates.mesh);
    const effectPools = { sprite: [], mesh: [] };
    function takeEffectMaterial(kind, projectile) {
      const material = effectPools[kind].pop() || cloneNodeMaterial(effectTemplates[kind]);
      materials.add(material);
      if (kind === 'mesh') material.color.set(projectile.color || '#ffffff');
      return material;
    }
    warmupScene.add(new THREE.Sprite(effectTemplates.sprite));
    warmupScene.add(new THREE.Mesh(projectileGeometry, effectTemplates.mesh));
    const triangulate = (outer, holes) => THREE.ShapeUtils.triangulateShape(outer.map(point => new THREE.Vector2(point.x, point.y)),
      holes.map(ring => ring.map(point => new THREE.Vector2(point.x, point.y))));
    if (!editor) {
      physics = createPhysics(project, state, RAPIER, triangulate);
      state.physics = physics;
      // A model too detailed to collide as one trimesh is built from convex parts; say so once, the
      // way an over-budget texture says how small it is drawn.
      for (const note of physics.collisionNotes?.() || []) onMediaError(note);
    }
    let sectorIndex = createSectorIndex(geometry);
    // Thousands of objects ask for their sector every frame to pick up their floor and light
    // level. Most of them stand still, so the answer is cached per object and only re-tested
    // when it moves; on a 13,000-sector level the uncached test was the frame's whole cost.
    const sectorOf = entity => entitySector(sectorIndex.sectors, entity);
    let spriteIndex = createSpriteIndex(project);
    // What a sector's drawn part is built from: its planes, the 3D floors that ride on its
    // control sectors, and the light and flats baked into its walls and floor. A waggle moves the
    // control sector, and `Light_ChangeToValue` or `SetSectorFlat` change the light and the
    // pictures without moving a vertex — watching only the heights rebuilt for the first and not
    // for the second, so a script dimmed a room and every sprite and model in it dimmed while its
    // walls and flats stayed exactly as bright as they were built.
    const sectorDrawKey = sector => `${sector.floorHeight}/${sector.ceilingHeight}/${sector.light ?? ''}` +
      `/${sector.floorAsset || ''}/${sector.ceilingAsset || ''}${sector.sky ? '/sky' : ''}` +
      (sector.threeDFloors || []).map(floor => `/${floor.top}/${floor.bottom}`).join('');
    let sectorHeights = new Map(geometry.map(sector => [sector.id, sectorDrawKey(sector)]));
    // The pictures a wall's two sidedefs carry. A switch press or a script's `ReplaceTextures`
    // changes one without moving a vertex or a plane, so this is what tells those walls that
    // their part has to be built again.
    const sidedefKey = wall => [wall.right, wall.left]
      .map(side => (side ? `${side.upper || ''}/${side.middle || ''}/${side.lower || ''}` : '-')).join('|');
    let wallSidedefs = new Map(wallLines.map(wall => [wall.id, sidedefKey(wall)]));
    let worldRevision = state.worldRevision, appliedResolution = '';
    // Everything below is scratch state reused by every frame: precomputed lookups,
    // pooled objects and cached DOM/style writes keep the loop allocation-light.
    const entityIndex = new Map(), activeLights = [];
    terminalController = createWorldTerminalController({ state, getEntity: id => entityIndex.get(id) });
    const clearColors = new Map(), animatedMaterials = new Map();
    const cameraDirection = new THREE.Vector3();
    const viewUp = new THREE.Vector3(0, 1, 0), targetUp = new THREE.Vector3(0, 1, 0);
    const frameStats = createFrameStats({ window: 120, stallMs: 50 });
    // What the worst frame was doing, so a playtest log can name the stall instead of
    // only its length: update work, drawing, a geometry rebuild, pipeline/texture counts.
    let frameUpdateMs = 0, frameDrawMs = 0, slowFrame = null;
    const writeDataset = createDatasetWriter(canvas);
    const effectMeshes = new Map(), effectList = [];
    const shaderUniformEntries = shaderEffect ? Object.entries(shaderEffect.uniforms) : [];
    const shaderDefaults = selectedShader?.uniforms || {};
    const clock = () => (globalThis.performance?.now?.() ?? Date.now());
    let animatedMaterialCount = -1, viewportSignature = '', viewportJson = '';
    let styleFilter = null, styleRendering = null, frameRevision = 0;
    let lastRebuildMs = 0, rebuilds = 0;
    function clearColor(value) {
      let color = clearColors.get(value);
      if (!color) clearColors.set(value, color = new THREE.Color(value));
      return color;
    }
    // Animated world surfaces are only touched when their frame actually changed;
    // the old loop walked every cached material twice per frame.
    function materialsForAsset(assetId) {
      if (animatedMaterialCount !== materialCache.size) {
        animatedMaterials.clear(); animatedMaterialCount = materialCache.size;
        for (const material of materialCache.values()) {
          const list = animatedMaterials.get(material.userData.assetId);
          if (list) list.push(material); else animatedMaterials.set(material.userData.assetId, [material]);
        }
      }
      return animatedMaterials.get(assetId);
    }
    // Sprays are wall decals: a textured quad lying against the wall rather than a
    // billboard, so the artwork keeps its shape as the player walks past it.
    // Placement numbers for the first enemy sprites, reported through the playtest log.
    const report = [];
    const decalMaterials = new Map();
    function decalMaterial(assetId) {
      let material = decalMaterials.get(assetId);
      if (material) return material;
      material = withEffect(new THREE.MeshBasicNodeMaterial({
        map: spriteTexture(assetId), transparent: true, alphaTest: .1, depthWrite: false,
        side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      }));
      materials.add(material); decalMaterials.set(assetId, material);
      return material;
    }
    /** A spray is already clipped to its wall, so its quad is built from the corners. */
    function updateDecal(effect) {
      let entry = effectMeshes.get(effect.id);
      if (!entry) {
        const { corners, uv } = effect.decal;
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(corners.flat(), 3));
        geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        geometry.computeBoundingSphere();
        geometries.add(geometry);
        const object = new THREE.Mesh(geometry, decalMaterial(effect.decal.assetId));
        object.visible = Boolean(object.material.map);
        object.userData.decal = true;
        scene.add(object);
        entry = { id: effect.id, object, frame: undefined, revision: frameRevision };
        effectMeshes.set(effect.id, entry); effectList.push(entry);
      }
      entry.revision = frameRevision;
    }
    function updateEffect(effect, elapsed) {
      if (effect.decal) { updateDecal(effect); return; }
      const frame = spriteIndex.frame(effect.clipId, elapsed);
      // A clip may name artwork this level did not load; the pooled mesh keeps the
      // effect visible instead of failing the frame.
      const asset = frame.assetId ? assetMap.get(frame.assetId) : null;
      let entry = effectMeshes.get(effect.id);
      if (!entry) {
        const object = asset ? new THREE.Sprite(takeEffectMaterial('sprite', effect))
          : new THREE.Mesh(effect.radius ? impactGeometry : projectileGeometry, takeEffectMaterial('mesh', effect));
        scene.add(object);
        entry = { id: effect.id, object, frame: undefined, revision: frameRevision };
        effectMeshes.set(effect.id, entry); effectList.push(entry);
      }
      entry.revision = frameRevision;
      if (asset && entry.object.isSprite && entry.frame !== frame.assetId) {
        entry.object.material.map = spriteTexture(frame.assetId);
        entry.object.scale.set(asset.width, asset.height, 1);
        if (Number.isFinite(asset.offsetX) && Number.isFinite(asset.offsetY))
          entry.object.center.set(asset.offsetX / asset.width, 1 - asset.offsetY / asset.height);
        entry.object.userData.frame = frame.assetId;
        entry.frame = frame.assetId;
      }
      entry.object.position.set(effect.x, effect.z, effect.y);
    }
    /** Draws each bound camera's view into its camera texture. */
    function renderCameraTextures(state) {
      if (!cameraViews.size || !state.cameraTextures?.size) return;
      for (const [name, binding] of state.cameraTextures) {
        const view = cameraViews.get(name);
        if (!view) continue;
        const subject = entityIndex.get(binding.cameraId) || state.entities.find(entity => entity.id === binding.cameraId);
        if (!subject) continue;
        // Materials are collected once per world build: swapping their map is a
        // uniform update, so the feed costs no recompile.
        if (view.materialsAt !== rebuilds || view.materials === null) {
          view.materials = [...materials].filter(material => material.userData.assetId === view.assetId ||
            material.map === view.sampled);
          view.materialsAt = rebuilds;
        }
        const write = view.targets[view.flip];
        const autoClear = renderer.autoClear;
        try {
          view.camera.fov = binding.fov || 90;
          view.camera.aspect = view.definition.width / view.definition.height;
          view.camera.updateProjectionMatrix();
          // A camera thing looks along its own angle; eye height matches the player.
          // `elevation` is floor-relative (entity-visuals: authored Z wins, otherwise floor plus
          // elevation), so reading it as absolute filmed from up to a map-unit under the floor.
          view.camera.position.set(subject.x,
            (subject.z ?? (sectorOf(subject)?.floorHeight ?? 0) + (subject.elevation || 0)) + 41, subject.y);
          // A camera's forward is -Z, a thing's drawn nose is +X (`facingArrowPose` uses
          // `yaw = -angle`), so the same yaw leaves the feed looking 90 degrees to the side.
          view.camera.rotation.set(0, -subject.angle * Math.PI / 180 - Math.PI / 2, 0, 'YXZ');
          // The main pass leaves autoClear off, so the feed clears itself explicitly.
          renderer.autoClear = true;
          renderer.setClearColor(clearColor(project.environment.sky));
          renderer.setRenderTarget(write);
          renderer.render(scene, view.camera);
        } catch (error) {
          if (!view.error) { view.error = true; canvas.dataset.cameraTextureError = `${name}: ${error.message}`; }
          continue;
        } finally {
          renderer.setRenderTarget(null);
          renderer.autoClear = autoClear;
        }
        // The target just drawn is sampled from the next frame's main pass, and
        // the one it replaces is the surface the next camera pass draws into.
        view.sampled = write.texture;
        view.flip ^= 1;
        for (const material of view.materials) material.map = write.texture;
      }
    }

    function updateScreenInteraction() {
      if (editor || state.gameScreen !== 'playing' || state.hudState?.cursor ||
        !worldNodeList.some(entry => entry.terminal)) {
        terminalController?.close();
        return null;
      }
      let range = 0;
      for (const entry of worldNodeList) {
        if (!entry.terminal) continue;
        const entity = entityIndex.get(entry.id);
        if (!entity?.terminal) continue;
        const reach = entity.terminal.range || 160;
        const radius = Math.hypot(entity.terminal.width, entity.terminal.height) / 2;
        if (camera.position.distanceTo(entry.object.position) <= reach + radius) range = Math.max(range, reach);
      }
      if (!range) { terminalController?.close(); return null; }
      mediaRaycaster.far = range;
      mediaPointer.set(0, 0);
      camera.updateMatrixWorld();
      scene.updateMatrixWorld(true);
      mediaRaycaster.setFromCamera(mediaPointer, camera);
      const hit = mediaRaycaster.intersectObjects(scene.children, true)[0];
      const entry = hit?.object?.userData?.entityId && worldNodes.get(hit.object.userData.entityId);
      const entity = entry && entityIndex.get(entry.id);
      if (!entry?.terminal || !entity?.terminal || !hit.uv || hit.distance > (entity.terminal.range || 160) ||
        !terminalController?.open(entry, entity)) {
        terminalController?.close();
        return null;
      }
      terminalController.pointer(hit.uv.x, hit.uv.y);
      return hit;
    }

    function handlePointerDown(event) {
      if (event.button !== 0) return false;
      const hit = updateScreenInteraction();
      if (!hit) return false;
      terminalController.hit(hit.uv.x, hit.uv.y);
      const entry = worldNodes.get(hit.object.userData.entityId);
      canvas.dataset.terminalStatus = entry.terminal.message;
      event.preventDefault?.();
      event.stopImmediatePropagation?.();
      return true;
    }

    let lastState = null;
    function render(state, dt = 0) {
      lastState = state;
      // A disposed preview has no renderer, materials or textures left; drawing with it re-uploads
      // into a state the GPU already released. The caller is not allowed to be stale (the game loop
      // checks), but this is the one function whose misuse corrupts the frame rather than failing.
      if (disposed) { globalThis.__staleRenders = (globalThis.__staleRenders || 0) + 1; return; }
      const started = clock();
      renderFrame(state, dt);
      applySurfaceLod(state.settings);
      terminalController?.update();
      const elapsed = clock() - started;
      frameStats.push(elapsed);
      if (elapsed >= frameStats.stallMs) slowFrame = {
        ms: Math.round(elapsed), update: Math.round(frameUpdateMs), draw: Math.round(frameDrawMs),
        rebuild: Math.round(lastRebuildMs), rebuilds,
        programs: renderer.info.programs?.length ?? null,
        textures: renderer.info.memory?.textures ?? null, geometries: renderer.info.memory?.geometries ?? null,
        // A long pause with little update or draw work inside it is a collector pause,
        // so the heap size is part of the report (Chromium only, null elsewhere).
        heapMb: globalThis.performance?.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
      };
      if (canvas.dataset.perfCounters === 'on') {
        writeDataset('frameMs', elapsed.toFixed(2));
        writeDataset('frameMaxMs', frameStats.max.toFixed(2));
        writeDataset('frameStalls', frameStats.stalls);
        // Splitting the frame into the scene update and the draw calls says which half
        // to optimise: thousands of tiny draw calls and a slow update look alike from
        // the total alone.
        writeDataset('frameUpdateMs', frameUpdateMs.toFixed(2));
        writeDataset('frameDrawMs', frameDrawMs.toFixed(2));
        writeDataset('worldRebuildMs', lastRebuildMs.toFixed(2));
        writeDataset('worldRebuilds', rebuilds);
        // Where the player is and how fast the movement model says they move, so a playtest can
        // be measured from outside the page instead of guessed at from a recording.
        writeDataset('playerPosition', `${state.player.x.toFixed(1)},${state.player.y.toFixed(1)},${(state.player.z ?? 0).toFixed(1)}`);
        writeDataset('playerSpeed', (state.speed ?? 0).toFixed(1));
        // Draw calls and GPU object counts: the numbers that explain a slow frame when
        // the triangle count looks small.
        writeDataset('drawCalls', renderer.info.render.calls);
        writeDataset('geometries', renderer.info.memory.geometries);
        writeDataset('textures', renderer.info.memory.textures);
        writeDataset('programs', renderer.info.programs?.length ?? 0);
      }
    }
    // The drawing buffer follows the Engine tweak instead of a fixed 800x450 frame,
    // so the game renders at the panel's real size (or a chosen preset) and only the
    // canvas element is scaled by CSS. The editor preview uses the same policy.
    // Reallocating the drawing buffer (and its depth/multisample targets) is far more
    // expensive than drawing a slightly wrong size, so a couple of pixels of wobble —
    // a scrollbar appearing, a fractional layout — must not trigger it every frame.
    const RENDER_SIZE_TOLERANCE = 8;
    let appliedWidth = 0, appliedHeight = 0;
    function resizeWorthwhile(width, height) {
      if (!appliedWidth || !appliedHeight) return true;
      return Math.abs(width - appliedWidth) > RENDER_SIZE_TOLERANCE || Math.abs(height - appliedHeight) > RENDER_SIZE_TOLERANCE;
    }
    // Reading the canvas box every frame forces a synchronous layout right after the HUD
    // and the message have written to the DOM, which is a large part of the per-frame
    // cost. A ResizeObserver reports the same numbers without the layout flush.
    let cssWidth = 0, cssHeight = 0;
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(entries => {
        const box = entries[entries.length - 1]?.contentRect;
        if (box) { cssWidth = box.width; cssHeight = box.height; }
      });
      observer.observe(canvas);
      disposers.push(() => observer.disconnect());
    }
    function canvasCssSize() {
      if (cssWidth && cssHeight) return { width: cssWidth, height: cssHeight };
      const rect = canvas.getBoundingClientRect();
      cssWidth = rect.width; cssHeight = rect.height;
      return { width: cssWidth, height: cssHeight };
    }
    function applyRenderSize(settings) {
      const box = canvasCssSize();
      const size = renderBufferSize({
        resolution: settings?.renderResolution,
        scale: settings?.resolution,
        lowDetail: settings?.lowDetail,
        cssWidth: box.width || canvas.clientWidth,
        cssHeight: box.height || canvas.clientHeight,
        devicePixelRatio: globalThis.devicePixelRatio || 1,
        maxSize: Math.min(4096, renderer.backend?.device?.limits?.maxTextureDimension2D || 4096),
      });
      const key = `${size.width}x${size.height}`;
      if (appliedResolution !== key && resizeWorthwhile(size.width, size.height)) {
        appliedResolution = key;
        appliedWidth = size.width; appliedHeight = size.height;
        renderer.setSize(size.width, size.height, false);
        writeDataset('renderResolution', key);
      }
      const rendering = size.pixelated ? 'pixelated' : '';
      if (styleRendering !== rendering) { styleRendering = rendering; canvas.style.imageRendering = rendering; }
      return size;
    }
    /** The lookup-table pass samples a real 16x16x16 table, so the grade is data the shader reads. */
    function buildLutTexture(preset) {
      const table = new THREE.DataTexture(lutTableBytes(preset), LUT_SIZE * LUT_SIZE, LUT_SIZE, THREE.RGBAFormat);
      table.minFilter = THREE.LinearFilter; table.magFilter = THREE.LinearFilter;
      table.wrapS = THREE.ClampToEdgeWrapping; table.wrapT = THREE.ClampToEdgeWrapping;
      table.needsUpdate = true;
      return table;
    }
    /** The passes whose effect is on: project toggles, then the ones a running game changed. */
    function activePostPasses(state) {
      const postFx = project.postFx;
      if (!postFx || postFx.enabled === false) return [];
      const runtime = state?.postFx;
      if (runtime && runtime.stackEnabled === false) return [];
      return (postFx.passes || []).filter(pass => pass && pass.enabled !== false
        && !(runtime?.disabled?.has?.(pass.kind) && runtime.disabled.get(pass.kind) === true));
    }
    /**
     * Rebuilds the pass chain only when its shape changed — a new stack, a toggle, or a
     * different lookup-table grade. Parameter values never rebuild anything; they are
     * uniforms the frame loop writes.
     */
    function rebuildPostStack(state) {
      const passes = activePostPasses(state);
      const lutPass = passes.find(pass => pass.kind === 'lut');
      const preset = lutPass ? Math.round(effectivePostValue(state, lutPass, 'preset')) : -1;
      const signature = `${postFxSignature(project.postFx)}|${passes.map(pass => pass.kind).join(',')}|${preset}|virtual=${virtualMeshDrawing}`;
      if (signature === postStackSignature) return passes;
      postStackSignature = signature;
      if (preset >= 0 && preset !== postLutPreset) { postLut?.dispose?.(); postLut = buildLutTexture(preset); postLutPreset = preset; }
      // A stack without the lookup-table pass has no use for the table; keeping it was a
      // texture that never went away again.
      if (preset < 0 && postLut) { postLut.dispose(); postLut = null; postLutPreset = -1; }
      if (!passes.length) { postStack = null; postUniforms = {}; return passes; }
      const sourceTexture = virtualMeshDrawing ? virtualMeshCompositeTarget.texture : postTarget.texture;
      const sourceDepth = virtualMeshDrawing ? virtualMeshCompositeTarget.depthTexture : postTarget.depthTexture;
      const built = createPostFxStack({ colorTexture: sourceTexture, depthTexture: sourceDepth,
        historyTexture: postHistory.texture, lutTexture: postLut, passes,
        near: postNear, far: postFar, projection: postProjection, resolution: postResolution, time: postTime,
        historyReady: postHistoryReady });
      postStack = built; postUniforms = built.uniforms;
      // Without the blur in the stack no trail is written, so whatever the target holds is
      // stale: the next time the effect is switched on it starts from nothing rather than
      // ghosting the frame from whenever it was last used.
      if (!passes.some(pass => pass.kind === 'motionBlur')) postHistoryReady.value = 0;
      postQuad.material.colorNode = built.node;
      postQuad.material.needsUpdate = true;
      // The chain works in display space, so the frame kept for the motion-blur trail has
      // to be in display space too: mixing a linear history into a display-space picture
      // darkened every frame, which is what motion blur looked like it was doing.
      postCopyQuad.material.colorNode = toDisplaySpace(texture(sourceTexture, screenUV));
      postCopyQuad.material.needsUpdate = true;
      return passes;
    }
    /** A parameter's value: what a running script set, otherwise what the project saved. */
    function effectivePostValue(state, pass, name) {
      const runtime = state?.postFx?.values?.get?.(`${pass.kind}.${name}`);
      if (Number.isFinite(runtime)) return runtime;
      const stored = pass.params?.[name];
      return Number.isFinite(stored) ? stored : postFxParamDefault(pass.kind, name);
    }
    function applyPostValues(state, passes) {
      for (const [key, node] of Object.entries(postUniforms)) {
        const [kind, name] = key.split('.');
        const pass = passes.find(candidate => candidate.kind === kind);
        if (pass) node.value = effectivePostValue(state, pass, name);
      }
    }
  /**
   * One flat copy of every mesh the level is drawn with, for the shadow pass.
   *
   * The copies share the geometry, so this costs an object per mesh rather than a buffer, and they
   * are re-pointed at the live meshes each pass: a rebuilt world drops its old meshes and the map is
   * updated the first time they are gone.
   */
  function rebuildShadowOccluders() {
    scene.updateMatrixWorld(true);
    const seen = new Set();
    let changed = false;
    scene.traverse(object => {
      if (!object.isMesh || !object.geometry || !object.visible) return;
      seen.add(object);
      const matrix = object.matrixWorld;
      const copy = shadowOccluders.get(object);
      if (copy) {
        copy.geometry = object.geometry;
        copy.matrix.copy(matrix);
        copy.matrixWorld.copy(matrix);
        return;
      }
      changed = true;
      const made = new THREE.Mesh(object.geometry, shadowOccluderMaterial);
      // Written by hand, both of them: a fresh object starts with `matrixWorldNeedsUpdate = false`,
      // so a copy whose matrix was set but never composed sits at the origin and the map records the
      // wrong geometry entirely.
      made.matrixAutoUpdate = false;
      made.matrixWorldAutoUpdate = false;
      made.matrix.copy(matrix);
      made.matrixWorld.copy(matrix);
      // Culled against the lamp's own frustum by three: a cone 34 degrees wide sees a fraction of
      // a level, and the boxes it cannot reach cost nothing.
      made.frustumCulled = true;
      shadowOccluders.set(object, made);
      shadowScene.add(made);
    });
    for (const [object, copy] of shadowOccluders) {
      if (seen.has(object)) continue;
      shadowScene.remove(copy);
      shadowOccluders.delete(object);
      changed = true;
    }
    if (changed) occludersBuilt += 1;
  }
    function renderFrame(state, dt) {
      frameSerial += 1;
      // Before anything is drawn, so a brush on a moving layer is never a frame behind the sprites.
      applyBrushLayers();
      const frameStarted = clock();
      requestVirtualMesh(state);
      if (state.settings) {
        applyRenderSize(state.settings);
        if (!editor) {
          const filter = `brightness(${state.settings.brightness})`;
          if (styleFilter !== filter) { styleFilter = filter; canvas.style.filter = filter; }
        }
      } else applyRenderSize(null);
      if (virtualMeshDrawing) {
        renderer.getDrawingBufferSize(screenSize);
        ensureVirtualMeshTargets(Math.max(1, screenSize.x), Math.max(1, screenSize.y));
      }
      effectTime.value = Number.isFinite(state.time) ? state.time : 0;
      fuzzClock.value = Math.floor((Number.isFinite(state.time) ? state.time : 0) * 35);
      effectEnabled.value = state.shaderEnabled === false ? 0 : 1;
      // The visor lifts every surface to full brightness, as Doom's does — so it is set before
      // anything this frame is shaded, not after the sprites have already read it.
      const wantedBoost = !editor && state.playerStats?.lightamp > 0 ? 1 : 0;
      if (lightBoost.value !== wantedBoost) lightBoost.value = wantedBoost;
      for (let index = 0; index < shaderUniformEntries.length; index++) {
        const entry = shaderUniformEntries[index];
        const value = state.shaderUniforms instanceof Map ? state.shaderUniforms.get(entry[0]) : state.shaderUniforms?.[entry[0]];
        entry[1].value = Number.isFinite(value) && Math.abs(value) <= 1e20 ? value : shaderDefaults[entry[0]];
      }
      writeDataset('shaderEnabled', Boolean(shaderEffect) && state.shaderEnabled !== false);
      if (!editor && project.materialAnimations) for (let index = 0; index < project.materialAnimations.length; index++) {
        const animation = project.materialAnimations[index];
        const frame = spriteIndex.frame(animation.clipId, state.time + animation.offset);
        if (!frame.assetId) continue;
        const list = materialsForAsset(animation.assetId);
        if (!list) continue;
        for (let entry = 0; entry < list.length; entry++) {
          const material = list[entry];
          if (material.userData.frameAsset === frame.assetId) continue;
          material.userData.frameAsset = frame.assetId;
          material.map = spriteTexture(frame.assetId);
        }
      }
      if (!editor && worldRevision !== state.worldRevision) {
        const rebuildStarted = clock();
        const changed = new Set();
        for (const sector of geometry) {
          const key = sectorDrawKey(sector);
          if (sectorHeights.get(sector.id) !== key) { changed.add(sector.id); sectorHeights.set(sector.id, key); }
        }
        for (const entry of worldParts) if (entry.sectorIds.some(id => changed.has(id))) rebuildPart(entry);
        for (const wall of wallLines) {
          const key = sidedefKey(wall);
          if (wallSidedefs.get(wall.id) === key) continue;
          wallSidedefs.set(wall.id, key);
          const part = worldPartKeys.get(`wall:${wall.id}`);
          if (part) rebuildPart(part);
        }
        flushBatches();
        worldRevision = state.worldRevision;
        lastRebuildMs = clock() - rebuildStarted; rebuilds++;
      }
      ceilingCut.value = ceilingsHidden ? camera.position.y + 2 : -1e30;
      renderer.info.reset();
      // What the view is filmed through, if anything: the projection and the eye both need it,
      // and they are built in two separate passes. It is not necessarily a camera object — a
      // ChangeCamera special points this at whichever actor the map nominated — so the filter is
      // on the id alone, and a viewer with no `cameraFov` films at the game's setting.
      const cameraEntity = freeCameraView(state) || (state.viewCamera
        ? state.entities.find(entry => entry.id === state.viewCamera) : null);
      if (!editor) {
        const detail = state.settings.lowDetail ? 2 : 1;
        // The status bar belongs to gameplay: GZDoom draws the game view alone on a title
        // map or behind a menu, and a title screen with a health bar on it is not a title
        // screen.
        const playing = state.gameScreen === 'playing';
        const view = gameView(project.hud || { width: 320, height: 200 }, state.settings,
          canvas.width * detail, canvas.height, state.hud && playing);
        const inset = view.inset;
        const viewX = view.x / detail, viewWidth = view.width / detail;
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, canvas.width, canvas.height);
        renderer.setClearColor(clearColor('#272a2e')); renderer.clear();
        // The shared WebGPU/WebGL renderer uses a top-left viewport origin.
        renderer.setViewport(viewX, view.y, viewWidth, view.height);
        // The scissor test is only turned on for a view that really is smaller than the
        // drawing buffer. Three never re-applies a scissor rectangle that covers the whole
        // buffer (it compares it with the screen and leaves the context alone), yet turning
        // the test on still enables it with whatever box the context last held — the 800x450
        // of the renderer's construction size. That clipped the world to a corner of the
        // preview and left the clear colour around it.
        if (viewNeedsScissor(view, canvas.width, canvas.height, detail)) {
          renderer.setScissor(viewX, view.y, viewWidth, view.height);
          renderer.setScissorTest(true);
        }
        const signature = `${view.x}/${view.y}/${view.width}/${view.height}/${inset}`;
        if (viewportSignature !== signature) { viewportSignature = signature; viewportJson = JSON.stringify(view); }
        writeDataset('hudInset', inset);
        writeDataset('gameScreen', state.gameScreen || '');
        writeDataset('ambientWorld', state.ambientWorld ? '1' : '0');
        writeDataset('gameViewport', viewportJson);
        const aspect = view.width / view.height;
        // GZDoom's `fov` is horizontal; three.js takes a vertical angle. A camera films with its
        // own field of view when it has one — that is what makes a scripted zoom a zoom — and
        // falls back to the game's setting when it does not.
        const horizontalFov = validFov(cameraEntity?.cameraFov) ?? state.settings.fov;
        // A camera actor carries its own projection the way a Godot Camera3D does; the player's
        // view keeps the perspective projection the game settings describe.
        const projection = cameraEntity ? cameraSettings(cameraEntity) : null;
        const fieldOfView = projection
          ? cameraVerticalFov(projection, aspect)
          : verticalFov(horizontalFov, aspect);
        const planes = projection ? clipPlanes(projection) : { near: camera.near, far: camera.far };
        if (projection?.projection === 'orthogonal') {
          const extent = orthogonalExtent(projection, aspect);
          projectionCamera = orthoCamera;
          if (orthoCamera.left !== -extent.halfWidth || orthoCamera.right !== extent.halfWidth
            || orthoCamera.top !== extent.halfHeight || orthoCamera.bottom !== -extent.halfHeight
            || orthoCamera.near !== planes.near || orthoCamera.far !== planes.far) {
            orthoCamera.left = -extent.halfWidth; orthoCamera.right = extent.halfWidth;
            orthoCamera.top = extent.halfHeight; orthoCamera.bottom = -extent.halfHeight;
            orthoCamera.near = planes.near; orthoCamera.far = planes.far;
            orthoCamera.updateProjectionMatrix();
          }
        } else {
          projectionCamera = camera;
          if (camera.aspect !== aspect || camera.fov !== fieldOfView
            || camera.near !== planes.near || camera.far !== planes.far) {
            camera.aspect = aspect; camera.fov = fieldOfView;
            camera.near = planes.near; camera.far = planes.far;
            camera.updateProjectionMatrix();
          }
        }
        // A camera's own exposure multiplies the project's, and the project's is the base the
        // renderer was created with. Restoring it when the view goes back to the player matters:
        // a cutscene must not leave the game looking over- or under-exposed.
        renderer.toneMappingExposure = lighting.exposure * (projection?.exposure ?? 1);
        let selected = project.environment.weaponAssets
          ? project.environment.weaponAssets[state.inventory.selectedWeapon] : project.environment.weaponAsset;
        // The weapon actor's own state machine owns the gun's picture, so the gun and its muzzle
        // flash are always on the same tic — the flash is the `Flash` psprite of the same states.
        // A weapon with no actor record (a project with no actor table) falls back to the clip a
        // rule plays, and then to the weapon's standing picture.
        if (state.weaponAsset) selected = state.weaponAsset;
        else {
          const weaponAnimation = state.weaponAnimations.get(state.inventory.selectedWeapon);
          if (weaponAnimation) {
            const frame = spriteIndex.frame(weaponAnimation.clipId, state.time - weaponAnimation.start);
            if (frame.assetId && !frame.finished) selected = frame.assetId;
          }
        }
        writeDataset('weaponFrame', selected || '');
        // A model that follows a route is placed by it, so the first follower's position and
        // heading are how the walk is checked from outside: `canvas.dataset.pathFollower`.
        const follower = (state.entities || []).find(item => item.path?.id && item.type !== 'player');
        writeDataset('pathFollower', follower
          ? `${Math.round(follower.x)},${Math.round(follower.y)},${Math.round(follower.z ?? 0)},${Math.round(follower.angle)}`
          : '');
        // The gun is the player's, and a paused or title screen has no player to draw it for.
        const showWeapon = state.gameScreen === 'playing' && state.playerStats.health > 0;
        // Doom's muzzle flash is the weapon's `Flash` psprite, drawn over the gun for the few
        // tics it lasts; `state.weaponFlashAsset` is the picture it is on this frame.
        // A weapon's own state frames name sprite assets rather than the standing weapon asset the
        // project was built with, so the gun's plane is created on demand the first time a state
        // names a picture (a `Fire` frame, the raise, the reload).
        if (showWeapon && selected) overlayFor(selected);
        const flashId = showWeapon ? state.weaponFlashAsset : null;
        // The flash draws above the gun: Doom's two psprite layers are the gun under the flash,
        // and the flash artwork is the small muzzle bloom that sits over its barrel.
        const flashOverlay = flashId ? overlayFor(flashId) : null;
        if (flashOverlay) flashOverlay.renderOrder = 1;
        for (const [id, overlay] of weaponOverlays) overlay.visible = showWeapon && (id === selected || id === flashId);
        writeDataset('weaponFlash', flashId || '');
        const recoil = state.lastShot && state.time - state.lastShot.time < .12 ? 6 * (1 - (state.time - state.lastShot.time) / .12) : 0;
        // Doom swings the weapon with the player's speed: x on a cosine and y on a sine of the
        // bob timer, in psprite pixels, so a walk rocks the gun the way GZDoom's does. The bob
        // comes from the blended pose, so the gun and the view rise and fall together.
        const bobState = state.viewPose || state;
        const swing = weaponBob(bobState.bob || 0, bobState.bobTimer || 0);
        for (const overlay of weaponOverlays.values()) {
          overlay.userData.restX ??= overlay.position.x;
          overlay.userData.restY ??= overlay.position.y;
          overlay.position.x = overlay.userData.restX + swing.x;
          // The psprite's y grows downwards; the overlay scene's grows upwards.
          overlay.position.y = overlay.userData.restY - recoil - swing.y;
        }
        // Where the drawn weapon actually ended up, so a bob can be checked from outside.
        const shownWeapon = weaponOverlays.get(selected);
        if (shownWeapon) writeDataset('weaponPosition',
          `${shownWeapon.position.x.toFixed(2)} ${shownWeapon.position.y.toFixed(2)}`);
        writeDataset('weapon', state.inventory.selectedWeapon);
        // Player state for measurement: the GZDoom harness reports the same numbers, so what
        // the browser actually does can be compared with what the trace says it should do.
        writeDataset('player', `${state.player.x.toFixed(2)} ${state.player.y.toFixed(2)} `
          + `${(state.player.z ?? 0).toFixed(2)} ${state.player.angle.toFixed(4)}`);
        writeDataset('momentum', `${(state.momentum?.x ?? 0).toFixed(3)} ${(state.momentum?.y ?? 0).toFixed(3)} `
          + `${(state.momentum?.z ?? 0).toFixed(3)} ${state.physics?.grounded ? 'grounded' : 'airborne'} `
          + `bob=${(state.bob ?? 0).toFixed(2)} timer=${state.bobTimer ?? 0}`);
      }
      // The eye and the look direction come from the player's own up axis, so an
      // event that turns gravity onto a wall also turns the view onto that wall.
      if (!editor) {
        // A script can point the view at a camera actor instead of the player (GZDoom's
        // ChangeCamera). A title map is built that way: the player start sits in a black
        // box and a SecurityCamera films the scene, so rendering from the player showed
        // nothing at all.
        const spectator = cameraEntity;
        // The player is simulated at Doom's 35 Hz, so `state.viewPose` is the last two tic poses
        // blended for this drawn frame; without it the world repeats a picture and then jumps a
        // whole tic's distance on any display faster than 35 Hz. A camera actor is advanced every
        // frame already, so it is used as it stands.
        const view = spectator ? null : (state.viewPose || state.player);
        const up = upVector(view ? view.up : state.player.up);
        // A camera actor films from its own height above the floor: the map places it with a
        // UDMF `height`, and reading only `z` put the eye on the floor, inside the geometry it
        // was meant to look at.
        const eye = spectator
          ? [spectator.x, spectator.y,
            (spectator.z ?? (sectorOf(spectator)?.floorHeight ?? 0) + (spectator.elevation || 0)) +
              (state.viewCameraHeight ?? spectator.cameraHeight ?? 0)]
          : eyePosition(view, view.z ?? sectorOf(view)?.floorHeight ?? 0);
        // An object's angle is stored negated (Doom's Y axis is flipped for the world), so the
        // world-space heading is its negative — the same conversion the sprite facing uses.
        // `viewDirection` works in map space, where a thing's heading *is* its stored angle
        // (the 2D view draws `cos(angle), sin(angle)`). Negating it again mirrored every
        // `ChangeCamera` view: an actor facing east filmed west.
        const direction = spectator
          ? viewDirection({ angle: (spectator.angle || 0) * Math.PI / 180,
            // `cameraPitch` is degrees, like every other pitch in the project; passing it to a
            // radians function made any camera actor with a pitch look almost straight down.
            pitch: (spectator.cameraPitch || 0) * Math.PI / 180,
            up: [0, 0, 1] })
          : viewDirection(view);
        // The view rises and falls as the player walks, which is half of what makes Doom's
        // movement read as movement rather than gliding. A camera does not bob.
        if (!spectator) eye[2] += viewBob(view.bob || 0, view.bobTimer || 0);
        camera.position.set(eye[0], eye[2], eye[1]);
        // A title map films the scene from a camera actor; without this, the only clue that
        // the view is not the player's is the picture itself being wrong.
        writeDataset('viewCamera', spectator ? `${spectator.id}@${eye[0].toFixed(0)},${eye[1].toFixed(0)},${eye[2].toFixed(0)}` : 'player');
        // The horizontal angle the projection was built from, for a measurement to read back:
        // the camera's own when it has one, the game's setting otherwise.
        const shownFov = validFov(spectator?.cameraFov) ?? state.settings.fov;
        writeDataset('viewFov', `${Number(shownFov).toFixed(1)} set / ${camera.fov.toFixed(1)} vertical / `
          + `${(2 * Math.atan(Math.tan(camera.fov * Math.PI / 360) * camera.aspect) * 180 / Math.PI).toFixed(1)} horizontal`);
        // Roll eases in: a gravity change should read as the world turning, not a cut.
        viewUp.lerp(targetUp.set(...(spectator ? [0, 1, 0] : [up[0], up[2], up[1]])), dt > 0 ? 1 - Math.exp(-12 * dt) : 1);
        if (viewUp.lengthSq() < 1e-8) viewUp.copy(targetUp); else viewUp.normalize();
        camera.up.copy(viewUp);
        camera.lookAt(eye[0] + direction[0], eye[2] + direction[2], eye[1] + direction[1]);
        // Roll is a camera property, not a turn: rotating around the view axis keeps the eye and
        // the target where they are, which is what a Camera3D's roll does.
        const roll = spectator ? (cameraSettings(spectator).roll * Math.PI / 180) : 0;
        if (roll) { camera.up.set(Math.sin(roll), Math.cos(roll), 0).applyQuaternion(camera.quaternion); camera.lookAt(eye[0] + direction[0], eye[2] + direction[2], eye[1] + direction[1]); }
        // The orthogonal camera films from exactly the same place whenever it is the one in use.
        orthoCamera.position.copy(camera.position);
        orthoCamera.quaternion.copy(camera.quaternion);
        orthoCamera.up.copy(camera.up);
      }

      // A camera's cull layers decide what it draws, the way a Camera3D's cull mask does. The
      // player's own view always draws every layer, and a camera with no list does the same.
      const cull = cameraEntity ? cameraSettings(cameraEntity).cullLayers : [];
      if (cull.length) {
        for (const entity of state.entities) {
          const visible = cameraSeesLayer({ cullLayers: cull }, entity.worldLayerId || 'default');
          const model = models.get(entity.id);
          if (model) model.root.visible = visible;
          const worldNode = worldNodes.get(entity.id);
          if (worldNode) worldNode.root.visible = visible;
          const sprite = sprites.get(entity.id);
          if (sprite) sprite.visible = visible;
        }
      } else if (hiddenByCull.size) {
        // Leaving a layer-limited camera restores everything it hid, or the map would stay partly
        // invisible for the player after the cutscene ends.
        for (const entity of state.entities) {
          const model = models.get(entity.id);
          if (model) model.root.visible = true;
          const worldNode = worldNodes.get(entity.id);
          if (worldNode) worldNode.root.visible = true;
          const sprite = sprites.get(entity.id);
          if (sprite && !sprite.userData.unloaded) sprite.visible = true;
        }
        hiddenByCull.clear();
      }
      if (cull.length) for (const entity of state.entities) if (!cameraSeesLayer({ cullLayers: cull }, entity.worldLayerId || 'default')) hiddenByCull.add(entity.id);
      // Dynamic lights, the way X-Ray spends its lighting budget: collect the authored lamps,
      // keep only the ones whose sphere can be seen from here, rank them by how much they actually
      // change the picture, and shade the top sixteen. A light climbing into or out of that set
      // fades over a fraction of a second instead of popping, which is X-Ray's temporal `energy`.
      const candidates = [];
      for (const entity of state.entities) {
        if (entity.type !== 'light' || !entity.light) continue;
        const settings = lightSettings(entity.light);
        candidates.push({ id: entity.id, entity, settings,
          position: lightPosition(entity, sectorOf(entity)?.floorHeight ?? 0), direction: lightDirection(entity) });
      }
      // The player's own torch is not a thing in the level: it is carried, so it is asked for as a
      // beam and enters the same ranking, fade and shadow slots as every authored lamp.
      const flashlight = flashlightBeam(state);
      if (flashlight) candidates.push(flashlight);
      projectionCamera.updateMatrixWorld();
      lightProjection.multiplyMatrices(projectionCamera.projectionMatrix, projectionCamera.matrixWorldInverse);
      lightFrustum.setFromProjectionMatrix(lightProjection);
      const selected = selectLights(candidates, { observer: projectionCamera.position, budget: MAX_DRAWN_LIGHTS,
        isVisible: (position, radius) => {
          // Frustum.intersectsSphere takes one Sphere, not a centre and a radius.
          lightBoundsSphere.center.set(position.x, position.y, position.z);
          lightBoundsSphere.radius = radius;
          return lightFrustum.intersectsSphere(lightBoundsSphere);
        } });
      lightAuthored = candidates.length;
      const drawn = new Set(selected.map(light => light.id));
      // Everything not drawn this frame decays toward zero and is then dropped, so a lamp that
      // leaves the list keeps fading for a few frames instead of vanishing.
      for (const [id, state_] of lightFades) {
        if (drawn.has(id)) continue;
        const next = fadeLight(state_, 0, dt);
        if (fadeFactor(next) <= 0.001 && next.test <= 0) lightFades.delete(id);
        else lightFades.set(id, next);
      }
      activeLights.length = 0;
      // Which lamp gets which map. A spot shows shadows when its record asks for them; the two maps
      // go to the two most important ones, because each map is a whole extra pass.
      for (const map of shadowMaps) map.caster = null;
      for (const flags of lightShadowEnable) for (const flag of flags) flag.value = 0;
      let mapSlot = 0;
      for (let index = 0; index < MAX_DRAWN_LIGHTS; index++) {
        const light = selected[index];
        if (!light) {
          lightColors[index].setRGB(0, 0, 0);
          lightEdges[index].set(1, 0);
          const idle = pointLights[index];
          if (idle) idle.intensity = 0;
          continue;
        }
        // A light seen for the first time starts at full strength: X-Ray's tracker does the same
        // (`bFirstTime`), and fading in from black would leave a map that loads with lamps lit
        // dark for half a second. Only a light that *re-enters* the selection fades.
        const previousFade = lightFades.get(light.id);
        const fadeState = previousFade ? fadeLight(previousFade, 1, dt) : { test: 1, energy: 1 };
        lightFades.set(light.id, fadeState);
        const factor = fadeFactor(fadeState);
        const { constant, linear, quadratic, falloff } = attenuationCoefficients(light.settings);
        lightPositions[index].set(light.position.x, light.position.y, light.position.z);
        lightColors[index].set(light.settings.color).multiplyScalar(light.settings.intensity * factor);
        lightShapes[index].set(constant, linear, quadratic, falloff);
        lightCones[index].set(light.direction.x, light.direction.y, light.direction.z, Math.cos(light.settings.cone * Math.PI / 180));
        const isSpot = light.settings.cone < 180;
        lightEdges[index].set(isSpot ? Math.cos(light.settings.cone * Math.PI / 180 * .15) : 1, isSpot ? 1 : 0);
        // A map is assigned here and switched on by the pass once it has actually drawn: a failed
        // pass would leave surfaces reading an empty depth texture, and the lamp would vanish
        // instead of merely losing its shadows.
        // Above 85 degrees of half-angle the map's frustum would be wider than a perspective
        // projection can cover, so such a lamp — nearly a point light — casts no shadows rather
        // than casting a hard-edged disc where its map stops.
        if (isSpot && light.settings.cone <= 85 && light.settings.shadows && mapSlot < shadowMaps.length) {
          const map = shadowMaps[mapSlot++];
          map.caster = { slot: index, settings: light.settings,
            position: light.position, direction: light.direction };
        }
        // Sprites are shaded on the CPU from the same numbers, so a lamp lights a picture and the
        // wall behind it by one rule rather than two.
        activeLights.push({ settings: light.settings, position: lightPositions[index], factor,
          colour: lightColors[index], direction: light.direction });
        const pointLight = pointLights[index];
        if (pointLight) {
          pointLight.position.copy(lightPositions[index]);
          pointLight.color.set(light.settings.color);
          // three's own lights shade models and PBR surfaces: the same intensity, range and
          // inverse-square decay the shader applies to the world, scaled to three's units.
          pointLight.intensity = light.settings.intensity * factor * 25;
          pointLight.distance = light.settings.radius;
          pointLight.decay = 2;
        }
      }
      entityIndex.clear();
      for (let index = 0; index < state.entities.length; index++) {
        const entity = state.entities[index];
        entityIndex.set(entity.id, entity);
        if (entity.type === 'player' && !editor) continue;
        if (unrenderable.has(entity.id)) continue;
        if (usesWorldNodeFactory(entity)) {
          if (!worldNodes.has(entity.id)) addEntity(entity);
          continue;
        }
        if (entity.modelAsset ? !models.has(entity.id) : !sprites.has(entity.id)) addEntity(entity);
      }
      for (let index = 0; index < modelList.length; index++) {
        const entry = modelList[index];
        const entity = entityIndex.get(entry.id);
        if (entry.root.visible !== Boolean(entity)) entry.root.visible = Boolean(entity);
        if (!entity) continue;
        if (editor) entry.object.scale.setScalar(entity.modelScale ?? 32);
        const sector = sectorOf(entity);
        const look = layerFor(entity);
        entry.root.position.set(entity.x + (look?.dx || 0),
          (entity.z ?? (sector?.floorHeight || 0) + (entity.elevation || 0)) + (look?.dz || 0), entity.y + (look?.dy || 0));
        // Yaw, model tilt and a physics rotation all compose into one quaternion, so a
        // model can be tilted or stood on its head without affecting its facing.
        if (entity.rotation || entity.modelTilt) entry.root.quaternion.fromArray(modelOrientation(entity));
        else entry.root.rotation.set(0, -(entity.angle || 0) * Math.PI / 180, 0);
        // MODELDEF `ROTATING`: the mesh turns inside its (possibly stationary) frame, around
        // the axis the mod named, at the speed it named — degrees per tic, as in GZDoom.
        if (entry.spin?.rotating) {
          const degrees = (entry.spin.rollOffset || 0) + (entry.spin.rotationSpeed || 0) * state.time * 35;
          entry.object.quaternion.setFromAxisAngle(entry.spinAxis, degrees * Math.PI / 180);
        }
        // MODELDEF `Offset`: where the mesh sits relative to the actor's own origin.
        if (entity.modelOffset) entry.object.position.set(entity.modelOffset[0], entity.modelOffset[1], entity.modelOffset[2]);
        else if (entry.object.position.lengthSq() !== 0) entry.object.position.set(0, 0, 0);
        applyModelTexture(entry, entity);
        // Doom light levels still tint a model, but a dark room must not erase it — and the model
        // has to use the same curve as the walls, sprites and boxes around it. Reading the raw
        // level made a model in a `lightmode 2` room up to five times brighter than its own floor.
        const surface = surfaceBrightness(sector?.light ?? 255, lightMode);
        const shade = Math.max(MODEL_LIGHTING.ambientFloor, surface);
        if (entry.shade !== shade) {
          entry.shade = shade;
          for (let tint = 0; tint < entry.tinted.length; tint++) {
            const material = entry.tinted[tint];
            material.color.copy(material.userData.baseColor).multiplyScalar(shade);
          }
        }
        const requested = state.animations.get(entry.id);
        if (requested && requested.revision !== entry.revision) {
          entry.mixer.stopAllAction(); entry.revision = requested.revision;
          if (requested.playing) {
            const clip = entry.clips.find(clip => clip.name === requested.clip);
            if (!clip) throw new Error(`Model clip ${requested.clip} is missing`);
            const action = entry.mixer.clipAction(clip);
            action.setLoop(requested.loop ? THREE.LoopRepeat : THREE.LoopOnce, requested.loop ? Infinity : 1);
            action.clampWhenFinished = !requested.loop; action.timeScale = requested.speed; action.reset().play();
            entry.action = action;
          } else entry.action = null;
        }
        if (entry.action) entry.mixer.update(Math.min(.05, dt));
      }
      for (const entry of worldNodeList) {
        const entity = entityIndex.get(entry.id);
        entry.object.visible = Boolean(entity);
        if (!entity) continue;
        const sector = sectorOf(entity);
        setWorldNodePose(entry, entity, sector?.floorHeight || 0, modelOrientation);
      }
      const mediaActive = !editor && (state.gameScreen === 'playing' || state.ambientWorld);
      for (const entry of videoPlayers.values()) {
        const entity = entityIndex.get(entry.id);
        const projector = entity?.projector;
        const shouldPlay = Boolean(projector?.autoplay && mediaActive && !entry.failed);
        entry.video.loop = projector?.loop !== false;
        entry.video.muted = projector?.muted !== false;
        if (!shouldPlay) {
          if (!entry.video.paused) entry.video.pause();
          entry.requested = false;
        } else if (entry.video.paused && !entry.requested) {
          entry.requested = true;
          try {
            const result = entry.video.play();
            result?.catch(error => {
              if (entry.failed) return;
              entry.failed = true;
              mediaError(`Projector ${entity.name || entity.id}: video playback failed — ${error.message}`);
            });
          } catch (error) {
            entry.failed = true;
            mediaError(`Projector ${entity.name || entity.id}: video playback failed — ${error.message}`);
          }
        }
      }
      for (let index = 0; index < panelList.length; index++) {
        const entry = panelList[index];
        const entity = entityIndex.get(entry.id);
        if (entry.mesh.visible !== Boolean(entity)) entry.mesh.visible = Boolean(entity);
        if (!entity) continue;
        const sector = sectorOf(entity);
        const anchor = entity.z ?? (sector?.floorHeight || 0) + (entity.elevation || 0);
        const look = layerFor(entity);
        entry.mesh.position.set(entity.x + (look?.dx || 0), anchor + entity.panel.height / 2 + (look?.dz || 0),
          entity.y + (look?.dy || 0));
        if (entity.rotation) entry.mesh.quaternion.fromArray(modelOrientation(entity));
        else entry.mesh.rotation.set(0, -(entity.angle || 0) * Math.PI / 180, 0);
      }
      for (let index = 0; index < zoneList.length; index++) {
        const entry = zoneList[index], entity = entityIndex.get(entry.id);
        entry.mesh.visible = Boolean(entity);
        if (!entity) continue;
        const floor = sectorOf(entity)?.floorHeight || 0;
        const volume = areaVolume(entity, floor);
        entry.mesh.position.set(entity.x, volume.center.z, entity.y);
        entry.mesh.scale.set(volume.shape === 'box' ? volume.half.width * 2 : volume.radius * 2,
          volume.half.height * 2,
          volume.shape === 'box' ? volume.half.depth * 2 : volume.radius * 2);
        // The volume is tested in its own frame, so the box that stands for it turns with the
        // object; a round shape on the ground looks the same either way.
        entry.mesh.rotation.set(0, areaYaw(entity), 0);
      }
      for (let index = 0; index < colliderBoxList.length; index++) {
        const entry = colliderBoxList[index], entity = entityIndex.get(entry.id);
        entry.mesh.visible = Boolean(entity);
        if (!entity) continue;
        const box = solidBoxFor(entity);
        const sector = sectorOf(entity);
        const floor = sector?.floorHeight || 0;
        const bottom = entity.z ?? floor + (entity.elevation || 0);
        entry.mesh.position.set(entity.x, box.wedge ? bottom : bottom + box.height / 2, entity.y);
        // The collider's own orientation, tilt included, so the slope drawn is the slope
        // walked on.
        const [qx, qy, qz, qw] = modelOrientation(entity);
        entry.mesh.quaternion.set(qx, qy, qz, qw);
        const light = surfaceBrightness(sector?.light ?? 255, lightMode);
        applyBoxTexture(entry.mesh.material, entity, box);
        const tint = entity.spriteAsset ? '#ffffff' : entityColors[entity.type] || '#a6a4bc';
        entry.mesh.material.color.setRGB(light, light, light).multiply(new THREE.Color(tint));
      }
      for (let index = 0; index < spriteList.length; index++) {
        const record = spriteList[index], sprite = record.sprite;
        const entity = entityIndex.get(record.id);
        if (sprite.visible !== Boolean(entity)) sprite.visible = Boolean(entity);
        if (!entity) continue;
        let assetId, flip;
        if (editor) { assetId = entity.spriteAsset; flip = false; }
        else { const view = spriteIndex.view(state, entity, state.player); assetId = view.assetId; flip = view.flip; }
        // A map can stretch a thing on one axis only, so the two are independent; a uniform
        // `spriteScale` still covers everything that does not.
        const scaleX = entity.spriteScaleX ?? entity.spriteScale ?? 1;
        const scaleY = entity.spriteScaleY ?? entity.spriteScale ?? 1;
        const scale = `${scaleX}:${scaleY}`;
        if (record.frame !== assetId || record.flip !== flip || record.scale !== scale) {
          const asset = assetMap.get(assetId);
          if (record.frame !== assetId) sprite.material.map = spriteTexture(assetId);
          // The artwork's own left/top offsets place it: the sprite quad is kept centred on its
          // position and the offsets are applied to that position instead of to `sprite.center`.
          // Center-based offsets are a shader feature, and a sprite that silently falls back to
          // the default centre is drawn half-sunk in the floor — how imported monsters looked.
          sprite.center.set(.5, .5);
          sprite.userData.assetHeight = asset?.height || 40;
          sprite.userData.frame = assetId; sprite.userData.flip = flip;
          record.frame = assetId; record.flip = flip; record.scale = scale;
        }
        // A card with no picture is not drawn at all: a white quad where an item should be is
        // worse than an item that is briefly invisible.
        sprite.visible = Boolean(sprite.material.map);
        // Size and place the card from the one shared rule, so the box the editor draws around an
        // object is the card that is actually drawn.
        const sector = sectorOf(entity);
        const placement = spritePlacement(entity, assetMap.get(assetId), sector?.floorHeight || 0, { flip });
        const anchor = entity.z ?? (sector?.floorHeight || 0) + (entity.elevation || 0);
        const height = placement.height;
        const offsetY = placement.offsetY;
        sprite.scale.set(placement.drawWidth, placement.height, 1);
        const layerLook = layerFor(entity);
        if (layerLook && layerLook.scale !== 1) sprite.scale.multiplyScalar(layerLook.scale);
        sprite.userData.shift = placement.shift;
        sprite.userData.offsetY = placement.offsetY;
        const look = layerLook;
        sprite.position.set(placement.centre.x + (look?.dx || 0), placement.centre.y + (look?.dz || 0),
          placement.centre.z + (look?.dy || 0));
        // A layer's opacity multiplies the sprite's own, and a UI layer draws over the world
        // instead of into it. Both need a material of this sprite's own: the material is shared
        // with every sprite of the same kind until a layer asks for something different, and
        // fading a background must not fade the characters standing on it.
        const layered = look && (look.opacity !== 1 || look.onTop || look.blend !== 'normal' || look.scale !== 1);
        if (layered) {
          if (!sprite.userData.ownMaterial) {
            sprite.material = cloneNodeMaterial(sprite.material);
            sprite.userData.ownMaterial = true;
            materials.add(sprite.material);
          }
          const wanted = (sprite.userData.baseOpacity ?? 1) * look.opacity;
          if (Math.abs((sprite.material.opacity ?? 1) - wanted) > 1e-4) sprite.material.opacity = wanted;
          // An interface layer is drawn in front of the world, and the depth test is what would
          // otherwise let a wall cut a hole in it.
          if (sprite.material.depthTest === look.onTop) {
            sprite.material.depthTest = !look.onTop;
            sprite.material.depthWrite = !look.onTop;
            sprite.material.needsUpdate = true;
          }
          sprite.renderOrder = look.onTop ? 10 : 0;
          if (look.blend !== 'normal') {
            const wanted = look.blend === 'add' ? THREE.AdditiveBlending
              : look.blend === 'multiply' ? THREE.MultiplyBlending : THREE.NormalBlending;
            if (sprite.material.blending !== wanted) { sprite.material.blending = wanted; sprite.material.needsUpdate = true; }
          }
        } else if (sprite.userData.ownMaterial) {
          // The layer went back to plain: restore what the sprite was authored with.
          const base = sprite.userData.baseOpacity ?? 1;
          if (Math.abs((sprite.material.opacity ?? 1) - base) > 1e-4) sprite.material.opacity = base;
          if (sprite.material.depthTest === false) {
            sprite.material.depthTest = true; sprite.material.depthWrite = true; sprite.material.needsUpdate = true;
          }
          sprite.renderOrder = 0;
        }
        // Report the first enemy sprites so a log can answer "why is it drawn buried"
        // with the real numbers instead of a guess.
        if (sector && !editor && report.length < 4 && entity.type === 'enemy') report.push({
          name: entity.name, id: entity.id, asset: assetMap.get(assetId)?.name || assetId || '(none)',
          assetHeight: sprite.userData.assetHeight, offsetY: Math.round(offsetY * 100) / 100,
          scaleY: height, centreY: sprite.center.y, positionY: Math.round(sprite.position.y * 100) / 100,
          anchor: Math.round(anchor * 100) / 100, z: entity.z, floor: sector.floorHeight, sector: sector.id,
          elevation: entity.elevation, drawnBottom: Math.round((sprite.position.y - height / 2) * 100) / 100,
        });
        // The light-amp visor lifts everything, not just the level's surfaces: Doom draws a
        // fullbright colormap over the whole view, so a sprite left at the sector's own brightness
        // was a dark cut-out against walls the visor had already lit.
        const base = Math.max(surfaceBrightness(sector?.light ?? 255, lightMode), lightBoost.value);
        let red = base, green = base, blue = base;
        // The same attenuation *and cone* the world shader evaluates: a picture outside the beam
        // is not lit by it, which is the difference between a flashlight and a screen-wide tint.
        for (const light of activeLights) {
          const lit = lightIllumination(light, sprite.position);
          if (!lit) continue;
          red += lit.red; green += lit.green; blue += lit.blue;
        }
        if (record.red !== red || record.green !== green || record.blue !== blue) {
          record.red = red; record.green = green; record.blue = blue;
          const base = baseColorFor(entity);
          sprite.material.color.setRGB(base.r * red, base.g * green, base.b * blue);
        }
      }
      frameRevision++;
      if (state.projectiles) for (let index = 0; index < state.projectiles.length; index++) {
        const projectile = state.projectiles[index];
        updateEffect(projectile, projectile.start === undefined ? projectile.age : state.time - projectile.start);
      }
      if (state.impacts) for (let index = 0; index < state.impacts.length; index++) {
        const impact = state.impacts[index];
        updateEffect(impact, state.time - impact.start);
      }
      for (let index = effectList.length - 1; index >= 0; index--) {
        const entry = effectList[index];
        if (entry.revision === frameRevision) continue;
        scene.remove(entry.object);
        // Decals own a geometry clipped to their wall and reuse an asset material, so
        // neither is pooled; the geometry is released with the effect.
        if (entry.object.userData.decal) { geometries.delete(entry.object.geometry); entry.object.geometry.dispose(); }
        else effectPools[entry.object.isMesh ? 'mesh' : 'sprite'].push(entry.object.material);
        effectMeshes.delete(entry.id);
        effectList.splice(index, 1);
      }
      cullFoliage();
      frameUpdateMs = clock() - frameStarted;
      const drawStarted = clock();
      renderCameraTextures(state);
      applySky(state);
      // A map's scrollers advance one step per tic, so the clock is the level's tic count.
      // `state.time` is the level's own second counter, and it stops when the level pauses.
      const scrollerTics = Math.max(0, (Number(state.time) || 0) * TICRATE);
      for (const [scrolled, scroll] of scrolledTextures) {
        // A positive sidedef Y offset *raises* the picture (`hw_walls.cpp` adds it to `texturetop`),
        // while three adds its offset to `v`, and `v` grows downwards here — so the vertical part
        // of a Boom scroller has to be negated or 102/103 slide the wrong way.
        scrolled.offset.set(scroll.u * scrollerTics, -scroll.v * scrollerTics);
      }
      // Readable from the DOM (`canvas.dataset.scrollTics`): the tic clock a scroller runs on
      // and the offset it has put on the first scrolled picture, which is the one number that
      // says whether a map's moving surfaces are moving.
      writeDataset('scrollTics', String(Math.round(scrollerTics)));
      const firstScrolled = scrolledTextures.values().next().value;
      writeDataset('scrollTexels', firstScrolled
        ? (firstScrolled.u * firstScrolled.texelWidth * scrollerTics).toFixed(2) : '');
      // A layered sky: the view is a uniform pair, so the whole sky turns with the camera without
      // rebuilding anything. Its clock drives the layer drift and picks the animation frame, which
      // is a texture swap on the sampler the layer already draws.
      const layered = backgroundScene.userData.sky;
      if (layered) {
        const view = skyView({ editor, direction: camera.getWorldDirection(cameraDirection), player: state?.player });
        layered.uniforms.heading.value = view.heading;
        layered.uniforms.pitch.value = view.pitch;
        layered.uniforms.aspect.value = camera.aspect;
        layered.uniforms.tanFov.value = Math.tan(camera.fov * Math.PI / 360);
        // The sky picks its mip level from this rather than from screen-space derivatives, so the
        // wrap at one meridian cannot spike them into the coarsest level and draw a line.
        layered.uniforms.pixelsPerRadian.value = Math.max(1, canvas.height / (camera.fov * Math.PI / 180));
        const clock = Number(state?.skyClock) || 0;
        layered.uniforms.skyTime.value = clock;
        const sky = activeSkybox(state, project);
        for (const entry of layered.layers) {
          const frame = animationFrameAt(entry.layer.animation, clock);
          if (frame < 0) continue;
          const assetId = entry.layer.animation.frames[frame]?.assetId;
          const source = assetId ? textures.get(assetId) : null;
          if (!source || entry.sampler.value === source) continue;
          // A sampler node keeps the picture it was built with, so the picture is what changes.
          entry.sampler.value = source;
        }
        void sky;
      } else {
        const panorama = backgroundScene.userData.panorama;
        if (panorama) {
          const view = skyView({ editor, direction: camera.getWorldDirection(cameraDirection), player: state.player });
          panorama.userData.panoramaUniforms.heading.value = view.heading;
          panorama.userData.panoramaUniforms.pitch.value = view.pitch;
          panorama.userData.panoramaUniforms.aspect.value = camera.aspect;
          panorama.userData.panoramaUniforms.fieldOfView.value = Math.tan(camera.fov * Math.PI / 360);
          // GZDoom: `hw_sky1pos = fmod(mstime * skyspeed1, 1024) * (90 / 256)` degrees, with
          // `mstime` in **tics**. Feeding it seconds × 1000 (milliseconds) rolled the sky 35
          // times too fast, and the sign decides which way it turns: the dome rotates by
          // `-180 + x_offset`, so the sky slides against the increasing angle.
          // MAPINFO's speed is in units per **millisecond**: `g_mapinfo.cpp` stores
          // `speed * (TICRATE / 1000)` and `r_sky.cpp` advances it by `mstime`, so a speed of
          // 0.1 moves the sky 0.1 * 35 = 3.5 texture units a second, i.e. 1.23 degrees. Counting
          // ticks here is the same arithmetic written differently: ticks * speed == seconds * 35
          // * speed. (Scaling by 35/1000 again made the sky 28 times too slow.)
          const speed = Number(project.environment.skyScroll) || 0;
          const ticks = Math.floor(state.time * 35);
          const degrees = speed ? ((ticks * speed) % 1024) * (90 / 256) : 0;
          panorama.userData.panoramaUniforms.scroll.value = -degrees * Math.PI / 180;
        }
      }
      /**
       * The shadow maps, drawn from each lamp's own point of view.
       *
       * X-Ray's spot lights work this way and the order is the same: the light's camera is placed
       * at the lamp, the level's static geometry is drawn into a depth texture once, and the world
       * pass compares each fragment's depth with the nearest one stored. Only the merged world
       * buffers and the brushes are drawn — the flat copy of each mesh in `shadowScene` — which is
       * a handful of draw calls, and the pass only happens while a lamp asks for shadows.
       *
       * The copies exist because a wall is a one-sided quad: a lamp outside a room looks at the back
       * of it, and rendering the scene's own materials would cull it and let the light through.
       */
      const drawSpotShadow = () => {
        if (shadowDrawnAt === frameSerial) return;
        shadowDrawnAt = frameSerial;
        if (!shadowMaps.some(map => map.caster)) return;
        const started = clock();
        let drew = false;
        rebuildShadowOccluders();
        const autoClear = renderer.autoClear;
        const previousTarget = renderer.getRenderTarget();
        try {
          renderer.autoClear = true;
          for (const [at, map] of shadowMaps.entries()) {
            if (!map.caster) { continue; }
            const { direction, settings, position } = map.caster;
            // X-Ray re-renders a light's map because its levels move; a level editor's lamps mostly
            // do not. A still lamp whose geometry has not changed keeps the map it already has,
            // which is the difference between one depth pass per frame and none at all. The
            // flashlight moves every tick, so it redraws every tick.
            const state = `${position.x},${position.y},${position.z}|${direction.x},${direction.y},${direction.z}`
              + `|${settings.cone}|${settings.radius}|${occludersBuilt}`;
            if (map.drawnFor === state && map.drawn) {
              // The map still describes this lamp: it only has to stay switched on.
              lightShadowEnable[map.caster.slot][at].value = 1;
              continue;
            }
            map.drawnFor = state; map.drawn = true;
            drew = true;
            // The cone, with a margin, is the light's whole influence: a tighter frustum is a
            // sharper depth map for the same texture.
            const fov = Math.min(178, Math.max(4, settings.cone * 2 * 1.6));
            map.camera.fov = fov;
            map.camera.aspect = 1;
            map.camera.near = 8;
            map.camera.far = Math.max(64, settings.radius * 1.4);
            // The projection must be the backend's own (its clip depth range) before it is baked
            // into the lookup matrix; three only switches it inside `render()`, a frame too late.
            map.camera.coordinateSystem = renderer.coordinateSystem;
            map.camera.updateProjectionMatrix();
            map.texel.value = 2 * Math.tan(fov * Math.PI / 360) / map.size;
            map.camera.position.set(position.x, position.y, position.z);
            // Straight up or down leaves `lookAt` without an up vector to work from.
            map.camera.up.set(0, Math.abs(direction.y) > .99 ? 0 : 1, Math.abs(direction.y) > .99 ? 1 : 0);
            map.camera.lookAt(position.x + direction.x, position.y + direction.y, position.z + direction.z);
            map.camera.updateMatrixWorld();
            const webgpuDepth = renderer.coordinateSystem === THREE.WebGPUCoordinateSystem;
            shadowTexgen.set(
              .5, 0, 0, .5,
              0, -.5, 0, .5,
              0, 0, webgpuDepth ? 1 : .5, webgpuDepth ? 0 : .5,
              0, 0, 0, 1);
            map.matrix.value.multiplyMatrices(shadowTexgen, map.camera.projectionMatrix).multiply(map.camera.matrixWorldInverse);
            renderer.setRenderTarget(map.target);
            renderer.render(shadowScene, map.camera);
            renderer.setRenderTarget(previousTarget);
            lightShadowEnable[map.caster.slot][at].value = 1;
          }
        } catch (error) {
          if (!shadowFailed) { shadowFailed = true; canvas.dataset.shadowError = error.message; }
        } finally {
          renderer.setRenderTarget(previousTarget);
          renderer.autoClear = autoClear;
        }
        // Only an actual pass is timed: a frame that reused a still lamp's map must not report
        // 0 ms as if the pass had become free.
        if (drew) { shadowMs = clock() - started; shadowPasses += 1; }
      };
      // The sky and the world, drawn in one go. Effects that read the screen run it into
      // a render target first, with themselves hidden, so they refract the level behind.
      const drawWorld = () => {
        drawSpotShadow();
        renderer.autoClear = true;
        renderer.setClearColor(clearColor(project.environment.sky));
        renderer.render(backgroundScene, backgroundScene.userData.skybox ? camera : backgroundCamera);
        renderer.autoClear = false;
        // Preserve the rendered sky; only opaque world surfaces write depth/color.
        const background = scene.background; scene.background = null;
        renderer.clearDepth(); renderer.render(scene, projectionCamera); scene.background = background;
      };
      renderer.getDrawingBufferSize(screenSize);
      effectResolution.value.set(screenSize.x, screenSize.y);
      renderReferenceWaters();
      // The Shader Engine draws the level into a render target first, then runs its pass
      // chain over that picture. With no passes the frame goes straight to the canvas.
      let postPasses = rebuildPostStack(state);
      let usePost = postPasses.length > 0;
      // What the chain is actually running, for the playtest report and for the browser's
      // own element inspector: "the effect is on but nothing happens" is answerable here.
      writeDataset('postFxPasses', postPasses.map(pass => pass.kind).join(','));
      writeDataset('postFxLutPreset', postLutPreset < 0 ? '' : String(postLutPreset));
      const hasPostTargetFrame = usePost || virtualMeshDrawing;
      if (hasPostTargetFrame) {
        sizePostTarget(screenSize.x, screenSize.y);
        postNear.value = camera.near;
        postFar.value = camera.far;
        const halfFov = Math.tan((camera.fov * Math.PI) / 360);
        postProjection.value.set(halfFov * camera.aspect, halfFov);
        postResolution.value.set(screenSize.x, screenSize.y);
        postTime.value = Number.isFinite(state.time) ? state.time : 0;
        if (usePost) applyPostValues(state, postPasses);
        renderer.setRenderTarget(postTarget);
        drawWorld();
        renderer.setRenderTarget(null);
      } else drawWorld();
      // Captured for the next frame: sampling a target written in the same pass leaves the
      // strip with no fragment output, which is what made the curtain invisible.
      if (needsScreenPass()) {
        const size = screenSize;
        if (screenTarget.width !== size.x || screenTarget.height !== size.y) screenTarget.setSize(size.x, size.y);
        const hidden = [];
        for (const object of screenObjects) if (object.visible) { hidden.push(object); object.visible = false; }
        // No water may be in the picture another surface reflects: a pool showing itself is a halo
        // of its own colour, and a ray-traced pool in the corner would leak into it too.
        for (const entry of referenceWaters) {
          if (entry.mesh.visible) { hidden.push(entry.mesh); entry.mesh.visible = false; }
        }
        renderer.setRenderTarget(screenTarget);
        drawWorld();
        renderer.setRenderTarget(null);
        for (const object of hidden) object.visible = true;
        referenceScreenReady = true;
      }
      if (virtualMeshDrawing) {
        try {
          renderVirtualMeshAndComposite(state, dt, Math.max(1, screenSize.x), Math.max(1, screenSize.y));
        } catch (error) {
          virtualMeshDrawing = false;
          virtualMeshSceneKey = '';
          virtualMeshFailedKey = virtualMeshWantedKey;
          setVirtualMeshStatus(`fallback · depth composition failed: ${error.message}`);
          postPasses = rebuildPostStack(state);
          usePost = postPasses.length > 0;
          if (usePost) applyPostValues(state, postPasses);
        }
      }
      if (usePost) {
        // The chain's result replaces the frame on the canvas, so the level drawn above is
        // never shown unprocessed. Nothing is cleared: the quad covers the game viewport
        // exactly, and clearing would repaint the area around it (the HUD strip) in the sky
        // colour and, worse, wipe the picture the overlay pass then draws on.
        renderer.render(postScene, postCamera);
        if (postPasses.some(pass => pass.kind === 'motionBlur')) {
          // Keep this frame for next frame's trail. The target is the size of the whole
          // drawing buffer, so the copy has to cover all of it, not just the game viewport.
          if (postHistory.width !== screenSize.x || postHistory.height !== screenSize.y) {
            postHistory.setSize(screenSize.x, screenSize.y);
            postHistoryReady.value = 0;
          }
          renderer.getViewport(savedViewport);
          renderer.getScissor(savedScissor);
          const scissorTest = renderer.getScissorTest();
          renderer.setScissorTest(false);
          renderer.setViewport(0, 0, screenSize.x, screenSize.y);
          renderer.setRenderTarget(postHistory);
          renderer.render(postCopyScene, postCamera);
          renderer.setRenderTarget(null);
          renderer.setViewport(savedViewport);
          renderer.setScissor(savedScissor);
          renderer.setScissorTest(scissorTest);
          // The trail holds a frame now; from here on the blur mixes with it.
          postHistoryReady.value = 1;
        }
      } else if (hasPostTargetFrame) {
        const sourceTexture = virtualMeshDrawing ? virtualMeshCompositeTarget.texture : postTarget.texture;
        postCopyQuad.material.colorNode = texture(sourceTexture, screenUV);
        postCopyQuad.material.needsUpdate = true;
        renderer.render(postCopyScene, postCamera);
      }
      // The fade a script asked for, together with the tint a Doom power-up gives, unless the
      // editor is showing the level without a game. They are mixed rather than one replacing
      // the other: a script's fade is on top, and a level that left one hanging cannot hide an
      // invulnerability sphere.
      const fade = editor ? null
        : screenTint(state.screenFadeNow, state.playerStats, state.time, state.feedback?.damageCount, state.screenFlash);
      const fadeVisible = Boolean(fade && fade.amount > 0.002);
      if (fadeMesh.visible !== fadeVisible) fadeMesh.visible = fadeVisible;
      if (fadeVisible) {
        fadeMaterial.color.setRGB(fade.red / 255, fade.green / 255, fade.blue / 255);
        fadeMaterial.opacity = Math.min(1, fade.amount);
      }
      updateScreenInteraction();
      crosshair.visible = !editor && gameplayCrosshairVisible(project, state);
      writeDataset('crosshair', state.worldTerminalActive ? 'screen' : crosshair.visible ? 'visible' : 'hidden');
      // A playtest report can name the power-up clocks without a screenshot of the screen.
      writeDataset('powerups', ['invulnerable', 'berserk', 'radiation', 'invisible', 'lightamp']
        .filter(power => state.playerStats[power] > 0).map(power => `${power}=${state.playerStats[power].toFixed(1)}`).join(' ') || 'none');
      // The colour an item flashed as it was taken, so a report can name it without a picture.
      writeDataset('pickupFlash', state.screenFlash
        ? `${state.screenFlash.red},${state.screenFlash.green},${state.screenFlash.blue} ${state.screenFlash.remaining.toFixed(2)}s`
        : 'none');
      renderer.clearDepth(); renderer.render(overlayScene, overlayCamera);
      renderer.setScissorTest(false);
      if (shaderCompileError) throw new Error(`GPU shader compilation failed: ${shaderCompileError}`);
      writeDataset('rendered', 'true');
      writeDataset('triangles', renderer.info.render.triangles);
      writeDataset('physics', editor ? 'disabled-editor' : 'rapier');
      writeDataset('modelCount', models.size);
      writeDataset('animationTime', modelList[0]?.action?.time || 0);
      writeDataset('projectiles', state.projectiles?.length || 0);
      writeDataset('worldRevision', state.worldRevision || 0);
      frameDrawMs = clock() - drawStarted;
    }
    /**
     * Compile every pipeline before the first frame. `compileAsync` projects the
     * scene exactly like rendering does, so on its own it only builds what the spawn
     * camera can see and skips anything hidden — which left the rest of a big map to
     * compile the first time the player looked at it, a multi-second freeze mid-game.
     * Culling and visibility are forced off for the warm-up and restored afterwards.
     */
    const warmEverything = async () => {
      const unculled = uncullDrawables([scene, warmupScene, backgroundScene, overlayScene]);
      const hidden = revealForWarmup(weaponOverlays.values());
      try {
        await renderer.compileAsync(scene, camera);
        // Compiling the projectile templates here is what keeps the first shot from
        // freezing the tab while the GPU driver links a brand new pipeline.
        await renderer.compileAsync(warmupScene, camera);
        if (backgroundScene.children.length) await renderer.compileAsync(backgroundScene, backgroundScene.userData.skybox ? camera : backgroundCamera);
        if (overlayScene.children.length) await renderer.compileAsync(overlayScene, overlayCamera);
      } finally {
        restoreCulling(unculled);
        restoreVisibility(hidden);
      }
    };
    await warmEverything();
    if (shaderCompileError) throw new Error(`GPU shader compilation failed: ${shaderCompileError}`);
    // A float sky is the largest picture a level has — 225 MB of half floats for an 8K EXR — and,
    // like a model's, nothing reads it on the CPU once it is on the GPU: the sky material, the
    // water's reflection of it and `ChangeSky` all sample the texture. A sky the level does not draw
    // yet is uploaded first, so `ChangeSky` still finds it.
    for (const texture of decodedSkies) {
      if (!texture.source?.data?.data) continue;
      renderer.initTexture(texture);
      releaseSourcePixels(texture.source);
    }
    decodedSkies.clear();
    async function virtualMeshBakePayload() {
      const encodeBase64 = bytes => {
        let binary = '';
        for (let at = 0; at < bytes.length; at += 0x8000) {
          binary += String.fromCharCode(...bytes.subarray(at, Math.min(bytes.length, at + 0x8000)));
        }
        return btoa(binary);
      };
      const groups = new Map(), texturesByMap = new Map(), textureSources = [];
      const maps = new Map([...batchMeshes].map(([piece, mesh]) => [piece, batchMaterials.get(piece.key.split('@')[0]) || mesh.material]));
      for (const part of worldParts) for (const record of part.records) {
        const material = maps.get(record.piece);
        const map = material?.map;
        if (!material || material.transparent || material.depthWrite === false || material.alphaTest > 0 ||
          material.userData?.pbrVariants || (map && (scrolledTextures.has(map) ||
            map.wrapS !== THREE.RepeatWrapping || map.wrapT !== THREE.RepeatWrapping))) continue;
        const light = Math.max(0, Math.min(255, Math.round(record.light)));
        const key = `${record.piece.key}\0${light}`;
        let group = groups.get(key);
        if (!group) {
          let textureId = null;
          if (map) {
            textureId = texturesByMap.get(map);
            if (!textureId) {
              const image = map.image;
              const width = image?.naturalWidth || image?.videoWidth || image?.width;
              const height = image?.naturalHeight || image?.videoHeight || image?.height;
              if (!width || !height || !canvasSource(image)) continue;
              const imageCanvas = document.createElement('canvas');
              imageCanvas.width = width;
              imageCanvas.height = height;
              const context = imageCanvas.getContext('2d');
              if (!context) throw new Error('Could not read a static-world texture for virtual-mesh baking');
              context.drawImage(image, 0, 0, width, height);
              const blob = await new Promise((resolve, reject) => imageCanvas.toBlob(value =>
                value ? resolve(value) : reject(new Error('Could not encode a static-world texture for virtual-mesh baking')), 'image/png'));
              const bytes = new Uint8Array(await blob.arrayBuffer());
              textureId = `texture-${textureSources.length}`;
              texturesByMap.set(map, textureId);
              textureSources.push({ id: textureId, png: encodeBase64(bytes) });
            }
          }
          if (map?.matrixAutoUpdate) map.updateMatrix();
          group = { material, map, textureId, light, records: [] };
          groups.set(key, group);
        }
        group.records.push(record);
      }

      const surfaces = [];
      for (const group of groups.values()) {
        let vertexCount = 0, indexCount = 0;
        for (const record of group.records) {
          vertexCount += record.positions.length / 3;
          indexCount += record.indices.length;
        }
        if (vertexCount < 3 || indexCount < 3 || indexCount % 3) continue;
        const positions = new Float32Array(vertexCount * 3);
        const normals = new Float32Array(vertexCount * 3);
        const uvs = new Float32Array(vertexCount * 2);
        const indices = new Uint32Array(indexCount);
        const color = group.material.color || new THREE.Color(1, 1, 1);
        const illumination = Math.pow(group.light / 255, 2.2);
        let vertex = 0, indexOffset = 0;
        for (const record of group.records) {
          const count = record.positions.length / 3;
          positions.set(record.positions, vertex * 3);
          for (let at = 0; at < count; at++) {
            normals.set(record.normal || [0, 1, 0], (vertex + at) * 3);
            let u = record.uvs[at * 2], v = record.uvs[at * 2 + 1];
            if (group.map) {
              const matrix = group.map.matrix.elements;
              const transformedU = matrix[0] * u + matrix[3] * v + matrix[6];
              v = matrix[1] * u + matrix[4] * v + matrix[7];
              u = transformedU;
            }
            uvs[(vertex + at) * 2] = u;
            uvs[(vertex + at) * 2 + 1] = v;
          }
          for (let at = 0; at < record.indices.length; at++) {
            indices[indexOffset + at] = record.indices[at] + vertex;
          }
          vertex += count;
          indexOffset += record.indices.length;
        }
        surfaces.push({
          id: `surface-${surfaces.length}`,
          textureId: group.textureId,
          tint: [color.r * illumination, color.g * illumination, color.b * illumination],
          source: encodeBase64(encodeVmesh2({ positions, normals, uvs, indices })),
        });
      }
      if (!surfaces.length) return null;
      return { schema: 1, surfaces, textures: textureSources };
    }
    // Live editor updates: rebuild the world in place, keeping the GPU device,
    // decoded textures and compiled programs. Recreating the preview instead
    // costs seconds per edit (context + texture upload + shader compile).
    function setProject(next) {
      if (!editor) return false;
      const required = new Set();
      for (const sector of next.map.sectors || []) { required.add(sector.floorAsset); required.add(sector.ceilingAsset); }
      for (const wall of next.map.walls || []) for (const side of [wall.right, wall.left]) if (side) {
        required.add(side.upper); required.add(side.middle); required.add(side.lower);
      }
      required.add(next.environment?.skyAsset);
      for (const id of required) if (id && !textures.has(id)) return false; // new artwork needs a full reload
      // A model the scene has never loaded is decoded here and added as it arrives, so placing the
      // first crate of a level does not re-decode every model already in it. One whose bytes are not
      // in memory is *asked for* rather than answered with a rebuild — the caller fetches it and
      // asks again, which is what a full reload used to be spent on.
      const nextAssets = new Map((next.assets || []).map(asset => [asset.id, asset]));
      const missing = [...new Set(next.map.entities.map(entity => entity.modelAsset)
        .filter(id => id && !modelAssets.has(id)))];
      const pending = new Set(), waiting = new Set();
      for (const id of missing) {
        const asset = nextAssets.get(id);
        if (!asset || asset.kind !== 'model') continue;
        (modelPayloadReady(asset) ? pending : waiting).add(id);
      }
      const plan = liveProjectPlan(next.map.entities, {
        hasModel: id => modelAssets.has(id) || pending.has(id) || waiting.has(id),
        drawn: id => (worldNodes.has(id) ? 'media' : models.has(id) ? 'model' : panels.has(id) ? 'panel' : sprites.has(id) ? 'sprite' : null),
        drawnModel: id => models.get(id)?.assetId,
        drawnMedia: id => worldNodes.get(id)?.signature,
      });
      project = next;
      assetMap = new Map((project.assets || []).map(asset => [asset.id, asset]));
      // A different level can declare a different `lightmode`; every surface is rebuilt below, so
      // the curve they are built with has to follow.
      lightMode = Number(project.environment?.lightMode) || 0;
      geometry = sectorGeometry(project);
      levelCentre = null;
      const nextInputs = JSON.stringify([project.environment, project.shaders || []]);
      const worldInputsChanged = nextInputs !== worldInputs;
      if (worldInputsChanged) {
        worldInputs = nextInputs;
        for (const entry of worldPartKeys.values()) entry.signature = null;
        // Environment edits (sky image, skybox, mode) show up without a reload.
        buildSky(project.environment);
        invalidateReferenceWater();
      }
      // buildStaticWorld keeps every part whose signature still matches, so a
      // single edited wall or sector costs one rebuild instead of the whole map.
      buildStaticWorld();
      flushBatches();
      if (!editor) rebuildBrushMeshes();
      canvas.dataset.worldParts = `${rebuiltParts}/${worldParts.length}`;
      canvas.dataset.batches = String(batchMeshes.size);
      sectorIndex = createSectorIndex(geometry);
      spriteIndex = createSpriteIndex(project);
      sectorHeights = new Map(geometry.map(sector => [sector.id, sectorDrawKey(sector)]));
      wallSidedefs = new Map(wallLines.map(wall => [wall.id, sidedefKey(wall)]));
      scene.background = new THREE.Color(project.environment.sky);
      if (rebuiltParts || worldInputsChanged) virtualMeshDirtyVersion++;
      // Objects that gained or lost their model swap representation, and new objects
      // appear without a reload. Runtime spawns are handled by the frame loop.
      const byId = new Map(project.map.entities.map(entity => [entity.id, entity]));
      // An object that left the document leaves the scene with it. Nothing else removed it: a
      // deleted model kept its meshes in the scene graph, so every placement and deletion left a
      // copy behind — drawn, and never freed — which is what made an editing session climb.
      for (const id of [...models.keys(), ...sprites.keys(), ...worldNodes.keys(), ...panels.keys(),
        ...zoneMeshes.keys(), ...colliderBoxes.keys()]) {
        if (!byId.has(id)) forgetEntity(id);
      }
      for (const id of plan.swap) forgetEntity(id);
      // An object whose model is still coming is drawn the moment it lands, by `loadPlacedModel`.
      for (const id of plan.add) {
        const model = byId.get(id)?.modelAsset;
        if (pending.has(model) || waiting.has(model)) continue;
        addEntity(byId.get(id));
      }
      for (const id of pending) {
        const loading = loadPlacedModel(id);
        pendingModelLoads.add(loading);
        void loading.then(() => pendingModelLoads.delete(loading), error => {
          pendingModelLoads.delete(loading);
          console.error('Model loading failed:', error);
        });
      }
      for (const id of waiting) options.onModelNeeded?.(id);
      return true;
    }
    /** The models this preview is decoding right now, so a burst of edits starts one load each. */
    const loadingModels = new Set();
    const pendingModelLoads = new Set();
    async function loadPlacedModel(id) {
      if (loadingModels.has(id)) return;
      loadingModels.add(id);
      try {
        const loaded = await loadModelAsset(id, { total: modelAssets.size + 1 });
        if (!loaded) return;
        // Everything that draws this model appears now, in the scene that is already running.
        for (const entity of project.map.entities) {
          if (entity.modelAsset !== id) continue;
          forgetEntity(entity.id);
          addEntity(entity);
        }
        options.onModelLoaded?.(id);
      } catch (error) {
        onMediaError(`The model of ${assetMap.get(id)?.name || id} could not be added to the scene: ${error.message}`);
      } finally {
        loadingModels.delete(id);
      }
    }
    /**
     * Applies lighting settings to a view that is already built.
     *
     * Materials are created once per surface batch, so a sun or ambient change cannot rebuild the
     * world — it moves the uniforms the shaders already read, the same numbers the frame loop uses.
     * The editor calls this when the Lighting panel changes, which is what makes the 3D view answer
     * a slider instead of waiting for the next Play.
     */
    function setLighting(value) {
      const next = normalizeLighting(value);
      Object.assign(lighting, next);
      const direction = sunDirection(next.sun);
      sunUniform.value.set(direction.x * next.sun.intensity, direction.y * next.sun.intensity, direction.z * next.sun.intensity);
      sunTint.value.setRGB(...(next.sun.enabled ? rgbOf(next.sun.color) : [0, 0, 0]));
      ambientFill.value.setRGB(...rgbOf(next.ambient.color).map(channel => channel * next.ambient.intensity));
      skyFill.value.setRGB(...rgbOf(next.sky.color).map(channel => channel * next.sky.intensity));
      groundFill.value.setRGB(...rgbOf(next.sky.ground).map(channel => channel * next.sky.intensity));
      bounceFill.value = next.mode === 'bounce' ? next.indirect : 0;
      brushFill.value = next.brush;
      renderer.toneMappingExposure = next.exposure;
      for (const sun of sunLights) {
        sun.color.set(next.sun.color);
        sun.intensity = next.sun.enabled ? next.sun.intensity : 0;
        sun.castShadow = next.sun.enabled && next.sun.shadows;
        sun.position.set(direction.x, direction.y, direction.z).multiplyScalar(4096);
      }
      return next;
    }
    /**
     * One rendered pixel, read straight out of the frame that was just drawn.
     *
     * The uniforms can say a light is on and a compiled shader can still multiply it by nothing;
     * this draws the current scene and reads the framebuffer back in the same task, which is the
     * only evidence that the light reached the picture. `x`/`y` are 0..1 with y up, matching the
     * canvas the author sees. WebGL2 only: the WebGPU backend exposes no `readPixels`.
     */
    function probePixel(x = .5, y = .5, state_ = lastState) {
      // three's WebGPURenderer wraps a WebGL backend when the browser has no WebGPU, and its
      // `getContext()` does not always reach the GL context; the canvas does, and asking it for
      // the context it already has returns that same one.
      const context = (typeof renderer.getContext === 'function' ? renderer.getContext() : null)
        || renderer.backend?.gl || null;
      const gl = context && typeof context.readPixels === 'function' ? context
        : (canvas.getContext('webgl2') || canvas.getContext('webgl') || null);
      if (!gl || typeof gl.readPixels !== 'function') return { error: 'no readable graphics context' };
      if (!state_) return { error: 'no frame has been drawn yet' };
      render(state_, 0);
      const width = canvas.width, height = canvas.height;
      const px = Math.min(width - 1, Math.max(0, Math.round(x * (width - 1))));
      const py = Math.min(height - 1, Math.max(0, Math.round((1 - y) * (height - 1))));
      const pixel = new Uint8Array(4);
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
      return [...pixel];
    }
    /**
     * What the shader and the light rig actually hold, so "the sun is on" is answerable without a
     * screenshot. The numbers are the uniforms and lights, not the project record: a setting that
     * never reached the renderer shows up here as the old value.
     */
    function lightingReport() {
      return {
        mode: lighting.mode,
        exposure: renderer.toneMappingExposure,
        sun: { enabled: lighting.sun.enabled, intensity: lighting.sun.intensity,
          direction: [sunUniform.value.x, sunUniform.value.y, sunUniform.value.z] },
        ambient: { intensity: lighting.ambient.intensity, colour: ambientFill.value.toArray() },
        sky: { intensity: lighting.sky.intensity, colour: skyFill.value.toArray() },
        indirect: bounceFill.value,
        brush: brushFill.value,
        shadowLights: sunLights.length,
        // The spot shadow maps as the frame actually spent them: which slots own one, how many
        // occluders were drawn and what the pass cost. "Efficient" has to be a number.
        spotShadows: shadowMaps.map(map => ({ slot: map.caster?.slot ?? null, cone: map.caster?.settings?.cone ?? null,
          radius: map.caster?.settings?.radius ?? null })),
        spotShadowOccluders: shadowOccluders.size,
        spotShadowMs: Math.round(shadowMs * 100) / 100,
        spotShadowPasses: shadowPasses,
        spotShadowError: canvas.dataset.shadowError || null,
        // The dynamic-light budget as the frame actually spent it, so "only the nearest lamps are
        // drawn" is a number a test can read instead of a claim.
        lights: { authored: lightAuthored, drawn: activeLights.length, fading: lightFades.size,
          // The first slot exactly as the shader reads it, which is what a "the light is on"
          // claim stands on.
          slot0: { position: lightPositions[0].toArray(), colour: lightColors[0].toArray(),
            shape: lightShapes[0].toArray(), cone: lightCones[0].toArray(), edge: lightEdges[0].toArray() } },
      };
    }
    collectVirtualMeshBakePayload = virtualMeshBakePayload;
    return { render, dispose, scene, camera, renderer, rendererStatus, rendererLease, gpuDevice, gpuContext, virtualMeshBakePayload, setProject, setLighting, lightingReport, probePixel, boundsOfEntity,
      modelsReady: async () => { while (pendingModelLoads.size) await Promise.all([...pendingModelLoads]); },
      modelsLoading: () => pendingModelLoads.size,
      resources: () => ({ renderer, models: borrowedModels, images: borrowedImages,
        surfaces: new Set([...batchGeometryEntries.values()].map(entry => entry.geometry)) }),
      modelBoundsForAsset, modelPivotOffset: (id, anchor) => modelPivotForEntity(id, anchor, entityModelPivotOffset),
      modelScalePivotOffset: (id, anchor) => modelPivotForEntity(id, anchor, entityModelScalePivotOffset),
      handlePointerDown, updateScreenInteraction, closeWorldTerminal,
      /**
       * The look of one brush face: its texture or material, or — when it carries a shader or is
       * a water body — the surface built for it here. The editor's 3D view calls this too, so the
       * pool a mapper sees while drawing is drawn by the program the player will see it with.
       */
      brushSurface, referenceWaterFor, registerReferenceWater, invalidateReferenceWater,
      /**
       * The dials of a native water shader. `set` is what a slider writes while it is dragged — the
       * surface answers immediately — and `clear` is called once the number is committed.
       */
      setReferenceWaterDial, clearReferenceWaterDial, referenceWaterSettings,
      /**
       * Registers an object drawn with one of those surfaces. A shader that reads the screen needs
       * the background pass drawn, and the editor's own brush meshes are not in this renderer's
       * object list.
       */
      trackScreen,
      /**
       * Moves a water surface made outside this renderer — the editor's own brush meshes — with the
       * same clock and the same swells as the game's. It is wired to the mesh's own draw, so there
       * is nothing to register or forget.
       */
      animateWater(mesh) {
        const data = mesh?.geometry?.userData?.waterSurface;
        animateWaterSurface(mesh.geometry, engineWaterTime());
        return Boolean(data);
      },
      /**
       * The compiled effect of one shader, or null: its `uniforms` are `{ value }` boxes, which is
       * what lets a panel turn a dial and see the surface move without recompiling anything.
       */
      effectOf,
      /** Editor only: hide a ceiling once the camera is above it, so rooms open up. */
      ceilings(visible) { ceilingsHidden = !visible; },
      /** Every object drawn without artwork, one record each, for the placeholder log. */
      placeholderReport: () => [...placeholders.values()].map(({ entity, ...record }) => ({
        ...record, sector: sectorIndex.at(record.x, record.y)?.id ?? null })),
      /**
       * Where each sprite was actually drawn, after every layer offset. A screenshot shows that
       * something moved; these numbers say which way, and the layer transform is easy to get
       * backwards without noticing.
       */
      /** Where each brush was drawn, after its world-layer offset. Numeric, for automation. */
      brushPositions: () => [...brushLayerGroups.values()].map(group => ({ layer: group.userData.brushLayerId,
        x: Math.round(group.position.x * 100) / 100, y: Math.round(group.position.y * 100) / 100,
        z: Math.round(group.position.z * 100) / 100 })),
      spritePositions: () => [...sprites].map(([id, sprite]) => ({ id,
        x: Math.round(sprite.position.x * 100) / 100, y: Math.round(sprite.position.y * 100) / 100,
        z: Math.round(sprite.position.z * 100) / 100, opacity: Math.round((sprite.material.opacity ?? 1) * 100) / 100,
        visible: sprite.visible })).slice(0, 400),
      spriteReport: () => ({ player: { x: Math.round(state.player.x), y: Math.round(state.player.y),
        z: Math.round((state.player.z ?? 0) * 10) / 10, pitch: Math.round((state.player.pitch || 0) * 1000) / 1000 },
      sprites: report.slice(), withoutArtwork: withoutArtwork.slice(), hiddenWithoutArtwork: unrenderable.size,
      missingPictures: [...missingPictures] }),
      perf: () => ({ ...frameStats.summary(), slowFrame }) };
  } catch (error) {
    dispose();
    throw new Error(`Preview could not load: ${error.message}`, { cause: error });
  }
}
