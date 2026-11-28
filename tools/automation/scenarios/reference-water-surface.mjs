export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  const linear = process.env.OPENDLE_REFERENCE_WATER_LINEAR === '1';
  const complex = process.env.OPENDLE_REFERENCE_WATER_COMPLEX === '1';
  const alphaTest = process.env.OPENDLE_REFERENCE_WATER_ALPHA_TEST === '1';
  const alphaMap = process.env.OPENDLE_REFERENCE_WATER_ALPHA_MAP === '1';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { createReferenceWaterScene } = await import('/reference-water-scene.js');
    const { stillWaterSceneColor, clearwaterSceneColor, stillWaterDisplacedPosition,
      clearwaterDisplacedPosition } = await import('/reference-water-surface.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const errors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => errors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const floorMap = ${JSON.stringify(linear || alphaMap || alphaTest)}
      ? new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType) : null;
    if (floorMap) {
      floorMap.minFilter = floorMap.magFilter = ${JSON.stringify(linear)} ? THREE.LinearFilter : THREE.NearestFilter;
      if (${JSON.stringify(complex)}) floorMap.colorSpace = THREE.SRGBColorSpace;
      floorMap.needsUpdate = true;
    }
    const floor = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 1, 0), map: floorMap,
      alphaMap: ${JSON.stringify(alphaMap)} ? floorMap : null, alphaTest: ${JSON.stringify(alphaTest)} ? 0.1 : 0,
      side: THREE.DoubleSide, transparent: true });
    const world = new THREE.Scene(), floorGeometry = new THREE.BufferGeometry();
    floorGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-5, -1, -5, 5, -1, -5, 0, -1, 5], 3));
    floorGeometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
    const floorMesh = new THREE.Mesh(floorGeometry, floor); world.add(floorMesh);
    if (${JSON.stringify(linear && (alphaTest || alphaMap))}) {
      let message = '';
      try { createReferenceWaterScene(world, { maxTextureSize: 64 }); }
      catch (error) { message = error.message; }
      if (!message.includes('cannot yet combine linear filtering')) throw new Error('Missing unsupported scene error: ' + message);
      floor.dispose(); floorMap.dispose(); floorGeometry.dispose(); renderer.dispose();
      return { backend, unsupported: message };
    }
    const captured = createReferenceWaterScene(world, { maxTextureSize: 64 });
    const ripple = new THREE.DataTexture(new Float32Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat, THREE.FloatType);
    ripple.minFilter = ripple.magFilter = THREE.NearestFilter; ripple.needsUpdate = true;
    const eye = tsl.uniform(new THREE.Vector3(0, 2, 0));
    const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    material.outputNode = stillWaterSceneColor({
      ripple, scene: captured.rays, materials: captured.materials, position: tsl.vec3(0), camera: eye, center: tsl.vec3(0),
      tangentU: tsl.vec3(1, 0, 0), normal: tsl.vec3(0, 1, 0), tangentV: tsl.vec3(0, 0, 1),
      extent: tsl.vec2(2), sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
      near: 0.0001, far: 10, maxLayers: 2,
    });
    const geometry = new THREE.PlaneGeometry(2, 2), quad = new THREE.Mesh(geometry, material);
    quad.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(quad);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    let maxError = 0;
    for (const [y, expected] of [[2, [0.25, 0.75, 0, 1]], [-2, [0.4, 0.5, 0, 1]]]) {
      eye.value.set(0, y, 0);
      renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite StillWater scene result');
        if (Math.abs(actual[i] - expected[i]) > 0.0001) {
          throw new Error('StillWater scene mismatch ' + JSON.stringify({ y, actual: [...actual], expected }));
        }
        maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
      }
    }
    floorMesh.position.x = 20;
    captured.update(); eye.value.set(0, 2, 0);
    renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const moved = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(moved[i])) throw new Error('Non-finite moved-scene result');
      maxError = Math.max(maxError, Math.abs(moved[i] - [1, 0, 0, 1][i]));
    }
    floorMesh.position.x = 0; captured.update();
    const clearMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    clearMaterial.outputNode = clearwaterSceneColor({
      spectrum: ripple, ripple, scene: captured.rays, materials: captured.materials,
      position: tsl.vec3(0), camera: eye, center: tsl.vec3(0),
      tangentU: tsl.vec3(1, 0, 0), normal: tsl.vec3(0, 1, 0), tangentV: tsl.vec3(0, 0, 1),
      rippleCenter: tsl.vec2(0), sun: tsl.vec3(Math.SQRT1_2, Math.SQRT1_2, 0),
      sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
      metresPerUnit: 1, size: 4, near: 0.0001, far: 10, maxLayers: 2,
    });
    quad.material = clearMaterial;
    const n = 1.3335, cs = Math.SQRT1_2;
    const fresnel = ci => {
      const ct = Math.sqrt(1 - (1 - ci * ci) / (n * n));
      const rs = (ci - n * ct) / (ci + n * ct), rp = (n * ci - ct) / (n * ci + ct);
      return (rs * rs + rp * rp) / 2;
    };
    const ts = 1 - fresnel(cs), sunY = -Math.sqrt(1 - 0.5 / (n * n));
    const cosScatter = sunY, phase = (1 - 0.8 ** 2) / (4 * Math.PI * (1 + 0.8 ** 2 - 1.6 * cosScatter) ** 1.5);
    const absorption = [0.40, 0.074, 0.088], scattering = [0.028, 0.052, 0.068];
    const solar = [6, 5.4, 4.44], skyIrr = [0.62, 0.70, 0.78].map(v => v * Math.PI * 0.22);
    const volume = (floor, distance) => floor.map((v, i) => {
      const extinction = absorption[i] + scattering[i], transmission = Math.exp(-extinction * distance);
      const mid = solar[i] * ts * Math.exp(-extinction * distance * 0.5 / -sunY) * (phase + 0.02) +
        skyIrr[i] * Math.exp(-absorption[i] * distance * 0.6) / (4 * Math.PI);
      return v * transmission + scattering[i] / extinction * mid * (1 - transmission) * 3.2;
    });
    const f = fresnel(1), under = volume([0, 1, 0], 1);
    const expectedClear = under.map((v, i) => v * (1 - f) + (i === 0 ? 1.25 * f : 0));
    renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const clear = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(clear[i])) throw new Error('Non-finite Clearwater scene result');
      maxError = Math.max(maxError, Math.abs(clear[i] - expectedClear[i]));
    }
    floor.opacity = 0.5; captured.update();
    renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const translucent = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    const through = volume([1, 0, 0], 10);
    for (let i = 0; i < 3; i++) {
      const expected = (under[i] + through[i]) * 0.5 * (1 - f) + (i === 0 ? 1.25 * f : 0);
      if (!Number.isFinite(translucent[i])) throw new Error('Non-finite translucent Clearwater scene result');
      maxError = Math.max(maxError, Math.abs(translucent[i] - expected));
    }
    eye.value.set(0, -2, 0);
    renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const unsupported = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(unsupported[i])) throw new Error('Non-finite unsupported-view result');
      maxError = Math.max(maxError, Math.abs(unsupported[i] - [1, 0, 1, 1][i]));
    }
    for (let i = 0; i < ripple.image.data.length; i += 4) ripple.image.data[i] = 0.2;
    ripple.needsUpdate = true;
    const frame = {
      position: tsl.vec3(2, 0, 0), center: tsl.vec3(2, 0, 0),
      tangentU: tsl.vec3(0, 0, 1), normal: tsl.vec3(1, 0, 0), tangentV: tsl.vec3(0, 1, 0),
    };
    const displacedStill = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    displacedStill.outputNode = tsl.vec4(stillWaterDisplacedPosition({
      ...frame, ripple, extent: tsl.vec2(8), heightScale: 4,
    }), 1);
    const displacedClear = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    displacedClear.outputNode = tsl.vec4(clearwaterDisplacedPosition({
      ...frame, spectrum: ripple, ripple, rippleCenter: tsl.vec2(0), metresPerUnit: 0.5,
    }), 1);
    for (const [displacement, expected] of [[displacedStill, 2.8], [displacedClear, 2.8164]]) {
      quad.material = displacement;
      renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      if (![actual[0], actual[1], actual[2]].every(Number.isFinite)) throw new Error('Non-finite water displacement');
      maxError = Math.max(maxError, Math.abs(actual[0] - expected), Math.abs(actual[1]), Math.abs(actual[2]));
    }
    const vertexMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    vertexMaterial.positionNode = stillWaterDisplacedPosition({
      ...frame, position: tsl.positionLocal, center: tsl.vec3(0), ripple, extent: tsl.vec2(8), heightScale: 4,
    });
    vertexMaterial.outputNode = tsl.vec4(1, 0, 0, 1);
    const vertexGeometry = new THREE.PlaneGeometry(0.5, 2), vertexMesh = new THREE.Mesh(vertexGeometry, vertexMaterial);
    vertexMesh.frustumCulled = false;
    const vertexScene = new THREE.Scene(); vertexScene.add(vertexMesh);
    const vertexTarget = new THREE.RenderTarget(8, 1, { type: THREE.FloatType, depthBuffer: false });
    const clearVertexMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    clearVertexMaterial.positionNode = clearwaterDisplacedPosition({
      ...frame, position: tsl.positionLocal, center: tsl.vec3(0),
      spectrum: ripple, ripple, rippleCenter: tsl.vec2(0), metresPerUnit: 0.5,
    });
    clearVertexMaterial.outputNode = tsl.vec4(1, 0, 0, 1);
    for (const vertexProgram of [vertexMaterial, clearVertexMaterial]) {
      vertexMesh.material = vertexProgram;
      renderer.setRenderTarget(vertexTarget); renderer.render(vertexScene, camera); renderer.setRenderTarget(null);
      const vertexPixels = await renderer.readRenderTargetPixelsAsync(vertexTarget, 0, 0, 8, 1);
      for (let i = 0; i < 8; i++) {
        const expected = i >= 6 ? 1 : 0;
        if (!Number.isFinite(vertexPixels[i * 4])) throw new Error('Non-finite displaced vertex output');
        maxError = Math.max(maxError, Math.abs(vertexPixels[i * 4] - expected));
      }
    }
    if (errors.length) throw new Error(errors.join('\\n'));
    if (maxError > 0.0001) throw new Error('StillWater scene parity error: ' + maxError);
    captured.dispose(); floor.dispose(); floorMap?.dispose(); floorGeometry.dispose(); ripple.dispose(); geometry.dispose(); material.dispose(); clearMaterial.dispose();
    displacedStill.dispose(); displacedClear.dispose(); vertexGeometry.dispose(); vertexMaterial.dispose(); clearVertexMaterial.dispose();
    vertexTarget.dispose(); target.dispose(); renderer.dispose();
    return { backend, count: 10, maxError };
  })()`);
}
