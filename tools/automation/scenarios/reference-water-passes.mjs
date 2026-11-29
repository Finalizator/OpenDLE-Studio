export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { createReferenceWaterScene } = await import('/reference-water-scene.js');
    const { createReferenceWaterPasses } = await import('/reference-water-passes.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    renderer.setPixelRatio(1); renderer.setSize(8, 8, false);
    const errors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => errors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const image = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    image.minFilter = image.magFilter = THREE.LinearFilter; image.colorSpace = THREE.SRGBColorSpace; image.needsUpdate = true;
    const floor = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 1, 0), map: image, alphaMap: image,
      alphaTest: 0.1, transparent: true, opacity: 0.5, side: THREE.DoubleSide });
    const floorGeometry = new THREE.PlaneGeometry(20, 20); floorGeometry.rotateX(-Math.PI / 2);
    const floorMesh = new THREE.Mesh(floorGeometry, floor); floorMesh.position.y = -1;
    const world = new THREE.Scene(); world.add(floorMesh);
    const captured = createReferenceWaterScene(world, { maxTextureSize: 64, opticalPasses: 'separate' });
    const ripple = new THREE.DataTexture(new Float32Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat, THREE.FloatType);
    ripple.minFilter = ripple.magFilter = THREE.NearestFilter; ripple.needsUpdate = true;
    const geometry = new THREE.PlaneGeometry(2, 2, 4, 4); geometry.rotateX(-Math.PI / 2);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    camera.position.set(0, 2, 0); camera.up.set(0, 0, -1); camera.lookAt(0, 0, 0);
    const frame = { center: [0, 0, 0], tangentU: [1, 0, 0], normal: [0, 1, 0],
      tangentV: [0, 0, 1], extent: [2, 2] };
    const make = kind => createReferenceWaterPasses(renderer, { kind,
      runtime: { kind, size: 4, ripple, spectrum: ripple, rippleCenter: [0, 0] },
      scene: captured, frame, sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
      sun: new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0), metresPerUnit: 1, far: 10, maxLayers: 2 });
    const passes = make('still'), clearPasses = make('clearwater');
    const mesh = new THREE.Mesh(geometry, passes.material); mesh.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(mesh);
    const output = new THREE.RenderTarget(8, 8, { type: THREE.FloatType });
    let maxError = 0, count = 0;
    for (const [offset, expected] of [[0, [0.625, 0.375, 0, 1]], [30, [1, 0, 0, 1]]]) {
      floorMesh.position.x = offset; captured.update();
      const oldTarget = new THREE.RenderTarget(8, 8); renderer.setRenderTarget(oldTarget);
      renderer.setClearColor(0x123456, 0.25); renderer.autoClear = false;
      passes.renderRays(mesh, camera);
      if (renderer.getRenderTarget() !== oldTarget || renderer.autoClear !== false ||
          renderer.getClearColor(new THREE.Color()).getHex() !== 0x123456 || renderer.getClearAlpha() !== 0.25) {
        throw new Error('Water ray pass did not restore renderer state');
      }
      renderer.setRenderTarget(output); renderer.autoClear = true; renderer.render(scene, camera);
      renderer.setRenderTarget(null); oldTarget.dispose();
      const values = await renderer.readRenderTargetPixelsAsync(output, 3, 3, 1, 1);
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(values[i])) throw new Error('Non-finite water output');
        maxError = Math.max(maxError, Math.abs(values[i] - expected[i]));
      }
      count++;
    }
    floorMesh.position.x = 0; captured.update();
    // Screen-space reflections: both rays are replaced by the level drawn on screen, which is the
    // mode a machine short of frames turns on and the reason it is worth anything — no ray pass is
    // drawn at all. The picture is one green texel, so the surface shows green where it showed the
    // sky, and the count proves nothing was traced.
    const screenPicture = new THREE.DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1);
    screenPicture.minFilter = screenPicture.magFilter = THREE.LinearFilter; screenPicture.needsUpdate = true;
    const ssrPasses = createReferenceWaterPasses(renderer, { kind: 'still',
      runtime: { kind: 'still', size: 4, ripple, spectrum: ripple, rippleCenter: [0, 0] },
      scene: captured, frame, sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
      sun: new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0), metresPerUnit: 1, far: 10, maxLayers: 2,
      screen: screenPicture, screenSpaceReflections: true });
    mesh.material = ssrPasses.material;
    let rayPasses = -1;
    const reflectionPixel = async () => {
      rayPasses = ssrPasses.renderRays(mesh, camera);
      renderer.setRenderTarget(output); renderer.render(scene, camera); renderer.setRenderTarget(null);
      return renderer.readRenderTargetPixelsAsync(output, 3, 3, 1, 1);
    };
    // Before the first capture the screen holds nothing: both samples are transparent, so the whole
    // surface falls back to the sky it cannot see either — red, the sky this scene was given.
    const unready = await reflectionPixel();
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(unready[i])) throw new Error('Non-finite screen-space reflection output');
      maxError = Math.max(maxError, Math.abs(unready[i] - [1, 0, 0, 1][i]));
    }
    if (rayPasses !== 0) throw new Error('the screen-space mode traced ' + rayPasses + ' ray passes');
    ssrPasses.setScreenReady(true);
    const screened = await reflectionPixel();
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(screened[i])) throw new Error('Non-finite screen-space reflection output');
      maxError = Math.max(maxError, Math.abs(screened[i] - [0, 1, 0, 1][i]));
    }
    if (rayPasses !== 0) throw new Error('the screen-space mode traced ' + rayPasses + ' ray passes');
    // The setting is live: turning it off goes back to tracing both rays.
    ssrPasses.setScreenSpaceReflections(false);
    const raysAgain = await reflectionPixel();
    for (let i = 0; i < 4; i++) maxError = Math.max(maxError, Math.abs(raysAgain[i] - [0.625, 0.375, 0, 1][i]));
    if (rayPasses !== 2) throw new Error('the traced mode drew ' + rayPasses + ' ray passes instead of 2');
    count += 3;
    ssrPasses.dispose(); screenPicture.dispose();
    const noScreen = createReferenceWaterPasses(renderer, { kind: 'still',
      runtime: { kind: 'still', size: 4, ripple, spectrum: ripple, rippleCenter: [0, 0] },
      scene: captured, frame, sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
      sun: new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0), metresPerUnit: 1, far: 10, maxLayers: 2 });
    let refused = false;
    try { noScreen.setScreenSpaceReflections(true); } catch { refused = true; }
    noScreen.dispose();
    if (!refused) throw new Error('Screen-space reflections without a picture were not refused');
    mesh.material = passes.material;
    const n = 1.3335, cs = Math.SQRT1_2;
    const fresnel = ci => {
      const ct = Math.sqrt(1 - (1 - ci * ci) / (n * n));
      const rs = (ci - n * ct) / (ci + n * ct), rp = (n * ci - ct) / (n * ci + ct);
      return (rs * rs + rp * rp) / 2;
    };
    const ts = 1 - fresnel(cs), sunY = -Math.sqrt(1 - 0.5 / (n * n));
    const phase = (1 - 0.8 ** 2) / (4 * Math.PI * (1 + 0.8 ** 2 - 1.6 * sunY) ** 1.5);
    const absorption = [0.40, 0.074, 0.088], scattering = [0.028, 0.052, 0.068];
    const solar = [6, 5.4, 4.44], skyIrr = [0.62, 0.70, 0.78].map(v => v * Math.PI * 0.22);
    const volume = (color, distance) => color.map((v, i) => {
      const extinction = absorption[i] + scattering[i], transmission = Math.exp(-extinction * distance);
      const mid = solar[i] * ts * Math.exp(-extinction * distance * 0.5 / -sunY) * (phase + 0.02) +
        skyIrr[i] * Math.exp(-absorption[i] * distance * 0.6) / (4 * Math.PI);
      return v * transmission + scattering[i] / extinction * mid * (1 - transmission) * 3.2;
    });
    const under = volume([0, 1, 0], 1), through = volume([1, 0, 0], 10), f = fresnel(1);
    const expectedClear = under.map((v, i) => (v + through[i]) * 0.5 * (1 - f) + (i === 0 ? 1.25 * f : 0));
    mesh.material = clearPasses.material;
    clearPasses.renderRays(mesh, camera);
    renderer.setRenderTarget(output); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const clear = await renderer.readRenderTargetPixelsAsync(output, 3, 3, 1, 1);
    for (let i = 0; i < 3; i++) {
      if (!Number.isFinite(clear[i])) throw new Error('Non-finite Clearwater output');
      maxError = Math.max(maxError, Math.abs(clear[i] - expectedClear[i]));
    }
    count++;
    renderer.setViewport(2, 2, 4, 4); renderer.setScissor(2, 2, 4, 4); renderer.setScissorTest(true);
    output.viewport.set(2, 2, 4, 4); output.scissor.set(2, 2, 4, 4); output.scissorTest = true;
    mesh.material = passes.material;
    passes.renderRays(mesh, camera);
    const viewport = renderer.getViewport(new THREE.Vector4()), scissor = renderer.getScissor(new THREE.Vector4());
    if (!viewport.equals(new THREE.Vector4(2, 2, 4, 4)) || !scissor.equals(viewport) || !renderer.getScissorTest()) {
      throw new Error('Water ray pass did not preserve the game viewport');
    }
    renderer.setRenderTarget(output); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const inset = await renderer.readRenderTargetPixelsAsync(output, 3, 3, 1, 1);
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(inset[i])) throw new Error('Non-finite inset water output');
      maxError = Math.max(maxError, Math.abs(inset[i] - [0.625, 0.375, 0, 1][i]));
    }
    count++;
    renderer.setPixelRatio(2);
    output.setSize(16, 16); output.viewport.set(4, 4, 8, 8); output.scissor.set(4, 4, 8, 8);
    passes.renderRays(mesh, camera);
    renderer.setRenderTarget(output); renderer.render(scene, camera); renderer.setRenderTarget(null);
    const highDpi = await renderer.readRenderTargetPixelsAsync(output, 6, 6, 1, 1);
    for (let i = 0; i < 4; i++) {
      if (!Number.isFinite(highDpi[i])) throw new Error('Non-finite high-DPI water output');
      maxError = Math.max(maxError, Math.abs(highDpi[i] - [0.625, 0.375, 0, 1][i]));
    }
    count++;
    renderer.setPixelRatio(1);
    output.setSize(8, 8); output.viewport.set(2, 2, 4, 4); output.scissor.set(2, 2, 4, 4);
    renderer.setScissorTest(false);
    const { createReferenceWaterRuntime } = await import('/reference-water-runtime.js');
    const runtimes = [];
    for (const kind of ['still', 'clearwater']) {
      const runtime = createReferenceWaterRuntime(renderer, { kind, size: 32, causticSize: 64,
        causticGrid: 16, initialDrops: false });
      runtime.update(1, [Math.SQRT1_2, Math.SQRT1_2, 0]);
      const live = createReferenceWaterPasses(renderer, { kind, runtime, scene: captured, frame,
        sky: () => tsl.vec3(1, 0, 0), shade: sample => sample.rgb,
        sun: new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0), metresPerUnit: 1, far: 10, maxLayers: 2 });
      mesh.material = live.material; live.renderRays(mesh, camera);
      renderer.setRenderTarget(output); renderer.render(scene, camera); renderer.setRenderTarget(null);
      const pixel = await renderer.readRenderTargetPixelsAsync(output, 3, 3, 1, 1);
      if (![...pixel].every(Number.isFinite) || (pixel[0] > 0.99 && pixel[1] < 0.01 && pixel[2] > 0.99)) {
        throw new Error('Live water simulation produced an unsupported result: ' + JSON.stringify([...pixel]));
      }
      runtimes.push([live, runtime]); count++;
    }
    if (errors.length) throw new Error(errors.join('\\n'));
    if (maxError > 0.005) throw new Error('Water surface pass error: ' + maxError + ' ' + JSON.stringify({
      unready: [...unready], screened: [...screened], raysAgain: [...raysAgain], rayPasses }));
    passes.dispose(); passes.dispose();
    let disposedError = '';
    try { passes.setSun(new THREE.Vector3(0, 1, 0)); } catch (error) { disposedError = error.message; }
    if (!/disposed/.test(disposedError)) throw new Error('A disposed water pass accepted a sun update: ' + disposedError);
    try { passes.renderRays(mesh, camera); } catch (error) { disposedError = error.message; }
    if (!disposedError.includes('disposed')) throw new Error('Disposed water passes accepted rendering');
    clearPasses.dispose(); captured.dispose(); floorGeometry.dispose(); floor.dispose(); image.dispose();
    for (const [live, runtime] of runtimes) { live.dispose(); runtime.dispose(); }
    geometry.dispose(); ripple.dispose(); output.dispose(); renderer.dispose();
    return { backend, count, maxError };
  })()`);
}
