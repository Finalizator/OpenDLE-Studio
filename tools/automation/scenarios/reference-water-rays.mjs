export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu');
    const tsl = await import('three/tsl');
    const cpu = await import('/shared/reference-water-ray-scene.js');
    const gpu = await import('/reference-water-ray-scene.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const shaderErrors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => shaderErrors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const triangles = Array.from({ length: 19 }, (_, i) => ({
      positions: [[i % 3, 0, i + 1], [i % 3 + 2, 0, i + 1], [i % 3, 2, i + 1]],
      uvs: [[0, 0], [1, 0], [0, 1]], light: [0.2, 0.6, 1], material: i, side: i % 3 - 1,
    }));
    const sceneData = cpu.buildWaterRayScene(triangles, { leafSize: 2 });
    const packed = gpu.createWaterRayTextures(sceneData, { width: 7 });
    const origin = tsl.uniform(new THREE.Vector3()), direction = tsl.uniform(new THREE.Vector3());
    const near = tsl.uniform(0.0001), far = tsl.uniform(100);
    const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    material.outputNode = gpu.traceWaterRayNode(packed, origin, direction, near, far);
    const masked = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    masked.outputNode = gpu.traceWaterRayNode(packed, origin, direction, near, far,
      { acceptHit: (id, uv) => id.mod(2).greaterThan(0).and(uv.x.lessThan(0.7)) });
    const details = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    const detailOutput = tsl.Fn(() => {
      const hit = gpu.traceWaterRayNode(packed, origin, direction, near, far, { outputTriangleIndex: true });
      const result = tsl.vec4(0, 0, 0, -1).toVar();
      tsl.If(hit.w.greaterThanEqual(0), () => {
        const triangle = gpu.waterRayTriangleNode(packed, hit.w);
        result.assign(tsl.vec4(triangle.normal, triangle.material));
      });
      return result;
    });
    details.outputNode = detailOutput();
    const attributes = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    const attributeOutput = tsl.Fn(() => {
      const hit = gpu.traceWaterRayNode(packed, origin, direction, near, far,
        { outputTriangleIndex: true, outputBarycentric: true });
      const result = tsl.vec4(0, 0, 0, -1).toVar();
      tsl.If(hit.w.greaterThanEqual(0), () => {
        const triangle = gpu.waterRayTriangleNode(packed, hit.w, hit.yz);
        result.assign(tsl.vec4(triangle.uv, triangle.light, triangle.material));
      });
      return result;
    });
    attributes.outputNode = attributeOutput();
    const geometry = new THREE.PlaneGeometry(2, 2), quad = new THREE.Mesh(geometry, material);
    quad.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(quad);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    let maxError = 0, count = 0;
    for (const [o, d, n, f] of [
      [[0.5, 0.25, 0], [0, 0, 1], 0.0001, 100],
      [[1.5, 0.5, 25], [0, 0, -1], 0.0001, 100],
      [[8, 0, 0], [0, 0, 1], 0.0001, 100],
      [[0, 0, 0], [1, 0, 0], 0.0001, 100],
      [[0.5, 0.25, 0], [0.1, 0, 1], 2, 10],
      [[0.5, 0.25, 0], [0, 0, 1], 0.0001, 0.5],
    ]) {
      origin.value.set(...o); direction.value.set(...d); near.value = n; far.value = f;
      for (const mode of ['ordinary', 'masked', 'details', 'attributes']) {
        quad.material = mode === 'masked' ? masked : mode === 'details' ? details : mode === 'attributes' ? attributes : material;
        renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
        const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        const acceptHit = mode === 'masked' ? hit => hit.material % 2 > 0 && hit.uv[0] < 0.7 : null;
        const hit = cpu.traceWaterRay(sceneData, o, d, { near: n, far: f, acceptHit });
        const expected = mode === 'attributes' ? (hit ? [...hit.uv, hit.light, hit.material] : [0, 0, 0, -1])
          : mode === 'details' ? (hit ? [0, 0, 1, hit.material] : [0, 0, 0, -1])
          : hit ? [hit.distance, ...hit.uv, hit.material] : [f, 0, 0, -1];
        for (let i = 0; i < 4; i++) {
          if (!Number.isFinite(actual[i])) throw new Error('Non-finite ray result');
          maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
        }
        count++;
      }
    }
    const moved = cpu.buildWaterRayScene(triangles.map(triangle => ({
      ...triangle, positions: triangle.positions.map(point => [point[0], point[1], point[2] + 3]),
    })), { leafSize: 2 });
    packed.update(moved);
    origin.value.set(0.5, 0.25, 0); direction.value.set(0, 0, 1); near.value = 0.0001; far.value = 100;
    quad.material = material;
    renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const updated = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    const movedHit = cpu.traceWaterRay(moved, [0.5, 0.25, 0], [0, 0, 1], { far: 100 });
    const movedExpected = movedHit ? [movedHit.distance, ...movedHit.uv, movedHit.material] : [100, 0, 0, -1];
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(updated[i])) throw new Error('Non-finite updated ray result');
      maxError = Math.max(maxError, Math.abs(updated[i] - movedExpected[i]));
    }
    count++;
    if (shaderErrors.length) throw new Error(shaderErrors.join('\\n'));
    if (maxError > 0.0001) throw new Error('Ray parity error: ' + maxError);
    packed.dispose(); geometry.dispose(); material.dispose(); masked.dispose(); details.dispose(); attributes.dispose(); target.dispose(); renderer.dispose();
    return { backend, count, maxError };
  })()`);
}
