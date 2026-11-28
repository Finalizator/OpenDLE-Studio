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
      // The parity runtimes are compared against a CPU model that has no idle schedule, so the
      // random waves are turned off here and checked on their own below.
      const water = createReferenceWaterRuntime(renderer, { kind, size: 32, causticSize: 64, causticGrid: 16,
        initialDrops: false, idleWaves: 0 });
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
      if (kind === 'clearwater') {
        // A player resting in the water hands the ripple pass more drops than it takes; the queue
        // used to grow without bound for the whole session.
        for (let index = 0; index < 200; index++) water.surfaceDrop(0.2 + (index % 60) / 100, 0.5);
        if (water.pendingDrops > 64) throw new Error('Clearwater drop queue is unbounded: ' + water.pendingDrops);
      }
      water.dispose(); water.dispose();
      let rejected = false; try { water.update(5, [0, 1, 0]); } catch { rejected = true; }
      if (!rejected) throw new Error('Disposed runtime accepted an update');
      results[kind] = { rippleError, spectrumError };
    }
    // A pool that settles into a mirror is what the report described: with the idle dial on, the
    // surface must still be moving several seconds after it was created.
    const idle = createReferenceWaterRuntime(renderer, { kind: 'still', size: 32, causticSize: 64, causticGrid: 16,
      initialDrops: false, idleWaves: 1, random: () => 0.5 });
    const peakOf = async () => Math.max(...Array.from(await read(idle.rippleTarget), Math.abs));
    let t = 1;
    idle.update(t, [0, 1, 0]);
    if (await peakOf() > 0.001) throw new Error('The pool was not still before the idle waves');
    for (let frame = 0; frame < 120; frame++) idle.update(t += 1 / 60, [0, 1, 0]);
    const peak = await peakOf();
    if (!(peak > 0.001)) throw new Error('Idle waves did not disturb the pool: ' + peak);
    idle.setIdleWaves(0);
    for (let frame = 0; frame < 240; frame++) idle.update(t += 1 / 60, [0, 1, 0]);
    const settled = await peakOf();
    if (!(settled < peak)) throw new Error('Turning idle waves off did not let the pool settle: ' + JSON.stringify({ peak, settled }));
    // A drop given in the surface's own [0, 1] frame has to reach the water it belongs to.
    idle.surfaceDrop(0.75, 0.25, 0.03, 0.2);
    for (let frame = 0; frame < 3; frame++) idle.update(t += 1 / 60, [0, 1, 0]);
    const dropped = await peakOf();
    if (!(dropped > settled)) throw new Error('A drop on the surface frame did not disturb it: ' + JSON.stringify({ settled, dropped }));
    idle.dispose();
    if (shaderErrors.length) throw new Error(shaderErrors.join('\\n'));
    renderer.dispose();
    return { backend, results, idle: { peak, settled, dropped } };
  })()`);
}
