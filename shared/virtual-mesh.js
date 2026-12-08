const VMS2_HEADER_BYTES = 16;

export function virtualMeshProjectKey(project) {
  const title = typeof project?.title === 'string' ? project.title : 'Project';
  const level = typeof project?.game?.active === 'string' ? project.game.active : 'default';
  return `${title}\0${level}`;
}

export function encodeVmesh2({ positions, normals, uvs, indices }) {
  const vertexCount = positions.length / 3;
  if (!Number.isInteger(vertexCount) || vertexCount < 3) throw new Error('Virtual-mesh positions must contain at least three vertices');
  if (normals.length !== vertexCount * 3) throw new Error('Virtual-mesh normals must match the position count');
  if (uvs.length !== vertexCount * 2) throw new Error('Virtual-mesh UVs must match the position count');
  if (!indices.length || indices.length % 3) throw new Error('Virtual-mesh indices must contain complete triangles');
  for (const [label, values] of [['positions', positions], ['normals', normals], ['UVs', uvs]]) {
    for (const value of values) if (!Number.isFinite(value)) throw new Error(`Virtual-mesh ${label} must be finite`);
  }
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= vertexCount) {
      throw new Error('Virtual-mesh index is outside the vertex range');
    }
  }

  const triangleCount = indices.length / 3;
  const byteLength = VMS2_HEADER_BYTES + vertexCount * 36 + triangleCount * 12;
  const bytes = new Uint8Array(byteLength);
  const view = new DataView(bytes.buffer);
  bytes.set([0x56, 0x4d, 0x53, 0x32]);
  view.setUint32(4, 1, true);
  view.setUint32(8, vertexCount, true);
  view.setUint32(12, triangleCount, true);
  let offset = VMS2_HEADER_BYTES;
  for (const values of [positions, normals, uvs]) {
    for (const value of values) {
      view.setFloat32(offset, value, true);
      offset += 4;
    }
  }
  for (let index = 0; index < vertexCount; index++) {
    view.setFloat32(offset, 1, true);
    offset += 4;
  }
  for (const index of indices) {
    view.setUint32(offset, index, true);
    offset += 4;
  }
  return bytes;
}
