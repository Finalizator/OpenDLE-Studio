// Compare the actual renderer passes to the independent CPU equations.
export async function run({ page }) {
  const requestedBackend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(requestedBackend)) throw new Error(`Unknown test backend ${requestedBackend}`);
  const result = await page.evaluate(`(async () => {
    const THREE = await import('three/webgpu');
    const gpu = await import('/reference-water-gpu.js');
    const stillCaustics = await import('/still-water-caustics.js');
    const optics = await import('/reference-water-optics.js');
    const sampling = await import('/reference-water-sampling.js');
    const tsl = await import('three/tsl');
    const cpu = await import('/shared/reference-water-simulation.js');
    const requestedBackend = ${JSON.stringify(requestedBackend)};
    if (requestedBackend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) {
      throw new Error('No WebGPU adapter is available');
    }
    const backends = [{ name: requestedBackend, forceWebGL: requestedBackend === 'webgl2' }];
    const results = [];
    function error(actual, expected) {
      let maximum = 0;
      for (let i = 0; i < actual.length; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('GPU result is non-finite at ' + i);
        maximum = Math.max(maximum, Math.abs(actual[i] - expected[i]));
      }
      return maximum;
    }
    async function read(renderer, target, x, y, width, height) {
      const pixels = await renderer.readRenderTargetPixelsAsync(target, x, y, width, height);
      const values = target.texture.type === THREE.HalfFloatType
        ? Float32Array.from(pixels, THREE.DataUtils.fromHalfFloat) : pixels;
      if (!renderer.backend.isWebGPUBackend || height === 1) return values;
      const result = new Float32Array(values.length), row = width * 4;
      for (let y = 0; y < height; y++) result.set(values.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
      return result;
    }
    for (const backend of backends) {
      const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend.forceWebGL });
      await renderer.init();
      if (backend.name === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU initialized its WebGL fallback');
      const errors = [];
      renderer.debug.onShaderError = (gl, program, vertex, fragment) => errors.push([
        gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
      ].filter(Boolean).join('\\n'));
      const spectrum = gpu.createClearwaterGPU(renderer, { size: 32 });
      const reference = new cpu.ClearwaterSpectrum({ size: 32 });
      let fftError = 0;
      for (const time of [0, 5, 65]) {
        spectrum.update(time);
        const pixels = await read(renderer, spectrum.target, 0, 0, 32, 32);
        fftError = Math.max(fftError, error(pixels, reference.update(time)));
      }
      const rippleErrors = {};
      for (const kind of ['still', 'clearwater']) {
        const simulation = gpu.createReferenceRippleGPU(renderer, { kind, size: 32 });
        const model = kind === 'still' ? new cpu.StillWaterSimulation(32) : new cpu.ClearwaterRipples({ size: 32 });
        if (kind === 'still') {
          simulation.addDrop(0.1, -0.2, 0.18, 0.04);
          model.drop(0.1, -0.2, 0.18, 0.04);
        }
        let maximum = 0;
        for (let frame = 0; frame < 4; frame++) {
          if (kind === 'still') {
            simulation.step(); model.step();
          } else {
            const drop = frame === 0 ? [0.55, 0.4, 0.18, 0.04] : null;
            const shift = frame === 2 ? [1 / 32, -1 / 32] : [0, 0];
            simulation.step({ disturbance: drop, offset: shift });
            model.step({ drop, shift });
          }
          const pixels = await read(renderer, simulation.target, 0, 0, 32, 32);
          maximum = Math.max(maximum, error(pixels, kind === 'still' ? model.field : model.surface));
        }
        rippleErrors[kind] = maximum;
        simulation.dispose();
      }
      const flat = new THREE.DataTexture(new Float32Array(16 * 16 * 4), 16, 16, THREE.RGBAFormat, THREE.FloatType);
      flat.needsUpdate = true;
      const caustics = gpu.createClearwaterCausticsGPU(renderer, flat, { size: 64, grid: 16 });
      caustics.update([0, 1, 0]);
      const pixels = await read(renderer, caustics.target, 0, 0, 64, 64);
      let flatError = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        for (let c = 0; c < 3; c++) {
          if (!Number.isFinite(pixels[i + c])) throw new Error('Caustics are non-finite');
          flatError = Math.max(flatError, Math.abs(pixels[i + c] - 1));
        }
      }
      const poolCaustics = stillCaustics.createStillWaterCausticsGPU(renderer, flat, { size: 64, grid: 16 });
      poolCaustics.update([0.3, Math.sqrt(0.87), 0.2]);
      const poolPixels = await read(renderer, poolCaustics.target, 32, 32, 1, 1);
      const poolValue = poolPixels[0];
      const poolError = Math.abs(poolValue - 0.2);
      poolCaustics.dispose();
      const opticsTarget = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
      const opticsScene = new THREE.Scene();
      const opticsCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
      const opticsGeometry = new THREE.PlaneGeometry(2, 2);
      const opticsMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      const opticsQuad = new THREE.Mesh(opticsGeometry, opticsMaterial);
      opticsQuad.frustumCulled = false;
      opticsScene.add(opticsQuad);
      const drawOptics = async output => {
        opticsMaterial.outputNode = output;
        opticsMaterial.needsUpdate = true;
        renderer.setRenderTarget(opticsTarget);
        renderer.render(opticsScene, opticsCamera);
        renderer.setRenderTarget(null);
        return read(renderer, opticsTarget, 0, 0, 1, 1);
      };
      const gradientTarget = new THREE.RenderTarget(4, 4, {
        type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
      });
      opticsMaterial.outputNode = tsl.vec4(tsl.uv(), 0, 1);
      opticsMaterial.needsUpdate = true;
      renderer.setRenderTarget(gradientTarget);
      renderer.render(opticsScene, opticsCamera);
      renderer.setRenderTarget(null);
      const sampled = await drawOptics(sampling.sampleWaterField(gradientTarget.texture, tsl.vec2(0.375, 0.125)));
      const samplingError = error(sampled, [0.375, 0.125, 0, 1]);
      gradientTarget.dispose();
      const rays = optics.stillWaterRays(flat, tsl.vec2(0.5), tsl.vec3(0, -1, 0), tsl.bool(false));
      const poolOptics = await drawOptics(tsl.vec4(optics.stillWaterColor(tsl.vec3(1, 0, 0),
        tsl.vec3(0, 0, 1), rays, tsl.bool(false)), rays.fresnel));
      const poolOpticsError = error(poolOptics, [0.25, 0, 0.75, 0.25]);
      const underwaterRays = optics.stillWaterRays(flat, tsl.vec2(0.5), tsl.vec3(0, 1, 0), tsl.bool(true));
      const underwaterOptics = await drawOptics(tsl.vec4(optics.stillWaterColor(tsl.vec3(1, 0, 0),
        tsl.vec3(0, 0, 1), underwaterRays, tsl.bool(true)), underwaterRays.fresnel));
      const underwaterOpticsError = error(underwaterOptics, [0.5, 0, 0.55, 0.5]);
      const internalRays = optics.stillWaterRays(flat, tsl.vec2(0.5),
        tsl.vec3(0.95, Math.sqrt(1 - 0.95 ** 2), 0), tsl.bool(true));
      const internalPixel = await drawOptics(tsl.vec4(optics.stillWaterColor(tsl.vec3(1, 0, 0),
        tsl.vec3(0, 0, 1), internalRays, tsl.bool(true)), tsl.length(internalRays.refracted)));
      const internalError = error(internalPixel, [1, 0, 0, 0]);
      const cosIncident = 0.4, refractiveIndex = 1.3335;
      const ct = Math.sqrt(1 - (1 - cosIncident ** 2) / refractiveIndex ** 2);
      const rs = (cosIncident - refractiveIndex * ct) / (cosIncident + refractiveIndex * ct);
      const rp = (refractiveIndex * cosIncident - ct) / (refractiveIndex * cosIncident + ct);
      const expectedFresnel = (rs ** 2 + rp ** 2) / 2;
      const fresnelPixel = await drawOptics(tsl.vec4(optics.clearwaterFresnel(tsl.float(cosIncident)), 0, 0, 1));
      const fresnelError = Math.abs(fresnelPixel[0] - expectedFresnel);
      const field = new Float32Array(4 * 4 * 4);
      const rippleField = new Float32Array(4 * 4 * 4);
      for (let i = 0; i < field.length; i += 4) {
        field.set([0.12, 0.1, 0.2, 0.08], i);
        rippleField.set([0.04, 0.03, -0.01, 0], i);
      }
      const dataTexture = data => {
        const result = new THREE.DataTexture(data, 4, 4, THREE.RGBAFormat, THREE.FloatType);
        result.wrapS = result.wrapT = THREE.RepeatWrapping;
        result.minFilter = result.magFilter = THREE.LinearFilter;
        result.needsUpdate = true;
        return result;
      };
      const fieldTexture = dataTexture(field), rippleTexture = dataTexture(rippleField);
      const surface = optics.clearwaterSurfaceNormal(fieldTexture, rippleTexture, tsl.vec3(1, 0, 2),
        tsl.vec2(0, 0), tsl.float(0), { size: 4 });
      const normalPixel = await drawOptics(tsl.vec4(surface.normal, surface.variance));
      const slopeX = 0.1 + (0.1 * 0.8 - 0.2 * 0.6) * 0.1 + 0.03 + (0.1 * 0.28 + 0.2 * 0.96) * 0.13;
      const slopeZ = 0.2 + (0.1 * 0.6 + 0.2 * 0.8) * 0.1 - 0.01 + (-0.1 * 0.96 + 0.2 * 0.28) * 0.13;
      const normalLength = Math.hypot(slopeX, 1, slopeZ);
      const normalError = error(normalPixel, [-slopeX / normalLength, 1 / normalLength, -slopeZ / normalLength, 0.0303]);
      const height = optics.clearwaterHeight(fieldTexture, rippleTexture, tsl.vec2(1, 2), tsl.vec2(0), { level: true });
      const fragmentHeight = optics.clearwaterHeight(fieldTexture, rippleTexture, tsl.vec2(1, 2), tsl.vec2(0));
      const heightPixel = await drawOptics(tsl.vec4(height.height, fragmentHeight.height,
        optics.stillWaterHeight(fieldTexture, tsl.vec2(0.5)), height.ripple.x));
      const heightError = error(heightPixel, [0.12 * 1.041 + 0.04, 0.12 * 1.041 + 0.04, 0.12, 0.04]);
      const intersection = optics.clearwaterIntersection(flat, flat, tsl.vec3(0, 1.55, 0),
        tsl.vec3(0, -1, 0), tsl.vec2(0));
      const intersectionPixel = await drawOptics(tsl.vec4(intersection.point, intersection.distance));
      const intersectionError = error(intersectionPixel, [0, 0, 0, 1.55]);
      const volumePixel = await drawOptics(tsl.vec4(optics.clearwaterVolume(tsl.vec3(0.4, 0.3, 0.2),
        tsl.float(0), tsl.float(1), tsl.vec3(0, -1, 0), tsl.vec3(0, -1, 0), tsl.float(0.98)), 1));
      const volumeError = error(volumePixel, [0.4, 0.3, 0.2, 1]);
      const depthPixel = await drawOptics(tsl.vec4(optics.clearwaterVolume(tsl.vec3(0.4, 0.3, 0.2),
        tsl.float(2), tsl.float(1), tsl.vec3(0, -1, 0), tsl.vec3(0, -1, 0), tsl.float(0.98)), 1));
      const absorption = [0.40, 0.074, 0.088], scattering = [0.028, 0.052, 0.068];
      const expectedDepth = absorption.map((absorb, i) => {
        const ext = absorb + scattering[i], transmission = Math.exp(-ext * 2);
        const phase = (1 - 0.8 ** 2) / (4 * Math.PI * (1 + 0.8 ** 2 + 1.6) ** 1.5);
        const solar = [6, 5.4, 4.44][i] * 0.98 * Math.exp(-ext * 0.5) * (phase + 0.02);
        const sky = [0.62, 0.70, 0.78][i] * Math.PI * 0.22 * Math.exp(-absorb * 0.6) / (4 * Math.PI);
        return [0.4, 0.3, 0.2][i] * transmission + scattering[i] / ext * (solar + sky) * (1 - transmission) * 3.2;
      });
      const depthError = error(depthPixel, [...expectedDepth, 1]);
      fieldTexture.dispose(); rippleTexture.dispose();
      opticsTarget.dispose(); opticsGeometry.dispose(); opticsMaterial.dispose();
      caustics.dispose(); flat.dispose(); spectrum.dispose(); renderer.dispose();
      if (errors.length) throw new Error(errors.join('\\n'));
      if (fftError > 0.0002 || rippleErrors.still > 0.002 || rippleErrors.clearwater > 0.002 ||
          flatError > 0.001 || poolError > 0.001 || poolOpticsError > 0.0001 || underwaterOpticsError > 0.0001 || internalError > 0.0001 ||
          fresnelError > 0.0001 || normalError > 0.0001 || heightError > 0.0001 || intersectionError > 0.0001 || volumeError > 0.0001 || depthError > 0.0001 || samplingError > 0.0001) {
        throw new Error(JSON.stringify({ backend: backend.name, fftError, rippleErrors, flatError, poolError, poolOpticsError, underwaterOpticsError, internalError, fresnelError, normalError, heightError, intersectionError, volumeError, depthError, samplingError }));
      }
      results.push({ backend: backend.name, fftError, rippleErrors, flatError, poolError, poolOpticsError, underwaterOpticsError, internalError, fresnelError, normalError, heightError, intersectionError, volumeError, depthError, samplingError });
    }
    return { results };
  })()`);
  return result;
}
