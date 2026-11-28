const canvasSize = (process.env.OPENDLE_REFERENCE_WATER_CANVAS || '160x90').split('x').map(Number);

export async function run({ page }) {
  return page.evaluate(`(async () => {
    const token = (await fetch('/api/session').then(response => response.json())).token;
    const response = await fetch('/api/project', { headers: { authorization: 'Bearer ' + token } });
    if (!response.ok) throw new Error('Cannot read the active project: ' + response.status);
    const project = (await response.json()).project;
    if (!project.game || !project.map.brushes?.length) throw new Error('Active campaign has no brush');
    const { stripInactiveLevels, gameLevelAssetIds } = await import('/shared/game-levels.js');
    const { createRuntime } = await import('/shared/runtime.js');
    const { brushGeometry } = await import('/shared/brushes.js');
    const { brushFaceRecord } = await import('/shared/brush-batch.js');
    const { createPreview } = await import('/render.js');
    const THREE = await import('three/webgpu');
    const level = stripInactiveLevels(project, project.game.active);
    const ids = new Set(gameLevelAssetIds(level));
    level.assets = level.assets.filter(asset => ids.has(asset.id));
    const brush = level.map.brushes[0];
    const face = brushGeometry(brush).faces.find(entry => entry.plane.normal[2] > 0.5);
    if (!face) throw new Error('Active project brush has no upward face');
    const record = brushFaceRecord(brush, face, { referenceWater: 'still' });
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:' + ${JSON.stringify(canvasSize[0])} + 'px;height:'
      + ${JSON.stringify(canvasSize[1])} + 'px;z-index:-1';
    document.body.append(canvas);
    const state = createRuntime(level);
    const preview = await createPreview(canvas, level, state, { editor: true });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(record.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(record.uvs, 2));
    geometry.setIndex(record.indices); geometry.computeVertexNormals();
    const placeholder = new THREE.MeshBasicMaterial();
    const mesh = new THREE.Mesh(geometry, placeholder);
    preview.scene.add(mesh);
    const release = preview.registerReferenceWater(mesh, 'still', record.frame);
    let editorResult;
    try {
      preview.camera.position.set(record.frame.center[0], record.frame.center[1] + 80, record.frame.center[2] + 120);
      preview.camera.lookAt(...record.frame.center);
      preview.render(state, 1 / 60);
      if (canvas.dataset.referenceWater !== '1' || canvas.dataset.shaderError) {
        throw new Error('Active level water failed: ' + JSON.stringify(canvas.dataset));
      }
      editorResult = { title: level.title, level: level.game.active, backend: canvas.dataset.rendererBackend,
        triangles: canvas.dataset.triangles, water: canvas.dataset.referenceWater };
    } finally {
      release(); preview.dispose(); geometry.dispose(); placeholder.dispose(); canvas.remove();
    }
    level.shaders ||= [];
    level.shaders.push({ id: 'reference_water_automation', name: 'Clearwater test',
      language: 'reference-water', water: 'clearwater', uniforms: {} });
    brush.faces[face.index].shaderId = 'reference_water_automation';
    const gameCanvas = document.createElement('canvas');
    gameCanvas.style.cssText = 'position:fixed;left:0;top:0;width:' + ${JSON.stringify(canvasSize[0])} + 'px;height:'
      + ${JSON.stringify(canvasSize[1])} + 'px;z-index:-1';
    document.body.append(gameCanvas);
    const gameState = createRuntime(level);
    const started = performance.now();
    const game = await createPreview(gameCanvas, level, gameState);
    const created = performance.now() - started;
    try {
      const drawn = performance.now();
      game.render(gameState, 1 / 60);
      const firstFrame = performance.now() - drawn;
      if (gameCanvas.dataset.referenceWater !== '1' || gameCanvas.dataset.referenceWaterKinds !== 'clearwater' ||
          gameCanvas.dataset.shaderError) throw new Error('Active level game water failed: ' + JSON.stringify(gameCanvas.dataset));
      // The surface has to answer the world: put the player in the water and move it.
      const at = record.frame.center;
      gameState.player.x = at[0]; gameState.player.y = at[2]; gameState.player.z = at[1];
      gameState.momentum = { x: 60, y: 0, z: 0 };
      for (let frame = 0; frame < 8; frame++) game.render(gameState, 1 / 60);
      const drops = Number(gameCanvas.dataset.referenceWaterDrops || 0);
      if (!(drops > 0)) throw new Error('The player in the water raised no waves: ' + JSON.stringify(gameCanvas.dataset));
      return { editor: editorResult, game: { backend: gameCanvas.dataset.rendererBackend,
        triangles: gameCanvas.dataset.triangles, water: gameCanvas.dataset.referenceWater, drops,
        createdMs: Math.round(created), firstFrameMs: Math.round(firstFrame) } };
    } finally { game.dispose(); gameCanvas.remove(); }
  })()`);
}
