export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu');
    const cpu = await import('/shared/reference-water-simulation.js');
    const { createReferenceWaterRuntime } = await import('/reference-water-runtime.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const shaderErrors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => shaderErrors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    async function read(target) {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, target.width, target.height);
      const values = target.texture.type === THREE.HalfFloatType ? Float32Array.from(pixels, THREE.DataUtils.fromHalfFloat) : pixels;
      if (!renderer.backend.isWebGPUBackend) return values;
      const result = new Float32Array(values.length), row = target.width * 4;
      for (let y = 0; y < target.height; y++) result.set(values.subarray(y * row, (y + 1) * row), (target.height - 1 - y) * row);
      return result;
    }
    function error(actual, expected) {
      let value = 0;
      for (let i = 0; i < actual.length; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite water runtime output');
        value = Math.max(value, Math.abs(actual[i] - expected[i]));
      }
      return value;
    }
    const results = {};
    for (const kind of ['still', 'clearwater']) {
      const water = createReferenceWaterRuntime(renderer, { kind, size: 32, causticSize: 64, causticGrid: 16, initialDrops: false });
      const model = kind === 'still' ? new cpu.StillWaterSimulation(32) : new cpu.ClearwaterRipples({ size: 32 });
      water.addDrop(0, 0, 0.18, kind === 'still' ? 0.04 : 0.07);
      if (kind === 'still') { model.drop(0, 0, 0.18, 0.04); model.step(); }
      else model.step({ drop: [0.5, 0.5, 0.18, 0.07], shift: [1 / 32, -1 / 32] });
      water.update(5, [0, 1, 0], [0.23, -0.23]);
      const rippleError = error(await read(water.rippleTarget), kind === 'still' ? model.field : model.surface);
      const expectedRipple = kind === 'still' ? model.field : model.surface;
      if (!expectedRipple.some(value => Math.abs(value) > 0.001)) throw new Error('Ripple test did not create a disturbance');
      let spectrumError = 0;
      if (kind === 'clearwater') {
        spectrumError = error(await read(water.spectrumTarget), new cpu.ClearwaterSpectrum({ size: 32 }).update(4.5));
        if (water.rippleCenter[0] !== 7 / 32 || water.rippleCenter[1] !== -7 / 32) throw new Error('Incorrect ripple center');
      }
      const caustics = await read(water.causticsTarget);
      if (caustics.some(value => !Number.isFinite(value))) throw new Error('Non-finite caustics');
      if (rippleError > 0.002 || spectrumError > 0.0002) throw new Error(JSON.stringify({ kind, rippleError, spectrumError }));
      water.dispose(); water.dispose();
      let rejected = false; try { water.update(5, [0, 1, 0]); } catch { rejected = true; }
      if (!rejected) throw new Error('Disposed runtime accepted an update');
      results[kind] = { rippleError, spectrumError };
    }
    if (shaderErrors.length) throw new Error(shaderErrors.join('\\n'));
    renderer.dispose();
    return { backend, results };
  })()`);
}
