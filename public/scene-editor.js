import * as THREE from '/vendor/three/three.module.js';
import { createPreview } from './render.js';
import { selectionAtTriangle } from '/shared/surface-batch.js';
import { batchBrushes } from '/shared/brush-batch.js';
import { layerTransform } from '/shared/world-tools.js';
import { materialDisplay, materialScale } from '/shared/materials.js';
import { snapBrushFaceUv } from '/shared/uv.js';
import { createRuntime, runtimeEntities } from '/shared/runtime.js';
import { newId } from '/shared/project.js';
import { containsPoint, sectorAt, sectorGeometry } from '/shared/sectors.js';
import { dragSelection, placeModelAtBase, volumeAxis } from '/shared/scene-edit.js';
import {
  addEntityWithModel, applyEntityModel, applyEntitySprite, applySurfaceAsset, describeSurfaceTarget,
  moveEntityToFloor, requireImageAsset, requireModelAsset, resolveWallSide, sectorTarget, snapValue,
  wallPartAt, wallTarget,
} from './editor-drop.js';
import { areaVolume, areaYaw, overlayVolumes } from '/shared/areas.js';
import { entityOrigin, facingArrowPose, hasModelFacing, modelPivotOffset, modelScalePivotOffset, playerStartPose } from '/shared/entity-visuals.js';
import { measureAssetBounds } from '/shared/model-forward.js';
import { placeSceneInstance, sceneIsEmpty } from '/shared/scenes.js';
import { layoutSelection, sceneInstanceOf, membersOf } from '/shared/entity-groups.js';
import { samplePath, sampleLengths, pointAlong, pathSignature as curveSignature } from '/shared/paths.js';
import {
  GIZMO_LENGTH, axisAmount, axisByKey, axisDirection, axisField, dragPlaneNormal, formDrag,
  rayPlaneHit, ringDegrees, ringDelta, rotationDetent, scaleFactorFromDrag, screenAngle,
} from '/shared/gizmo-math.js';
import { buildBrushFaceArrows, buildFaceArrows, buildGizmo, disposeHandles, handleKey, paintHandles } from './gizmo.js';
import { waterSurfaceData } from '/shared/water-surface.js';
import { geometryEdges, geometrySurfaceEdges, MAX_CUT_POINTS } from '/shared/geometry-cut.js';
import { wallFaceAnchor, wallFaceOutline } from '/shared/wall-openings.js';
import { brushGeometry, brushPolygons, brushPolygonTriangles, brushBounds, brushVertices, brushDragSelection, facePlane, facesOf } from '/shared/brushes.js';

const SELECT_COLOR = '#ffd34d', DROP_COLOR = '#7fe6ff';
/**
 * How many brushes get corner handles when nothing is selected.
 *
 * A hand-drawn map has a handful and every corner should be clickable; a compiled one has thousands
 * and dragging a corner means selecting the brush first. The cap keeps the second case finite.
 */
const VERTEX_HANDLE_BRUSHES = 64;

/** The player start's placeholder figure: a person drawn once on a small canvas, outlined so it reads on any floor. */
function playerIconTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 88; canvas.height = 120;
  const g = canvas.getContext('2d');
  const figure = () => {
    g.beginPath();
    g.arc(44, 20, 14, 0, Math.PI * 2);
    g.moveTo(22, 40); g.lineTo(66, 40); g.lineTo(76, 78); g.lineTo(64, 80); g.lineTo(58, 58);
    g.lineTo(58, 114); g.lineTo(47, 114); g.lineTo(44, 82); g.lineTo(41, 114); g.lineTo(30, 114);
    g.lineTo(30, 58); g.lineTo(24, 80); g.lineTo(12, 78); g.closePath();
  };
  g.lineJoin = 'round';
  figure(); g.lineWidth = 8; g.strokeStyle = 'rgba(20, 16, 4, .9)'; g.stroke();
  figure(); g.fillStyle = '#ffd34d'; g.fill();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}
/** How long a gizmo arm should be on screen, as a share of the viewport's shorter side. */
const GIZMO_ARM_FRACTION = .15;

/** The average colour of a texture's image, so a black model can be told from a dark one. */
function samplePixels(image) {
  if (!image || !(image.width > 0) || !(image.height > 0)) return null;
  try {
    const surface = document.createElement('canvas');
    surface.width = surface.height = 1;
    const context = surface.getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a];
  } catch { return null; }
}

export async function createSceneEditor(canvas, project, callbacks, pose) {
  globalThis.__builds = globalThis.__builds || [];
  globalThis.__builds.push(['editor', Date.now() % 100000]);
  const state = createRuntime(project);
  state.animations.clear();
  // The tweaks come in here: the models are decoded while this preview is created, which is long
  // before the caller applies any setting to it — so a texture budget set in Engine Settings has to
  // arrive with the call, not after it.
  // What the loader could not read is kept for the probe: the note is dropped rather than shown,
  // because a model short of a few pictures is still drawn and the view must not be interrupted.
  // Editing does not need the virtual mesh, and baking it for the view costs about a gigabyte of
  // renderer memory: the Engine Setting `virtualMeshInEditor` turns the preview of it on, and the
  // rest of the dials ride along so the bake respects them when it does run.
  const tweaks = callbacks.engineSettings?.() || {};
  // A model placed into a running scene lands in it; the editor is told so it can let go of the
  // bytes it no longer needs.
  const view = await createPreview(canvas, project, state, { editor: true, engineSettings: tweaks,
    virtualMeshSettings: { ...tweaks, virtualMeshEnabled: tweaks.virtualMeshInEditor === true },
    onMediaError: message => { canvas.dataset.mediaError = message; },
    onModelLoaded: id => callbacks.modelLoaded?.(id),
    onModelNeeded: () => callbacks.modelNeeded?.(),
    onModelLost: (id, message) => callbacks.modelLost?.(id, message) });
  const { scene, camera } = view;
  let sectors = sectorGeometry(project);
  let sectorById = new Map(sectors.map(sector => [sector.id, sector]));
  let wallById = new Map(project.map.walls.map(wall => [wall.id, wall]));
  let vertexById = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
  let entityById = new Map(project.map.entities.map(entity => [entity.id, entity]));
  const ray = new THREE.Raycaster(), pointer = new THREE.Vector2();
  // A route is drawn as a line, and a line has no width to hit: without a threshold the only
  // clickable part of a path would be its waypoint cubes.
  ray.params.Line.threshold = 12;
  const handles = new THREE.Group(), helperGroup = new THREE.Group(), vertexGroup = new THREE.Group();
  const brushGroup = new THREE.Group();
  brushGroup.name = 'TrenchBroom brushes';
  /**
   * One group per world layer inside `brushGroup`, so a layer's parallax moves its brushes as a
   * whole. A brush's faces are merged per material *and* layer (`batchBrushes`), so moving the group
   * is the whole job.
   */
  const brushLayerGroups = new Map();
  const brushGroupFor = layerId => {
    let group = brushLayerGroups.get(layerId);
    if (!group) {
      group = new THREE.Group();
      group.userData.brushLayerId = layerId;
      brushLayerGroups.set(layerId, group);
      brushGroup.add(group);
    }
    return group;
  };
  /** The offset each layer's brushes are drawn at, from the same arithmetic the game uses. */
  function applyBrushLayerOffsets() {
    if (!brushLayerGroups.size) return;
    const cam = { x: camera.position.x, y: camera.position.z, z: camera.position.y };
    for (const group of brushLayerGroups.values()) {
      const layer = (project.worldLayers || []).find(item => item.id === group.userData.brushLayerId);
      const look = layer ? layerTransform(layer, cam) : null;
      if (!look) {
        if (group.position.x || group.position.y || group.position.z) group.position.set(0, 0, 0);
        continue;
      }
      group.position.set(look.dx, look.dz, look.dy);
    }
  }
  // Form resizes a volume by its own faces, which live at the volume's edges rather than on the
  // object's origin, and are the volume's real size rather than a fixed screen size — so they are
  // not part of the scaled `handles` group.
  const faceGroup = new THREE.Group();
  faceGroup.visible = false;
  // One arrow standing on each face of the selected brush, so a mapper can see where the faces
  // are and which way each one moves. Kept apart from `faceGroup`, whose arrows are positioned by
  // the volume's own transform; a brush's faces are already in world space.
  const brushArrowGroup = new THREE.Group();
  brushArrowGroup.name = 'Brush face arrows';
  // Paths are drawn as their curve, not as their waypoints: the line a traveller follows is the
  // thing being authored, and the control points are what shape it.
  const pathGroup = new THREE.Group();
  // Where the routes are, so the pick radius for a line can follow the viewing distance.
  const pathCentre = new THREE.Vector3();
  scene.add(handles, helperGroup, vertexGroup, pathGroup, faceGroup, brushArrowGroup, brushGroup);
  for (const group of [handles, helperGroup, vertexGroup, pathGroup, faceGroup, brushArrowGroup]) {
    group.userData.waterRayExclude = true;
  }
  // A PBR material is a lit surface, so the view needs a light to show one: a soft sky fill and a
  // key that separates faces, the same pair the play view lights imported models with. Everything
  // else in this view is an unlit editor material and is unaffected.
  const pbrLights = new THREE.Group();
  pbrLights.name = 'Material lights';
  pbrLights.visible = Boolean((project.materials || []).length);
  const skyFill = new THREE.HemisphereLight('#e8f0ff', '#454c58', 1.1);
  const keyLight = new THREE.DirectionalLight('#fff3e2', 2.4);
  keyLight.position.set(.55, 1, .35).normalize().multiplyScalar(2048);
  pbrLights.add(skyFill, keyLight, keyLight.target);
  scene.add(pbrLights);
  /**
   * Corner handles live in their own group, and only for the brush being edited.
   *
   * The view used to keep one sphere per corner of every brush — a sphere per corner of a compiled
   * Quake map is a hundred thousand objects, which is why the 3D view of one never appeared.
   */
  const brushHandleGroup = new THREE.Group();
  scene.add(brushHandleGroup);
  const resources = [], keys = new Set(), listeners = [];
  const own = resource => { resources.push(resource); return resource; };
  let cutEdges = null, cutSignature = '';
  // At most 64 treads, with four horizontal edges and two risers each.
  const cutPositions = new Float32Array(64 * 6 * 2 * 3);
  const cutGeometry = own(new THREE.BufferGeometry());
  cutGeometry.setAttribute('position', new THREE.BufferAttribute(cutPositions, 3).setUsage(THREE.DynamicDrawUsage));
  cutGeometry.setDrawRange(0, 0);
  const cutLines = new THREE.LineSegments(cutGeometry, own(new THREE.LineBasicMaterial({ color: '#ff655b', depthTest: false })));
  cutLines.renderOrder = 215; cutLines.frustumCulled = false; cutLines.visible = false; scene.add(cutLines);
  const cutCornerPositions = new Float32Array(MAX_CUT_POINTS * 3);
  const cutCornerGeometry = own(new THREE.BufferGeometry());
  cutCornerGeometry.setAttribute('position', new THREE.BufferAttribute(cutCornerPositions, 3).setUsage(THREE.DynamicDrawUsage));
  cutCornerGeometry.setDrawRange(0, 0);
  const cutCorners = new THREE.Points(cutCornerGeometry, own(new THREE.PointsMaterial({
    color: '#ff655b', size: 6, sizeAttenuation: false, depthTest: false,
  })));
  cutCorners.renderOrder = 215; cutCorners.frustumCulled = false; scene.add(cutCorners);
  const cutMarker = new THREE.Mesh(own(new THREE.SphereGeometry(3, 10, 6)),
    own(new THREE.MeshBasicMaterial({ color: '#78e8f4', depthTest: false })));
  cutMarker.renderOrder = 216; cutMarker.visible = false; scene.add(cutMarker);

  function cutPoint(event) {
    let hit = worldHit();
    const rect = canvas.getBoundingClientRect(), cutState = callbacks.cut?.state();
    let plane = cutState?.plane;
    if (cutState?.mode === 'wall-shape') {
      const target = plane ? wallById.get(plane.wallId) : wallById.get(selectionOf(hit)?.kind === 'wall' ? selectionOf(hit).id : null);
      if (!target) return null;
      const a = vertexById.get(target.a), b = vertexById.get(target.b);
      if (!a || !b) return null;
      const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
      if (length < 1e-6) return null;
      const normal = new THREE.Vector3(-dy / length, 0, dx / length);
      const position = plane
        ? ray.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(normal, new THREE.Vector3(a.x, 0, a.y)), new THREE.Vector3())
        : hit.point;
      if (!position) return null;
      if (plane) {
        const screen = new THREE.Vector3(plane.x, plane.z, plane.y).project(camera);
        const distance = Math.hypot((screen.x + 1) * rect.width / 2 - (event.clientX - rect.left),
          (1 - screen.y) * rect.height / 2 - (event.clientY - rect.top));
        if (screen.z >= -1 && screen.z <= 1 && distance <= 12) return { ...plane, kind: 'close' };
      }
      const grid = event.altKey ? 0 : callbacks.cutGrid();
      const along = ((position.x - a.x) * dx + (position.z - a.y) * dy) / length;
      const t = snapValue(along, grid) / length;
      if (t < 0 || t > 1) return null;
      const direction = plane?.direction ?? (normal.dot(ray.ray.origin.clone().sub(new THREE.Vector3(a.x, 0, a.y))) >= 0 ? -1 : 1);
      return { x: a.x + dx * t, y: a.y + dy * t, z: snapValue(position.y, grid),
        t, wallId: target.id, direction, kind: 'grid' };
    }
    if (cutState?.mode === 'shape' && !plane) {
      // Props must not lift a surface outline off the floor beneath them.
      hit = ray.intersectObjects(pickables, true).find(value => {
        const selection = visibleThrough(value.object) && selectionOf(value);
        return selection && selection.kind !== 'entity';
      });
      const selection = selectionOf(hit), surface = cutState.surface;
      if (selection?.kind !== 'sector' || selection.surface !== `${surface}Height`) return null;
      const sector = sectorById.get(selection.id);
      plane = { sectorId: sector.id, surface, z: surface === 'ceiling' ? sector.ceilingHeight : sector.floorHeight };
    }
    const pointerX = event.clientX - rect.left, pointerY = event.clientY - rect.top;
    let vertex = null, edge = null;
    const closestRay = new THREE.Vector3(), closestSegment = new THREE.Vector3();
    const screenDistance = position => {
      const screen = position.clone().project(camera);
      if (screen.z < -1 || screen.z > 1) return Infinity;
      return Math.hypot((screen.x + 1) * rect.width / 2 - pointerX, (1 - screen.y) * rect.height / 2 - pointerY);
    };
    if (cutState?.plane && screenDistance(new THREE.Vector3(plane.x, plane.z, plane.y)) <= 12)
      return { ...plane, kind: 'close' };
    const candidate = (point, boundary, kind, vertexId) => {
      const position = new THREE.Vector3(point.x, point.z, point.y), distance = screenDistance(position);
      if (distance > 12) return;
      const depth = position.clone().sub(camera.position).dot(ray.ray.direction);
      if (depth < 0 || hit && depth > hit.distance + Math.max(4, hit.distance * .015)) return;
      const value = { x: point.x, y: point.y, z: point.z, wallId: boundary.wallId, sectorId: boundary.sectorId,
        surface: boundary.surface, kind, ...(vertexId ? { vertexId } : {}), distance, depth };
      if (kind === 'vertex') {
        if (!vertex || distance < vertex.distance - .5 || Math.abs(distance - vertex.distance) <= .5 && depth < vertex.depth) vertex = value;
      } else if (!edge || distance < edge.distance - .5 || Math.abs(distance - edge.distance) <= .5 && depth < edge.depth) edge = value;
    };
    cutEdges ||= geometryEdges(project, { ceilings: true });
    const boundaries = plane ? geometrySurfaceEdges(sectorById.get(plane.sectorId), plane.surface) : cutEdges;
    for (const boundary of boundaries) {
      if (boundary.surface === 'ceiling' && !ceilingDrawn(boundary.sectorId)) continue;
      candidate(boundary.a, boundary, 'vertex', boundary.a.id); candidate(boundary.b, boundary, 'vertex', boundary.b.id);
      const a = new THREE.Vector3(boundary.a.x, boundary.a.z, boundary.a.y), b = new THREE.Vector3(boundary.b.x, boundary.b.z, boundary.b.y);
      ray.ray.distanceSqToSegment(a, b, closestRay, closestSegment);
      candidate({ x: closestSegment.x, y: closestSegment.z, z: closestSegment.y }, boundary, 'edge');
    }
    if (vertex || edge) return vertex || edge;
    const point = plane ? planePoint(plane.z) : hit?.point || planePoint(0);
    if (!point) return null;
    const x = snapValue(point.x, callbacks.grid()), y = snapValue(point.z, callbacks.grid());
    if (plane && !containsPoint(sectorById.get(plane.sectorId).rings, x, y)) return null;
    return { x, y, z: point.y, kind: 'grid', ...(plane ? { sectorId: plane.sectorId, surface: plane.surface } : {}) };
  }
  function meshKnifePoint(event) {
    const state = callbacks.meshKnife?.state();
    if (!state) return null;
    const hit = worldHit();
    const source = hit?.object.userData.selectionRanges
      ? selectionAtTriangle(hit.object.userData.selectionRanges, hit.faceIndex) : parentSelection(hit?.object);
    const faceIndex = source?.id === state.brushId ? hit?.object.userData.brushFace ?? source?.face : state.face;
    const brush = project.map.brushes.find(item => item.id === state.brushId);
    const geometry = brush && brushGeometry(brush);
    const face = geometry?.faces.find(item => item.index === faceIndex);
    if (!face) return null;
    const rect = canvas.getBoundingClientRect();
    const screenDistance = point => {
      const screen = point.clone().project(camera);
      if (screen.z < -1 || screen.z > 1) return Infinity;
      return Math.hypot(rect.left + (screen.x + 1) * rect.width / 2 - event.clientX,
        rect.top + (1 - screen.y) * rect.height / 2 - event.clientY);
    };
    const visible = point => {
      const depth = point.clone().sub(camera.position).dot(ray.ray.direction);
      return depth >= 0 && (!hit || depth <= hit.distance + Math.max(4, hit.distance * .015));
    };
    const convert = point => ({ x: point.x, y: point.z, z: point.y });
    const indexesOf = item => brush.mesh ? brush.mesh.polygons[item.index] : item.points.map(point =>
      geometry.vertices.findIndex(vertex => vertex.every((value, axis) => Math.abs(value - point[axis]) < 1e-4)));
    const faceIndexes = indexesOf(face);
    const incidentVertex = vertex => geometry.faces.filter(item => indexesOf(item).includes(vertex)).map(item => item.index);
    const incidentEdge = (a, b) => geometry.faces.filter(item => {
      const indexes = indexesOf(item);
      return indexes.some((vertex, index) => {
        const next = indexes[(index + 1) % indexes.length];
        return vertex === a && next === b || vertex === b && next === a;
      });
    }).map(item => item.index);
    const first = state.points[0];
    if (first && state.points.length >= 3) {
      const point = new THREE.Vector3(first.x, first.z, first.y);
      if (visible(point) && screenDistance(point) <= 12) return { ...first, kind: 'close' };
    }
    let nearest = null;
    for (const [index, point] of face.points.entries()) {
      const candidate = new THREE.Vector3(point[0], point[2], point[1]), distance = screenDistance(candidate);
      if (visible(candidate) && distance <= 12 && (!nearest || distance < nearest.distance))
        nearest = { point: candidate, distance, faces: incidentVertex(faceIndexes[index]) };
    }
    if (nearest) return { ...convert(nearest.point), kind: 'vertex', face: faceIndex, faces: nearest.faces };
    for (let i = 0; i < face.points.length; i++) {
      const a = face.points[i], b = face.points[(i + 1) % face.points.length];
      const start = new THREE.Vector3(a[0], a[2], a[1]), end = new THREE.Vector3(b[0], b[2], b[1]);
      const onRay = new THREE.Vector3(), onEdge = new THREE.Vector3();
      ray.ray.distanceSqToSegment(start, end, onRay, onEdge);
      if (event.shiftKey) {
        const fraction = Math.round(start.distanceTo(onEdge) / start.distanceTo(end) * 4) / 4;
        onEdge.lerpVectors(start, end, fraction);
      }
      const distance = screenDistance(onEdge);
      if (visible(onEdge) && distance <= 12 && (!nearest || distance < nearest.distance))
        nearest = { point: onEdge, distance, faces: incidentEdge(faceIndexes[i], faceIndexes[(i + 1) % faceIndexes.length]) };
    }
    if (nearest) return { ...convert(nearest.point), kind: 'edge', face: faceIndex, faces: nearest.faces };
    if (source?.id !== state.brushId) return null;
    if (event.shiftKey) {
      const center = new THREE.Vector3();
      for (const point of face.points) center.add(new THREE.Vector3(point[0], point[2], point[1]));
      center.multiplyScalar(1 / face.points.length);
      if (screenDistance(center) <= 12) return { ...convert(center), kind: 'center', face: faceIndex, faces: [faceIndex] };
    }
    if (event.ctrlKey || event.metaKey) {
      const sourceFace = facesOf(brush)[faceIndex];
      const material = (project.materials || []).find(item => item.id === sourceFace.material);
      const texture = material ? materialDisplay(material, { editor: true }).baseColor : sourceFace.texture;
      const asset = (project.assets || []).find(item => item.id === texture);
      const point = [hit.point.x, hit.point.z, hit.point.y];
      try {
        if (!asset?.width || !asset?.height) throw new Error('Pixel snapping needs a texture with known dimensions');
        const snapped = snapBrushFaceUv(sourceFace, face.plane.normal, point, asset.width, asset.height,
          material ? materialScale(material) : { u: 1, v: 1 });
        return { x: snapped[0], y: snapped[1], z: snapped[2], kind: 'pixel', face: faceIndex, faces: [faceIndex] };
      } catch (error) {
        return { ...convert(hit.point), kind: 'invalid', face: faceIndex, faces: [faceIndex], error: error.message };
      }
    }
    return { ...convert(hit.point), kind: 'free', face: faceIndex, faces: [faceIndex] };
  }
  function updateCutPreview() {
    const preview = callbacks.tool() === 'cut' ? callbacks.cut?.preview()
      : callbacks.tool() === 'mesh-knife' ? callbacks.meshKnife?.preview() : null;
    cutLines.visible = Boolean(preview?.segments.length); cutMarker.visible = Boolean(preview?.point);
    cutLines.material.color.set(preview?.selected ? SELECT_COLOR : '#ff655b');
    cutCorners.material.color.set(preview?.selected ? SELECT_COLOR : '#ff655b');
    const signature = JSON.stringify(preview);
    if (signature !== cutSignature) {
      cutSignature = signature;
      let offset = 0;
      for (const segment of preview?.segments || []) for (const point of segment) {
        cutPositions[offset++] = point.x; cutPositions[offset++] = (point.z || 0) + .5; cutPositions[offset++] = point.y;
      }
      cutGeometry.attributes.position.needsUpdate = true;
      cutGeometry.setDrawRange(0, offset / 3);
      let corner = 0;
      for (const point of preview?.points || []) {
        cutCornerPositions[corner++] = point.x; cutCornerPositions[corner++] = point.z + .5; cutCornerPositions[corner++] = point.y;
      }
      cutCornerGeometry.attributes.position.needsUpdate = true; cutCornerGeometry.setDrawRange(0, corner / 3);
    }
    if (preview?.point) {
      cutMarker.position.set(preview.point.x, preview.point.z || 0, preview.point.y);
      cutMarker.scale.setScalar(Math.max(.5, camera.position.distanceTo(cutMarker.position) / Math.max(1, canvas.clientHeight)));
      cutMarker.material.color.set(callbacks.tool() === 'mesh-knife'
        ? preview.point.kind === 'invalid' ? '#ff655b'
          : ['vertex', 'edge', 'close', 'pixel'].includes(preview.point.kind) ? '#65ee86' : '#78aaff'
        : ['vertex', 'close'].includes(preview.point.kind) ? '#78e8f4' : preview.point.kind === 'edge' ? '#ffd34d' : '#ffffff');
    }
    canvas.dataset.cutSnap = preview?.point?.kind || '';
    canvas.dataset.cutSnapAt = preview?.point ? `${preview.point.x},${preview.point.y},${preview.point.z}` : '';
    canvas.dataset.cutSegments = String(preview?.segments.length || 0);
  }

  const roomPositions = new Float32Array(15);
  const roomGeometry = own(new THREE.BufferGeometry());
  roomGeometry.setAttribute('position', new THREE.BufferAttribute(roomPositions, 3));
  const roomMaterial = own(new THREE.LineBasicMaterial({ color: '#8ce0a6', depthTest: false }));
  const roomOutline = new THREE.Line(roomGeometry, roomMaterial);
  roomOutline.renderOrder = 200; roomOutline.visible = false; roomOutline.frustumCulled = false; scene.add(roomOutline);

  // The selection outline is the shape of the thing selected, drawn as segments in its own space:
  // the volume of an object, the face of a wall, the boundary of a room. It used to be a unit box
  // scaled over the selection's bounds, which is the same shape only for objects — a diagonal wall
  // got a box the size of the room, and a room with a bay in it got a box that covered the bay.
  const outlineGeometry = own(new THREE.BufferGeometry());
  const selectionOutline = new THREE.LineSegments(outlineGeometry, own(new THREE.LineBasicMaterial({
    color: SELECT_COLOR, depthTest: false, transparent: true, opacity: .95,
  })));
  selectionOutline.renderOrder = 205; selectionOutline.visible = false; selectionOutline.frustumCulled = false;
  helperGroup.add(selectionOutline);
  // The rest of a multi-selection, outlined as brightly as the primary: a faint box is no use at
  // telling a mapper what a group, a copy or a delete is about to act on, and the arrows already
  // say which one of them is in hand.
  const groupOutlineGeometry = own(new THREE.BufferGeometry());
  const groupOutline = new THREE.LineSegments(groupOutlineGeometry, own(new THREE.LineBasicMaterial({
    color: SELECT_COLOR, depthTest: false,
  })));
  groupOutline.renderOrder = 204; groupOutline.visible = false; groupOutline.frustumCulled = false;
  helperGroup.add(groupOutline);
  // A box around a monster is a handful of pixels when the view is zoomed out, which is exactly
  // when a mapper needs to see what a group or a delete will act on — so each member of the set
  // also gets a marker that keeps a constant size on screen, like a waypoint's.
  const groupMarkerGeometry = own(new THREE.BoxGeometry(6, 6, 6));
  const groupMarkerMaterial = own(new THREE.MeshBasicMaterial({ color: SELECT_COLOR, depthTest: false }));
  const groupMarkers = new THREE.Group();
  groupMarkers.visible = false; groupMarkers.renderOrder = 209;
  helperGroup.add(groupMarkers);
  const dropBoxGeometry = own(new THREE.EdgesGeometry(own(new THREE.BoxGeometry(1, 1, 1))));
  const dropOutline = new THREE.LineSegments(dropBoxGeometry, own(new THREE.LineBasicMaterial({ color: DROP_COLOR, depthTest: false })));
  dropOutline.renderOrder = 206; dropOutline.visible = false; dropOutline.frustumCulled = false;
  helperGroup.add(dropOutline);
  const dropMarker = new THREE.Mesh(own(new THREE.BoxGeometry(10, 10, 10)),
    own(new THREE.MeshBasicMaterial({ color: DROP_COLOR, depthTest: false, transparent: true, opacity: .85 })));
  dropMarker.renderOrder = 206; dropMarker.visible = false; dropMarker.frustumCulled = false;
  helperGroup.add(dropMarker);

  // The player start is where the level begins and which way the player looks is part of the map —
  // but the start has no artwork to face, so nothing showed it. A flat arrow at its feet points the
  // way it will face, at a constant size on screen so it reads at any zoom.
  const playerMarker = new THREE.Group();
  // An arrow lying flat on the floor, in the scene's own plane (x, z), so setting the heading is
  // one turn of the group: `rotation.y = -angle` is the same convention the models use.
  const playerArrowShape = own(new THREE.BufferGeometry());
  playerArrowShape.setAttribute('position', new THREE.Float32BufferAttribute([
    24, 0, 0, 15, 0, 6, 15, 0, -6,
  ], 3));
  const playerArrow = new THREE.Mesh(playerArrowShape, own(new THREE.MeshBasicMaterial({
    color: '#ffd34d', depthTest: false, transparent: true, opacity: .95, side: THREE.DoubleSide,
  })));
  playerArrow.renderOrder = 208;
  const playerStemGeometry = own(new THREE.BufferGeometry());
  playerStemGeometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 24, 0, 0], 3));
  const playerStem = new THREE.Line(playerStemGeometry, own(new THREE.LineBasicMaterial({ color: '#ffd34d', depthTest: false })));
  playerStem.renderOrder = 208;
  playerMarker.add(playerStem, playerArrow);
  playerMarker.renderOrder = 208;
  playerMarker.visible = false;
  helperGroup.add(playerMarker);
  // Godot draws an icon for a node that has no artwork of its own; the player start is that node
  // here. A figure standing on the start, facing the camera at a constant size and drawn over the
  // level, is what can be clicked when the start's sprite is missing, tiny or inside a model.
  const playerIcon = new THREE.Mesh(own(new THREE.PlaneGeometry(22, 30).translate(0, 15, 0)),
    own(new THREE.MeshBasicMaterial({ map: own(playerIconTexture()), transparent: true, depthTest: false, depthWrite: false })));
  playerIcon.renderOrder = 209;
  playerIcon.visible = false;
  playerIcon.frustumCulled = false;
  helperGroup.add(playerIcon);

  // A model that declared its facing gets the same arrow, in its own colour: the arrow is the
  // direction the nose follows, so an author can see whether the body lines up with it — which is
  // exactly the check that tells them the facing value is right. One marker per faced model, made
  // when it is first needed: the declaration is opt-in, so there are only ever a few.
  const facingMarkers = [];
  function facingMarkerAt(index) {
    if (facingMarkers[index]) return facingMarkers[index];
    const marker = playerMarker.clone();
    marker.traverse(node => {
      if (node.material && node.material.color) node.material = node.material.clone();
      if (node.material?.color) node.material.color.set('#ff9d5c');
    });
    marker.visible = false;
    helperGroup.add(marker);
    facingMarkers[index] = marker;
    return marker;
  }

  // Interaction areas and colliders are wireframes over the world: they show what a
  // "player entered area" event and the physics body actually cover.
  const overlayGroup = new THREE.Group();
  overlayGroup.renderOrder = 204; overlayGroup.frustumCulled = false;
  helperGroup.add(overlayGroup);
  const overlayColours = { area: '#ffb45c', areaSelected: '#ffe6a8', physicsFixed: '#8fa6ff', physicsDynamic: '#7fe6a0',
    physicsKinematic: '#d6b3ff', sensor: '#79d7ff', player: '#ffd34d' };
  const overlayMaterials = new Map();
  function overlayMaterial(colour) {
    let material = overlayMaterials.get(colour);
    if (!material) {
      material = own(new THREE.LineBasicMaterial({ color: colour, depthTest: true, transparent: true, opacity: .9 }));
      overlayMaterials.set(colour, material);
    }
    return material;
  }
  let showAreas = false, showPhysics = false, overlaySignature = '';
  function rebuildOverlays() {
    for (const child of [...overlayGroup.children]) {
      overlayGroup.remove(child);
      if (child.userData.temporary && child.geometry) child.geometry.dispose();
    }
    if (!showAreas && !showPhysics) { overlaySignature = ''; canvas.dataset.overlayShapes = '0'; return; }
    const plans = overlayVolumes(project.map.entities, { areas: showAreas, physics: showPhysics, player: showPhysics },
      entity => sectorAt(sectors, entity.x, entity.y)?.floorHeight ?? 0, selected?.kind === 'entity' ? selected.id : null);
    for (const plan of plans) {
      const colour = plan.kind === 'area' ? (plan.selected ? overlayColours.areaSelected : overlayColours.area)
        : plan.kind === 'player' ? overlayColours.player
        : plan.sensor ? overlayColours.sensor : overlayColours[`physics${plan.body[0].toUpperCase()}${plan.body.slice(1)}`] || overlayColours.physicsFixed;
      const size = [plan.half.width * 2, plan.half.height * 2, plan.half.depth * 2];
      let geometry;
      if (plan.shape === 'box') geometry = new THREE.BoxGeometry(size[0], size[1], size[2]);
      else if (plan.shape === 'sphere') geometry = new THREE.SphereGeometry(plan.radius, 12, 8);
      else geometry = new THREE.CapsuleGeometry(plan.radius, Math.max(.01, size[1] - plan.radius * 2), 4, 10);
      const lines = new THREE.LineSegments(new THREE.EdgesGeometry(geometry), overlayMaterial(colour));
      geometry.dispose();
      lines.userData.temporary = true;
      // Map space is (x, y) with z up; the scene draws it as (x, height, y).
      lines.position.set(plan.center.x, plan.center.z, plan.center.y);
      lines.rotation.y = areaYaw(plan);
      lines.renderOrder = 204; lines.frustumCulled = false;
      overlayGroup.add(lines);
    }
    canvas.dataset.overlayShapes = String(plans.length);
  }
  function overlayKey() {
    if (!showAreas && !showPhysics) return '';
    const selectedId = selected?.kind === 'entity' ? selected.id : '';
    return `${showAreas}/${showPhysics}/${selectedId}/` + project.map.entities.map(entity =>
      `${entity.id}:${entity.x},${entity.y},${entity.z ?? ''},${entity.elevation || 0},${entity.angle || 0}:${entity.area ? `${entity.area.shape}/${entity.area.width}/${entity.area.height}/${entity.area.depth}/${entity.area.radius}` : ''}:${entity.physics && entity.physics.body !== 'none' ? `${entity.physics.body}/${entity.physics.shape}/${entity.physics.width}/${entity.physics.height}/${entity.physics.depth}/${entity.physics.radius}` : ''}`
    ).join('|');
  }
  // One curve per path, rebuilt whenever the layout changes. The line is what the mapper
  // shapes; the small cubes are the waypoints that shape it.
  const PATH_COLOR = '#b18cff', PATH_SELECTED = '#ffffff';
  const pathLineMaterial = own(new THREE.LineBasicMaterial({ color: PATH_COLOR, depthTest: false, transparent: true, opacity: .95 }));
  const pathLineSelectedMaterial = own(new THREE.LineBasicMaterial({ color: PATH_SELECTED, depthTest: false }));
  const pathPointGeometry = own(new THREE.BoxGeometry(6, 6, 6));
  const pathPointMaterial = own(new THREE.MeshBasicMaterial({ color: PATH_COLOR, depthTest: false }));
  const pathPointSelectedMaterial = own(new THREE.MeshBasicMaterial({ color: PATH_SELECTED, depthTest: false }));
  let pathSignature = '';
  /** A path's own update key: any change to a waypoint or its curvature invalidates it. */
  function pathsSignature() {
    return (project.paths || []).map(path => `${path.id}:${curveSignature(path)}:` +
      path.points.map(point => point.id).join(';')).join('|') +
      `#${selected?.kind === 'pathPoint' || selected?.kind === 'path' ? `${selected.kind}:${selected.id}` : ''}`;
  }
  /**
   * Rebuilds the drawn paths.
   *
   * Sampled at the same density the engine uses for travel, so what the editor shows is what a
   * walker will follow. Points are drawn in map space (x, height, y) to match the world, and the
   * overlay ignores depth so a path inside a wall is still visible while it is being authored.
   */
  function rebuildPaths() {
    const signature = pathsSignature();
    if (signature === pathSignature) return;
    pathSignature = signature;
    for (const child of [...pathGroup.children]) {
      pathGroup.remove(child);
      if (child.geometry && child.geometry !== pathPointGeometry) child.geometry.dispose();
    }
    for (const path of project.paths || []) {
      const samples = samplePath(path);
      if (samples.length > 1) {
        const positions = new Float32Array(samples.length * 3);
        samples.forEach((sample, index) => {
          positions[index * 3] = sample.x; positions[index * 3 + 1] = sample.z || 0; positions[index * 3 + 2] = sample.y;
        });
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        const line = new THREE.Line(geometry, selected?.kind === 'path' && selected.id === path.id ? pathLineSelectedMaterial : pathLineMaterial);
        line.renderOrder = 207; line.frustumCulled = false;
        line.userData.selection = { kind: 'path', id: path.id };
        pathGroup.add(line);
      }
      for (const point of path.points) {
        const isSelected = selected?.kind === 'pathPoint' && selected.id === point.id && selected.pathId === path.id;
        const marker = new THREE.Mesh(pathPointGeometry, isSelected ? pathPointSelectedMaterial : pathPointMaterial);
        marker.position.set(point.x, point.z || 0, point.y);
        marker.renderOrder = 208; marker.frustumCulled = false;
        marker.userData.selection = { kind: 'pathPoint', id: point.id, pathId: path.id };
        marker.userData.pathPoint = true;
        pathGroup.add(marker);
      }
    }
    pathGroup.visible = (project.paths || []).length > 0;
    const points = (project.paths || []).flatMap(path => path.points);
    if (points.length) {
      pathCentre.set(points.reduce((sum, point) => sum + point.x, 0) / points.length,
        points.reduce((sum, point) => sum + (point.z || 0), 0) / points.length,
        points.reduce((sum, point) => sum + point.y, 0) / points.length);
    }
    canvas.dataset.paths = String((project.paths || []).length);
    canvas.dataset.pathPoints = String((project.paths || []).reduce((total, path) => total + path.points.length, 0));
  }

  const vertexGeometry = own(new THREE.SphereGeometry(4, 8, 6));
  const vertexMaterial = own(new THREE.MeshBasicMaterial({ color: '#ffe89a', depthTest: false }));
  const vertexMarkers = [0, 1].map(() => {
    const marker = new THREE.Mesh(vertexGeometry, vertexMaterial);
    marker.renderOrder = 210; marker.visible = false; marker.frustumCulled = false;
    vertexGroup.add(marker);
    return marker;
  });

  let selected = null, action = null, speed = pose?.speed || 320, yaw = pose?.yaw ?? 0, pitch = pose?.pitch ?? -.65;
  let mode = 'move', showCeilings = false, ceilingTimer = 0;
  // Whether the selection is a volume (a zone, or an object with an interaction area), which is
  // what makes Form and volume scaling mean something.
  let hasVolume = false;
  // What the gizmo is currently showing, so a live drag's re-select does not rebuild it every
  // frame: the mode and the axes are the whole of it.
  let handleAxes = [], handleSignature = '', faceSignature = '', hoverAxis = null;
  let vertexHeights = new Map();
  let pickables = [];
  function collectVertexHeights() {
    const heights = new Map();
    for (const wall of project.map.walls) for (const side of [wall.right, wall.left]) {
      const floor = sectorById.get(side?.sectorId)?.floorHeight;
      if (floor === undefined) continue;
      for (const id of [wall.a, wall.b]) heights.set(id, Math.min(heights.get(id) ?? Infinity, floor));
    }
    return heights;
  }
  function collectSceneHandles() {
    pickables = [];
    for (const child of scene.children) {
      if (child === handles || child === faceGroup || child === brushArrowGroup || child === helperGroup || child === vertexGroup || child === roomOutline || child === pathGroup) continue;
      child.traverse(object => {
        // The static world is drawn from merged buffers, so a world mesh names the wall
        // or sector it belongs to per triangle instead of holding one selection itself.
        if (!object.userData.selection && !object.userData.selectionRanges?.length) return;
        // Corner handles are only clickable in corner mode, like TrenchBroom's vertex tool.
        if (object.userData.brushVertex && (callbacks.brushMode?.() || 'object') !== 'vertex') return;
        pickables.push(object);
      });
    }
  }
  // TrenchBroom's default material for a brush that has no texture yet: white with a light
  // checker and a unit grid, so a face with no artwork still reads as a surface and its scale
  // is visible.
  const brushFill = (() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff'; context.fillRect(0, 0, 64, 64);
    context.fillStyle = '#e6e6e6';
    context.fillRect(0, 0, 32, 32); context.fillRect(32, 32, 32, 32);
    context.strokeStyle = '#d0d0d0'; context.lineWidth = 1;
    context.strokeRect(.5, .5, 63, 63);
    const texture = new THREE.CanvasTexture(canvas);
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  })();
  const brushFillMaterial = new THREE.MeshBasicMaterial({ map: brushFill, color: '#ffffff', side: THREE.DoubleSide });
  const brushFaceMaterial = new THREE.MeshBasicMaterial({ color: '#ffe08a', side: THREE.DoubleSide,
    transparent: true, opacity: .55, depthTest: false });
  const selectedFaceEdgeMaterial = new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false });
  /**
   * The selected face, painted on top: a merged mesh holds every face of a material, so one face
   * cannot swap its material any more.
   *
   * It exists only while there is a face to paint. A mesh with an empty geometry looks harmless and
   * is not: three's `compileAsync`, which is how this view compiles every pipeline before the first
   * frame, walks the scene with visibility forced on, and an empty mesh in that walk never finishes.
   */
  let brushHighlight = null;
  const hideBrushHighlight = () => {
    canvas.dataset.brushSelectedFaces = '0';
    if (!brushHighlight) return;
    scene.remove(brushHighlight);
    brushHighlight.traverse(object => object.geometry?.dispose());
    brushHighlight = null;
  };
  const brushEdgeMaterial = new THREE.LineBasicMaterial({ color: '#3c3c3c', transparent: true, opacity: .85 });
  // One sphere and one material for every corner of every brush: a drag rebuilds this list many
  // times a second, and a fresh sphere per corner per rebuild is how a brush editor exhausts the
  // window's memory.
  const brushCornerGeometry = new THREE.SphereGeometry(2.4, 8, 6);
  const brushCornerMaterial = new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false });
  const brushCornerIdleMaterial = new THREE.MeshBasicMaterial({ color: '#888888', depthTest: false });
  const brushEditEdgeMaterial = new THREE.LineBasicMaterial({ color: '#a0a0a0', depthTest: false });
  let brushEditEdges = [], brushEditEdgeLines = null;
  const brushMaterials = new Map();
  /**
   * Per-rebuild disposable resources. Everything a rebuild allocates goes in here and is freed by
   * the next rebuild — these are GPU buffers, so leaving them to the garbage collector is not
   * enough.
   */
  let brushResources = [];
  let brushSignature = '';
  /** The brush meshes whose surface rides the water, animated once a frame. */
  let waterMeshes = [];

  const brushTextures = new Map();
  function brushTexture(assetId, { color = true } = {}) {
    const key = `${assetId}/${color}`;
    if (brushTextures.has(key)) return brushTextures.get(key);
    const asset = (project.assets || []).find(item => item.id === assetId);
    if (!asset?.src) return null;
    const texture = new THREE.TextureLoader().load(asset.src);
    // A normal or roughness map is data: decoding it as sRGB shifts every lit surface, and a
    // nearest-neighbour filter turns the surface into a mosaic.
    texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.magFilter = texture.minFilter = color ? THREE.NearestFilter : THREE.LinearFilter;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    brushTextures.set(key, texture);
    return texture;
  }
  /**
   * A PBR material, as the 3D view draws it.
   *
   * The editor shows the material's *preview* maps — the downscaled copies — so a 2K material does
   * not cost 2K of texture memory on every brush face while it is being designed. The baking step
   * is what puts the resolution the creator chose into the project.
   */
  function brushMaterialFor(materialId) {
    const record = (project.materials || []).find(item => item.id === materialId);
    if (!record) return brushFillMaterial;
    const display = materialDisplay(record, { editor: true });
    const base = display.baseColor && brushTexture(display.baseColor);
    if (!base) return brushFillMaterial;
    const scale = materialScale(record);
    for (const texture of [base, brushTexture(display.normal, { color: false }),
      brushTexture(display.roughness, { color: false }), brushTexture(display.metallic, { color: false })]) {
      if (texture) texture.repeat.set(scale.u, scale.v);
    }
    const material = new THREE.MeshStandardMaterial({
      map: base,
      normalMap: brushTexture(display.normal, { color: false }),
      roughnessMap: brushTexture(display.roughness, { color: false }),
      metalnessMap: brushTexture(display.metallic, { color: false }),
      roughness: display.roughness ? 1 : .7,
      metalness: display.metallic ? 1 : 0,
      side: THREE.DoubleSide,
    });
    brushMaterials.set(`material:${record.id}`, material);
    return material;
  }
  function brushTextureFor(key) {
    if (!key) return brushFillMaterial;
    if (brushMaterials.has(key)) return brushMaterials.get(key);
    if (key.startsWith('material:')) return brushMaterialFor(key.slice('material:'.length));
    const texture = brushTexture(key);
    if (!texture) return brushFillMaterial;
    const material = new THREE.MeshBasicMaterial({ map: texture, side: THREE.DoubleSide });
    brushMaterials.set(key, material);
    return material;
  }
  /**
   * Triangulates one face as a fan and gives it planar UVs along its own axes, so a texture on
   * a slanted face does not stretch and the white filler tiles at a readable world scale.
   */
  /**
   * The corners of the brush being edited, as spheres.
   *
   * Handles exist for the selection only. A compiled map has thousands of brushes and a sphere per
   * corner of all of them was a hundred thousand objects, each a draw call — the 3D view of an
   * imported Quake map never finished its first frame. When nothing is selected the first few
   * brushes get handles, which is what a hand-drawn map needs and a compiled one does not.
   */
  /**
   * An arrow on every face of the selected brush, while the face tool is the one in hand.
   *
   * Face mode let a mapper drag a face along its normal without ever showing them a face: the only
   * sign of where the planes were was the shape of the mesh, and on a flat-shaded volume seen end
   * on there is nothing to see at all. The arrows are the affordance the corner spheres already
   * were for the corner tool.
   */
  function syncBrushFaceArrows() {
    disposeHandles([...brushArrowGroup.children]);
    brushArrowGroup.clear();
    if ((callbacks.brushMode?.() || 'object') !== 'face') { canvas.dataset.brushFaceArrows = '0'; return; }
    const brush = selected?.kind === 'brush' || selected?.kind === 'brushFace'
      ? (project.map.brushes || []).find(item => item.id === selected.id) : null;
    if (!brush) { canvas.dataset.brushFaceArrows = '0'; return; }
    let faces = [];
    try { faces = brushGeometry(brush).faces.filter(face => face.points.length >= 3); } catch { faces = []; }
    // Twelve faces is already a prism with an arrow on every side of it; a compiled brush with
    // more is not something a mapper is dragging a face of by hand, and the arrows would bury it.
    for (const mesh of buildBrushFaceArrows(faces.slice(0, 32))) brushArrowGroup.add(mesh);
    canvas.dataset.brushFaceArrows = String(brushArrowGroup.children.length / 3);
  }
  function rebuildBrushHandles() {
    for (const child of [...brushHandleGroup.children]) brushHandleGroup.remove(child);
    if (brushEditEdgeLines) {
      scene.remove(brushEditEdgeLines);
      brushEditEdgeLines.geometry.dispose();
      brushEditEdgeLines = null;
    }
    brushEditEdges = [];
    syncBrushFaceArrows();
    canvas.dataset.brushSelectedVertices = '0';
    const componentMode = callbacks.brushMode?.() || 'object';
    if (componentMode !== 'vertex' && componentMode !== 'edge') return;
    const brushes = project.map.brushes || [];
    const wanted = ['brush', 'brushFace', 'brushVertex', 'brushEdge'].includes(selected?.kind)
      ? new Set([selected.id, ...(selected.group || []), ...(selected.componentScope || [])]) : null;
    const list = wanted ? brushes.filter(brush => wanted.has(brush.id))
      : brushes.filter(brush => brush.visible !== false).slice(0, VERTEX_HANDLE_BRUSHES);
    if (componentMode === 'edge') {
      const positions = [];
      for (const brush of list.filter(item => item.visible !== false)) {
        brushGeometry(brush).edges.forEach((edge, index) => {
          const points = edge.map(point => new THREE.Vector3(point[0], point[2], point[1]));
          brushEditEdges.push({ id: brush.id, index, points });
          for (const point of points) positions.push(...point.toArray());
        });
      }
      if (positions.length) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        brushEditEdgeLines = new THREE.LineSegments(geometry, brushEditEdgeMaterial);
        brushEditEdgeLines.renderOrder = 219;
        brushEditEdgeLines.frustumCulled = false;
        scene.add(brushEditEdgeLines);
      }
      return;
    }
    const chosen = new Set((selected?.selectedVertices || []).map(vertex => `${vertex.brushId}:${vertex.vertexIndex}`));
    let highlighted = 0;
    for (const brush of list) {
      let vertices = [];
      try { vertices = brushVertices(brush); } catch { vertices = []; }
      for (const [index, vertex] of vertices.entries()) {
        const isSelected = chosen.has(`${brush.id}:${index}`);
        if (isSelected) highlighted++;
        const marker = new THREE.Mesh(brushCornerGeometry, isSelected ? brushCornerMaterial : brushCornerIdleMaterial);
        marker.position.set(vertex[0], vertex[2], vertex[1]);
        marker.renderOrder = 220;
        marker.userData.selection = { kind: 'brushVertex', id: brush.id, index };
        marker.userData.brushVertex = true;
        brushHandleGroup.add(marker);
      }
    }
    canvas.dataset.brushSelectedVertices = String(highlighted);
  }
  /**
   * A cheap fingerprint of every brush, so a drag on an object does not rebuild brush meshes.
   *
   * It is a rolling hash and not a string: a compiled map has five thousand brushes and thirty
   * thousand faces, and the old string version built megabytes of text on every edit.
   */
  function brushFingerprint() {
    let hash = 2166136261;
    // A brush drawn through a shader looks different when the shader does, so the shaders are part
    // of the fingerprint: without this, turning a dial in the water look window changed the project
    // and left the surface exactly as it was until something else rebuilt the brushes.
    for (const shader of project.shaders || []) {
      for (let index = 0; index < String(shader.source || '').length; index++) { hash ^= String(shader.source).charCodeAt(index); hash = Math.imul(hash, 16777619); }
      hash ^= JSON.stringify(shader.uniforms || {}).length; hash = Math.imul(hash, 16777619);
      for (const value of Object.values(shader.uniforms || {})) { hash ^= Math.round((Number(value) || 0) * 1000); hash = Math.imul(hash, 16777619); }
    }
    const feed = value => { hash ^= value | 0; hash = Math.imul(hash, 16777619); };
    const feedText = text => { for (let index = 0; index < text.length; index++) feed(text.charCodeAt(index)); feed(0); };
    const feedNumber = value => feed(Math.round((Number(value) || 0) * 64));
    const list = project.map.brushes || [];
    feed(list.length);
    for (const brush of list) {
      feedText(brush.id);
      feed(brush.visible === false ? 0 : 1);
      // What the brush *is* decides how it is drawn — a water body's colour and whether it shows
      // only its top are part of the look, so a change to either has to rebuild the meshes.
      feedText(brush.kind || '');
      feedText(JSON.stringify(brush.water || null));
      feedText(brush.shaderId || '');
      for (const face of brush.faces || []) feedText(face.shaderId || '');
      feed(brush.faces?.length || 0);
      for (const face of brush.faces || []) {
        feedText(face.texture || '');
        for (const key of ['offsetX', 'offsetY', 'scaleX', 'scaleY', 'rotation']) feedNumber(face[key] === undefined ? (key.startsWith('scale') ? 1 : 0) : face[key]);
        for (const point of face.points || []) for (const value of point) feedNumber(value);
      }
      if (brush.mesh) {
        feed(brush.mesh.vertices.length);
        for (const point of brush.mesh.vertices) for (const value of point) feedNumber(value);
        for (const polygon of brush.mesh.polygons) {
          feed(polygon.length);
          for (const index of polygon) feed(index);
        }
      }
    }
    return hash;
  }
  function rebuildBrushes({ force = false } = {}) {
    const nextSignature = brushFingerprint();
    if (!force && nextSignature === brushSignature) {
      // Only the tool or the selection can change without the geometry changing.
      rebuildBrushHandles();
      collectSceneHandles();
      return;
    }
    brushSignature = nextSignature;
    for (const child of [...brushGroup.children]) {
      // A mesh now lives inside its layer's group, so its resources are released by walking in.
      child.traverse?.(node => node.userData.disposeReferenceWater?.());
      child.userData.disposeReferenceWater?.();
      brushGroup.remove(child);
    }
    brushLayerGroups.clear();
    for (const resource of brushResources) resource.dispose?.();
    brushResources = [];
    // Every face is merged into one mesh per material, and every edge into one line, so a level of
    // five thousand brushes is a handful of draw calls instead of fifty thousand. A click is
    // resolved by the triangle it hit: `selectionRanges` names the brush and face of each.
    const { batches, edges, surfaces } = batchBrushes(project.map.brushes, { referenceWaterFor: view.referenceWaterFor });
    waterMeshes = [];
    for (const [key, merged] of batches) {
      const buffer = new THREE.BufferGeometry();
      brushResources.push(buffer);
      buffer.setAttribute('position', new THREE.Float32BufferAttribute(merged.positions, 3));
      buffer.setAttribute('uv', new THREE.Float32BufferAttribute(merged.uvs, 2));
      buffer.setIndex(new THREE.BufferAttribute(merged.index, 1));
      buffer.computeVertexNormals();
      const surface = surfaces.get(key);
      const base = brushTextureFor(surface?.material ? `material:${surface.material}` : surface?.texture || null);
      // The editor draws a shader or a water body with the same look the game will: the preview
      // hands out the material builder it uses itself, so a pool cannot be blue here and grey in
      // play.
      const built = surface?.referenceWater ? { material: base, waves: null } : view.brushSurface
        ? view.brushSurface({ shaderId: surface?.shaderId || '', base, water: surface?.water || null })
        : { material: base, waves: null };
      const mesh = new THREE.Mesh(buffer, built.material);
      if (surface?.referenceWater) mesh.userData.disposeReferenceWater =
        view.registerReferenceWater(mesh, surface.referenceWater, surface.frame, surface.shaderId);
      // A water shader refracts what is behind it, so this mesh has to be drawn into the pass that
      // captures the level behind it — otherwise the editor would show the water sampling a black
      // screen while the game showed the level.
      view.trackScreen?.(mesh, built.material);
      mesh.userData.selectionRanges = merged.ranges;
      // A moving water surface keeps the still position of every vertex, so each frame is one
      // addition per vertex rather than a rebuild of the mesh. The swells come from the shader's
      // own uniforms, so the mesh and the shading cannot drift apart.
      if (surface?.water?.surface) {
        buffer.userData.waterSurface = waterSurfaceData(merged.positions, merged.uvs, [0, 1, 0], built.waves || undefined);
        // Moved as it is drawn, on the renderer's own clock, so the editor's water is the game's
        // water — and a frame the view is asked for draws it right, with no loop to rely on.
        mesh.onBeforeRender = () => view.animateWater?.(mesh);
        waterMeshes.push(mesh);
      }
      brushGroupFor(surfaces.get(key)?.layerId || 'default').add(mesh);
    }
    if (edges.length) {
      const buffer = new THREE.BufferGeometry();
      brushResources.push(buffer);
      buffer.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
      brushGroup.add(new THREE.LineSegments(buffer, brushEdgeMaterial));
    }
    canvas.dataset.waterMeshes = String(waterMeshes.length);
    view.invalidateReferenceWater();
    rebuildBrushHandles();
    collectSceneHandles();
  }
  /**
   * After a live edit the derived lookups (sector geometry, vertices, walls,
   * objects) must follow the new project. Keeping the originals is what made the
   * selection outline and gizmo snap back to the pre-drag position.
   */
  function refreshProjectData() {
    // Lighting is not geometry: the batches and their materials stay, and the refresh moves the
    // sun and the ambient uniforms those materials already read.
    view.setLighting?.(project.environment?.lighting);
    sectors = sectorGeometry(project);
    cutEdges = null;
    sectorById = new Map(sectors.map(sector => [sector.id, sector]));
    wallById = new Map(project.map.walls.map(wall => [wall.id, wall]));
    vertexById = new Map(project.map.vertices.map(vertex => [vertex.id, vertex]));
    entityById = new Map(project.map.entities.map(entity => [entity.id, entity]));
    vertexHeights = collectVertexHeights();
    collectSceneHandles();
    rebuildPaths();
    rebuildBrushes();
  }
  vertexHeights = collectVertexHeights();
  collectSceneHandles();
  rebuildPaths();

  const frustum = new THREE.Frustum(), projectionView = new THREE.Matrix4(), bounds = new THREE.Box3();
  const boundsCenter = new THREE.Vector3(), boundsSize = new THREE.Vector3();
  const forwardVector = new THREE.Vector3(), rightVector = new THREE.Vector3(), motionVector = new THREE.Vector3(), lookTarget = new THREE.Vector3();

  function direction(target) {
    return target.set(Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), Math.cos(pitch) * Math.sin(yaw));
  }

  const readout = document.createElement('div');
  readout.className = 'scene-readout'; readout.hidden = true; readout.setAttribute('role', 'status');
  (canvas.parentElement || document.body).append(readout);
  listeners.push(() => readout.remove());
  const ghost = document.createElement('div');
  ghost.className = 'scene-drag-ghost'; ghost.hidden = true; ghost.setAttribute('aria-hidden', 'true');
  document.body.append(ghost);
  listeners.push(() => ghost.remove());
  function showReadout(text, tone = 'info') {
    readout.textContent = text; readout.dataset.tone = tone; readout.hidden = false;
  }
  const hideReadout = () => { readout.hidden = true; };

  /**
   * Frame the room: a three-quarter view from outside it, far enough that it fits the view.
   *
   * The old rule put the camera at (centre - d, d, centre) and looked along +x, where d was three
   * quarters of the room's longest side. That is a side-on view from a height equal to the room's
   * size, so a large room was framed from thousands of units away and edge-on at that: the room
   * was a sliver at the edge of the picture, which reads as "the camera is very far away". Fit by
   * the bounding sphere and the field of view instead, and point the camera at the centre.
   */
  function fit() {
    const fitBounds = new THREE.Box3();
    const floors = (project.map.sectors || []).map(sector => sector.floorHeight);
    const ceilings = (project.map.sectors || []).map(sector => sector.ceilingHeight);
    const bottom = floors.length ? Math.min(...floors) : 0;
    const top = ceilings.length ? Math.max(...ceilings) : 128;
    const corners = project.map.vertices.map(vertex => new THREE.Vector3(vertex.x, bottom, vertex.y));
    for (const entity of project.map.entities) corners.push(new THREE.Vector3(entity.x, bottom + (entity.elevation || 0), entity.y));
    if (!corners.length) corners.push(new THREE.Vector3());
    for (const corner of corners) fitBounds.expandByPoint(corner);
    fitBounds.max.y = top;
    // A compiled map has no sectors and no vertices: its geometry is brushes, and framing anything
    // else put the camera inside a wall of a level that is thousands of units wide.
    let brushed = false;
    for (const brush of project.map.brushes || []) {
      if (brush.visible === false) continue;
      const box = brushBounds(brush);
      if (!Number.isFinite(box.x) || !Number.isFinite(box.z)) continue;
      fitBounds.expandByPoint(new THREE.Vector3(box.x, box.z, box.y));
      fitBounds.expandByPoint(new THREE.Vector3(box.x + box.width, box.z + box.height, box.y + box.depth));
      brushed = true;
    }
    const center = fitBounds.getCenter(new THREE.Vector3()), size = fitBounds.getSize(new THREE.Vector3());
    // The sphere around the room has to fit the vertical field of view; the horizontal one is
    // wider at this aspect, so the vertical angle is the one that decides the distance.
    const radius = Math.max(64, size.length() / 2);
    const fieldOfView = (camera.fov || 70) * Math.PI / 180;
    let distance = Math.max(256, radius / Math.sin(fieldOfView / 2));
    yaw = -Math.PI * .75; pitch = -.55;
    const look = direction(new THREE.Vector3());
    const corners3d = [
      [fitBounds.min.x, fitBounds.min.y, fitBounds.min.z], [fitBounds.max.x, fitBounds.min.y, fitBounds.min.z],
      [fitBounds.min.x, fitBounds.max.y, fitBounds.min.z], [fitBounds.max.x, fitBounds.max.y, fitBounds.min.z],
      [fitBounds.min.x, fitBounds.min.y, fitBounds.max.z], [fitBounds.max.x, fitBounds.min.y, fitBounds.max.z],
      [fitBounds.min.x, fitBounds.max.y, fitBounds.max.z], [fitBounds.max.x, fitBounds.max.y, fitBounds.max.z],
    ].map(([x, y, z]) => new THREE.Vector3(x, y, z));
    // The bounding sphere is bigger than the room, so fit the eight corners of the box instead:
    // aim the camera, project them, and pull in to whatever makes the widest one just fit. The
    // camera is oriented by the frame loop, not here, so it has to be aimed before projecting or
    // the corners are measured through a camera that is looking somewhere else entirely.
    const projected = new THREE.Vector3();
    const aim = () => {
      camera.position.copy(center).addScaledVector(look, -distance);
      camera.lookAt(lookTarget.copy(camera.position).add(look));
      camera.updateMatrixWorld();
    };
    // A level made of brushes is framed by its sphere, from outside: the corner-fitting pass below
    // is tuned for a room whose camera is already outside it, and on a 5 000-unit level it pulled
    // the camera in until it stood inside a wall — which reads as an empty view.
    if (brushed) {
      aim();
      if (camera.far < distance + radius * 4) { camera.far = distance + radius * 4; camera.updateProjectionMatrix(); }
      return;
    }
    for (let pass = 0; pass < 2; pass++) {
      aim();
      let worst = 0;
      for (const corner of corners3d) {
        projected.copy(corner).project(camera);
        worst = Math.max(worst, Math.abs(projected.x), Math.abs(projected.y));
      }
      // Only ever pull in: a corner measured behind the camera reads as huge, and growing the
      // distance on that is how the camera ended up thousands of units away from the room.
      if (!(worst > 0) || !Number.isFinite(worst) || worst >= 1) break;
      distance = Math.max(64, distance * worst * 1.08);
    }
    aim();
    // A room can be bigger than the far plane that was set for gameplay.
    if (camera.far < distance + radius * 4) { camera.far = distance + radius * 4; camera.updateProjectionMatrix(); }
  }
  if (pose) camera.position.copy(pose.position); else fit();
  function listen(target, name, fn, options) {
    target.addEventListener(name, fn, options); listeners.push(() => target.removeEventListener(name, fn, options));
  }
  function cast(event) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -(event.clientY - rect.top) / rect.height * 2 + 1);
    camera.updateMatrixWorld(); scene.updateMatrixWorld();
    ray.setFromCamera(pointer, camera);
    // A line has no width, so a fixed threshold makes a route a hair-thin target: the pick
    // radius follows how far the view is from the route, which keeps it a few pixels wide at any
    // zoom instead of needing a pixel-perfect click.
    ray.params.Line.threshold = Math.max(8, camera.position.distanceTo(pathCentre) * .012);
  }
  function visibleThrough(object) {
    for (let node = object; node; node = node.parent) if (!node.visible) return false;
    return true;
  }
  function hits(group) { return ray.intersectObjects(group.children, true).filter(hit => visibleThrough(hit.object)); }
  /**
   * What a raycast hit belongs to. A merged world mesh holds every wall and sector that
   * shares its material, so the triangle the ray hit decides which one it was.
   */
  function selectionOf(hit) {
    const object = hit?.object;
    if (!object) return null;
    const ranges = object.userData.selectionRanges;
    const selection = ranges
      ? selectionAtTriangle(ranges, hit.faceIndex)
      : parentSelection(object);
    // A ceiling cut away by the shader is still geometry to a raycast, so a click where
    // the room is open must fall through to whatever is under it.
    if (selection?.kind === 'sector' && selection.surface === 'ceilingHeight' && !ceilingDrawn(selection.id)) return null;
    // Which part of a brush a click means depends on the brush tool: object, one face, or one
    // corner. The geometry is the same; only the tool decides.
    const brushTool = callbacks.brushMode?.() || 'object';
    if (selection?.kind === 'brushVertex') return brushTool === 'vertex' ? selection : null;
    if (selection?.kind === 'brush') {
      // A merged brush mesh holds every face of every brush that shares its material, so the face
      // comes from the triangle range rather than from the object.
      const face = object.userData.brushFace ?? selection.face;
      if (brushTool === 'face' && face !== undefined) return { kind: 'brushFace', id: selection.id, face };
      return layoutSelection(project, { kind: 'brush', id: selection.id });
    }
    return layoutSelection(project, selection);
  }
  function parentSelection(object) {
    for (let node = object; node; node = node.parent) if (node.userData.selection) return node.userData.selection;
    return null;
  }
  /** The same rule the ceiling shader cut uses, so picking and drawing agree. */
  function ceilingDrawn(id) {
    if (showCeilings) return true;
    const sector = sectorById.get(id);
    return sector ? camera.position.y < sector.ceilingHeight - 2 : true;
  }
  /** The player start's icon under the pointer: it is drawn over everything, so it is picked first. */
  function iconHit() {
    if (!playerIcon.visible || !visibleThrough(playerIcon)) return null;
    return ray.intersectObject(playerIcon, false)[0] || null;
  }
  function worldHit() {
    for (const hit of ray.intersectObjects(pickables, true)) if (visibleThrough(hit.object) && selectionOf(hit)) return hit;
    return null;
  }

  /**
   * The surface under the pointer, skipping whatever is being dragged.
   *
   * A drag that raycasts the level would otherwise find the object it is carrying — it sits under
   * the pointer by definition — and the object would be placed on itself and never move.
   */
  function surfaceBelow(ignoreIds) {
    for (const hit of ray.intersectObjects(pickables, true)) {
      if (!visibleThrough(hit.object)) continue;
      const selection = selectionOf(hit);
      if (!selection) continue;
      const id = selection.id ?? parentSelection(hit.object)?.id;
      if (ignoreIds.has(id)) continue;
      return hit;
    }
    return null;
  }

  /** The base height of an object in the scene's own axes, which is what a drop places. */
  function baseHeightOf(entity) {
    const floor = sectorAt(sectorGeometry(project), entity.x, entity.y)?.floorHeight || 0;
    return entityOrigin(entity, floor)[1];
  }
  function planePoint(height) {
    return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), new THREE.Vector3());
  }
  function updateRoomOutline(a, b, y) {
    roomPositions[0] = a.x; roomPositions[1] = y; roomPositions[2] = a.z;
    roomPositions[3] = b.x; roomPositions[4] = y; roomPositions[5] = a.z;
    roomPositions[6] = b.x; roomPositions[7] = y; roomPositions[8] = b.z;
    roomPositions[9] = a.x; roomPositions[10] = y; roomPositions[11] = b.z;
    roomPositions[12] = a.x; roomPositions[13] = y; roomPositions[14] = a.z;
    roomGeometry.attributes.position.needsUpdate = true;
  }

  function selectedWallSpan(wall, selection) {
    const front = sectorById.get(wall.right?.sectorId || wall.left?.sectorId);
    const back = wall.right && wall.left ? sectorById.get(wall.left.sectorId) : null;
    const floor = front?.floorHeight ?? 0, ceiling = front?.ceilingHeight ?? wall.height ?? 128;
    if (!back || wall.solid && wall.openings?.length) return { floor, ceiling };
    if (selection.part === 'upper') return {
      floor: Math.max(floor, back.floorHeight, Math.min(ceiling, back.ceilingHeight)),
      ceiling: Math.max(ceiling, back.ceilingHeight),
    };
    if (selection.part === 'lower') return {
      floor: Math.min(floor, back.floorHeight),
      ceiling: Math.min(ceiling, back.ceilingHeight, Math.max(floor, back.floorHeight)),
    };
    return { floor, ceiling };
  }

  function boundsFor(selection, box) {
    box.makeEmpty();
    if (!selection) return box;
    if (selection.kind === 'sector') {
      const sector = sectorById.get(selection.id);
      if (sector) box.set(
        new THREE.Vector3(sector.bounds.minX, Math.min(sector.floorHeight, sector.ceilingHeight), sector.bounds.minY),
        new THREE.Vector3(sector.bounds.maxX, Math.max(sector.floorHeight, sector.ceilingHeight), sector.bounds.maxY));
    } else if (selection.kind === 'wall') {
      const wall = wallById.get(selection.id), a = vertexById.get(wall?.a), b = vertexById.get(wall?.b);
      if (a && b) {
        const { floor, ceiling } = selectedWallSpan(wall, selection);
        box.set(new THREE.Vector3(Math.min(a.x, b.x), floor, Math.min(a.y, b.y)),
          new THREE.Vector3(Math.max(a.x, b.x), ceiling, Math.max(a.y, b.y)));
      }
    } else if (selection.kind === 'path') {
      const path = (project.paths || []).find(item => item.id === selection.id);
      const points = path?.points || [];
      if (points.length) {
        // A route can be flat, so the box gets a little margin: an outline with no height would
        // be invisible, and the route is what is highlighted, not a volume it fills.
        const xs = points.map(point => point.x), ys = points.map(point => point.y), zs = points.map(point => point.z || 0);
        box.set(new THREE.Vector3(Math.min(...xs) - 8, Math.min(...zs) - 8, Math.min(...ys) - 8),
          new THREE.Vector3(Math.max(...xs) + 8, Math.max(...zs) + 8, Math.max(...ys) + 8));
      }
    } else if (selection.kind === 'vertex') {
      const vertex = vertexById.get(selection.id);
      if (vertex) {
        const y = vertexHeights.get(vertex.id) || 0;
        box.set(new THREE.Vector3(vertex.x - 16, y, vertex.y - 16), new THREE.Vector3(vertex.x + 16, y + 32, vertex.y + 16));
      }
    } else if (selection.kind === 'brush' || selection.kind === 'brushFace' || selection.kind === 'brushVertex' || selection.kind === 'brushEdge') {
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      if (brush) {
        const box3 = brushBounds(brush);
        box.set(new THREE.Vector3(box3.x, box3.z, box3.y),
          new THREE.Vector3(box3.x + box3.width, box3.z + box3.height, box3.y + box3.depth));
      }
    } else if (selection.kind === 'entity') {
      const entity = entityById.get(selection.id);
      if (entity) {
        // A volume is what the object is — a zone has no artwork at all, and an object with an
        // interaction area is defined by it — so its outline is the volume itself rather than a
        // guess sized from a sprite it may not have.
        const floor = sectorAt(sectors, entity.x, entity.y)?.floorHeight ?? 0;
        const volume = entity.area ? areaVolume(entity, floor) : null;
        if (volume) {
          box.set(
            new THREE.Vector3(volume.center.x - volume.half.width, volume.center.z - volume.half.height, volume.center.y - volume.half.depth),
            new THREE.Vector3(volume.center.x + volume.half.width, volume.center.z + volume.half.height, volume.center.y + volume.half.depth));
          return box;
        }
        // Anything that is actually drawn knows its own extent — a model from its
        // geometry, a sprite from its quad, which also carries the artwork's vertical
        // anchor. Only an object with nothing drawn falls back to a guess.
        const rendered = view.boundsOfEntity?.(entity.id);
        if (rendered && !rendered.isEmpty()) box.copy(rendered);
        else {
          const base = (sectorAt(sectors, entity.x, entity.y)?.floorHeight ?? 0) + (entity.elevation || 0);
          const asset = (project.assets || []).find(candidate => candidate.id === entity.spriteAsset);
          const width = Math.max(24, (asset?.width || 32) * (entity.spriteScale || 1));
          const height = Math.max(32, (asset?.height || 48) * (entity.spriteScale || 1));
          box.set(new THREE.Vector3(entity.x - width / 2, base, entity.y - width / 2),
            new THREE.Vector3(entity.x + width / 2, base + height, entity.y + width / 2));
        }
      }
    }
    return box;
  }
  const UP = new THREE.Vector3(0, 1, 0);
  function pushSegment(points, a, b) { points.push(a.x, a.y, a.z, b.x, b.y, b.z); }
  /** The twelve edges of a box, turned by `yaw` about its own middle. */
  function outlineBox(points, box, yaw = 0) {
    const centre = box.getCenter(new THREE.Vector3()), corners = [];
    for (let index = 0; index < 8; index++) {
      corners.push(new THREE.Vector3(
        index & 1 ? box.max.x : box.min.x,
        index & 2 ? box.max.y : box.min.y,
        index & 4 ? box.max.z : box.min.z,
      ).sub(centre).applyAxisAngle(UP, yaw).add(centre));
    }
    for (let index = 0; index < 8; index++) {
      for (const bit of [1, 2, 4]) if (!(index & bit)) pushSegment(points, corners[index], corners[index | bit]);
    }
  }
  /**
   * The outline of the current selection, as world-space segments.
   *
   * A box is right for an object, because its own outline *is* its volume. A wall is drawn as its
   * own face and a room as its own boundary, so the highlight lands on what was clicked rather
   * than on a box that happens to contain it.
   */
  function outlineFor(selection) {
    const points = [];
    const instance = selection.kind === 'entity' ? sceneInstanceOf(project, selection.id) : null;
    if (instance) {
      const box = new THREE.Box3();
      for (const entity of membersOf(project, instance.id)) box.union(boundsFor({ kind: 'entity', id: entity.id }, new THREE.Box3()));
      if (!box.isEmpty()) outlineBox(points, box);
      return points;
    }
    if (selection.kind === 'entity') {
      const entity = entityById.get(selection.id);
      const volume = entity?.area ? areaVolume(entity, sectorAt(sectors, entity.x, entity.y)?.floorHeight ?? 0) : null;
      if (volume) {
        outlineBox(points, new THREE.Box3(
          new THREE.Vector3(volume.center.x - volume.half.width, volume.center.z - volume.half.height, volume.center.y - volume.half.depth),
          new THREE.Vector3(volume.center.x + volume.half.width, volume.center.z + volume.half.height, volume.center.y + volume.half.depth)),
          areaYaw(entity));
      } else {
        boundsFor(selection, bounds);
        if (!bounds.isEmpty()) outlineBox(points, bounds);
      }
    } else if (selection.kind === 'wall') {
      const wall = wallById.get(selection.id), a = vertexById.get(wall?.a), b = vertexById.get(wall?.b);
      if (a && b) {
        const { floor, ceiling } = selectedWallSpan(wall, selection), length = Math.hypot(b.x - a.x, b.y - a.y);
        for (const [from, to] of wallFaceOutline(length, floor, ceiling, wall.openings)) {
          const point = local => new THREE.Vector3(a.x + (b.x - a.x) * local.u / length,
            local.z, a.y + (b.y - a.y) * local.u / length);
          pushSegment(points, point(from), point(to));
        }
      }
    } else if (selection.kind === 'sector') {
      const sector = sectorById.get(selection.id);
      const height = sector?.[selection.surface || 'floorHeight'];
      if (sector && Number.isFinite(height)) {
        for (const ring of sector.rings || []) {
          for (let index = 0; index < ring.length; index++) {
            const a = ring[index], b = ring[(index + 1) % ring.length];
            pushSegment(points, new THREE.Vector3(a.x, height, a.y), new THREE.Vector3(b.x, height, b.y));
          }
        }
      }
    } else if (selection.kind === 'brush' || selection.kind === 'brushFace' || selection.kind === 'brushVertex' || selection.kind === 'brushEdge') {
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      if (brush) {
        const geometry = brushGeometry(brush);
        for (const [a, b] of geometry.edges) {
          pushSegment(points, new THREE.Vector3(a[0], a[2], a[1]), new THREE.Vector3(b[0], b[2], b[1]));
        }
      }
    } else {
      boundsFor(selection, bounds);
      if (!bounds.isEmpty()) outlineBox(points, bounds);
    }
    return points;
  }
  function setOutline(points) {
    outlineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
    if (points.length) outlineGeometry.computeBoundingSphere();
    selectionOutline.visible = points.length > 0;
  }
  /**
   * Highlights the objects that are selected along with the primary one.
   *
   * Ctrl+click builds a set, and without this the view showed only the object whose arrows were
   * on screen — the others looked unselected even though a group, a copy or a delete would act on
   * all of them.
   */
  function setGroupOutline(selection) {
    const kind = ['entity', 'path', 'sector', 'brush', 'brushFace'].includes(selection?.kind) ? selection.kind : null;
    const group = kind && Array.isArray(selection.group) ? selection.group : [];
    const points = [];
    const centres = [];
    const instances = new Set();
    const primaryInstance = kind === 'entity' ? sceneInstanceOf(project, selection.id)?.id : null;
    for (const raw of group) {
      // A face set is keyed by `brush:plane`; the outline is per brush.
      const id = kind === 'brushFace' ? String(raw).split(':')[0] : raw;
      if (id === selection.id) continue;
      if (kind === 'sector') {
        points.push(...outlineFor({ kind, id, surface: selection.surface }));
        continue;
      }
      const instance = kind === 'entity' ? sceneInstanceOf(project, id) : null;
      if (instance && (instance.id === primaryInstance || instances.has(instance.id))) continue;
      if (instance) {
        instances.add(instance.id);
        points.push(...outlineFor({ kind, id: instance.rootId }));
        continue;
      }
      boundsFor({ kind, id }, bounds);
      if (bounds.isEmpty()) continue;
      outlineBox(points, bounds);
      centres.push(bounds.getCenter(new THREE.Vector3()));
    }
    groupOutlineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
    if (points.length) groupOutlineGeometry.computeBoundingSphere();
    groupOutline.visible = points.length > 0;
    canvas.dataset.sectorGroupOutline = kind === 'sector' ? String(points.length / 6) : '0';
    for (const child of [...groupMarkers.children]) groupMarkers.remove(child);
    for (const centre of centres) {
      const marker = new THREE.Mesh(groupMarkerGeometry, groupMarkerMaterial);
      marker.position.copy(centre); marker.renderOrder = 209; marker.frustumCulled = false;
      groupMarkers.add(marker);
    }
    groupMarkers.visible = centres.length > 0;
  }
  /** `widthxheightxdepth` of the outline, or an empty string when nothing is highlighted. */
  function outlineSize() {
    if (!selectionOutline.visible) return '';
    const position = outlineGeometry.getAttribute('position');
    if (!position?.count) return '';
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let index = 0; index < position.count; index++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = position.getComponent(index, axis);
        min[axis] = Math.min(min[axis], value); max[axis] = Math.max(max[axis], value);
      }
    }
    return [0, 1, 2].map(axis => Math.round((max[axis] - min[axis]) * 10) / 10).join('x');
  }
  function clearDropPreview() {
    dropOutline.visible = false; dropMarker.visible = false;
    canvas.dataset.dropPreview = '';
  }
  function highlightDrop(selection, point) {
    boundsFor(selection, bounds);
    dropOutline.visible = false;
    if (!bounds.isEmpty()) {
      bounds.getCenter(boundsCenter); bounds.getSize(boundsSize);
      dropOutline.position.copy(boundsCenter);
      dropOutline.scale.set(Math.max(boundsSize.x, 8) + 8, Math.max(boundsSize.y, 8) + 8, Math.max(boundsSize.z, 8) + 8);
      dropOutline.visible = true;
    }
    if (point) { dropMarker.position.copy(point); dropMarker.visible = true; }
  }

  function clearHandles() {
    disposeHandles([...handles.children]);
    handleAxes = [];
    // The signature describes what is *built*, so clearing forgets it: keeping it would make the
    // next selection of the same kind believe its gizmo was still there and draw nothing.
    handleSignature = '';
  }
  /**
   * Builds the gizmo for what is selected and what the tool is.
   *
   * Godot's three sets of handles, one per mode: arrows along the axes to move, a ring about each
   * axis to turn, and a shaft with a box on the end to scale. They are rebuilt only when the mode
   * or the axis list changes, because a live drag re-selects on every frame.
   */
  function buildHandles(axes) {
    clearHandles();
    handleAxes = [...axes];
    for (const mesh of buildGizmo(mode, axes)) handles.add(mesh);
    hideHover();
  }
  function hideHover() {
    hoverAxis = null;
    paintHandles([...handles.children], null);
    canvas.dataset.gizmoHover = '';
  }
  /** The volume being formed, or null: Form needs a box, because it is its faces that are dragged. */
  function formVolume() {
    if (selected?.kind === 'entity' && sceneInstanceOf(project, selected.id)) return null;
    if (mode !== 'form' || !hasVolume || selected?.kind !== 'entity') return null;
    const entity = entityById.get(selected.id);
    if (!entity?.area) return null;
    const volume = areaVolume(entity, sectorAt(sectors, entity.x, entity.y)?.floorHeight ?? 0);
    return volume?.shape === 'box' ? volume : null;
  }
  /**
   * Puts an arrow on each face of the volume being formed.
   *
   * A live form drag changes the size on every frame, so the arrows are rebuilt from the volume
   * signature rather than once when the selection changes — otherwise the arrow under the pointer
   * would stay on the face the volume had when the drag began.
   */
  function syncFormArrows() {
    const volume = formVolume();
    if (!volume) {
      if (faceGroup.children.length) disposeHandles([...faceGroup.children]);
      faceGroup.visible = false;
      faceSignature = '';
      canvas.dataset.formArrows = '0';
      return;
    }
    const entity = entityById.get(selected.id);
    const signature = [entity.id, volume.half.width, volume.half.depth, volume.half.height,
      volume.center.x, volume.center.z, volume.center.y, volume.angle].map(value => Number(value.toFixed ? value.toFixed(2) : value)).join('/');
    if (signature !== faceSignature) {
      disposeHandles([...faceGroup.children]);
      faceSignature = signature;
      for (const mesh of buildFaceArrows(volume)) faceGroup.add(mesh);
      canvas.dataset.formArrows = String(faceGroup.children.length);
    }
    faceGroup.position.set(volume.center.x, volume.center.z, volume.center.y);
    faceGroup.rotation.set(0, areaYaw(entity), 0);
    faceGroup.visible = true;
  }
  /**
   * The facing arrow of the selected model, when it declared one.
   *
   * Only a model with `modelFacing` has an arrow — for every other object the gizmo's axes already
   * say what its angle means — and only while it is selected, because the arrow is the line the
   * author checks the body against and one on every faced object buries the scene in arrows. It
   * points along the **nose** (the angle plus what the file is turned by), which is the direction a
   * route aims at the path, so the check is "does the body sit along this line?".
   */
  function updateFacingMarkers(rect, frustum) {
    const posed = selected?.kind === 'entity' ? entityById.get(selected.id) : null;
    if (!posed?.modelAsset || !hasModelFacing(posed)) {
      for (const hidden of facingMarkers) hidden.visible = false;
      canvas.dataset.modelFacing = ''; canvas.dataset.facingAt = ''; canvas.dataset.facingDrawn = '';
      return;
    }
    const marker = facingMarkerAt(0);
    const pose = facingArrowPose(posed, sectorAt(sectors, posed.x, posed.y)?.floorHeight ?? 0);
    marker.position.set(pose.x, pose.y, pose.z);
    // Cloning the player's quaternion can represent a westward yaw as X/Z half-turns.
    marker.rotation.set(0, pose.yaw, 0);
    marker.visible = frustum.containsPoint(marker.position);
    // Constant size on screen, the way the player start's arrow is: a model across a big room
    // still reads without the arrow becoming a wall of its own.
    marker.scale.setScalar(Math.max(.8, 1.9 * camera.position.distanceTo(marker.position) / rect.height));
    for (let index = 1; index < facingMarkers.length; index++) facingMarkers[index].visible = false;
    canvas.dataset.modelFacing = String(Math.round(Number(posed.modelFacing) || 0));
    canvas.dataset.facingAt = `${Math.round(pose.x)},${Math.round(pose.z)}`;
    canvas.dataset.facingDrawn = String(marker.visible);
  }

  /**
   * Where the player start stands and which way it looks.
   *
   * Read from the project every frame rather than cached: the start is one object, and a rotate
   * drag, a typed angle or an undo all have to show up immediately. Hidden while the map has no
   * player at all (a project in progress before its start is placed).
   */
  /** One per `createSceneEditor`, so a test can tell an in-place edit from a rebuilt scene. */
  canvas.dataset.rebuilds = String(Number(canvas.dataset.rebuilds || 0) + 1);
  function updatePlayerMarker(rect, frustum) {
    const player = entityById.size ? project.map.entities.find(entity => entity.type === 'player') : null;
    if (!player) { playerMarker.visible = false; playerIcon.visible = false; canvas.dataset.playerHeading = ''; return; }
    const pose = playerStartPose(player, sectorAt(sectors, player.x, player.y)?.floorHeight ?? 0);
    playerMarker.position.set(pose.x, pose.y, pose.z);
    playerMarker.rotation.y = pose.yaw;
    playerMarker.visible = frustum.containsPoint(playerMarker.position);
    // Constant size on screen, the way a waypoint's cube is: a start across a big room still reads.
    playerMarker.scale.setScalar(Math.max(.8, 1.9 * camera.position.distanceTo(playerMarker.position) / rect.height));
    playerIcon.position.copy(playerMarker.position);
    playerIcon.quaternion.copy(camera.quaternion);
    playerIcon.scale.copy(playerMarker.scale);
    playerIcon.visible = playerMarker.visible;
    playerIcon.userData.selection = { kind: 'entity', id: player.id };
    canvas.dataset.playerHeading = String(Math.round(Number(player.angle) || 0));
    canvas.dataset.playerAt = `${player.x},${player.y}`;
  }

  function updateVertexMarkers() {
    const shown = selected?.kind === 'vertex' ? [selected.id]
      : selected?.kind === 'wall' ? [wallById.get(selected.id)?.a, wallById.get(selected.id)?.b] : [];
    vertexMarkers.forEach((marker, index) => {
      const vertex = shown[index] && vertexById.get(shown[index]);
      marker.userData.selection = vertex ? { kind: 'vertex', id: vertex.id } : null;
      marker.userData.active = Boolean(vertex);
      marker.visible = Boolean(vertex);
      if (vertex) marker.position.set(vertex.x, (vertexHeights.get(vertex.id) || 0) + 4, vertex.y);
    });
  }
  /** The point a fraction of the way along a route, which is where its own arrows stand. */
  function pathSpot(path, at) {
    const t = Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : .5;
    return pointAlong(path, t) || { x: 0, y: 0, z: 0 };
  }
  /**
   * How far along a route a picked point is, as 0..1 by arc length.
   *
   * The nearest sample decides it, so the arrows appear where the line was clicked and stay
   * there while the route is dragged; the sample's own length rather than its index makes the
   * fraction mean the same thing on a route with uneven segments.
   */
  function pathFraction(path, point) {
    const samples = samplePath(path);
    if (!samples.length) return .5;
    const lengths = sampleLengths(samples), total = lengths[lengths.length - 1] || 0;
    let best = 0, bestDistance = Infinity;
    samples.forEach((sample, index) => {
      const dx = sample.x - point.x, dy = (sample.z || 0) - point.y, dz = sample.y - point.z;
      const distance = dx * dx + dy * dy + dz * dz;
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    });
    return total ? lengths[best] / total : .5;
  }
  function select(selection, { rebuildHandles = true } = {}) {
    selected = layoutSelection(project, selection);
    // A route's line is painted white while it is selected and purple otherwise, and only a
    // rebuild repaints it: selecting an object has to rebuild too, or the route stays lit up as
    // though it were still the selection.
    rebuildPaths();
    // The highlighted volume follows the selection, including when nothing is selected.
    if (showAreas || showPhysics) rebuildOverlays();
    updateVertexMarkers();
    canvas.dataset.sceneSelection = '';
    // Nothing is highlighted until the selection below says what shape to draw.
    setOutline([]);
    setGroupOutline(null);
    if (!selected) { clearHandles(); paintBrushSelection(); return; }
    const { kind, id } = selected;
    let position;
    if (kind === 'entity') {
      const entity = entityById.get(id);
      if (!entity) { clearHandles(); return; }
      const bounds = mode === 'move' && entity.modelAsset ? view.boundsOfEntity(id) : null;
      const localBounds = mode === 'scale' && entity.modelAsset && !entity.area ? modelBoundsForAsset(entity.modelAsset) : null;
      const scalePivot = localBounds ? modelPivotOffset(entity, localBounds, 'base') : null;
      position = bounds && !bounds.isEmpty()
        ? bounds.getCenter(new THREE.Vector3())
        : mode === 'scale' && entity.modelAsset && !entity.area && scalePivot
          ? (() => {
            const root = entityOrigin(entity, sectorAt(sectors, entity.x, entity.y)?.floorHeight || 0);
            return new THREE.Vector3(root[0] + scalePivot.x, root[1] + scalePivot.z, root[2] + scalePivot.y);
          })()
          : new THREE.Vector3(...entityOrigin(entity, sectorAt(sectors, entity.x, entity.y)?.floorHeight || 0));
    } else if (kind === 'vertex') {
      const vertex = vertexById.get(id); if (!vertex) { clearHandles(); return; }
      position = new THREE.Vector3(vertex.x, (vertexHeights.get(id) || 0) + 4, vertex.y);
    } else if (kind === 'pathPoint') {
      // A waypoint gets the same three axis arrows as an object, because dragging one is how a
      // route is shaped: the arrows move that waypoint and the curve follows it. It has no
      // bounding box of its own, so only the position below is used.
      rebuildPaths();
      const path = (project.paths || []).find(item => item.id === selected.pathId);
      const point = path?.points.find(item => item.id === id);
      if (!point) { clearHandles(); return; }
      hideReadout();
      position = new THREE.Vector3(point.x, point.z || 0, point.y);
    } else if (kind === 'path') {
      // The route as a whole is moved by its own arrows, which stand where the line was picked
      // (`selection.at`, a fraction along it) so they appear under the pointer rather than at a
      // waypoint the mapper never touched. The waypoints keep their own arrows for shaping it.
      const path = (project.paths || []).find(item => item.id === id);
      if (!path) { clearHandles(); return; }
      canvas.dataset.sceneSelection = `${kind}:${id}`;
      hideReadout();
      const spot = pathSpot(path, selected.at);
      position = new THREE.Vector3(spot.x, spot.z || 0, spot.y);
    } else if (kind === 'wall') {
      const wall = wallById.get(id), a = vertexById.get(wall?.a), b = vertexById.get(wall?.b);
      if (!a || !b) { clearHandles(); return; }
      const { floor, ceiling } = selectedWallSpan(wall, selected);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const anchor = (wall.openings?.length || selected.part) && wallFaceAnchor(length, floor, ceiling, wall.openings);
      position = anchor ? new THREE.Vector3(a.x + (b.x - a.x) * anchor.u / length, anchor.z,
        a.y + (b.y - a.y) * anchor.u / length)
        : new THREE.Vector3((a.x + b.x) / 2, 32, (a.y + b.y) / 2);
    } else if (kind === 'brush' || kind === 'brushFace' || kind === 'brushVertex' || kind === 'brushEdge') {
      const brush = (project.map.brushes || []).find(item => item.id === id);
      if (!brush) { clearHandles(); return; }
      const box = brushBounds(brush);
      position = new THREE.Vector3(box.x + box.width / 2, box.z + box.height / 2, box.y + box.depth / 2);
      if (kind === 'brushEdge') {
        const edge = brushGeometry(brush).edges[selected.index];
        if (edge) position.set((edge[0][0] + edge[1][0]) / 2, (edge[0][2] + edge[1][2]) / 2,
          (edge[0][1] + edge[1][1]) / 2);
      } else if (kind === 'brushVertex') {
        const point = brushVertices(brush)[selected.index];
        if (point) position.set(point[0], point[2], point[1]);
      }
      canvas.dataset.brushBounds = `${Math.round(box.width)}x${Math.round(box.depth)}x${Math.round(box.height)}`;
    } else {
      const sector = sectorById.get(id);
      if (!sector || !Number.isFinite(sector.bounds.minX)) { clearHandles(); return; }
      position = new THREE.Vector3((sector.bounds.minX + sector.bounds.maxX) / 2,
        sector[selected.surface || 'floorHeight'], (sector.bounds.minY + sector.bounds.maxY) / 2);
    }
    setOutline(outlineFor(selected));
    setGroupOutline(selected);
    handles.position.copy(position);
    syncFormArrows();
    const axes = axesFor(kind);
    const signature = `${mode}/${axes.join()}`;
    const missing = axes.length > 0 && handles.children.length === 0;
    if (rebuildHandles || missing || signature !== handleSignature) { handleSignature = signature; buildHandles(axes); }
    paintBrushSelection();
    canvas.dataset.sceneSelection = `${kind}:${id}${selected.surface ? `:${selected.surface}` : ''}`;
  }
  /**
   * Paints the selected brush face, and gives the brush being edited its corner handles.
   *
   * The paint is its own mesh laid over the merged one: the faces of a material share a mesh, so a
   * single face cannot swap its material any more. Handles follow the selection for the same reason
   * the faces are merged — a sphere for every corner of a compiled map is what made its 3D view
   * impossible to draw.
   */
  function paintBrushSelection() {
    hideBrushHighlight();
    rebuildBrushHandles();
    canvas.dataset.brushSelectedEdges = '0';
    if (selected?.kind === 'brushEdge') {
      const positions = [];
      const targets = selected.selectedEdges?.length ? selected.selectedEdges : [{ brushId: selected.id, edgeIndex: selected.index }];
      const cache = new Map();
      for (const target of targets) {
        const brush = (project.map.brushes || []).find(item => item.id === target.brushId);
        if (!brush || brush.visible === false) continue;
        if (!cache.has(brush.id)) cache.set(brush.id, brushGeometry(brush).edges);
        const edge = cache.get(brush.id)[target.edgeIndex];
        if (edge) for (const point of edge) positions.push(point[0], point[2], point[1]);
      }
      canvas.dataset.brushSelectedEdges = String(positions.length / 6);
      if (positions.length) {
        const buffer = new THREE.BufferGeometry();
        buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        brushHighlight = new THREE.LineSegments(buffer, selectedFaceEdgeMaterial);
        brushHighlight.renderOrder = 231; brushHighlight.frustumCulled = false;
        scene.add(brushHighlight);
      }
      return;
    }
    if (selected?.kind !== 'brushFace') return;
    const targets = selected.selectedFaces?.length ? selected.selectedFaces : [{ brushId: selected.id, faceIndex: selected.face }];
    const wanted = new Set(targets.map(target => target.brushId));
    const brushes = new Map();
    for (const brush of project.map.brushes || []) {
      if (wanted.has(brush.id)) brushes.set(brush.id, brush);
      if (brushes.size === wanted.size) break;
    }
    const polygons = new Map();
    const positions = [], edges = [];
    const push = (array, point) => array.push(point[0], point[2], point[1]);
    let count = 0;
    for (const target of targets) {
      const brush = brushes.get(target.brushId);
      if (!brush || brush.visible === false) continue;
      if (!polygons.has(brush.id)) polygons.set(brush.id, brushPolygons(brush));
      const points = polygons.get(brush.id)[target.faceIndex];
      if (!points || points.length < 3) continue;
      count++;
      const triangles = brush.mesh ? brushPolygonTriangles(points)
        : Array.from({ length: points.length - 2 }, (_, index) => [0, index + 1, index + 2]);
      for (const triangle of triangles) for (const index of triangle) push(positions, points[index]);
      for (let index = 0; index < points.length; index++) {
        push(edges, points[index]); push(edges, points[(index + 1) % points.length]);
      }
    }
    canvas.dataset.brushSelectedFaces = String(count);
    if (!positions.length) return;
    const buffer = new THREE.BufferGeometry();
    buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    buffer.computeBoundingSphere();
    const edgeBuffer = new THREE.BufferGeometry();
    edgeBuffer.setAttribute('position', new THREE.Float32BufferAttribute(edges, 3));
    brushHighlight = new THREE.Group();
    const fill = new THREE.Mesh(buffer, brushFaceMaterial);
    const outline = new THREE.LineSegments(edgeBuffer, selectedFaceEdgeMaterial);
    fill.renderOrder = 230; outline.renderOrder = 231;
    fill.frustumCulled = false; outline.frustumCulled = false;
    brushHighlight.add(fill, outline);
    scene.add(brushHighlight);
  }
  /**
   * One side of the selected object's volume, in map units.
   *
   * A bar drags one side of the volume, so the size it grows from has to be the size the object
   * had — read from the project, not from the handle, because the handle only knows where the
   * middle is.
   */
  function areaSizeOf(id, axis) {
    const entity = project.map.entities.find(item => item.id === id);
    const area = entity?.area || {};
    return Number(area[axisField(axis)]) || 128;
  }
  function applyEdit(fn, message, after) {
    try { callbacks.edit(fn, message); after?.(); } catch (error) { callbacks.error(error.message); cancel(); }
  }

  function screenXY(point) {
    const rect = canvas.getBoundingClientRect(), projected = point.clone().project(camera);
    return [(projected.x * .5 + .5) * rect.width, (-.5 * projected.y + .5) * rect.height];
  }
  function screenOf(point) {
    const [x, y] = screenXY(point);
    return `${Math.round(x)},${Math.round(y)}`;
  }
  const pointerXY = event => {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top];
  };
  function brushEdgeHit(event) {
    if (callbacks.brushMode?.() !== 'edge') return null;
    const [x, y] = pointerXY(event);
    let best = null;
    for (const edge of brushEditEdges) {
      const projected = edge.points.map(point => point.clone().project(camera));
      if (projected.some(point => point.z < -1 || point.z > 1)) continue;
      const [a, b] = edge.points.map(screenXY);
      const dx = b[0] - a[0], dy = b[1] - a[1], length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / length)) : 0;
      const distance = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
      const point = new THREE.Vector3();
      ray.ray.distanceSqToSegment(edge.points[0], edge.points[1], undefined, point);
      const depth = camera.position.distanceToSquared(point);
      if (distance <= 8 && (!best || distance < best.distance - .5
        || Math.abs(distance - best.distance) <= .5 && depth < best.depth))
        best = { selection: { kind: 'brushEdge', id: edge.id, index: edge.index }, point, distance, depth };
    }
    return best;
  }
  const marqueeOverlay = document.getElementById('map-3d-marquee');
  function projectMarqueeCandidates(snapshot) {
    const rect = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    return callbacks.marqueeCandidates(snapshot).flatMap(candidate => {
      const viewPoints = candidate.points.map(point =>
        new THREE.Vector3(point[0], point[2], point[1]).applyMatrix4(camera.matrixWorldInverse));
      const visible = viewPoints.filter(point => -point.z >= camera.near && -point.z <= camera.far);
      for (const plane of [-camera.near, -camera.far]) {
        for (let i = 0; i < viewPoints.length; i++) {
          const a = viewPoints[i], b = viewPoints[(i + 1) % viewPoints.length];
          if ((a.z < plane) === (b.z < plane) || a.z === b.z) continue;
          visible.push(a.clone().lerp(b, (plane - a.z) / (b.z - a.z)));
        }
      }
      const points = visible.map(point => {
        const projected = point.applyMatrix4(camera.matrixWorld).project(camera);
        return { x: (projected.x + 1) * rect.width / 2, y: (1 - projected.y) * rect.height / 2 };
      });
      if (!points.length) return [];
      return [{ kind: candidate.kind, key: candidate.key,
        left: Math.min(...points.map(point => point.x)), right: Math.max(...points.map(point => point.x)),
        top: Math.min(...points.map(point => point.y)), bottom: Math.max(...points.map(point => point.y)) }];
    });
  }
  function updateMarquee(event) {
    const [x, y] = pointerXY(event), [startX, startY] = action.start;
    const left = Math.min(startX, x), right = Math.max(startX, x);
    const top = Math.min(startY, y), bottom = Math.max(startY, y);
    marqueeOverlay.hidden = false;
    marqueeOverlay.style.left = `${left}px`; marqueeOverlay.style.top = `${top}px`;
    marqueeOverlay.style.width = `${right - left}px`; marqueeOverlay.style.height = `${bottom - top}px`;
    action.hits = action.candidates.filter(box => box.right >= left && box.left <= right
      && box.bottom >= top && box.top <= bottom);
    callbacks.marqueeUpdate(action.snapshot, action.hits, action.additive);
  }
  /** Paints the face arrows, so the side under the pointer or in hand is the obvious one. */
  function paintFaces(key = null) {
    paintHandles([...faceGroup.children], key);
    canvas.dataset.formHover = key || '';
  }
  /**
   * Lights up the handle or the face under the pointer.
   *
   * Godot does this, and it is not decoration: an arrow pointing at the camera is a square you
   * cannot tell apart from the one beside it until it tells you which axis it is.
   */
  function updateHover(event) {
    if (!handles.visible && !faceGroup.visible && !brushArrowGroup.children.length) return;
    cast(event);
    const arrow = hits(brushArrowGroup)[0];
    const arrowKey = arrow ? `brushFace:${arrow.object.userData.brushFace}` : null;
    if (arrowKey !== canvas.dataset.brushFaceHover) {
      canvas.dataset.brushFaceHover = arrowKey || '';
      paintHandles([...brushArrowGroup.children], arrowKey);
    }
    const face = faceAt(event);
    const faceKey = face ? face.key : null;
    paintFaces(faceKey);
    const axis = face ? null : hits(handles)[0]?.object.userData.axis || null;
    if (axis !== hoverAxis) { hoverAxis = axis; paintHandles([...handles.children], axis); }
    canvas.dataset.gizmoHover = axis || faceKey || '';
  }
  /**
   * Which handles the gizmo shows.
   *
   * A zone is a volume: in Rotate it gets only the ground ring, because a tilted trigger volume
   * would change nothing a rule tests, and in Form it gets its own faces instead of arrows. A
   * surface only moves vertically, and a waypoint only ever moves — so a tool that would do
   * nothing draws nothing, rather than an arrow that turns out to be inert.
   */
  function axesFor(kind) {
    if (kind === 'brush') return mode === 'move' ? ['x', 'y', 'z'] : [];
    if (kind === 'brushVertex' || kind === 'brushEdge') return mode === 'move' ? ['x', 'y', 'z'] : [];
    if (kind === 'brushFace') return [];
    if (kind === 'entity' && sceneInstanceOf(project, selected.id) && mode === 'form') return [];
    if (kind === 'pathPoint' || kind === 'path') return mode === 'move' ? ['x', 'y', 'z'] : [];
    if (kind === 'sector') return mode === 'move' ? ['y'] : [];
    if (kind === 'vertex' || kind === 'wall') return mode === 'move' ? ['x', 'z'] : [];
    if (mode === 'form' && formVolume()) return [];
    if (mode === 'rotate' && hasVolume) return ['y'];
    return ['x', 'y', 'z'];
  }
  /**
   * The axis a press should drag.
   *
   * Godot's handles are thin and their middle is empty, so a press near the gizmo's centre grabs
   * the axis whose line the pointer is closest to instead of doing nothing.
   */
  function axisAt(event) {
    if (!handles.visible || !handleAxes.length) return null;
    const rect = canvas.getBoundingClientRect();
    const [sx, sy] = screenOf(handles.position).split(',').map(Number);
    const distance = Math.hypot(event.clientX - rect.left - sx, event.clientY - rect.top - sy);
    if (['brushEdge', 'brushVertex'].includes(selected?.kind) && distance <= 14) return null;
    if (['brushEdge', 'brushVertex'].includes(selected?.kind)) {
      const axis = nearestAxis(event, handleAxes, true);
      if (!axis) return null;
      const [x, y] = pointerXY(event), [ox, oy] = screenXY(handles.position);
      const tip = handles.position.clone().add(new THREE.Vector3(...axisDirection(axis))
        .multiplyScalar((GIZMO_LENGTH + 14) * handles.scale.x));
      const [tx, ty] = screenXY(tip), dx = tx - ox, dy = ty - oy;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - ox) * dx + (y - oy) * dy) / length)) : 0;
      return Math.hypot(x - ox - t * dx, y - oy - t * dy) <= 10 ? axis : null;
    }
    const handleHits = hits(handles);
    const hit = handleHits[0];
    if (hit?.object.userData.axis) return hit.object.userData.axis;
    return distance <= 14 ? nearestAxis(event) : null;
  }
  /** Which axis line the pointer is closest to, for grabbing the gizmo by its middle. */
  function nearestAxis(event, axes = handleAxes, segment = false) {
    const rect = canvas.getBoundingClientRect();
    const origin = handles.position.clone().project(camera);
    const ox = (origin.x * .5 + .5) * rect.width, oy = (-origin.y * .5 + .5) * rect.height;
    const px = event.clientX - rect.left, py = event.clientY - rect.top;
    const span = GIZMO_LENGTH * handles.scale.x;
    let best = null;
    for (const axis of axes) {
      const tip = handles.position.clone().add(new THREE.Vector3(...axisDirection(axis)).multiplyScalar(span)).project(camera);
      const dx = (tip.x * .5 + .5) * rect.width - ox, dy = (-tip.y * .5 + .5) * rect.height - oy;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((px - ox) * dx + (py - oy) * dy) / length)) : 0;
      const distance = segment ? Math.hypot(px - ox - t * dx, py - oy - t * dy)
        : Math.abs(dx * (py - oy) - dy * (px - ox)) / (Math.sqrt(length) || 1);
      if (!best || distance < best.distance) best = { axis, distance };
    }
    return best?.axis || axes[0] || null;
  }
  /** The side of the volume being formed that the pointer is over, if any. */
  function faceAt(event) {
    if (!faceGroup.visible) return null;
    const hit = hits(faceGroup)[0];
    return hit ? { ...hit.object.userData.face, key: handleKey(hit.object) } : null;
  }

  /** Where the view is pointing, which is what decides the plane a drag is measured on. */
  function viewDirection() {
    const direction = new THREE.Vector3();
    camera.getWorldDirection(direction);
    return direction.toArray();
  }
  /**
   * What a drag along an axis needs, captured when the pointer goes down.
   *
   * `press` is where the pointer gripped the drag plane and `origin` is where that plane sits:
   * both are kept, because the object moves while the plane it is measured on must not.
   */
  /**
   * The square between two arrows under the pointer, if any.
   *
   * Tested before the arrows: the squares sit between them, and an arrow's fat pick volume would
   * otherwise swallow the grab exactly where two arms meet.
   */
  /**
   * The grid a drag should snap to, or 0 for none.
   *
   * Shift is the "place it exactly" key while moving — the same key Godot and Blender use — and
   * Alt keeps working because it has meant that here for longer. Form reads Shift as "both sides",
   * which is why this is only asked for by the move paths.
   */
  const moveGrid = event => (event.shiftKey || event.altKey ? 0 : callbacks.grid());

  function planeAt(event) {
    if (!handles.visible) return null;
    const rect = canvas.getBoundingClientRect();
    const [x, y] = pointerXY(event);
    let best = null;
    for (const mesh of handles.children) {
      const key = mesh.userData?.plane;
      if (!key || mesh.userData.part !== 'plane') continue;
      const [sx, sy] = screenXY(mesh.getWorldPosition(new THREE.Vector3()));
      const distance = Math.hypot(x - sx, y - sy);
      if (distance > 13) continue;
      if (!best || distance < best.distance) best = { plane: key, normal: mesh.userData.normal, distance };
    }
    void rect;
    return best;
  }

  function axisDragStart(event, origin, axis, component = false) {
    let normal = dragPlaneNormal(viewDirection());
    if (component && normal) {
      // A plane containing the axis makes the constrained point follow its screen projection.
      const direction = new THREE.Vector3(...axisDirection(axis));
      const plane = new THREE.Vector3(...normal).addScaledVector(direction,
        -new THREE.Vector3(...normal).dot(direction));
      if (plane.length() > .15) normal = plane.normalize().toArray();
    }
    const press = normal ? rayPlaneHit(origin.toArray(), normal, ray.ray.origin.toArray(), ray.ray.direction.toArray()) : null;
    return { axis, origin: origin.toArray(), normal, press };
  }
  /**
   * How far the pointer has travelled along the axis since it went down.
   *
   * Read off the drag plane, so the grabbed point follows the pointer exactly. When the axis is
   * aimed straight at the camera there is no such plane, and the drag borrows the screen
   * projection of the axis instead.
   */
  function dragAlong(event, drag) {
    if (!drag.normal || !drag.press) return 0;
    const hit = rayPlaneHit(drag.origin, drag.normal, ray.ray.origin.toArray(), ray.ray.direction.toArray());
    return axisAmount(hit, drag.press, axisDirection(drag.axis));
  }

  // Vertical editing moves whole sector surfaces. Per-vertex (sloped floor/ceiling) heights are
  // intentionally not supported yet: the project model stores one height per sector.
  function liveDrag(selection, baseline, mode, delta, message, grid = callbacks.grid()) {
    let result;
    const applied = callbacks.live(next => {
      if (selection?.kind?.startsWith('brush')) result = brushDragSelection(next, baseline, selection, mode, delta, grid);
      else result = dragSelection(next, baseline, selection, mode, delta, grid);
    }, message);
    return applied ? result : null;
  }

  function modelBoundsForAsset(assetId) {
    const asset = (project.assets || []).find(item => item.id === assetId);
    return asset?.modelBounds || view.modelBoundsForAsset?.(assetId) || measureAssetBounds(asset);
  }
  function placeModelBase(project_, entity, assetId, point) {
    const bounds = modelBoundsForAsset(assetId);
    placeModelAtBase(project_, entity, bounds, point);
  }

  function surfaceTargetFor(selection, point) {
    if (selection?.kind === 'sector') return sectorTarget(selection.id, selection.surface || 'floorHeight');
    if (selection?.kind !== 'wall') return null;
    const wall = wallById.get(selection.id);
    if (!wall) return null;
    const side = resolveWallSide(sectors, wall, camera.position);
    if (!side) return null;
    return wallTarget(selection.id, side, wallPartAt(sectorById, wall, side, point.y) || 'middle');
  }
  function floorPointAt(point, hit = null) {
    const x = snapValue(point.x, callbacks.grid()), y = snapValue(point.z, callbacks.grid());
    // What the ray hit when it is something to stand on — the roof of a car, a crate, a brush —
    // otherwise the sector's floor. Without the hit every object dropped on a model sank into it,
    // and in an imported Quake map (no sectors) everything landed at height zero, nowhere near
    // floors at -1600.
    if (hit && standsOn(hit)) return { x, y, floor: Math.round(hit.point.y) };
    const floor = sectorAt(sectors, x, y)?.floorHeight
      ?? (Number.isFinite(point.y) ? Math.round(point.y) : 0);
    return { x, y, floor };
  }
  /** A hit on something that faces up and is not a sector floor or a wall: a surface to put an object on. */
  function standsOn(hit) {
    const selection = selectionOf(hit);
    if (!selection || selection.kind === 'sector' || selection.kind === 'wall') return false;
    if (!hit.face) return false;
    const up = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    return up.y > .5;
  }
  // Dropping on empty sky still has to land somewhere: use where the view ray meets
  // the floor of the sector the camera is in, or a short step ahead when looking up.
  function emptyDropPoint() {
    const directionVector = new THREE.Vector3();
    camera.getWorldDirection(directionVector);
    const floor = sectorAt(sectors, camera.position.x, camera.position.z)?.floorHeight ?? 0;
    const travel = directionVector.y < -.05 ? (floor - camera.position.y) / directionVector.y : 256;
    const point = camera.position.clone().addScaledVector(directionVector, Math.max(64, Math.min(travel, 2048)));
    return { x: point.x, z: point.z };
  }

  /** The floor point under the pointer, for placing a copy where the user is looking. */
  function pointUnderPointer() {
    if (!lastPointer) return null;
    const pick = pickAt(lastPointer);
    if (pick) return floorPointAt(pick.point, pick.hit);
    return floorPointAt({ ...emptyDropPoint() });
  }

  function assetFromTile(tile) {
    const list = tile.closest('#asset-list');
    if (!list) return null;
    // The tile carries its asset id, which is exact; the position match below is the
    // fallback for tiles rendered before that attribute existed.
    if (tile.dataset.assetId) {
      const byId = (project.assets || []).find(asset => asset.id === tile.dataset.assetId);
      if (byId) return byId;
    }
    const tiles = [...list.querySelectorAll(':scope > .asset-tile')];
    const filter = document.getElementById('asset-filter')?.value || 'all';
    const search = (document.getElementById('asset-search')?.value || '').trim().toLowerCase();
    const assets = (project.assets || []).filter(asset => (filter === 'all' || asset.kind === filter) &&
      asset.name.toLowerCase().includes(search));
    const candidate = assets[tiles.indexOf(tile)];
    if (candidate && tile.textContent.includes(candidate.name)) return candidate;
    const source = tile.querySelector('img[src], audio[src]')?.getAttribute('src');
    const bySource = source && (project.assets || []).find(asset => asset.src === source);
    if (bySource) return bySource;
    const names = [...tile.querySelectorAll('strong')].map(node => node.textContent);
    return (project.assets || []).find(asset => names.includes(asset.name)) || null;
  }
  function dragSourceFrom(target) {
    if (!target?.closest) return null;
    const objectTile = target.closest('[data-object-id]');
    if (objectTile) {
      const entity = entityById.get(objectTile.dataset.objectId);
      return entity ? { entity, label: entity.name } : null;
    }
    const tile = target.closest('#asset-list .asset-tile');
    if (!tile) return null;
    const control = target.closest('button, audio, input');
    if (control && control !== tile) return null;
    if (tile.dataset.sceneId) {
      const scene = (project.scenes || []).find(item => item.id === tile.dataset.sceneId);
      return scene ? { scene, label: `${scene.name} (scene)` } : null;
    }
    const asset = assetFromTile(tile);
    return asset ? { asset, label: `${asset.name} (${asset.kind})` } : null;
  }

  const external = { pointerId: null, assetId: null, entityId: null, sceneId: null, label: '', startX: 0, startY: 0, active: false, suppressClick: false };
  // Where the pointer last was over the viewport, so a pasted object lands where the user is
  // looking rather than at an arbitrary offset.
  let lastPointer = null;
  function endExternalDrag() {
    const active = external.active;
    ghost.hidden = true; ghost.textContent = '';
    canvas.classList.remove('scene-drop-target');
    document.body.classList.remove('scene-dragging');
    clearDropPreview(); hideReadout();
    external.pointerId = null; external.assetId = null; external.entityId = null; external.sceneId = null;
    external.active = false; external.label = '';
    if (active) {
      external.suppressClick = true;
      setTimeout(() => { external.suppressClick = false; }, 0);
    }
    return active;
  }
  function overViewport(event) {
    const rect = canvas.getBoundingClientRect();
    return rect.width > 0 && event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
  }
  function pickAt(event) {
    cast(event);
    for (const hit of ray.intersectObjects(pickables, true)) {
      if (!visibleThrough(hit.object)) continue;
      const selection = selectionOf(hit);
      if (selection) return { hit, point: hit.point.clone(), selection };
    }
    return null;
  }
  function planDrop(pick) {
    const selection = pick?.selection || null;
    if (external.sceneId) {
      const scene = (project.scenes || []).find(item => item.id === external.sceneId);
      if (!scene) return { error: 'That scene is no longer part of this project' };
      if (sceneIsEmpty(scene)) return { error: `Scene ${scene.name} has no objects` };
      const point = floorPointAt(pick?.point || emptyDropPoint(), pick?.hit);
      let placed;
      return { label: `Place ${scene.name} at ${point.x}, ${point.y}`,
        highlight: selection, point: pick?.point || new THREE.Vector3(point.x, point.floor, point.y),
        apply: next => { placed = placeSceneInstance(next, scene, { x: point.x, y: point.y }); },
        get select() { return placed ? { kind: 'entity', id: placed.group.rootId } : null; } };
    }
    if (external.assetId) {
      const asset = (project.assets || []).find(item => item.id === external.assetId);
      if (!asset) return { error: 'That asset is no longer part of this project' };
      const placesOnTop = asset.kind === 'model' && selection?.kind === 'entity'
        && (sceneInstanceOf(project, selection.id) || entityById.get(selection.id)?.modelAsset);
      if (selection?.kind === 'entity' && !placesOnTop) {
        if (sceneInstanceOf(project, selection.id)) return { error: 'Edit scene artwork in the scene editor, not on an individual layout part' };
        const entity = entityById.get(selection.id);
        if (!entity) return { error: 'That object no longer exists' };
        if (asset.kind === 'model') {
          try { requireModelAsset(project, asset.id); } catch (error) { return { error: error.message }; }
          return { label: `Set model ${asset.name} on ${entity.name}`, highlight: selection, apply: next => {
            const target = next.map.entities.find(item => item.id === entity.id);
            const floor = sectorAt(sectorGeometry(next), target.x, target.y)?.floorHeight || 0;
            const root = entityOrigin(target, floor);
            applyEntityModel(next, entity.id, asset.id);
            placeModelBase(next, target, asset.id, { x: root[0], y: root[2], z: root[1] });
          } };
        }
        try { requireImageAsset(project, asset.id, 'drop a sprite image instead'); } catch (error) { return { error: error.message }; }
        return { label: entity.type === 'ramp' ? `Set texture ${asset.name} on ${entity.name}` : `Set sprite ${asset.name} on ${entity.name}`,
          highlight: selection, apply: next => applyEntitySprite(next, entity.id, asset.id) };
      }
      // Dropping a model anywhere else places a new decoration that already carries it.
      if (asset.kind === 'model') {
        try { requireModelAsset(project, asset.id); } catch (error) { return { error: error.message }; }
        const point = floorPointAt(pick?.point || emptyDropPoint(), pick?.hit);
        const entityId = newId('entity');
        return { label: `Place ${asset.name} at ${point.x}, ${point.y}`, highlight: selection,
          point: pick?.point || new THREE.Vector3(point.x, point.floor, point.y),
          apply: next => {
            addEntityWithModel(next, { id: entityId, x: point.x, y: point.y, assetId: asset.id });
            const placed = next.map.entities.find(item => item.id === entityId);
            placeModelBase(next, placed, asset.id, { x: point.x, y: point.y, z: point.floor });
          },
          select: { kind: 'entity', id: entityId } };
      }
      if (!pick) return { error: 'Drop images on a wall, floor or ceiling' };
      const target = surfaceTargetFor(selection, pick.point);
      if (!target) return { error: 'Drop images on a wall, floor or ceiling' };
      try { requireImageAsset(project, asset.id); } catch (error) { return { error: error.message }; }
      return { label: `Apply ${asset.name} to ${describeSurfaceTarget(target)}`, highlight: selection, point: pick.point,
        apply: next => applySurfaceAsset(next, target, asset.id) };
    }
    if (external.entityId) {
      if (!pick) return { error: 'Drop objects on a wall, floor, ceiling or another object' };
      const entity = entityById.get(external.entityId);
      if (!entity) return { error: 'That object no longer exists' };
      if (selection?.kind === 'entity' && (selection.id === entity.id || selection.group?.includes(entity.id))) {
        return { error: `${entity.name} cannot be placed on itself` };
      }
      const point = floorPointAt(pick.point, pick.hit);
      return { label: `Move ${entity.name} to height ${point.floor} at ${point.x}, ${point.y}`, highlight: selection, point: pick.point,
        apply: next => moveEntityToFloor(next, entity.id, point.x, point.y, point.floor) };
    }
    return { error: 'Nothing to drop' };
  }
  function updateDropPreview(event) {
    clearDropPreview(); hideReadout();
    if (!overViewport(event)) return;
    const asset = external.assetId && (project.assets || []).find(item => item.id === external.assetId);
    const pick = pickAt(event);
    // Models and scenes are placed on empty space; other assets need a surface to land on.
    if (!pick && asset?.kind !== 'model' && !external.sceneId) { showReadout('Aim at a wall, floor, ceiling or object in the 3D view', 'warn'); return; }
    const plan = planDrop(pick);
    if (plan.error) { showReadout(plan.error, 'error'); return; }
    showReadout(plan.label);
    highlightDrop(plan.highlight, plan.point);
    canvas.dataset.dropPreview = plan.label;
  }

  listen(document, 'pointerdown', event => {
    if (event.button !== 0 || external.pointerId !== null) return;
    const source = dragSourceFrom(event.target);
    if (!source) return;
    external.pointerId = event.pointerId;
    external.assetId = source.asset?.id || null;
    external.entityId = source.entity?.id || null;
    external.sceneId = source.scene?.id || null;
    external.label = source.label;
    external.startX = event.clientX; external.startY = event.clientY;
  });
  listen(document, 'pointermove', event => {
    if (external.pointerId === null || event.pointerId !== external.pointerId) return;
    if (!external.active) {
      if (Math.hypot(event.clientX - external.startX, event.clientY - external.startY) < 5) return;
      external.active = true;
      ghost.hidden = false;
      document.body.classList.add('scene-dragging');
    }
    event.preventDefault();
    ghost.textContent = external.label;
    ghost.style.transform = `translate(${event.clientX + 14}px, ${event.clientY + 12}px)`;
    canvas.classList.toggle('scene-drop-target', overViewport(event));
    updateDropPreview(event);
  });
  listen(document, 'pointerup', event => {
    if (external.pointerId === null || event.pointerId !== external.pointerId) return;
    const active = external.active, over = active && overViewport(event);
    let plan = null;
    if (over) plan = planDrop(pickAt(event));
    endExternalDrag();
    if (!active || !over) return;
    if (!plan) { callbacks.error('Drop targets are walls, floors, ceilings and objects in the 3D view'); return; }
    if (plan.error) { callbacks.error(plan.error); return; }
    applyEdit(plan.apply, plan.label, () => { if (plan.select) callbacks.select?.(plan.select); });
  });
  listen(document, 'pointercancel', () => { if (external.pointerId !== null) endExternalDrag(); });
  // Tiles contain images that browsers would otherwise drag natively, which cancels pointer moves.
  listen(document, 'dragstart', event => {
    if (event.target?.closest?.('#asset-list .asset-tile, [data-object-id]')) event.preventDefault();
  });
  listen(document, 'click', event => {
    if (!external.suppressClick) return;
    external.suppressClick = false;
    event.stopPropagation(); event.preventDefault();
  }, true);

  listen(canvas, 'contextmenu', event => event.preventDefault());
  listen(canvas, 'pointerdown', event => {
    // What can be picked is read from the scene, and the scene fills in after this editor is
    // built: sector surfaces arrive with the renderer and objects as their assets load. Collecting
    // the pickable set once at creation therefore captured an empty scene, and nothing in the 3D
    // view could be clicked at all until an edit happened to refresh it. Refresh on the way in
    // instead, so the set is whatever is on screen at the moment of the click.
    collectSceneHandles();
    if (event.button !== 0 && event.button !== 2) return;
    canvas.focus();
    try { canvas.setPointerCapture(event.pointerId); } catch { /* capture is best effort */ }
    cast(event);
    // The right button flies the camera; a right click that never moves opens the menu and gives
    // up whatever drawing tool was armed. Looking around must not: placing a waypoint, turning the
    // view to see where the next one goes and clicking again is how a route is drawn.
    if (event.button === 2) {
      action = { kind: 'fly', x: event.clientX, y: event.clientY, startX: event.clientX, startY: event.clientY, moved: false };
      return;
    }
    const tool = callbacks.tool();
    if (tool === 'cut') {
      const point = cutPoint(event);
      if (!point) { callbacks.cut?.click(null); return; }
      callbacks.cut?.click(point); return;
    }
    if (tool === 'mesh-knife') { callbacks.meshKnife?.click(meshKnifePoint(event)); return; }
    if (tool !== 'select') {
      const hit = worldHit(), point = hit?.point || planePoint(0);
      if (!point) { callbacks.error('Aim at a floor or the ground plane to place geometry'); return; }
      if (tool === 'entity') callbacks.place({ x: point.x, y: point.z, z: point.y });
      else if (tool === 'path') callbacks.pathPoint?.({ x: point.x, y: point.z, z: point.y });
      else { action = { kind: 'room', start: point.clone(), end: point.clone() }; roomOutline.visible = true; }
      return;
    }
    // A face of the volume being formed is grabbed where it is drawn, the way a wall is: the
    // plate covers the side, so the surface under the pointer is the side that moves.
    const volume = formVolume();
    const modified = event.ctrlKey || event.metaKey;
    const face = volume && !modified ? faceAt(event) : null;
    if (face && selected) {
      const center = new THREE.Vector3(volume.center.x, volume.center.z, volume.center.y);
      action = { kind: 'transform', mode: 'form', axis: face.axis, side: face.side, selection: { ...selected },
        x: event.clientX, y: event.clientY, origin: center.clone(), drag: axisDragStart(event, center, face.axis),
        // The volume the drag started from: reading it back from the live project would add each
        // frame's growth to the next, which is how a small drag used to turn a room-sized zone
        // into a tower.
        startAxis: volumeAxis(project, selected.id, face.axis),
        baseline: project, moved: false };
      paintFaces(face.key);
      canvas.dataset.transform = `form:${face.key}`;
      return;
    }
    // A square between two arrows moves on both of their axes: Godot's planar handle.
    const plane = selected && !modified ? planeAt(event) : null;
    if (plane) {
      const origin = handles.position.clone();
      action = { kind: 'planeMove', plane: plane.plane, normal: plane.normal, selection: { ...selected },
        x: event.clientX, y: event.clientY, origin, baseline: project, moved: false };
      canvas.dataset.transform = `plane:${plane.plane}`;
      return;
    }
    const axis = selected && !modified ? axisAt(event) : null;
    if (axis) {
      if (mode !== 'move' && selected.kind !== 'entity') { callbacks.error('Select an object to rotate or scale; geometry uses Move'); return; }
      const origin = handles.position.clone();
      const entity = selected.kind === 'entity' ? entityById.get(selected.id) : null;
      const localBounds = mode === 'scale' && entity?.modelAsset && !entity.area ? modelBoundsForAsset(entity.modelAsset) : null;
      const pivotOffset = localBounds ? modelScalePivotOffset(entity, localBounds, 'base') : null;
      action = { kind: 'transform', mode, axis, selection: { ...selected }, x: event.clientX, y: event.clientY,
        origin, drag: axisDragStart(event, origin, axis, ['brushEdge', 'brushVertex'].includes(selected.kind)),
        startAxis: volumeAxis(project, selected.id, axis),
        reference: GIZMO_LENGTH * handles.scale.x,
        turn: screenAngle(screenXY(origin), pointerXY(event)), baseline: project, moved: false, pivotOffset };
      canvas.dataset.transform = `transform:${axis}`;
      return;
    }
    // An arrow standing on a face is that face: aiming at the handle and aiming at the plane are
    // the same edit, and the handle is the only one of the two a mapper can see.
    const arrowHit = hits(brushArrowGroup)[0];
    const arrowFace = arrowHit?.object.userData.brushFace;
    // Recorded so a test (and the browser's own inspector) can tell an arrow pick from a face pick.
    canvas.dataset.brushArrowPick = arrowFace === undefined ? '' : String(arrowFace);
    const arrowed = arrowFace !== undefined && selected?.kind?.startsWith('brush')
      ? { kind: 'brushFace', id: selected.id, face: arrowFace, point: arrowHit.point } : null;
    const edgeHit = !arrowed ? brushEdgeHit(event) : null;
    const hit = arrowed || edgeHit || hits(pathGroup)[0] || hits(vertexGroup)[0] || iconHit() || worldHit();
    let selection = arrowed ? { ...arrowed } : edgeHit ? edgeHit.selection : hit ? { ...selectionOf(hit) } : null;
    if (selection?.kind === 'wall' && hit?.point) {
      const wall = wallById.get(selection.id);
      const right = sectorById.get(wall?.right?.sectorId), left = sectorById.get(wall?.left?.sectorId);
      if (right && left && !(wall.solid && wall.openings?.length)) {
        const lowerTop = Math.min(right.ceilingHeight, left.ceilingHeight, Math.max(right.floorHeight, left.floorHeight));
        const upperBottom = Math.max(right.floorHeight, left.floorHeight, Math.min(right.ceilingHeight, left.ceilingHeight));
        if (hit.point.y < lowerTop) selection.part = 'lower';
        else if (hit.point.y > upperBottom) selection.part = 'upper';
      }
    }
    let pickedCornerFromFace = false;
    if (selection?.kind === 'brush' && callbacks.brushMode?.() === 'vertex' && hit?.point) {
      const source = hit.object.userData.selectionRanges
        ? selectionAtTriangle(hit.object.userData.selectionRanges, hit.faceIndex) : parentSelection(hit.object);
      const faceIndex = hit.object.userData.brushFace ?? source?.face;
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      const face = brush && facesOf(brush)[faceIndex];
      if (face) {
        const plane = facePlane(face), vertices = brushVertices(brush);
        const nearest = vertices.reduce((best, point, index) => {
          const planeDistance = Math.abs(point[0] * plane.normal[0] + point[1] * plane.normal[1]
            + point[2] * plane.normal[2] - plane.distance);
          if (planeDistance > 1e-4) return best;
          const distance = Math.hypot(point[0] - hit.point.x, point[1] - hit.point.z, point[2] - hit.point.y);
          return !best || distance < best.distance ? { index, distance } : best;
        }, null);
        if (nearest) {
          selection = { kind: 'brushVertex', id: brush.id, index: nearest.index };
          pickedCornerFromFace = true;
        }
      }
    }
    if (selection?.kind === 'brush' && callbacks.brushMode?.() === 'edge' && hit?.point) {
      const source = hit.object.userData.selectionRanges
        ? selectionAtTriangle(hit.object.userData.selectionRanges, hit.faceIndex) : parentSelection(hit.object);
      const faceIndex = hit.object.userData.brushFace ?? source?.face;
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      if (brush) {
        const geometry = brushGeometry(brush), face = geometry.faces[faceIndex];
        let nearest = null;
        if (face) geometry.edges.forEach((edge, index) => {
          if (!edge.every(endpoint => face.points.some(point =>
            Math.hypot(...point.map((value, axis) => value - endpoint[axis])) < 1e-4))) return;
          const a = new THREE.Vector3(edge[0][0], edge[0][2], edge[0][1]);
          const b = new THREE.Vector3(edge[1][0], edge[1][2], edge[1][1]);
          const closest = new THREE.Line3(a, b).closestPointToPoint(hit.point, true, new THREE.Vector3());
          const distance = closest.distanceToSquared(hit.point);
          if (!nearest || distance < nearest.distance) nearest = { index, distance };
        });
        if (nearest) selection = { kind: 'brushEdge', id: brush.id, index: nearest.index };
      }
    }
    // A route's arrows belong where its line was clicked, so the pick records that place as a
    // fraction of the route rather than a fixed point that the route would leave behind.
    if (selection?.kind === 'path' && hit?.point) {
      const path = (project.paths || []).find(item => item.id === selection.id);
      if (path) selection.at = pathFraction(path, hit.point);
    }
    if (modified) {
      action = { kind: 'pendingMarquee', start: pointerXY(event), picked: selection,
        snapshot: callbacks.marqueeStart(), additive: event.shiftKey };
      return;
    }
    // A brush face drags along its normal, and a brush corner drags on the plane through it
    // that faces the camera. Both are live, so the brush reshapes under the pointer.
    if (selection?.kind === 'brushFace') {
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        callbacks.select(selection, { additive: true });
        return;
      }
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      const entry = brush && brushGeometry(brush).faces[selection.face];
      if (!entry || !hit?.point) { callbacks.select(selection); return; }
      callbacks.select(selection);
      // The plane's normal is in the map's axes (x, y, **z up**); the pointer is followed in the
      // view's (x, y up, z). Handing the drag the map's normal made the dot product below compare
      // two different frames: a face pointing along map +y moved only when the mouse went sideways,
      // and an up-facing one only when it did not move at all. So the normal is turned into the
      // view's axes here, once, and the drag works on every face the same way.
      const normal = entry.plane.normal;
      action = { kind: 'brushFace', selection: { ...selection, selectedFaces: callbacks.selection()?.selectedFaces },
        normal: new THREE.Vector3(normal[0], normal[2], normal[1]),
        origin: hit.point.clone(), press: hit.point.clone(), x: event.clientX, y: event.clientY,
        distance: 0, baseline: project, moved: false };
      return;
    }
    if (selection?.kind === 'brushVertex') {
      if (event.ctrlKey || event.metaKey || event.shiftKey) {
        callbacks.select(selection, { additive: true });
        return;
      }
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      const vertex = brush && brushVertices(brush)[selection.index];
      if (!vertex) { callbacks.select(selection); return; }
      callbacks.select(selection);
      action = { kind: 'brushVertex', selection: { ...selection, selectedVertices: callbacks.selection()?.selectedVertices },
        start: new THREE.Vector3(vertex[0], vertex[2], vertex[1]),
        press: pickedCornerFromFace ? hit.point.clone() : new THREE.Vector3(vertex[0], vertex[2], vertex[1]),
        x: event.clientX, y: event.clientY,
        baseline: project, moved: false };
      return;
    }
    if (selection?.kind === 'brushEdge') {
      if (event.shiftKey) { callbacks.select(selection, { additive: true }); return; }
      const brush = (project.map.brushes || []).find(item => item.id === selection.id);
      const edge = brush && brushGeometry(brush).edges[selection.index];
      if (!edge || !hit?.point) { callbacks.select(selection); return; }
      callbacks.select(selection);
      const midpoint = edge[0].map((value, axis) => (value + edge[1][axis]) / 2);
      action = { kind: 'brushEdge', selection: { ...selection, selectedEdges: callbacks.selection()?.selectedEdges },
        start: new THREE.Vector3(midpoint[0], midpoint[2], midpoint[1]), press: hit.point.clone(),
        x: event.clientX, y: event.clientY, baseline: project, moved: false };
      return;
    }
    // Dragging a brush body moves it, the way grabbing a brush in TrenchBroom does; the arrows
    // on the selection are for constraining a move to one axis.
    if (selection?.kind === 'brush') {
      const additive = Boolean(event.ctrlKey || event.metaKey || event.shiftKey);
      callbacks.select(selection, { additive });
      if (additive) return;
      if (mode === 'move' && hit?.point) {
        action = { kind: 'brushMove', selection: { ...callbacks.selection() }, origin: hit.point.clone(),
          x: event.clientX, y: event.clientY, baseline: project, moved: false };
      }
      return;
    }
    if (selection?.kind === 'sector') {
      selection.surface = selectionOf(hit)?.surface || callbacks.surface();
      const additive = Boolean(event.ctrlKey || event.metaKey || event.shiftKey);
      callbacks.select(selection, { additive });
      if (additive) return;
      if (mode === 'move') {
        action = { kind: 'surface', selection: { ...callbacks.selection() }, axis: 'y', start: hit.point.clone(), x: event.clientX, y: event.clientY,
          drag: axisDragStart(event, hit.point.clone(), 'y'),
          startHeight: sectorById.get(selection.id)?.[selection.surface] ?? hit.point.y, moved: false, endHeight: null, baseline: project };
      }
      return;
    }
    callbacks.select(selection, { additive: Boolean(event.ctrlKey || event.metaKey) });
    // Pressing an object in Move mode carries it: a drag places it on the surface under the pointer,
    // the way dropping one from the asset browser does. A press that never travels is a select.
    if (mode === 'move' && selection?.kind === 'entity' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const live = callbacks.selection() || selection;
      const entity = entityById.get(live.id);
      if (entity) {
        action = { kind: 'surfaceDrag', selection: { ...live },
          ids: new Set([live.id, ...(live.group || [])]), x: event.clientX, y: event.clientY,
          baseline: project, base: { x: entity.x, y: entity.y }, baseHeight: baseHeightOf(entity), moved: false,
          // A model's pivot can sit anywhere in it; what lands on the surface is its base.
          footing: !live.group?.length && entity.modelAsset
            ? modelPivotOffset(entity, modelBoundsForAsset(entity.modelAsset), 'base') : null };
        canvas.dataset.transform = 'surface';
        return;
      }
    }
    // A waypoint cube can be grabbed and dragged straight away, which is how a route is usually
    // reshaped: pick it up where it is and drop it where it belongs. The axis arrows that appear
    // on selection are for the moves this cannot express — height, and a single axis.
    if (hit?.object.userData.pathPoint) {
      const point = hit.object.position.clone();
      action = { kind: 'pathPoint', selection: { ...selection }, x: event.clientX, y: event.clientY,
        start: point, end: point.clone(), baseline: project, moved: false };
    }
  });
  listen(canvas, 'pointermove', event => {
    lastPointer = { clientX: event.clientX, clientY: event.clientY };
    if (!action && callbacks.tool() === 'cut') {
      collectSceneHandles(); cast(event);
      callbacks.cut?.hover(cutPoint(event)); return;
    }
    if (!action && callbacks.tool() === 'mesh-knife') {
      collectSceneHandles(); cast(event);
      callbacks.meshKnife?.hover(meshKnifePoint(event)); return;
    }
    if (!action) { if (selected) updateHover(event); return; }
    if (action.kind === 'pendingMarquee' || action.kind === 'marquee') {
      const point = pointerXY(event);
      if (action.kind === 'pendingMarquee') {
        if (Math.hypot(point[0] - action.start[0], point[1] - action.start[1]) < 40) return;
        action.kind = 'marquee';
        try { action.candidates = projectMarqueeCandidates(action.snapshot); }
        catch (error) { callbacks.error(`Cannot select in 3D: ${error.message}`); cancel(); return; }
      }
      updateMarquee(event);
      return;
    }
    if (action.kind === 'fly') {
      if (!action.moved && Math.hypot(event.clientX - action.startX, event.clientY - action.startY) >= 3) action.moved = true;
      yaw += (event.clientX - action.x) * .003;
      pitch = THREE.MathUtils.clamp(pitch - (event.clientY - action.y) * .003, -1.48, 1.48);
      action.x = event.clientX; action.y = event.clientY; return;
    }
    cast(event);
    if (action.kind === 'room') {
      const point = planePoint(action.start.y);
      if (point) { action.end.copy(point); updateRoomOutline(action.start, action.end, action.start.y + 1); }
      return;
    }
    if (action.kind === 'pathPoint') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 4) return;
      action.moved = true;
      const point = planePoint(action.start.y);
      if (!point) return;
      action.end.copy(point);
      const delta = { x: action.end.x - action.start.x, y: action.end.z - action.start.z, z: 0 };
      liveDrag(action.selection, action.baseline, 'move', delta,
        `Waypoint ${Math.round(action.end.x)}, ${Math.round(action.end.z)}`, event.altKey ? 0 : callbacks.grid());
      handles.position.copy(action.end);
      return;
    }
    if (action.kind === 'surface') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 4) return;
      action.moved = true;
      const distance = dragAlong(event, action.drag);
      const height = snapValue(action.startHeight + distance, event.altKey ? 0 : callbacks.grid());
      action.endHeight = height;
      const name = action.selection.surface === 'ceilingHeight' ? 'Ceiling' : 'Floor';
      showReadout(`${name} ${action.startHeight} → ${height}`);
      canvas.dataset.surfaceHeight = String(height);
      // Apply as the pointer moves: the world is rebuilt incrementally, so the
      // geometry follows the cursor instead of snapping when the button is released.
      liveDrag(action.selection, action.baseline, 'move', { x: 0, y: 0, z: height - action.startHeight }, `3D ${name.toLowerCase()} height ${height}`, event.altKey ? 0 : callbacks.grid());
      return;
    }
    if (action.kind === 'brushMove') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 3) return;
      action.moved = true;
      const facing = camera.getWorldDirection(new THREE.Vector3()).negate();
      const point = rayPlaneHit(action.origin.toArray(), facing.toArray(), ray.ray.origin.toArray(), ray.ray.direction.toArray());
      if (!point) return;
      const grid = moveGrid(event);
      let dx = point[0] - action.origin.x, dz = point[2] - action.origin.z;
      if (grid) { dx = Math.round(dx / grid) * grid; dz = Math.round(dz / grid) * grid; }
      showReadout(`${Math.round(dx)}, ${Math.round(dz)}`);
      liveDrag(action.selection, action.baseline, 'move', { x: dx, y: dz, z: 0 }, '3D brush moved', 0);
      return;
    }
    if (action.kind === 'brushFace' || action.kind === 'brushVertex' || action.kind === 'brushEdge') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 2) return;
      action.moved = true;
      // The pointer is followed on a plane through the grabbed point that faces the camera; the
      // travel along the face normal (or the corner's own plane) is the edit.
      const facing = camera.getWorldDirection(new THREE.Vector3()).negate();
      const point = rayPlaneHit(action.press.toArray(), facing.toArray(), ray.ray.origin.toArray(), ray.ray.direction.toArray());
      if (!point) return;
      const moved = new THREE.Vector3(point[0], point[1], point[2]).sub(action.press);
      const grid = event.altKey ? 0 : callbacks.grid();
      if (action.kind === 'brushFace') {
        let distance = moved.dot(action.normal);
        if (grid) distance = Math.round(distance / grid) * grid;
        action.selection.distance = distance;
        showReadout(`Face ${distance >= 0 ? '+' : '\u2212'}${Math.abs(Math.round(distance * 10) / 10)}`);
        liveDrag(action.selection, action.baseline, 'move', { distance }, `3D face ${Math.round(distance)}`, 0);
        return;
      }
      if (grid) moved.set(snapValue(moved.x, grid), snapValue(moved.y, grid), snapValue(moved.z, grid));
      const target = action.start.clone().add(moved);
      action.selection.target = [target.x, target.z, target.y];
      showReadout(`${action.kind === 'brushEdge' ? 'Edge' : 'Corner'} ${Math.round(target.x)}, ${Math.round(target.z)}, ${Math.round(target.y)}`);
      action.remapped = liveDrag(action.selection, action.baseline, 'move', { x: 0, y: 0, z: 0 }, '3D component', 0);
      return;
    }
    if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 2) return;
    action.moved = true;
    if (action.mode === 'form') {
      // One face moves and the opposite one stays where it is, so the volume's middle travels
      // half the drag. Shift is the other way round: both faces move and the middle does not.
      const key = axisField(action.axis);
      const amount = dragAlong(event, action.drag);
      const symmetric = event.shiftKey;
      // A round volume has no sides to tell apart, so its arrows fall back to the positive one.
      const side = action.side || 1;
      // The grabbed face snaps; the face opposite it is then held exactly where it is, which is
      // why the middle is *derived* and never snapped again.
      const next = formDrag({ centre: action.startAxis.centre, size: action.startAxis.size, amount, side,
        symmetric, grid: callbacks.grid() });
      // The size is not rounded again: `formDrag` put the grabbed face on the grid, and rounding
      // the size a second time would move the face that is supposed to be pinned.
      const size = next.size;
      const direction = axisDirection(action.axis);
      // Sideways the shift is the middle's own travel. Vertically the stored number is the floor,
      // so it moves by the shift less the half-side the size gained.
      const offset = action.axis === 'y'
        ? { x: 0, y: 0, z: next.shift - (size - action.startAxis.size) / 2 }
        : { x: direction[0] * next.shift, y: direction[2] * next.shift, z: 0 };
      showReadout(`${key} ${action.side ? (action.side > 0 ? '+' : '−') : ''} → ${size}${symmetric ? ' (both sides)' : ''}`);
      canvas.dataset.formSize = `${key}=${size}`;
      canvas.dataset.formBoth = symmetric ? 'on' : 'off';
      action.formKey = key; action.formSize = size;
      liveDrag(action.selection, action.baseline, 'form', { sizes: { [key]: size }, offset },
        `3D form ${key} ${size}${symmetric ? ' (both sides)' : ''}`);
      return;
    }
    if (action.kind === 'surfaceDrag') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 3) return;
      action.moved = true;
      cast(event);
      const hit = surfaceBelow(action.ids);
      if (!hit?.point) return;
      const grid = moveGrid(event);
      const x = snapValue(hit.point.x, grid), y = snapValue(hit.point.z, grid);
      // The height is the surface itself: snapping it would sink the object into a car roof or
      // lift it off a slope.
      const height = hit.point.y;
      const footing = action.footing || { x: 0, y: 0, z: 0 };
      showReadout(`${x}, ${y}, ${Math.round(height)}`);
      canvas.dataset.surfaceHit = `${Math.round(hit.point.x)},${Math.round(hit.point.z)},${Math.round(height)}`;
      liveDrag(action.selection, action.baseline, 'move',
        { x: x - footing.x - action.base.x, y: y - footing.y - action.base.y, z: height - footing.z - action.baseHeight },
        `3D move ${Math.round(x)}, ${Math.round(y)}`, 0);
      return;
    }
    if (action.kind === 'planeMove') {
      if (!action.moved && Math.hypot(event.clientX - action.x, event.clientY - action.y) < 2) return;
      action.moved = true;
      cast(event);
      const normal = axisDirection(action.normal);
      const point = rayPlaneHit(action.origin.toArray(), normal, ray.ray.origin.toArray(), ray.ray.direction.toArray());
      if (!point) return;
      const moved = new THREE.Vector3(point[0], point[1], point[2]).sub(action.origin);
      // Held Shift (or Alt) places the object exactly, without the grid.
      const grid = event.shiftKey || event.altKey ? 0 : callbacks.grid();
      if (grid) {
        const onPlane = ['x', 'y', 'z'].filter(key => key !== action.normal);
        moved.set(...[moved.x, moved.y, moved.z].map((value, index) =>
          onPlane.includes(['x', 'y', 'z'][index]) ? snapValue(value, grid) : 0));
      }
      // The editor stores map axes: x, y are the floor and z is up.
      const delta = { x: moved.x, y: moved.z, z: moved.y };
      showReadout(`${action.plane.toUpperCase()} ${Math.round(moved.x)}, ${Math.round(moved.z)}, ${Math.round(moved.y)}`);
      liveDrag(action.selection, action.baseline, 'move', delta, `3D move ${action.plane.toUpperCase()}`, 0);
      return;
    }
    if (action.mode === 'move') {
      const amount = dragAlong(event, action.drag);
      const direction = axisDirection(action.axis);
      if (action.selection.kind === 'brushEdge' || action.selection.kind === 'brushVertex') {
        const grid = event.altKey ? 0 : callbacks.grid();
        const shift = grid ? Math.round(amount / grid) * grid : amount;
        const target = action.origin.clone().addScaledVector(new THREE.Vector3(...direction), shift);
        action.selection.target = [target.x, target.z, target.y];
        showReadout(`${action.selection.kind === 'brushEdge' ? 'Edge' : 'Corner'} ${target.x.toFixed(2)}, ${target.z.toFixed(2)}, ${target.y.toFixed(2)}`);
        action.remapped = liveDrag(action.selection, action.baseline, 'move', {}, '3D component moved', 0);
        return;
      }
      const delta = { x: direction[0] * amount, y: direction[2] * amount, z: direction[1] * amount };
      const grid = moveGrid(event);
      liveDrag(action.selection, action.baseline, 'move', delta,
        `3D move ${axisByKey(action.axis)?.name} ${Math.round(amount)}${grid ? '' : ' (no snap)'}`, grid);
      return;
    }
    if (action.mode === 'rotate') {
      // A ring is followed, not measured: the pointer's angle around the gizmo is the turn, which
      // is what makes a ring grab feel like grabbing the ring.
      const turn = ringDegrees({ axis: axisDirection(action.axis), viewDirection: viewDirection(),
        from: action.turn, to: screenAngle(screenXY(action.origin), pointerXY(event)) });
      const delta = ringDelta(action.axis, turn);
      const base = action.baseline.map.entities.find(entity => entity.id === action.selection.id);
      if (!event.ctrlKey) for (const key of Object.keys(delta)) delta[key] = rotationDetent(delta[key],
        key === 'angle' ? base?.angle || 0 : base?.modelTilt?.[key] || 0);
      const label = delta.angle !== undefined ? `yaw ${Math.round(delta.angle)}deg`
        : delta.pitch !== undefined ? `pitch ${Math.round(delta.pitch)}deg` : `roll ${Math.round(delta.roll)}deg`;
      liveDrag(action.selection, action.baseline, 'rotate', delta, `3D rotate ${label}`);
      return;
    }
    // The last branch is Scale and nothing else: a transform whose mode this code does not know
    // must do nothing, not resize whatever is selected.
    if (action.mode !== 'scale') return;
    const factor = scaleFactorFromDrag({ amount: dragAlong(event, action.drag), reference: action.reference });
    liveDrag(action.selection, action.baseline, 'scale', { scale: factor, pivotOffset: action.pivotOffset },
      hasVolume ? `3D volume ${Math.round(factor * 100)}%` : `3D scale ${Math.round(factor * 100)}%`);
  });
  listen(canvas, 'pointerup', event => {
    const completed = action; action = null; keys.clear(); roomOutline.visible = false;
    canvas.dataset.transform = '';
    if (!completed) return;
    if (completed.kind === 'pendingMarquee') {
      callbacks.select(completed.picked, { additive: true });
      return;
    }
    if (completed.kind === 'marquee') {
      marqueeOverlay.hidden = true;
      callbacks.marqueeUpdate(completed.snapshot, completed.hits, completed.additive, true);
      return;
    }
    if (completed.kind === 'fly') {
      // A right click that stayed put is a context menu request, not a camera drag.
      if (!completed.moved) {
        callbacks.clearTool?.();
        cast(event);
        const contextHit = iconHit() || worldHit();
        callbacks.menu?.(event, contextHit ? selectionOf(contextHit) : null);
      }
      return;
    }
    if (completed.kind === 'room') { callbacks.room(completed.start, completed.end); return; }
    if (completed.kind === 'surface') {
      hideReadout();
      canvas.dataset.surfaceHeight = '';
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      const name = completed.selection.surface === 'ceilingHeight' ? 'ceiling' : 'floor';
      callbacks.liveFinish(`3D ${name} height ${completed.endHeight}`);
      return;
    }
    if (completed.kind === 'pathPoint') {
      hideReadout();
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      callbacks.liveFinish(`3D waypoint moved to ${Math.round(completed.end.x)}, ${Math.round(completed.end.z)}`);
      return;
    }
    if (completed.kind === 'brushMove') {
      hideReadout();
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      callbacks.liveFinish('3D brush moved');
      select(callbacks.selection());
      return;
    }
    if (completed.kind === 'brushFace') {
      hideReadout();
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      callbacks.liveFinish(`3D face ${Math.round(completed.selection.distance || 0)}`);
      select(callbacks.selection());
      return;
    }
    if (completed.kind === 'brushVertex') {
      hideReadout();
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      if (callbacks.liveFinish('3D brush corner moved') && completed.remapped) callbacks.remapVertices(completed.remapped);
      select(callbacks.selection());
      return;
    }
    if (completed.kind === 'brushEdge') {
      hideReadout();
      if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
      if (callbacks.liveFinish('3D brush edge moved') && completed.remapped) callbacks.remapEdges(completed.remapped);
      select(callbacks.selection());
      return;
    }
    if (!completed.moved) { callbacks.liveFinish(null); select(callbacks.selection()); return; }
    if (completed.selection?.kind === 'brushEdge' || completed.selection?.kind === 'brushVertex') {
      hideReadout();
      if (callbacks.liveFinish('3D component moved') && completed.remapped) {
        if (completed.selection.kind === 'brushEdge') callbacks.remapEdges(completed.remapped);
        else callbacks.remapVertices(completed.remapped);
      }
      select(callbacks.selection());
      return;
    }
    if (completed.formKey) { hideReadout(); canvas.dataset.formSize = ''; canvas.dataset.formBoth = ''; }
    callbacks.liveFinish(completed.selection?.kind === 'pathPoint' ? '3D waypoint moved'
      : completed.formKey ? `3D ${completed.formKey} ${completed.formSize}` : `3D ${completed.mode || mode}`);
  });
  function cancel({ keepCut = false } = {}) {
    if (action?.kind === 'marquee') callbacks.marqueeCancel(action.snapshot);
    marqueeOverlay.hidden = true;
    action = null; keys.clear(); roomOutline.visible = false;
    hideReadout(); canvas.dataset.surfaceHeight = '';
    callbacks.liveFinish(null, { revert: true });
    if (!keepCut) callbacks.cut?.cancel();
    select(callbacks.selection());
  }
  listen(canvas, 'pointercancel', cancel);
  listen(canvas, 'lostpointercapture', () => { if (action) cancel(); });
  listen(canvas, 'blur', () => cancel({ keepCut: true }));
  listen(window, 'blur', cancel);
  listen(canvas, 'keydown', event => {
    if (action && (event.ctrlKey || event.metaKey) && ['KeyZ', 'KeyY'].includes(event.code)) cancel();
    if (callbacks.tool() === 'cut' && ['Enter', 'Escape', 'Backspace', 'Delete'].includes(event.code)) {
      event.preventDefault(); event.stopPropagation();
      if (event.code === 'Enter') callbacks.cut?.finish(); else if (event.code === 'Escape') cancel();
      else if (event.code === 'Delete') callbacks.cut?.remove(); else callbacks.cut?.back();
      return;
    }
    if (callbacks.tool() === 'mesh-knife' && ['Enter', 'Escape', 'Backspace', 'Delete'].includes(event.code)) {
      event.preventDefault(); event.stopPropagation();
      if (event.code === 'Enter') callbacks.meshKnife?.finish();
      else if (event.code === 'Escape') callbacks.meshKnife?.cancel();
      else callbacks.meshKnife?.back();
      return;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'ShiftLeft', 'ShiftRight'].includes(event.code)
      && !(event.code === 'KeyA' && (event.ctrlKey || event.metaKey))) { event.preventDefault(); keys.add(event.code); }
    if (event.code === 'Escape') cancel();
    if (event.code === 'Delete' && selected) callbacks.remove({ ...selected });
  });
  listen(canvas, 'keyup', event => keys.delete(event.code));
  listen(canvas, 'wheel', event => { event.preventDefault(); speed = THREE.MathUtils.clamp(speed * Math.exp(-event.deltaY * .001), 16, 8192); }, { passive: false });
  listen(canvas, 'dblclick', event => { cast(event); const hit = iconHit() || worldHit(); const target = hit && selectionOf(hit); if (target?.kind === 'entity') callbacks.script(target.id); });

  // Ceilings are part of the merged world now, so they are cut away in the shader at the
  // camera's height instead of being hidden one mesh at a time. The count is reported
  // from the sectors themselves, which is also what the cut is decided on.
  function updateCeilings(dt, force = false) {
    ceilingTimer -= dt;
    if (!force && ceilingTimer > 0) return;
    ceilingTimer = .1;
    view.ceilings(showCeilings);
    let visible = 0, total = 0;
    for (const sector of sectors) {
      if (sector.sky || sector.ceilingHeight <= sector.floorHeight) continue;
      total++;
      if (showCeilings || camera.position.y < sector.ceilingHeight - 2) visible++;
    }
    canvas.dataset.ceilings = `${visible}/${total}`;
  }
  updateCeilings(0, true);

  return {
    select, fit,
    rendererLease: view.rendererLease,
    suspended: () => !view.rendererLease.isActive(),
    resources: view.resources,
    modelsReady: view.modelsReady,
    modelsLoading: view.modelsLoading,
    /**
     * Apply an edited project without rebuilding the renderer. Returns false when
     * the change introduces artwork that is not decoded yet, so the caller falls
     * back to a full reload for that rare case.
     */
    update(next) {
      if (!view.setProject || !view.setProject(next)) return false;
      project = next;
      state.entities = runtimeEntities(next);
      refreshProjectData();
      select(callbacks.selection(), { rebuildHandles: false });
      rebuildOverlays();
      return true;
    },
    mode(value) { mode = value; select(callbacks.selection()); },
    /**
     * The live uniforms of the effect a shader is drawing with, or null.
     *
     * A panel turns these dials directly while it is being dragged — no recompile, no rebuild — and
     * commits the number to the project when the slider is let go.
     */
    shaderUniforms(id) { return view.effectOf?.(id)?.uniforms || null; },
    /**
     * A native water dial being dragged, and the commit that follows it. The 3D view is the same
     * renderer the game uses, so the pool answers the slider exactly as it will in play.
     */
    referenceWaterDial(id, name, value) { view.setReferenceWaterDial?.(id, name, value); },
    commitReferenceWaterDial(id, name) { view.clearReferenceWaterDial?.(id, name); },
    /** Does the selection have a volume? Form and volume scaling only apply when it does. */
    hasVolume(value) { hasVolume = Boolean(value); select(callbacks.selection(), { rebuildHandles: false }); },
    /** Engine tweaks (render resolution, FOV, brightness) apply to the editor preview too. */
    settings(values) { Object.assign(state.settings, values || {}); },
    pose() { return { position: camera.position.clone(), yaw, pitch, speed }; },
    /**
     * What the view is actually drawing, for a report or an automation run.
     *
     * "The 3D view shows nothing" is either an empty scene or a camera pointed away from it, and
     * these are the numbers that tell the two apart without a screenshot.
     */
    stats() {
      let objects = 0, triangles = 0;
      scene.traverse(object => {
        if (!object.isMesh && !object.isLine && !object.isLineSegments) return;
        objects++;
        const geometry = object.geometry;
        if (!geometry) return;
        const count = geometry.index ? geometry.index.count : geometry.attributes?.position?.count || 0;
        triangles += Math.floor(count / 3);
      });
      let brushTriangles = 0, brushMeshes = 0;
      for (const child of brushGroup.children) {
        brushMeshes++;
        const geometry = child.geometry;
        const count = geometry?.index ? geometry.index.count : geometry?.attributes?.position?.count || 0;
        brushTriangles += Math.floor(count / 3);
      }
      // How far the water moves, so "the waves do nothing" is answerable without a screenshot: the
      // spread of a still surface is a flat top face's own height, an animated one is bigger.
      let waterSpread = 0;
      for (const mesh of waterMeshes) {
        const position = mesh.geometry?.attributes?.position;
        if (!position) continue;
        let low = Infinity, high = -Infinity;
        for (let index = 1; index < position.array.length; index += 3) {
          low = Math.min(low, position.array[index]); high = Math.max(high, position.array[index]);
        }
        if (Number.isFinite(low)) waterSpread = Math.max(waterSpread, high - low);
      }
      // The lighting the shader is actually holding, so a panel change can be checked as applied
      // rather than inferred from a screenshot.
      const lighting = view.lightingReport?.() || null;
      // The editor's own state, handed to the probe so a scenario can read a rendered pixel.
      // Hand the probe this editor's own state: a freshly rebuilt view has not drawn a frame yet,
      // and waiting for one is not something a caller of stats() should have to know about.
      const probe = (x, y) => view.probePixel?.(x, y, state);
      return { objects, triangles, brushMeshes, brushTriangles, handles: brushHandleGroup.children.length,
        mediaError: canvas.dataset.mediaError || null, lighting, probe,
        waterMeshes: waterMeshes.length, waterSpread: Math.round(waterSpread * 100) / 100,
        position: camera.position.toArray().map(value => Math.round(value)),
        far: Math.round(camera.far) };
    },
    /** Every model material the view draws, with what decides whether and how it shows. */
    modelMaterials() {
      const seen = new Map();
      scene.traverse(node => {
        if (!node.isMesh || !parentSelection(node)) return;
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          if (!material || seen.has(material)) continue;
          const map = material.map?.image;
          seen.set(material, { name: material.name, type: material.type, visible: material.visible && node.visible,
            transparent: material.transparent, opacity: material.opacity, depthWrite: material.depthWrite,
            alphaTest: material.alphaTest, alphaHash: Boolean(material.alphaHash), side: material.side,
            transmission: material.transmission ?? null, map: map ? [map.width, map.height] : null,
            // Whether the picture behind the map still has pixels: a released source, or a canvas
            // fitted from one, draws black and looks exactly like a model with no texture at all.
            fitted: map?.dataset?.fittedFrom ?? null, sample: samplePixels(map) });
        }
      });
      return [...seen.values()];
    },
    frame(dt) {
      if (!view.rendererLease.isActive()) return;
      canvas.dataset.frameRan = String(Number(canvas.dataset.frameRan || 0) + 1);
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      // The renderer owns the drawing-buffer size (Engine tweaks render resolution).
      camera.aspect = rect.width / rect.height; camera.updateProjectionMatrix();
      if (action?.kind === 'fly') {
        rightVector.set(-Math.sin(yaw), 0, Math.cos(yaw));
        motionVector.copy(direction(forwardVector)).multiplyScalar(Number(keys.has('KeyW')) - Number(keys.has('KeyS')))
          .addScaledVector(rightVector, Number(keys.has('KeyD')) - Number(keys.has('KeyA')));
        motionVector.y += Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
        if (motionVector.lengthSq()) {
          action.moved = true;
          camera.position.addScaledVector(motionVector.normalize(), speed * Math.min(dt, .05) * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 4 : 1));
        }
      }
      camera.lookAt(lookTarget.copy(camera.position).add(direction(forwardVector)));
      // A gizmo arm is about an eighth of the viewport, whatever the distance: the world size that
      // projects to that is the perspective scale at the gizmo's depth. Dividing the distance by
      // the canvas height instead — which is what this did — makes the gizmo shrink with the
      // square of the viewport and leaves arrows a few pixels long and impossible to grab.
      const eyeDistance = camera.position.distanceTo(handles.position);
      const worldPerPixel = 2 * Math.tan((camera.fov * Math.PI / 180) / 2) * eyeDistance / rect.height;
      handles.scale.setScalar(Math.max(.05, worldPerPixel * (GIZMO_ARM_FRACTION * Math.min(rect.width, rect.height)) / GIZMO_LENGTH));
      camera.updateMatrixWorld();
      projectionView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(projectionView);
      handles.visible = callbacks.tool() !== 'cut' && Boolean(selected) && handles.children.length > 0 && frustum.containsPoint(handles.position);
      let markers = 0;
      for (const marker of vertexMarkers) {
        if (marker.userData.active) marker.visible = frustum.containsPoint(marker.position);
        if (marker.visible) markers++;
      }
      // Waypoint cubes keep a constant size on screen, so a path crossing a large room is still
      // editable from a distance: 1.9·distance/height makes a 6-unit cube about eight pixels.
      for (const marker of pathGroup.children) {
        if (!marker.userData.pathPoint) continue;
        marker.scale.setScalar(Math.max(.8, 1.9 * camera.position.distanceTo(marker.position) / rect.height));
      }
      // The same trick for the members of a multi-selection, so the set is visible at any zoom.
      for (const marker of groupMarkers.children) {
        marker.scale.setScalar(Math.max(.8, 1.9 * camera.position.distanceTo(marker.position) / rect.height));
      }
      updatePlayerMarker(rect, frustum);
      updateFacingMarkers(rect, frustum);
      updateCutPreview();
      updateCeilings(dt);
      // The water rides its swells with the same clock the game uses, so the surface a mapper
      // designs is the surface that moves in play.
      // The editor's frame has a clock too: without it a light's fade never advances, which is
      // why a lamp added while the 3D view was open stayed black.
      // Before the frame is drawn, so a brush on a parallax layer is never a frame behind the
      // objects standing on it.
      applyBrushLayerOffsets();
      view.render(state, dt);
      canvas.dataset.camera = camera.position.toArray().map(value => value.toFixed(2)).join(',');
      canvas.dataset.flySpeed = String(Math.round(speed));
      canvas.dataset.outline = selectionOutline.visible ? 'visible' : 'hidden';
      canvas.dataset.handles = handles.visible ? 'visible' : 'hidden';
      canvas.dataset.vertexMarkers = String(markers);
      // Where the gizmo is on screen, so a drag can be followed from the outside.
      canvas.dataset.handlesAt = handles.visible ? screenOf(handles.position) : '';
      // Which handles the gizmo is showing, and where their tips are: the mode changes what a
      // selection gets, and a handle can only be dragged where it is drawn.
      const tipAxes = handles.visible ? [...new Set(handles.children.filter(child => child.userData.axis).map(child => child.userData.axis))] : [];
      canvas.dataset.transformAxes = tipAxes.join(',');
      canvas.dataset.transformMode = mode;
      canvas.dataset.formArrows = faceGroup.visible ? String(faceGroup.children.length) : '0';
      // Face arrows stand on the volume rather than around the object, so they are not in the
      // scaled gizmo group: each one keeps the gizmo's on-screen size by scaling itself.
      if (faceGroup.visible) for (const mesh of faceGroup.children) mesh.scale.setScalar(handles.scale.x);
      canvas.dataset.gizmoOrigin = handles.visible ? screenOf(handles.position) : '';
      canvas.dataset.gizmoTips = handles.visible ? tipAxes.map(axis => `${axis}:${screenOf(handles.position.clone()
        .add(new THREE.Vector3(...axisDirection(axis)).multiplyScalar(GIZMO_LENGTH * handles.scale.x * .95)))}`).join(';') : '';
      // What the pointer is doing right now: a drag kind ('transform', 'pathPoint', 'room'…),
      // so an interaction can be followed from outside the canvas.
      canvas.dataset.action = action ? `${action.kind}${action.axis ? `:${action.axis}` : ''}` : '';
      // How many segments the outline is made of: zero when nothing is highlighted.
      canvas.dataset.outlineSegments = selectionOutline.visible ? String((outlineGeometry.getAttribute('position')?.count || 0) / 2) : '0';
      // How many objects are in the set, and the segments drawn for the ones after the primary.
      canvas.dataset.selectionGroup = String(selected?.group?.length || 0);
      canvas.dataset.groupOutlineSegments = groupOutline.visible ? String((groupOutlineGeometry.getAttribute('position')?.count || 0) / 2) : '0';
      canvas.dataset.groupMarkers = String(groupMarkers.visible ? groupMarkers.children.length : 0);
      // Where everything in the set stands right now, so a drag's effect on the whole set can be
      // followed from outside the canvas while the pointer is still down.
      const setIds = Array.isArray(selected?.group) && selected.group.length > 1
        ? selected.group : (['entity', 'path'].includes(selected?.kind) ? [selected.id] : []);
      canvas.dataset.selectionPositions = setIds.map(id => {
        const entity = entityById.get(id);
        if (entity) return `${id}:${Math.round(entity.x)},${Math.round(entity.y)}`;
        // A route is a chain of waypoints: the first one is enough to say where the route went.
        const point = (project.paths || []).find(path => path.id === id)?.points?.[0];
        return point ? `${id}:${Math.round(point.x)},${Math.round(point.y)}` : `${id}:?`;
      }).join('|');
      // The outline's own size, so what a selection box covers can be read from outside the
      // canvas — a box that is flat in one axis is a billboard being measured, not an object.
      canvas.dataset.outlineBox = outlineSize();
    },
    ceilings(visible) { showCeilings = Boolean(visible); updateCeilings(0, true); },
    /** Where a scene placed from the asset browser should land: the view target. */
    sceneTarget() {
      const point = emptyDropPoint();
      const grid = callbacks.grid();
      return { x: Math.round(snapValue(point.x, grid)), y: Math.round(snapValue(point.z, grid)) };
    },
    /** Wireframe interaction areas for "player entered area" events. */
    areas(visible) { showAreas = Boolean(visible); rebuildOverlays(); },
    /** Wireframe rigid-body colliders, so physics volumes are visible while editing. */
    physicsOverlay(visible) { showPhysics = Boolean(visible); rebuildOverlays(); },
    /** Rebuild brush geometry after an edit; the fingerprint makes a no-op call free. */
    refreshBrushes(options) { rebuildBrushes(options); },
    /**
     * Put the camera a fixed distance from a point, looking at it. Used by automation so a view
     * is reproducible; it is also the natural action behind "frame this object".
     */
    focus(target, { distance = 384, angle, pitch: tilt } = {}) {
      if (Number.isFinite(angle)) yaw = angle;
      if (Number.isFinite(tilt)) pitch = THREE.MathUtils.clamp(tilt, -1.48, 1.48);
      const focusPoint = new THREE.Vector3(target.x, target.z, target.y);
      const forward = direction(new THREE.Vector3());
      camera.position.copy(focusPoint).addScaledVector(forward, -distance);
      lookTarget.copy(focusPoint);
      camera.lookAt(lookTarget);
      camera.updateMatrixWorld();
      return { position: camera.position.toArray(), yaw, pitch };
    },
    /** World point to CSS pixels, for automation driving this view with real mouse events. */
    worldToScreen(x, y, z = 0) {
      const rect = canvas.getBoundingClientRect();
      const point = new THREE.Vector3(x, z, y).project(camera);
      return {
        x: rect.left + (point.x * .5 + .5) * rect.width,
        y: rect.top + (-.5 * point.y + .5) * rect.height,
        visible: point.z > -1 && point.z < 1,
      };
    },
    /** The floor point under the pointer, so a pasted copy lands where the user is looking. */
    pointUnderPointer,
    /** Frame the whole room, for when the camera has been flown somewhere unhelpful. */
    fit,
    /** Objects this view had to draw without artwork, for the editor's placeholder log. */
    placeholderReport: () => view.placeholderReport?.() || [],
    /**
     * Where each sprite was actually drawn, after every world-layer offset. A layer's parallax
     * moves objects without touching the map, so the map coordinates cannot answer whether it
     * worked and a screenshot only says "something moved".
     */
    spritePositions: () => view.spritePositions?.() || [],
    /** Where each brush layer was drawn, after its offset. This view owns those groups, not `view`. */
    brushPositions: () => [...brushLayerGroups.values()].map(group => ({ layer: group.userData.brushLayerId,
      x: Math.round(group.position.x * 100) / 100, y: Math.round(group.position.y * 100) / 100,
      z: Math.round(group.position.z * 100) / 100 })),
    dispose() {
      marqueeOverlay.hidden = true;
      endExternalDrag();
      listeners.forEach(remove => remove()); clearHandles(); resources.forEach(resource => resource.dispose());
      for (const resource of brushResources) resource.dispose?.(); brushResources = [];
      brushEditEdgeLines?.geometry.dispose(); brushEditEdgeMaterial.dispose();
      brushCornerGeometry.dispose(); brushEdgeMaterial.dispose(); brushCornerMaterial.dispose(); brushCornerIdleMaterial.dispose();
      for (const material of brushMaterials.values()) { material.map?.dispose(); material.dispose(); }
      brushMaterials.clear(); brushFillMaterial.dispose(); brushFaceMaterial.dispose(); selectedFaceEdgeMaterial.dispose(); brushFill.dispose();
      view.dispose();
    },
  };
}
