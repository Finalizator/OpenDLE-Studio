export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { UprightSpriteMaterial } = await import('/render.js');
    const { createReferenceWaterScene } = await import('/reference-water-scene.js');
    const { traceWaterRayNode } = await import('/reference-water-ray-scene.js');
    const { traceWaterRay } = await import('/shared/reference-water-ray-scene.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const errors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => errors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    const sourceMaterial = new UprightSpriteMaterial({ color: '#ffffff' });
    const sprite = new THREE.Sprite(sourceMaterial);
    sprite.scale.set(4, 6, 1); sprite.position.set(1, 2, 3); world.add(sprite);
    camera.position.set(8, 9, 10); camera.lookAt(sprite.position);
    const captured = createReferenceWaterScene(world, { camera, maxTextureSize: 64 });
    const origin = tsl.uniform(new THREE.Vector3()), direction = tsl.uniform(new THREE.Vector3());
    const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    material.outputNode = traceWaterRayNode(captured.rays, origin, direction, tsl.float(0.0001), tsl.float(100));
    const quadGeometry = new THREE.PlaneGeometry(2, 2), quad = new THREE.Mesh(quadGeometry, material);
    quad.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(quad);
    const screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    let maxError = 0, count = 0;
    for (const [position, rotation] of [[[8, 9, 10], 0], [[-5, 6, 9], 0.3], [[4, 12, -6], -0.5]]) {
      camera.position.set(...position); camera.lookAt(sprite.position); sourceMaterial.rotation = rotation;
      captured.update();
      const start = camera.position.clone(), aim = sprite.position.clone().sub(start).normalize();
      origin.value.copy(start); direction.value.copy(aim);
      const expected = traceWaterRay(captured.capture, start.toArray(), aim.toArray());
      if (!expected) throw new Error('Expected to hit the sprite');
      renderer.setRenderTarget(target); renderer.render(scene, screenCamera); renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      const values = [expected.distance, ...expected.uv, expected.material];
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite sprite ray output');
        maxError = Math.max(maxError, Math.abs(actual[i] - values[i]));
      }
      count++;
    }
    if (errors.length) throw new Error(errors.join('\\n'));
    if (maxError > 0.0001) throw new Error('Sprite ray parity error: ' + maxError);
    captured.dispose(); sourceMaterial.dispose(); quadGeometry.dispose(); material.dispose(); target.dispose(); renderer.dispose();
    return { backend, count, maxError };
  })()`);
}
