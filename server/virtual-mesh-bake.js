import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = resolve(root, 'node_modules/webgpu-virtual-mesh');
const WHITE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=';
const NORMAL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWNoaPj/HwAGggL/Qc7SwQAAAABJRU5ErkJggg==';
const ARM_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWP438DwHwAGgAJ/4jyYEwAAAABJRU5ErkJggg==';
const MAX_SURFACES = 256;
const MAX_SURFACE_BYTES = 64 * 1024 * 1024;
const SAFE_ID = /^[a-zA-Z0-9_-]{1,48}$/;

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function invalidBakeInput(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function decodeBase64(value, label) {
  if (typeof value !== 'string' || value.length % 4 !== 0 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw invalidBakeInput(`${label} must be valid base64`);
  }
  return Buffer.from(value, 'base64');
}

function validateVmesh2(bytes, id) {
  if (bytes.length < 16 || bytes.toString('ascii', 0, 4) !== 'VMS2') {
    throw invalidBakeInput(`Surface ${id} is not a VMS2 mesh`);
  }
  const flags = bytes.readUInt32LE(4);
  const vertices = bytes.readUInt32LE(8);
  const triangles = bytes.readUInt32LE(12);
  if (!(flags & 1) || vertices < 3 || triangles < 1 ||
    16 + vertices * 36 + triangles * 12 !== bytes.length) {
    throw invalidBakeInput(`Surface ${id} has an invalid UV-mapped VMS2 layout`);
  }
  if (vertices > 5_000_000 || triangles > 5_000_000) {
    throw invalidBakeInput(`Surface ${id} exceeds the virtual-mesh geometry limit`);
  }
  const indexOffset = 16 + vertices * 36;
  for (let at = indexOffset; at < bytes.length; at += 4) {
    if (bytes.readUInt32LE(at) >= vertices) throw invalidBakeInput(`Surface ${id} has an out-of-range index`);
  }
}

function validatePng(bytes, id) {
  if (bytes.length < 24 || bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
    throw invalidBakeInput(`Texture ${id} is not a PNG image`);
  }
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192) {
    throw invalidBakeInput(`Texture ${id} has unsupported dimensions`);
  }
}

async function ensureCompiler(directory) {
  const binary = join(directory, process.platform === 'win32' ? 'vgm-builder.exe' : 'vgm-builder');
  try {
    await stat(binary);
    return binary;
  } catch {}
  const source = join(packageRoot, 'tools/vgm-builder');
  await mkdir(directory, { recursive: true });
  const temporary = `${binary}.${randomUUID()}`;
  try {
    await execFileAsync(process.env.CXX || 'g++', [
      '-O3', '-std=c++20', '-fopenmp', '-Wall', '-Wextra',
      'main.cpp', '-o', temporary,
    ], { cwd: source, timeout: 600_000, maxBuffer: 8 * 1024 * 1024 });
    await rename(temporary, binary);
  } catch (error) {
    await rm(temporary, { force: true });
    if (error.code === 'ENOENT') {
      throw new Error('Virtual-mesh baking needs a C++20 compiler with OpenMP (for example, g++).');
    }
    throw new Error(`Could not build the virtual-mesh compiler: ${error.message}`);
  }
  return binary;
}

async function packStandalone(stage, assetId) {
  const tools = join(packageRoot, 'tools');
  const stageTools = join(stage, 'tools');
  await mkdir(stageTools, { recursive: true });
  const packerSource = await readFile(join(tools, 'pack-static.mjs'), 'utf8');
  const anchor = '  const catalog = await listAssets();\n';
  if (!packerSource.includes(anchor)) throw new Error('The pinned virtual-mesh packer no longer has the expected catalog entry point');
  const standalone = `  const catalog = await listAssets();
  if (process.env.OPENDLE_VIRTUAL_MESH_ASSETS_ONLY === '1') {
    for (const entry of catalog) {
      const packed = packSingleAsset(entry.id, true);
      entry.vgsPackBytes = packed.inlined ? 0 : packed.vgsBytes;
      entry.metaPackBytes = packed.metaGzBytes;
      entry.rawVgmBytes = packed.rawVgmBytes;
      entry.fileSizeBytes = entry.vgsPackBytes + entry.metaPackBytes;
    }
    fs.writeFileSync(path.join(STATIC_DIR, 'catalog.json'), JSON.stringify(catalog, null, 2));
    return;
  }
`;
  await writeFile(join(stageTools, 'pack-static.mjs'), packerSource.replace(anchor, standalone));
  await copyFile(join(tools, 'vgm-meta.mjs'), join(stageTools, 'vgm-meta.mjs'));
  await execFileAsync(process.execPath, [join(stageTools, 'pack-static.mjs')], {
    cwd: stage,
    env: { ...process.env, OPENDLE_VIRTUAL_MESH_ASSETS_ONLY: '1' },
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const packedMeta = join(stage, 'dist-static/static-assets/meta', `${assetId}.vmt3.gz`);
  try {
    await stat(packedMeta);
  } catch {
    throw new Error(`The virtual-mesh packer did not emit metadata for ${assetId}`);
  }
}

export function createVirtualMeshBakeService({ directory = resolve(root, 'data/virtual-mesh-cache') } = {}) {
  const cacheRoot = resolve(directory);
  const compilerDirectory = join(cacheRoot, 'tools');
  const assetInflight = new Map();
  const worldInflight = new Map();
  let compilerPromise;

  async function compileAsset(assetId, source) {
    const finalDirectory = join(cacheRoot, 'geometry', assetId);
    try {
      await stat(join(finalDirectory, 'static-assets/meta', `${assetId}.vmt3.gz`));
      return finalDirectory;
    } catch {}
    if (assetInflight.has(assetId)) return assetInflight.get(assetId);
    const build = (async () => {
      compilerPromise ||= ensureCompiler(compilerDirectory);
      const compiler = await compilerPromise;
      await mkdir(join(cacheRoot, 'geometry'), { recursive: true });
      const stage = await mkdtemp(join(cacheRoot, 'stage-'));
      try {
        const sourceFile = join(stage, `${assetId}.vmesh2`);
        const vgmFile = join(stage, 'assets', `${assetId}.vgm`);
        await mkdir(dirname(vgmFile), { recursive: true });
        await writeFile(sourceFile, source);
        await execFileAsync(compiler, [
          '--vmesh2', sourceFile, '--merge-disconnected', '--out', vgmFile,
        ], {
          cwd: stage,
          env: { ...process.env, OMP_NUM_THREADS: process.env.OMP_NUM_THREADS || '4' },
          timeout: 600_000,
          maxBuffer: 16 * 1024 * 1024,
        });
        await packStandalone(stage, assetId);
        const outputDirectory = join(stage, 'dist-static/static-assets');
        const destination = join(stage, 'static-assets');
        await rename(outputDirectory, destination);
        await rename(stage, finalDirectory);
        return finalDirectory;
      } catch (error) {
        await rm(stage, { recursive: true, force: true });
        throw error;
      }
    })();
    assetInflight.set(assetId, build);
    try {
      return await build;
    } finally {
      assetInflight.delete(assetId);
    }
  }

  async function bake(payload) {
    if (!payload || payload.schema !== 1 || !Array.isArray(payload.surfaces) ||
      !Array.isArray(payload.textures) || payload.surfaces.length < 1 ||
      payload.surfaces.length > MAX_SURFACES) {
      throw invalidBakeInput(`Virtual-mesh bake expects 1–${MAX_SURFACES} surfaces in schema 1`);
    }
    if (typeof payload.projectKey !== 'string' || payload.projectKey.length < 1 ||
      payload.projectKey.length > 512 || /[\u0000-\u001f\u007f]/.test(payload.projectKey.replace('\0', ''))) {
      throw invalidBakeInput('Virtual-mesh bake needs a valid project and level key');
    }
    const textures = new Map();
    let textureBytesTotal = 0;
    for (const texture of payload.textures) {
      if (!texture || !SAFE_ID.test(texture.id) || textures.has(texture.id)) throw invalidBakeInput('Virtual-mesh texture IDs must be unique safe names');
      const bytes = decodeBase64(texture.png, `Texture ${texture.id}`);
      validatePng(bytes, texture.id);
      textureBytesTotal += bytes.length;
      if (textureBytesTotal > MAX_SURFACE_BYTES) throw invalidBakeInput('Virtual-mesh bake exceeds the 64 MiB texture limit');
      textures.set(texture.id, { bytes, hash: hash(bytes) });
    }

    let totalBytes = 0;
    const surfaces = [];
    const seenIds = new Set();
    const seenAssets = new Set();
    for (const surface of payload.surfaces) {
      if (!surface || !SAFE_ID.test(surface.id) || seenIds.has(surface.id)) throw invalidBakeInput('Virtual-mesh surface IDs must be unique safe names');
      seenIds.add(surface.id);
      const source = decodeBase64(surface.source, `Surface ${surface.id}`);
      validateVmesh2(source, surface.id);
      totalBytes += source.length;
      if (totalBytes > MAX_SURFACE_BYTES) throw invalidBakeInput('Virtual-mesh bake exceeds the 64 MiB source limit');
      const texture = surface.textureId ? textures.get(surface.textureId) : null;
      if (surface.textureId && !texture) throw invalidBakeInput(`Surface ${surface.id} names an unknown texture`);
      if (!Array.isArray(surface.tint) || surface.tint.length !== 3 ||
        surface.tint.some(value => !Number.isFinite(value) || value < 0 || value > 8)) {
        throw invalidBakeInput(`Surface ${surface.id} has an invalid albedo tint`);
      }
      const signature = hash(Buffer.concat([source, Buffer.from(JSON.stringify(surface.tint)), Buffer.from(texture?.hash || 'white')]));
      const assetId = `m${signature.slice(0, 32)}`;
      if (seenAssets.has(assetId)) continue;
      seenAssets.add(assetId);
      const assetDirectory = await compileAsset(assetId, source);
      surfaces.push({
        id: assetId,
        textureHash: texture?.hash || null,
        textureBytes: texture?.bytes || null,
        tint: surface.tint,
        assetDirectory,
      });
    }
    const sky = typeof payload.sky === 'string' && /^#[\da-f]{6}$/i.test(payload.sky) ? payload.sky : '#000000';
    const sceneHash = hash(Buffer.from(JSON.stringify({
      sceneFormat: 2,
      projectKey: payload.projectKey,
      sky,
      surfaces: surfaces.map(({ id, textureHash, tint }) => ({ id, textureHash, tint })),
    })));
    const worldDirectory = join(cacheRoot, 'worlds', sceneHash);
    const sceneFile = join(worldDirectory, 'scene.json');
    try {
      return JSON.parse(await readFile(sceneFile, 'utf8'));
    } catch {}

    if (worldInflight.has(sceneHash)) return worldInflight.get(sceneHash);
    const worldBuild = (async () => {
    const stage = await mkdtemp(join(cacheRoot, 'world-'));
    try {
      const metaDirectory = join(stage, 'static-assets/meta');
      const vgsDirectory = join(stage, 'static-assets/vgs');
      const textureDirectory = join(stage, 'textures');
      await Promise.all([mkdir(metaDirectory, { recursive: true }), mkdir(vgsDirectory, { recursive: true }),
        mkdir(textureDirectory, { recursive: true })]);
      const assets = [];
      for (const surface of surfaces) {
        const sourceMeta = join(surface.assetDirectory, 'static-assets/meta', `${surface.id}.vmt3.gz`);
        await copyFile(sourceMeta, join(metaDirectory, `${surface.id}.vmt3.gz`));
        try {
          await copyFile(join(surface.assetDirectory, 'static-assets/vgs', `${surface.id}.vgs`),
            join(vgsDirectory, `${surface.id}.vgs`));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        const diffUrl = surface.textureBytes
          ? `/virtual-mesh-cache/worlds/${sceneHash}/textures/${surface.textureHash}.png`
          : WHITE_PNG;
        if (surface.textureBytes) {
          const output = join(textureDirectory, `${surface.textureHash}.png`);
          try { await stat(output); } catch { await writeFile(output, surface.textureBytes); }
        }
        assets.push({
          id: surface.id,
          diffUrl,
          norUrl: NORMAL_PNG,
          armUrl: ARM_PNG,
          hasUvs: true,
          poolBudgetMB: 8,
          albedoTint: surface.tint,
          roughnessScale: 1,
          triScale: 1,
          materialClass: 0,
        });
      }
      const scene = {
        id: `opendle-${sceneHash.slice(0, 12)}`,
        projectKey: payload.projectKey,
        title: 'OpenDLE virtualized world',
        badgeTitle: 'OpenDLE',
        vis0Label: 'World',
        subtitle: 'Automatically baked static geometry',
        floorY: -1_000_000,
        floorDiffUrl: WHITE_PNG,
        floorNorUrl: NORMAL_PNG,
        sunDir: [0, -1, 0],
        volumetric: { beamColor: [0, 0, 0], strength: 0, maxRayDist: 0 },
        shaderHooks: {
          materialAndEnvWgsl: sceneShader(sky),
          proceduralFloor: true,
        },
        assets,
        instances: assets.map(asset => ({
          assetId: asset.id, pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1],
        })),
        bookmarks: [],
        tourKeyframes: [],
        staticBasePath: `/virtual-mesh-cache/worlds/${sceneHash}/static-assets`,
      };
      await mkdir(dirname(worldDirectory), { recursive: true });
      await rename(stage, worldDirectory);
      await writeFile(sceneFile, JSON.stringify(scene));
      return scene;
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      throw error;
    }
    })();
    worldInflight.set(sceneHash, worldBuild);
    try {
      return await worldBuild;
    } finally {
      worldInflight.delete(sceneHash);
    }
  }

  return { bake, cacheRoot };
}

function sceneShader(sky) {
  const hex = typeof sky === 'string' && /^#[\da-f]{6}$/i.test(sky) ? sky : '#000000';
  const channels = [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16) / 255);
  const [r, g, b] = channels.map(value => {
    const linear = value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    return linear.toFixed(7);
  });
  return `
fn evalSceneSky(dir: vec3<f32>, sunDir: vec3<f32>, timeSec: f32) -> vec3<f32> {
  _ = dir; _ = sunDir; _ = timeSec;
  return vec3<f32>(${r}, ${g}, ${b});
}
fn evalSceneHorizonHaze(dir: vec3<f32>, sunDir: vec3<f32>) -> vec3<f32> {
  _ = dir; _ = sunDir;
  return vec3<f32>(${r}, ${g}, ${b});
}
fn modifySceneUvSurface(surf: SceneSurface, worldPos: vec3<f32>) -> SceneSurface {
  _ = worldPos;
  return surf;
}
fn buildSceneTriplanarSurface(baseN: vec3<f32>, triDiffLinear: vec3<f32>, triPerturb: vec3<f32>, cavity: f32, cavPow: f32, matTint: vec3<f32>, roughScale: f32) -> SceneSurface {
  _ = cavity; _ = cavPow;
  var surf: SceneSurface;
  surf.albedo = triDiffLinear * matTint;
  surf.normal = normalize(baseN + triPerturb * 0.25);
  surf.roughness = roughScale;
  surf.matAo = 1.0;
  return surf;
}
fn shadeSceneSurfaceCore(worldPos: vec3<f32>, N: vec3<f32>, albedo: vec3<f32>, roughnessIn: f32, aoCombined: f32, sunVis: f32, normalVariance: f32) -> vec3<f32> {
  _ = worldPos; _ = N; _ = roughnessIn; _ = aoCombined; _ = sunVis; _ = normalVariance;
  return albedo;
}
fn shadeSceneFloor(worldPos: vec3<f32>, clipXY: vec2<f32>, diffSrgb: vec3<f32>, norRaw: vec3<f32>, gtao: f32, sunDir: vec3<f32>, timeSec: f32) -> vec3<f32> {
  _ = worldPos; _ = clipXY; _ = diffSrgb; _ = norRaw; _ = gtao; _ = sunDir; _ = timeSec;
  return vec3<f32>(0.0);
}`;
}
