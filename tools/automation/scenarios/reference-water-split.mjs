export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  const stressLights = process.env.OPENDLE_REFERENCE_WATER_STRESS_LIGHTS === '1';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { createReferenceWaterScene } = await import('/reference-water-scene.js');
    const { traceWaterRadianceNode } = await import('/reference-water-radiance.js');
    const { waterWorldLightNode } = await import('/reference-water-lighting.js');
    const { stillWaterSceneRays, stillWaterSceneComposite, clearwaterSceneOptics,
      clearwaterSceneComposite } = await import('/reference-water-surface.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const errors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => errors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const image = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    image.minFilter = image.magFilter = THREE.LinearFilter; image.colorSpace = THREE.SRGBColorSpace; image.needsUpdate = true;
    const floor = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 1, 0), map: image, alphaMap: image,
      alphaTest: 0.1, transparent: true, opacity: 0.5, side: THREE.DoubleSide });
    const floorGeometry = new THREE.BufferGeometry();
    floorGeometry.setAttribute('position', new THREE.Float32BufferAttribute([-5, -1, -5, 5, -1, -5, 0, -1, 5], 3));
    floorGeometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0.5, 1], 2));
    const world = new THREE.Scene(); world.add(new THREE.Mesh(floorGeometry, floor));
    const capture = createReferenceWaterScene(world, { maxTextureSize: 64, opticalPasses: 'separate' });
    const materials = capture.materials, sceneRays = capture.rays;
    const ripple = new THREE.DataTexture(new Float32Array(4 * 4 * 4), 4, 4, THREE.RGBAFormat, THREE.FloatType);
    ripple.minFilter = ripple.magFilter = THREE.NearestFilter; ripple.needsUpdate = true;
    const eye = tsl.uniform(new THREE.Vector3(0, 2, 0)), position = tsl.vec3(0);
    const lights = Array.from({ length: ${stressLights ? 16 : 0} }, () => ({
      position: tsl.uniform(new THREE.Vector3()), color: tsl.uniform(new THREE.Color(0)), radius: tsl.uniform(0),
    }));
    const shade = (sample, hit, point, triangle) => sample.rgb.mul(waterWorldLightNode(triangle.light, point, tsl.float(0), lights));
    const optical = () => stillWaterSceneRays({ ripple, position, camera: eye, center: tsl.vec3(0),
      tangentU: tsl.vec3(1, 0, 0), normal: tsl.vec3(0, 1, 0), tangentV: tsl.vec3(0, 0, 1), extent: tsl.vec2(2) });
    const reflectionTarget = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    const refractionTarget = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    const outputTarget = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    const rayMaterial = (direction, shadeHit = shade) => {
      const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      material.outputNode = traceWaterRadianceNode(sceneRays, materials, position, direction,
        tsl.float(0.0001), tsl.float(10), { maxLayers: 2, shade: shadeHit });
      return material;
    };
    const reflection = rayMaterial(optical().reflectionRay), refraction = rayMaterial(optical().refractionRay);
    const composite = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    composite.outputNode = stillWaterSceneComposite({ optical: optical(),
      reflection: tsl.textureLoad(reflectionTarget.texture, tsl.ivec2(0)),
      refraction: tsl.textureLoad(refractionTarget.texture, tsl.ivec2(0)), sky: () => tsl.vec3(1, 0, 0) });
    const geometry = new THREE.PlaneGeometry(2, 2), quad = new THREE.Mesh(geometry, reflection);
    quad.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(quad);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    let maxError = 0, count = 0;
    for (const [y, alphaTest, expected] of [
      [2, 0.1, [0.625, 0.375, 0, 1]],
      [-2, 0.1, [0.65, 0.25, 0, 1]],
      [2, 1, [1, 0, 0, 1]],
    ]) {
      eye.value.set(0, y, 0); floor.alphaTest = alphaTest; materials.update();
      for (const [material, target] of [[reflection, reflectionTarget], [refraction, refractionTarget], [composite, outputTarget]]) {
        quad.material = material; renderer.setRenderTarget(target); renderer.render(scene, camera);
      }
      renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(outputTarget, 0, 0, 1, 1);
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite split-pass result');
        maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
      }
      count++;
    }
    const clearOptics = () => clearwaterSceneOptics({ spectrum: ripple, ripple, position, camera: eye,
      center: tsl.vec3(0), tangentU: tsl.vec3(1, 0, 0), normal: tsl.vec3(0, 1, 0), tangentV: tsl.vec3(0, 0, 1),
      rippleCenter: tsl.vec2(0), sun: tsl.vec3(Math.SQRT1_2, Math.SQRT1_2, 0), metresPerUnit: 1, size: 4 });
    const clearReflection = rayMaterial(clearOptics().reflectionRay);
    const clearRay = clearOptics();
    const clearRefraction = rayMaterial(clearRay.refractionRay,
      (sample, hit, point, triangle) => clearRay.volume(shade(sample, hit, point, triangle), hit.x));
    const clearComposite = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    clearComposite.outputNode = clearwaterSceneComposite({ optical: clearOptics(),
      reflection: tsl.textureLoad(reflectionTarget.texture, tsl.ivec2(0)),
      refraction: tsl.textureLoad(refractionTarget.texture, tsl.ivec2(0)),
      sky: () => tsl.vec3(1, 0, 0), far: 10 });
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
    floor.alphaTest = 0.1; materials.update();
    for (const [y, expected] of [[2, [...expectedClear, 1]], [-2, [1, 0, 1, 1]]]) {
      eye.value.set(0, y, 0);
      for (const [material, target] of [[clearReflection, reflectionTarget], [clearRefraction, refractionTarget],
        [clearComposite, outputTarget]]) {
        quad.material = material; renderer.setRenderTarget(target); renderer.render(scene, camera);
      }
      renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(outputTarget, 0, 0, 1, 1);
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite split Clearwater result');
        maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
      }
      count++;
    }
    const spatialPosition = tsl.vec3(tsl.uv().x.sub(0.5).mul(2), 0, tsl.uv().y.sub(0.5).mul(2));
    const spatialOptical = () => stillWaterSceneRays({ ripple, position: spatialPosition,
      camera: spatialPosition.add(tsl.vec3(0, 2, 0)), center: tsl.vec3(0),
      tangentU: tsl.vec3(1, 0, 0), normal: tsl.vec3(0, 1, 0), tangentV: tsl.vec3(0, 0, 1), extent: tsl.vec2(2) });
    const spatialRay = direction => {
      const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      material.outputNode = traceWaterRadianceNode(sceneRays, materials, spatialPosition, direction,
        tsl.float(0.0001), tsl.float(10), { maxLayers: 2,
          shade: (sample, hit, point, triangle) => shade(sample, hit, point, triangle).mul(tsl.uv().y) });
      return material;
    };
    const spatialReflection = spatialRay(spatialOptical().reflectionRay);
    const spatialRefraction = spatialRay(spatialOptical().refractionRay);
    const spatialTargets = Array.from({ length: 4 }, () =>
      new THREE.RenderTarget(8, 8, { type: THREE.FloatType, depthBuffer: false }));
    for (const target of spatialTargets) target.texture.minFilter = target.texture.magFilter = THREE.NearestFilter;
    const spatialComposite = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    const sky = () => tsl.vec3(tsl.uv().x, tsl.uv().y, 0);
    spatialComposite.outputNode = stillWaterSceneComposite({ optical: spatialOptical(),
      reflection: tsl.texture(spatialTargets[0].texture, tsl.screenUV),
      refraction: tsl.texture(spatialTargets[1].texture, tsl.screenUV), sky });
    const spatialExpected = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    spatialExpected.outputNode = tsl.vec4(tsl.uv().x.mul(0.625), tsl.uv().y, 0, 1);
    for (const [material, target] of [[spatialReflection, spatialTargets[0]], [spatialRefraction, spatialTargets[1]],
      [spatialComposite, spatialTargets[2]], [spatialExpected, spatialTargets[3]]]) {
      quad.material = material; renderer.setRenderTarget(target); renderer.render(scene, camera);
    }
    renderer.setRenderTarget(null);
    const spatialActual = await renderer.readRenderTargetPixelsAsync(spatialTargets[2], 0, 0, 8, 8);
    const spatialOracle = await renderer.readRenderTargetPixelsAsync(spatialTargets[3], 0, 0, 8, 8);
    for (let i = 0; i < spatialActual.length; i++) {
      if (!Number.isFinite(spatialActual[i])) throw new Error('Non-finite spatial split-pass result');
      maxError = Math.max(maxError, Math.abs(spatialActual[i] - spatialOracle[i]));
    }
    count += 64;
    if (errors.length) throw new Error(errors.join('\\n'));
    if (maxError > 0.0001) throw new Error('Split-pass parity error: ' + maxError);
    reflection.dispose(); refraction.dispose(); composite.dispose(); clearReflection.dispose(); clearRefraction.dispose();
    clearComposite.dispose(); spatialReflection.dispose(); spatialRefraction.dispose(); spatialComposite.dispose();
    spatialExpected.dispose(); for (const target of spatialTargets) target.dispose(); geometry.dispose();
    reflectionTarget.dispose(); refractionTarget.dispose(); outputTarget.dispose();
    capture.dispose(); floorGeometry.dispose(); image.dispose(); floor.dispose(); ripple.dispose(); renderer.dispose();
    return { backend, stressLights: ${JSON.stringify(stressLights)}, count, maxError };
  })()`);
}
