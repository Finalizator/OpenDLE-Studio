// The 3D transform gizmo, drawn the way Godot draws one: an arrow to move along an axis, a ring
// to turn about one, and a shaft with a box at the end to scale.
//
// Form has no Godot equivalent, so it gets six arrows — one standing on each face of the volume,
// pointing out of it. Filling the faces was the first attempt and it was a mistake: from inside a
// large volume the plates covered the whole view, and a plate says nothing about which way it
// moves. An arrow standing on a face says both.
//
// Axis handles bake their orientation into the geometry and sit at the origin of the scaled gizmo
// group; face arrows carry a transform of their own, because they are placed on the volume rather
// than around the object.
import * as THREE from '/vendor/three/three.module.js';
import { GIZMO_LENGTH, axisByKey } from '/shared/gizmo-math.js';

const SHAFT_RADIUS = 1.4;
const HEAD_LENGTH = 14;
const HEAD_RADIUS = 4.6;
const SCALE_MOVE = .72;
const RING_RADIUS = GIZMO_LENGTH * .95;
const RING_TUBE = 1.1;
const REST_OPACITY = .92;
/** How far a face arrow stands off its face: shorter than an axis arm, so six of them still read. */
const FACE_ARM = GIZMO_LENGTH * .62;
/**
 * How fat a handle is to the pointer.
 *
 * A shaft a pixel wide is a shaft nobody can hit: at arm's length an arm projects to about ninety
 * pixels and the drawn shaft is one of them. Godot's handles read as ease to grab because the
 * shapes are chunky, so here each handle carries an invisible volume — much wider than it looks,
 * never drawn — that the pointer is tested against.
 */
const PICK_RADIUS = 6;
const PICK_TIP_RADIUS = 9;
const PICK_RING_TUBE = 4.5;
/**
 * How far out the square that moves two axes at once sits, as a share of an arm's length.
 *
 * Godot puts these between its arrows: grabbing the square in the XY corner slides the object on
 * that plane, which is the move a rig that only has three arrows makes you do twice.
 */
const PLANE_HANDLE = .42;
const PLANE_HANDLE_SIZE = 7;
/** The three planes two arrows share, with the axis each of them leaves out. */
const PLANE_HANDLES = [
  { key: 'xy', normal: 'z', first: 'x', second: 'y' },
  { key: 'xz', normal: 'y', first: 'x', second: 'z' },
  { key: 'yz', normal: 'x', first: 'y', second: 'z' },
];

/** Turns a +Y-aligned geometry onto an axis. */
function orient(geometry, axisKey) {
  if (axisKey === 'x') geometry.rotateZ(-Math.PI / 2);
  else if (axisKey === 'z') geometry.rotateX(Math.PI / 2);
  return geometry;
}

/** Slides a geometry out along an axis, which is how far along it the shape belongs. */
function along(geometry, axisKey, distance) {
  if (axisKey === 'x') geometry.translate(distance, 0, 0);
  else if (axisKey === 'z') geometry.translate(0, 0, distance);
  else geometry.translate(0, distance, 0);
  return geometry;
}

/** A ring lies in the plane its axis is perpendicular to; the torus is built in XY. */
function ringGeometry(axisKey) {
  const geometry = new THREE.TorusGeometry(RING_RADIUS, RING_TUBE, 6, 72);
  if (axisKey === 'y') geometry.rotateX(Math.PI / 2);
  else if (axisKey === 'x') geometry.rotateY(Math.PI / 2);
  return geometry;
}

function axisMaterial(color, opacity = REST_OPACITY) {
  return new THREE.MeshBasicMaterial({ color, depthTest: false, transparent: true, opacity, side: THREE.DoubleSide });
}

function handle(geometry, material, axisKey, part) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.userData = { axis: axisKey, part, baseColor: material.color.getHex() };
  mesh.renderOrder = 200;
  return mesh;
}

/** A handle nobody sees that the pointer can still hit, so a thin arm is easy to grab. */
function pick(geometry, axisKey) {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
    colorWrite: false, depthWrite: false, depthTest: false,
  }));
  mesh.userData = { axis: axisKey, part: 'pick', pick: true };
  mesh.renderOrder = 199;
  return mesh;
}

/**
 * Handles for a transform mode.
 *
 * `form` is the odd one out: on a box it becomes its six faces, so there is nothing to draw here.
 */
export function buildGizmo(kind, axes) {
  const meshes = [];
  for (const key of axes) {
    const axis = axisByKey(key);
    if (!axis) continue;
    if (kind === 'rotate') {
      meshes.push(handle(ringGeometry(key), axisMaterial(axis.color, .85), key, 'ring'));
      const fat = new THREE.TorusGeometry(RING_RADIUS, PICK_RING_TUBE, 4, 48);
      if (key === 'y') fat.rotateX(Math.PI / 2);
      else if (key === 'x') fat.rotateY(Math.PI / 2);
      meshes.push(pick(fat, key));
    } else if (kind === 'scale') {
      const reach = GIZMO_LENGTH * SCALE_MOVE;
      meshes.push(handle(along(orient(new THREE.CylinderGeometry(SHAFT_RADIUS, SHAFT_RADIUS, reach, 8), key), key, reach / 2),
        axisMaterial(axis.color), key, 'shaft'));
      meshes.push(handle(along(orient(new THREE.BoxGeometry(8, 8, 8), key), key, reach + 4), axisMaterial(axis.color), key, 'tip'));
      pushPick(meshes, key, reach);
    } else {
      meshes.push(handle(along(orient(new THREE.CylinderGeometry(SHAFT_RADIUS, SHAFT_RADIUS, GIZMO_LENGTH, 8), key), key, GIZMO_LENGTH / 2),
        axisMaterial(axis.color), key, 'shaft'));
      const head = along(orient(new THREE.ConeGeometry(HEAD_RADIUS, HEAD_LENGTH, 12), key), key, GIZMO_LENGTH + HEAD_LENGTH / 2);
      meshes.push(handle(head, axisMaterial(axis.color), key, 'tip'));
      pushPick(meshes, key, GIZMO_LENGTH + HEAD_LENGTH);
    }
  }
  if (kind === 'move') meshes.push(...buildPlaneHandles(axes));
  return meshes;
}

/**
 * The three squares that move an object on two axes at once.
 *
 * Godot puts one between each pair of arrows: grabbing the square in the XY corner slides the
 * object on that plane, which is otherwise the move you make twice. A plane is only drawn when
 * both of its axes are offered, so a selection that can move on one axis is not handed a handle
 * that would silently do nothing.
 */
function buildPlaneHandles(axes) {
  const meshes = [];
  for (const plane of PLANE_HANDLES) {
    if (!axes.includes(plane.first) || !axes.includes(plane.second)) continue;
    const at = [0, 0, 0];
    for (const key of [plane.first, plane.second]) {
      const index = ['x', 'y', 'z'].indexOf(key);
      at[index] = axisByKey(key).direction[index] * GIZMO_LENGTH * PLANE_HANDLE;
    }
    // Godot colours a plane square by the axis it leaves out: the blue one slides on X and Y.
    const colour = axisByKey(plane.normal).color;
    const square = new THREE.Mesh(inPlane(new THREE.PlaneGeometry(PLANE_HANDLE_SIZE, PLANE_HANDLE_SIZE), plane.normal),
      axisMaterial(colour, .8));
    square.position.set(...at);
    square.userData = { plane: plane.key, normal: plane.normal, part: 'plane', baseColor: colour };
    square.renderOrder = 201;
    meshes.push(square);
    // Fatter than it looks, so the square is as easy to grab as an arm.
    const fat = new THREE.Mesh(inPlane(new THREE.BoxGeometry(PLANE_HANDLE_SIZE * 1.9, PLANE_HANDLE_SIZE * 1.9, PLANE_HANDLE_SIZE), plane.normal),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }));
    fat.position.set(...at);
    fat.userData = { plane: plane.key, normal: plane.normal, part: 'pick', pick: true };
    fat.renderOrder = 199;
    meshes.push(fat);
  }
  return meshes;
}

/** Lays an XY-built shape into the plane whose normal is `normalKey`, so the square sits between its two arrows. */
function inPlane(geometry, normalKey) {
  if (normalKey === 'y') geometry.rotateX(-Math.PI / 2);
  else if (normalKey === 'x') geometry.rotateY(Math.PI / 2);
  return geometry;
}

/** The invisible core and tip a pointer aims at: the whole arm, and its end. */
function pushPick(meshes, key, reach) {
  meshes.push(pick(along(orient(new THREE.CylinderGeometry(PICK_RADIUS, PICK_RADIUS, reach, 6), key), key, reach / 2), key));
  const tip = new THREE.SphereGeometry(PICK_TIP_RADIUS, 8, 6);
  tip.translate(...(key === 'x' ? [reach, 0, 0] : key === 'z' ? [0, 0, reach] : [0, reach, 0]));
  meshes.push(pick(tip, key));
}

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Six arrows, one standing on each face of a volume and pointing out of it.
 *
 * Each arrow knows the side it belongs to, so a drag resizes the side that was grabbed and the
 * side moves the way the arrow points. They are built along +Y and turned to their face, so the
 * caller only has to position the group on the volume and keep the arrows at the gizmo's own
 * on-screen size.
 */
export function buildFaceArrows(volume) {
  const half = volume?.half;
  if (!half) return [];
  const faces = [
    { axis: 'x', side: 1, at: [half.width, 0, 0] }, { axis: 'x', side: -1, at: [-half.width, 0, 0] },
    { axis: 'y', side: 1, at: [0, half.height, 0] }, { axis: 'y', side: -1, at: [0, -half.height, 0] },
    { axis: 'z', side: 1, at: [0, 0, half.depth] }, { axis: 'z', side: -1, at: [0, 0, -half.depth] },
  ];
  const reach = FACE_ARM + HEAD_LENGTH;
  const meshes = [];
  for (const face of faces) {
    const colour = axisByKey(face.axis).color;
    const direction = axisByKey(face.axis).direction.map(value => value * face.side);
    const shaft = new THREE.CylinderGeometry(SHAFT_RADIUS, SHAFT_RADIUS, FACE_ARM, 8).translate(0, FACE_ARM / 2, 0);
    const head = new THREE.ConeGeometry(HEAD_RADIUS, HEAD_LENGTH, 12).translate(0, FACE_ARM + HEAD_LENGTH / 2, 0);
    const body = new THREE.CylinderGeometry(PICK_RADIUS, PICK_RADIUS, reach, 6).translate(0, reach / 2, 0);
    for (const [part, geometry] of [['shaft', shaft], ['tip', head], ['pick', body]]) {
      const material = part === 'pick'
        ? new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false })
        : axisMaterial(colour);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(...face.at);
      mesh.quaternion.setFromUnitVectors(UP, new THREE.Vector3(...direction));
      mesh.userData = { face: { axis: face.axis, side: face.side }, part, baseColor: colour, pick: part === 'pick' };
      mesh.renderOrder = 200;
      meshes.push(mesh);
    }
  }
  return meshes;
}

/** What a handle is called when the pointer is over it: an axis, or an axis and a side. */
export const handleKey = mesh => mesh.userData.face
  ? `${mesh.userData.face.axis}${mesh.userData.face.side > 0 ? '+' : '-'}`
  : mesh.userData.plane ? `plane:${mesh.userData.plane}`
  : mesh.userData.brushFace !== undefined ? `brushFace:${mesh.userData.brushFace}`
    : mesh.userData.axis;

/**
 * Paints one handle, or one face, as the one the pointer is over.
 *
 * Godot lights up the handle under the pointer, and without that an arrow pointing at the camera
 * is a blip you cannot tell apart from the one beside it.
 */
/**
 * An arrow standing on each face of a brush, pointing out of it.
 *
 * A brush is not a box: its faces are planes at any angle, so the arrows follow the planes rather
 * than three axes. They exist because a brush's face can be dragged along its normal in 3D and
 * nothing said so — the only way to find a face was to guess where it was and hope. Each arrow
 * carries the face it stands on, and dragging one is the same edit as dragging the face itself.
 *
 * `entries` is what `brushGeometry` reports: `{ index, plane: { normal }, points }`, in map axes
 * (z up), which is also the axes the view draws in but with y and z swapped.
 */
export function buildBrushFaceArrows(entries) {
  const meshes = [];
  const up = new THREE.Vector3(0, 1, 0);
  for (const entry of entries || []) {
    const normal = entry.plane?.normal;
    if (!Array.isArray(normal) || normal.length < 3) continue;
    // Map (z up) to the view's y-up world: the same swap `upright` does everywhere else.
    const direction = new THREE.Vector3(normal[0], normal[2], normal[1]).normalize();
    const points = entry.points || [];
    if (points.length < 3) continue;
    let x = 0, y = 0, z = 0;
    for (const point of points) { x += point[0] / points.length; y += point[2] / points.length; z += point[1] / points.length; }
    const colour = Math.abs(direction.y) > .7 ? axisByKey('y').color
      : Math.abs(direction.x) > Math.abs(direction.z) ? axisByKey('x').color : axisByKey('z').color;
    const reach = FACE_ARM + HEAD_LENGTH;
    const shaft = new THREE.CylinderGeometry(SHAFT_RADIUS, SHAFT_RADIUS, FACE_ARM, 8).translate(0, FACE_ARM / 2, 0);
    const head = new THREE.ConeGeometry(HEAD_RADIUS, HEAD_LENGTH, 12).translate(0, FACE_ARM + HEAD_LENGTH / 2, 0);
    const body = new THREE.CylinderGeometry(PICK_RADIUS, PICK_RADIUS, reach, 6).translate(0, reach / 2, 0);
    for (const [part, geometry] of [['shaft', shaft], ['tip', head], ['pick', body]]) {
      const material = part === 'pick'
        ? new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false })
        : axisMaterial(colour);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.quaternion.setFromUnitVectors(up, direction);
      mesh.userData = { brushFace: entry.index, part, baseColor: colour, pick: part === 'pick' };
      mesh.renderOrder = 200;
      meshes.push(mesh);
    }
  }
  return meshes;
}

export function paintHandles(meshes, hovered = null) {
  const highlight = new THREE.Color('#ffffff');
  for (const mesh of meshes) {
    // Picking volumes are never drawn, so there is nothing to paint.
    if (mesh.userData.pick) continue;
    const active = hovered !== null && handleKey(mesh) === hovered;
    mesh.material.color.set(mesh.userData.baseColor);
    if (active) mesh.material.color.lerp(highlight, .55);
    mesh.material.opacity = active ? 1 : REST_OPACITY;
  }
}

/** Frees what a rebuild replaces. Shared by the gizmo and the face plates. */
export function disposeHandles(meshes) {
  for (const mesh of meshes) {
    mesh.removeFromParent();
    mesh.geometry?.dispose();
    mesh.material?.dispose();
  }
}
