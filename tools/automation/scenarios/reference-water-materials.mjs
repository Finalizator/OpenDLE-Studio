export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  const useAtlas = process.env.OPENDLE_REFERENCE_WATER_ATLAS === '1';
  const stress = process.env.OPENDLE_REFERENCE_WATER_STRESS === '1';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { buildWaterRayScene } = await import('/shared/reference-water-ray-scene.js');
    const { createWaterRayTextures, traceWaterRayNode } = await import('/reference-water-ray-scene.js');
    const { createWaterMaterialSampler } = await import('/reference-water-materials.js');
    const { createWaterMaterialAtlas } = await import('/reference-water-atlas.js');
    const { traceWaterRadianceNode } = await import('/reference-water-radiance.js');
    const { waterWorldLightNode } = await import('/reference-water-lighting.js');
    const backend = ${JSON.stringify(backend)};
    const makeSampler = ${JSON.stringify(useAtlas)} ? createWaterMaterialAtlas : createWaterMaterialSampler;
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const shaderErrors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => shaderErrors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const pixels = new Uint8Array([255, 0, 0, 0, 0, 255, 0, 255]);
    const image = new THREE.DataTexture(pixels, 2, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    image.minFilter = image.magFilter = THREE.NearestFilter; image.wrapS = THREE.RepeatWrapping; image.needsUpdate = true;
    const alpha = new THREE.DataTexture(new Uint8Array([0, 128, 0, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
    alpha.minFilter = alpha.magFilter = THREE.NearestFilter; alpha.needsUpdate = true;
    const front = new THREE.MeshBasicMaterial({ map: image, alphaTest: 0.5, side: THREE.DoubleSide });
    const back = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 0.4, 0.8), alphaMap: alpha, opacity: 0.5, side: THREE.DoubleSide });
    const sampler = makeSampler([front, back]);
    const packed = createWaterRayTextures(buildWaterRayScene([
      { positions: [[0, 0, 1], [1, 0, 1], [0, 1, 1]], uvs: [[0, 0], [1, 0], [0, 1]], material: 0 },
      { positions: [[0, 0, 2], [1, 0, 2], [0, 1, 2]], uvs: [[0, 0], [1, 0], [0, 1]], material: 1 },
    ], { leafSize: 1 }), { width: 7 });
    const origin = tsl.uniform(new THREE.Vector3()), direction = tsl.vec3(0, 0, 1);
    const output = tsl.Fn(() => {
      const hit = traceWaterRayNode(packed, origin, direction, tsl.float(0.0001), tsl.float(10), { acceptHit: sampler.acceptHit });
      const result = tsl.vec4(0).toVar();
      tsl.If(hit.w.greaterThanEqual(0), () => result.assign(sampler.sample(hit.w, hit.yz)));
      return result;
    });
    const graph = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    graph.outputNode = output();
    const geometry = new THREE.PlaneGeometry(2, 2), quad = new THREE.Mesh(geometry, graph);
    quad.frustumCulled = false;
    const scene = new THREE.Scene(); scene.add(quad);
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    let maxError = 0, count = 0;
    async function check(x, expected) {
      origin.value.set(x, 0.1, 0);
      renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      for (let i = 0; i < 4; i++) {
        if (!Number.isFinite(actual[i])) throw new Error('Non-finite material sample');
        maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
      }
      count++;
    }
    await check(0.2, [0.2, 0.4, 0.8, 0.5 * 128 / 255]);
    await check(0.6, [0, 1, 0, 1]);
    image.offset.x = 0.5;
    sampler.update();
    await check(0.2, [0, 1, 0, 1]);
    image.offset.x = 0;
    front.alphaTest = 1; sampler.update();
    await check(0.6, [0.2, 0.4, 0.8, 0.5 * 128 / 255]);
    back.opacity = 0.25; sampler.update();
    await check(0.2, [0.2, 0.4, 0.8, 0.25 * 128 / 255]);
    const stressMap = ${JSON.stringify(stress)} ? new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1) : null;
    if (stressMap) {
      stressMap.minFilter = stressMap.magFilter = THREE.LinearFilter;
      stressMap.colorSpace = THREE.SRGBColorSpace; stressMap.needsUpdate = true;
    }
    const glass = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0, 0), opacity: 0.25, transparent: true,
      map: stressMap, alphaMap: stressMap, alphaTest: stressMap ? 0.1 : 0 });
    const wall = new THREE.MeshBasicMaterial({ color: new THREE.Color(0, 0, 1), map: stressMap });
    const layers = makeSampler([glass, wall]);
    const layerScene = createWaterRayTextures(buildWaterRayScene([
      { positions: [[0, 0, 1], [1, 0, 1], [0, 1, 1]], uvs: [[0, 0], [1, 0], [0, 1]], material: 0 },
      { positions: [[0, 0, 2], [1, 0, 2], [0, 1, 2]], uvs: [[0, 0], [1, 0], [0, 1]], material: 1 },
    ], { leafSize: 1 }), { width: 7 });
    const radiance = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    radiance.outputNode = traceWaterRadianceNode(layerScene, layers, origin, direction, tsl.float(0.0001), tsl.float(10), { maxLayers: 2 });
    quad.material = radiance;
    await check(0.2, [0.25, 0, 0.75, 0]);
    await check(2, [0, 0, 0, 1]);
    const limited = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    limited.outputNode = traceWaterRadianceNode(layerScene, layers, origin, direction, tsl.float(0.0001), tsl.float(10), { maxLayers: 1 });
    quad.material = limited;
    await check(0.2, [0.25, 0, 0, -0.75]);
    const lighting = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    const lightPos = tsl.uniform(new THREE.Vector3(0, 0, 1));
    const lightColor = tsl.vec3(0.2, 0.1, 0.05), radius = tsl.float(4), boost = tsl.float(0.2);
    lighting.outputNode = traceWaterRadianceNode(layerScene, layers, origin, direction, tsl.float(0.0001), tsl.float(10), {
      maxLayers: 2, shade: (sample, hit, position, triangle) => sample.rgb.mul(
        waterWorldLightNode(triangle.light, position, boost, [{ position: lightPos, color: lightColor, radius }])),
    });
    quad.material = lighting;
    const light = (z, channel) => {
      const falloff = Math.max(0, 1 - Math.hypot(0.2, 0.1, z - 1) / 4);
      return Math.min(2, (1 + [0.2, 0.1, 0.05][channel] * falloff ** 2) ** 2.2);
    };
    await check(0.2, [0.25 * light(1, 0), 0, 0.75 * light(2, 2), 0]);
    if (${JSON.stringify(useAtlas)}) {
      const picture = document.createElement('canvas'); picture.width = 3; picture.height = 2;
      const context = picture.getContext('2d');
      context.fillStyle = '#ff8000'; context.fillRect(0, 0, 1, 1);
      context.fillStyle = '#2070c0'; context.fillRect(1, 0, 2, 1);
      context.fillStyle = '#20f060'; context.fillRect(0, 1, 2, 1);
      context.fillStyle = '#eeeeee'; context.fillRect(2, 1, 1, 1);
      const pictureTexture = new THREE.CanvasTexture(picture);
      pictureTexture.colorSpace = THREE.SRGBColorSpace;
      pictureTexture.minFilter = pictureTexture.magFilter = THREE.LinearFilter;
      pictureTexture.wrapS = THREE.MirroredRepeatWrapping;
      pictureTexture.wrapT = THREE.RepeatWrapping;
      pictureTexture.repeat.set(1.7, 0.8);
      pictureTexture.offset.set(0.13, -0.07);
      pictureTexture.rotation = 0.15;
      const textured = new THREE.MeshBasicMaterial({ map: pictureTexture });
      const direct = createWaterMaterialSampler([textured]), atlas = createWaterMaterialAtlas([textured]);
      const coordinate = tsl.uniform(new THREE.Vector2()), directMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      const atlasMaterial = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      directMaterial.outputNode = direct.sample(tsl.float(0), coordinate);
      atlasMaterial.outputNode = atlas.sample(tsl.float(0), coordinate);
      const sourcePixels = context.getImageData(0, 0, 3, 2).data;
      const decode = value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      function cpuSample(u, v, filter, wrapS, wrapT) {
        pictureTexture.updateMatrix();
        const transformed = new THREE.Vector2(u, v).applyMatrix3(pictureTexture.matrix);
        const wrap = (value, mode) => mode === THREE.ClampToEdgeWrapping ? Math.max(0, Math.min(1 - 1e-10, value)) :
          mode === THREE.RepeatWrapping ? value - Math.floor(value) : 1 - Math.abs((value / 2 - Math.floor(value / 2)) * 2 - 1);
        const read = (x, y) => {
          const col = Math.min(2, Math.floor(wrap(x, wrapS) * 3));
          const row = 1 - Math.min(1, Math.floor(wrap(y, wrapT) * 2));
          const offset = (row * 3 + col) * 4;
          return [decode(sourcePixels[offset] / 255), decode(sourcePixels[offset + 1] / 255),
            decode(sourcePixels[offset + 2] / 255), sourcePixels[offset + 3] / 255];
        };
        if (filter === THREE.NearestFilter) return read(transformed.x, transformed.y);
        const x = transformed.x * 3 - 0.5, y = transformed.y * 2 - 0.5;
        const bx = Math.floor(x), by = Math.floor(y), fx = x - bx, fy = y - by;
        const samples = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dy]) => read((bx + dx + 0.5) / 3, (by + dy + 0.5) / 2));
        return samples[0].map((value, i) => (value * (1 - fx) + samples[1][i] * fx) * (1 - fy) +
          (samples[2][i] * (1 - fx) + samples[3][i] * fx) * fy);
      }
      for (const filter of [THREE.NearestFilter, THREE.LinearFilter]) {
        pictureTexture.minFilter = pictureTexture.magFilter = filter;
        pictureTexture.needsUpdate = true; atlas.update();
        for (const [wrapS, wrapT] of [[THREE.MirroredRepeatWrapping, THREE.RepeatWrapping],
          [THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping],
          [THREE.RepeatWrapping, THREE.RepeatWrapping], [THREE.MirroredRepeatWrapping, THREE.MirroredRepeatWrapping]]) {
          pictureTexture.wrapS = wrapS; pictureTexture.wrapT = wrapT;
          pictureTexture.needsUpdate = true; atlas.update();
          for (const [u, v] of [[0.1, 0.1], [0.6, 0.3], [0.9, 0.9], [-0.3, 0.7], [1.4, -0.4], [2.4, 1.8]]) {
            coordinate.value.set(u, v);
            const expected = cpuSample(u, v, filter, wrapS, wrapT);
            quad.material = atlasMaterial;
            renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
            const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
            for (let i = 0; i < 4; i++) {
              if (!Number.isFinite(actual[i]) || !Number.isFinite(expected[i])) throw new Error('Non-finite atlas sample');
              if (Math.abs(actual[i] - expected[i]) > 0.003) throw new Error('Atlas sample mismatch ' +
                JSON.stringify({ filter, wrapS, wrapT, u, v, channel: i, actual: actual[i], expected: expected[i], shaderErrors }));
              maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
            }
            count++;
          }
        }
      }
      context.fillStyle = '#306090'; context.fillRect(0, 0, 3, 2);
      pictureTexture.needsUpdate = true; atlas.update();
      coordinate.value.set(0.5, 0.5);
      quad.material = directMaterial;
      renderer.setRenderTarget(target); renderer.render(scene, camera);
      const expected = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      quad.material = atlasMaterial; renderer.render(scene, camera); renderer.setRenderTarget(null);
      const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
      for (let i = 0; i < 4; i++) maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
      count++;
      direct.dispose(); atlas.dispose(); directMaterial.dispose(); atlasMaterial.dispose(); textured.dispose(); pictureTexture.dispose();
      const mipPicture = document.createElement('canvas'); mipPicture.width = mipPicture.height = 8;
      const mipContext = mipPicture.getContext('2d');
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        mipContext.fillStyle = 'rgb(' + (x * 31) + ',' + (y * 31) + ',' + ((x + y) % 2 * 255) + ')';
        mipContext.fillRect(x, y, 1, 1);
      }
      const mipMap = new THREE.CanvasTexture(mipPicture);
      mipMap.colorSpace = THREE.SRGBColorSpace;
      mipMap.wrapS = mipMap.wrapT = THREE.RepeatWrapping;
      mipMap.minFilter = THREE.LinearMipmapLinearFilter; mipMap.magFilter = THREE.LinearFilter;
      const mipSource = new THREE.MeshBasicMaterial({ map: mipMap });
      const mipAtlas = createWaterMaterialAtlas([mipSource]);
      const scale = tsl.uniform(1);
      const mipUv = tsl.uv().mul(scale);
      const mipDirect = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      mipDirect.outputNode = tsl.texture(mipMap, mipUv);
      const mipPacked = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      mipPacked.outputNode = mipAtlas.sample(tsl.float(0), mipUv);
      const mipTarget = new THREE.RenderTarget(8, 8, { type: THREE.FloatType, depthBuffer: false });
      for (const value of [0.5, 1, 2, 2.8, 4, 8]) {
        scale.value = value;
        quad.material = mipDirect; renderer.setRenderTarget(mipTarget); renderer.render(scene, camera);
        const expected = await renderer.readRenderTargetPixelsAsync(mipTarget, 0, 0, 8, 8);
        quad.material = mipPacked; renderer.render(scene, camera); renderer.setRenderTarget(null);
        const actual = await renderer.readRenderTargetPixelsAsync(mipTarget, 0, 0, 8, 8);
        for (let i = 0; i < actual.length; i++) {
          if (!Number.isFinite(actual[i]) || Math.abs(actual[i] - expected[i]) > 0.015) {
            throw new Error('Mip atlas mismatch ' + JSON.stringify({ scale: value, index: i,
              actual: actual[i], expected: expected[i], shaderErrors }));
          }
          maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
        }
        count++;
      }
      mipTarget.dispose(); mipDirect.dispose(); mipPacked.dispose(); mipAtlas.dispose(); mipSource.dispose(); mipMap.dispose();
      const manyMaps = Array.from({ length: 24 }, (_, i) => {
        const map = new THREE.DataTexture(new Uint8Array([i * 10, 255 - i * 10, 80, 255]), 1, 1);
        map.minFilter = map.magFilter = THREE.NearestFilter; map.needsUpdate = true;
        return map;
      });
      const manyMaterials = manyMaps.map(map => new THREE.MeshBasicMaterial({ map }));
      const manyAtlas = createWaterMaterialAtlas(manyMaterials, { maxSize: 64 });
      const id = tsl.uniform(0, 'float');
      const manyGraph = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
      manyGraph.outputNode = manyAtlas.sample(id, tsl.vec2(0.5));
      quad.material = manyGraph;
      for (let i = 0; i < manyMaps.length; i++) {
        id.value = i;
        renderer.setRenderTarget(target); renderer.render(scene, camera); renderer.setRenderTarget(null);
        const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        const expected = [i * 10 / 255, (255 - i * 10) / 255, 80 / 255, 1];
        for (let c = 0; c < 4; c++) maxError = Math.max(maxError, Math.abs(actual[c] - expected[c]));
        count++;
      }
      manyAtlas.dispose(); manyGraph.dispose();
      manyMaterials.forEach(material => material.dispose()); manyMaps.forEach(map => map.dispose());
    }
    if (shaderErrors.length) throw new Error(shaderErrors.join('\\n'));
    if (maxError > (${JSON.stringify(useAtlas)} ? 0.003 : 0.0001)) throw new Error('Material parity error: ' + maxError);
    sampler.dispose(); packed.dispose(); image.dispose(); alpha.dispose(); front.dispose(); back.dispose();
    layers.dispose(); layerScene.dispose(); glass.dispose(); wall.dispose(); stressMap?.dispose(); radiance.dispose(); limited.dispose(); lighting.dispose();
    geometry.dispose(); graph.dispose(); target.dispose(); renderer.dispose();
    return { backend, atlas: ${JSON.stringify(useAtlas)}, count, maxError };
  })()`);
}
