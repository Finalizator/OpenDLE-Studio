import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserRenderer, createRendererLease, createSurfaceGeometryCache, selectRendererBackend } from '../public/renderer-backend.js';

class FakeRenderer {
  constructor(options) {
    this.options = options;
    this.backend = {
      isWebGLBackend: Boolean(options.forceWebGL),
      isWebGPUBackend: !options.forceWebGL,
      device: options.forceWebGL ? null : { label: 'shared-device' },
    };
    this.context = options.forceWebGL ? null : { label: 'shared-context' };
    this.disposed = 0;
  }
  async init() {}
  dispose() { this.disposed++; }
  getContext() { return this.context; }
}

const canvas = () => ({ dataset: {} });
const gpuWith = adapter => ({ requestAdapter: async () => adapter });

test('WebGPU is requested when the browser exposes it', () => {
  assert.deepEqual(selectRendererBackend({ secureContext: true, gpu: gpuWith({}) }).backend, 'webgpu');
  assert.deepEqual(selectRendererBackend({ secureContext: true, gpu: undefined }).backend, 'webgl2');
});

test('no adapter falls back to WebGL 2 instead of waiting for a device', async () => {
  // Three waits for a device that never arrives when no adapter is available, which left the 3D
  // view on its loading state forever. The probe turns that into a WebGL 2 renderer instead.
  const { renderer, status } = await createBrowserRenderer(FakeRenderer, canvas(),
    { secureContext: true, gpu: gpuWith(null) });
  assert.equal(renderer.options.forceWebGL, true);
  assert.equal(status.backend, 'webgl2');
  assert.match(status.fallbackReason, /no adapter/);
});

test('an adapter keeps the WebGPU renderer', async () => {
  const { renderer, status, gpuDevice, gpuContext } = await createBrowserRenderer(FakeRenderer, canvas(),
    { secureContext: true, gpu: gpuWith({ info: { vendor: 'test' } }) });
  assert.equal(renderer.options.forceWebGL, false);
  assert.equal(status.backend, 'webgpu');
  assert.equal(gpuDevice, renderer.backend.device);
  assert.equal(gpuContext, renderer.context);
});

test('a failing adapter request is treated as no adapter, not as an error', async () => {
  const gpu = { requestAdapter: async () => { throw new Error('device lost'); } };
  const { renderer, gpuDevice, gpuContext } = await createBrowserRenderer(FakeRenderer, canvas(), { secureContext: true, gpu });
  assert.equal(renderer.options.forceWebGL, true);
  assert.equal(gpuDevice, null);
  assert.equal(gpuContext, null);
});

test('WebGPU canvas leases share one device and survive either disposal order', async () => {
  class Target {
    constructor(canvas) { this.canvas = canvas; this.disposed = 0; this.colorTexture = {}; this.depthTexture = {}; }
    dispose() { this.disposed++; }
  }
  for (const ownerFirst of [true, false]) {
    const root = new Target(canvas()), contexts = new Map(), deleted = [], destroyed = [];
    const renderer = {
      current: root, disposed: 0,
      backend: {
        get: target => contexts.get(target) || {},
        delete: target => deleted.push(target),
        destroyTexture: texture => destroyed.push(texture),
      },
      getCanvasTarget() { return this.current; },
      setCanvasTarget(target) { this.current = target; },
      getContext() {
        const data = { context: { unconfigured: 0, unconfigure() { this.unconfigured++; } } };
        contexts.set(this.current, data);
        return data.context;
      },
      dispose() { this.disposed++; },
    };
    const status = { backend: 'webgpu', requested: 'webgpu', fallbackReason: '', adapter: '' };
    const owner = createRendererLease({ renderer, status, gpuDevice: {}, gpuContext: renderer.getContext() });
    const child = owner.borrow(canvas(), Target);
    assert.equal(child.renderer, owner.renderer);
    assert.equal(child.gpuDevice, owner.gpuDevice);
    assert.equal(owner.isActive(), false);
    assert.equal(child.isActive(), true);
    const available = owner.whenAvailable();
    const first = ownerFirst ? owner : child, last = ownerFirst ? child : owner;
    first.release();
    assert.equal(await available, !ownerFirst);
    assert.equal(renderer.disposed, 0);
    assert.equal(last.isActive(), true);
    assert.equal(renderer.current, last.target);
    last.release();
    last.release();
    assert.equal(renderer.disposed, 1);
    assert.equal(root.disposed, 1);
    assert.equal(child.target.disposed, 1);
    assert.equal(contexts.get(root).context.unconfigured, 1);
    assert.equal(contexts.get(child.target).context.unconfigured, 1);
    assert.equal(deleted.length, 2);
    assert.equal(destroyed.length, 4);
  }
});

test('WebGL leases refuse sharing between distinct canvas contexts', () => {
  const renderer = { dispose() { this.disposed = true; } };
  const owner = createRendererLease({ renderer, status: { backend: 'webgl2' }, gpuDevice: null, gpuContext: null });
  assert.equal(owner.borrow(canvas(), class {}), null);
  owner.release();
  assert.equal(renderer.disposed, true);
});

test('a failed WebGPU canvas setup restores the existing owner', () => {
  const root = { dispose() {} };
  let failedTarget;
  const renderer = {
    current: root,
    backend: { get: () => ({}), delete() {} },
    getCanvasTarget() { return this.current; },
    setCanvasTarget(target) { this.current = target; },
    getContext() { throw new Error('canvas initialization failed'); },
    dispose() {},
  };
  class Target {
    constructor() { failedTarget = this; }
    dispose() { this.disposed = true; }
  }
  const owner = createRendererLease({ renderer, status: { backend: 'webgpu' }, gpuDevice: {}, gpuContext: {} });
  assert.throws(() => owner.borrow(canvas(), Target), /canvas initialization failed/);
  assert.equal(renderer.current, root);
  assert.equal(owner.isActive(), true);
  assert.equal(failedTarget.disposed, true);
  owner.release();
});

test('equal immutable world buffers are shared until the last view releases them', () => {
  const cache = createSurfaceGeometryCache();
  const merged = value => ({ positions: new Float32Array([0, value, 2]), uvs: new Float32Array([0, 1]),
    lights: new Float32Array([1]), normals: new Float32Array([0, 1, 0]), index: new Uint16Array([0, 1, 2]) });
  let created = 0;
  const create = () => ({ id: ++created, disposed: 0, dispose() { this.disposed++; } });
  const editor = cache.acquire(merged(1), create);
  const play = cache.acquire(merged(1), create);
  assert.equal(editor.geometry, play.geometry);
  const edited = cache.acquire(merged(3), create);
  assert.notEqual(edited.geometry, editor.geometry);
  cache.release(editor);
  assert.equal(play.geometry.disposed, 0);
  cache.release(play);
  assert.equal(play.geometry.disposed, 1);
  cache.release(edited);
  assert.equal(edited.geometry.disposed, 1);
  const replacement = cache.acquire(merged(1), create);
  assert.equal(replacement.geometry.id, 3);
  cache.release(replacement);
});
