export async function run({ page }) {
  const backend = process.env.OPENDLE_REFERENCE_WATER_BACKEND || 'webgl2';
  if (!['webgl2', 'webgpu'].includes(backend)) throw new Error(`Unknown test backend ${backend}`);
  return page.evaluate(`(async () => {
    const THREE = await import('three/webgpu'), tsl = await import('three/tsl');
    const { defaultSkybox } = await import('/shared/skybox.js');
    const { createSkyMaterial, panoramaSkyNode } = await import('/sky-material.js');
    const { skyDomeMapping } = await import('/shared/sky-dome.js');
    const backend = ${JSON.stringify(backend)};
    if (backend === 'webgpu' && !(navigator.gpu && await navigator.gpu.requestAdapter())) throw new Error('No WebGPU adapter');
    const renderer = new THREE.WebGPURenderer({ canvas: document.createElement('canvas'), forceWebGL: backend === 'webgl2' });
    await renderer.init();
    if (backend === 'webgpu' && !renderer.backend.isWebGPUBackend) throw new Error('WebGPU fell back to WebGL');
    const shaderErrors = [];
    renderer.debug.onShaderError = (gl, program, vertex, fragment) => shaderErrors.push([
      gl.getProgramInfoLog(program), gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment),
    ].filter(Boolean).join('\\n'));
    const target = new THREE.RenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: false });
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
    const pixels = new Uint8Array(4 * 4 * 4);
    for (let i = 0; i < 16; i++) { pixels[i * 4] = i * 13; pixels[i * 4 + 1] = 255 - i * 8; pixels[i * 4 + 2] = 50; pixels[i * 4 + 3] = 255; }
    const picture = new THREE.DataTexture(pixels, 4, 4); picture.needsUpdate = true;
    const textures = new Map([['sky', picture]]), direction = tsl.uniform(new THREE.Vector3());
    let maxError = 0, count = 0;
    for (const shape of ['procedural', 'sphere']) {
      const sky = defaultSkybox(); sky.shape = shape; sky.layers[0].assetId = 'sky';
      sky.sun.enabled = true;
      const view = createSkyMaterial(sky, textures), ray = createSkyMaterial(sky, textures, { direction });
      view.material.transparent = false; ray.material.transparent = false;
      const scene = new THREE.Scene(), mesh = new THREE.Mesh(view.geometry, view.material);
      mesh.frustumCulled = false; scene.add(mesh);
      for (const [heading, pitch] of [[0, 0], [1, 0.4], [-2, -0.5], [2.4, 1]]) {
        view.uniforms.heading.value = heading; view.uniforms.pitch.value = pitch;
        direction.value.set(Math.cos(pitch) * Math.cos(heading), Math.sin(pitch), Math.cos(pitch) * Math.sin(heading));
        mesh.material = view.material;
        renderer.setRenderTarget(target); renderer.render(scene, camera);
        const expected = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        mesh.material = ray.material;
        renderer.render(scene, camera);
        const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        for (let i = 0; i < 4; i++) {
          if (!Number.isFinite(actual[i])) throw new Error('Non-finite sky output');
          maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
        }
        count++;
      }
      view.material.dispose(); ray.material.dispose(); view.geometry.dispose(); ray.geometry.dispose();
      for (const cube of [...view.cubes, ...ray.cubes]) cube.dispose();
    }
    const geometry = new THREE.PlaneGeometry(2, 2), scene = new THREE.Scene();
    const material = new THREE.MeshBasicNodeMaterial({ toneMapped: false, depthTest: false });
    const mesh = new THREE.Mesh(geometry, material); mesh.frustumCulled = false; scene.add(mesh);
    const scroll = tsl.uniform(0.13);
    for (const doom of [false, true]) for (const height of [64, 128, 240, 256]) {
      const dome = skyDomeMapping(height), elevation = tsl.atan(direction.y, tsl.length(direction.xz));
      const u = tsl.atan(direction.z, direction.x).add(scroll).div(6.2831853).mul(4);
      const slope = tsl.tan(elevation), radius = tsl.length(tsl.vec2(slope, dome.scale));
      const theta = tsl.atan(slope, dome.scale).sub(tsl.asin(tsl.clamp(tsl.float(dome.shift).div(radius), -1, 1)));
      const v = doom ? (dome.textureScale === 1 ? tsl.clamp(theta.div(1.0471976).oneMinus(), 0.001, 0.999)
        : tsl.clamp(theta.div(1.0471976).oneMinus().mul(dome.textureScale).fract(), 0.001, 0.999))
        : elevation.div(Math.PI).add(0.5);
      const original = tsl.texture(picture, tsl.vec2(u, v));
      const refactored = panoramaSkyNode(picture, direction, scroll, { doom, width: 256, height });
      for (const [heading, pitch] of [[0, 0], [1, 0.4], [-2, -0.5], [2.4, 1]]) {
        direction.value.set(Math.cos(pitch) * Math.cos(heading), Math.sin(pitch), Math.cos(pitch) * Math.sin(heading));
        material.outputNode = original; material.needsUpdate = true;
        renderer.setRenderTarget(target); renderer.render(scene, camera);
        const expected = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        material.outputNode = refactored; material.needsUpdate = true;
        renderer.render(scene, camera);
        const actual = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 1, 1);
        for (let i = 0; i < 4; i++) {
          if (!Number.isFinite(actual[i])) throw new Error('Non-finite panoramic sky output');
          maxError = Math.max(maxError, Math.abs(actual[i] - expected[i]));
        }
        count++;
      }
    }
    geometry.dispose(); material.dispose();
    if (shaderErrors.length) throw new Error(shaderErrors.join('\\n'));
    if (maxError > 0.0001) throw new Error('Sky parity error: ' + maxError);
    picture.dispose(); target.dispose(); renderer.dispose();
    return { backend, count, maxError };
  })()`);
}
