const contextRestorations = new WeakMap();
/** How long a disposed canvas gets to report its context back before a start stops waiting. */
const RESTORE_DEADLINE_MS = 5000;

function restoreDisposedContext(renderer, canvas) {
  if (!renderer.backend.isWebGLBackend) return;
  const gl = renderer.backend.getContext();
  const extension = gl?.getExtension('WEBGL_lose_context');
  if (!extension) return;
  let finish, timeout;
  const restored = new Promise(resolve => { finish = resolve; });
  contextRestorations.set(canvas, restored);
  function complete(error = null) {
    clearTimeout(timeout);
    canvas.removeEventListener('webglcontextlost', lost);
    canvas.removeEventListener('webglcontextrestored', ready);
    finish(error);
  }
  function lost(event) {
    event.preventDefault();
    // Restoration becomes legal after the cancelable lost event has finished.
    setTimeout(() => extension.restoreContext(), 0);
  }
  function ready() { complete(); }
  canvas.addEventListener('webglcontextlost', lost);
  canvas.addEventListener('webglcontextrestored', ready);
  timeout = setTimeout(() => {
    // The restoration never reported back. Remembering the failure is what made a level
    // transition fail exactly once — "it could not load textures, back to the menu, but the
    // second attempt was fine": the entry stayed in the map and the *next*, unrelated level
    // start threw it before trying anything. Any waiter already holding the promise still gets
    // the error; a later start gets a fresh attempt.
    contextRestorations.delete(canvas);
    complete(new Error('The disposed WebGL 2 context could not be restored on this canvas. Reload the preview to retry.'));
  }, RESTORE_DEADLINE_MS);
}

export function selectRendererBackend({ secureContext = globalThis.isSecureContext, gpu = globalThis.navigator?.gpu } = {}) {
  if (secureContext === false) return { requested: 'webgpu', backend: 'webgl2', fallbackReason: 'WebGPU requires a secure context (HTTPS or localhost).' };
  if (!gpu) return { requested: 'webgpu', backend: 'webgl2', fallbackReason: 'This browser does not expose the WebGPU API.' };
  return { requested: 'webgpu', backend: 'webgpu', fallbackReason: '' };
}

// Browsers cannot pick a graphics API for WebGPU, but they can prefer a discrete
// adapter. Older builds expose requestAdapterInfo(), newer ones the info property.
export async function gpuAdapterInfo(gpu = globalThis.navigator?.gpu) {
  try {
    if (!gpu?.requestAdapter) return '';
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return '';
    const info = adapter.info || (typeof adapter.requestAdapterInfo === 'function' ? await adapter.requestAdapterInfo() : null);
    if (!info) return '';
    return [info.vendor, info.architecture, info.device, info.description].filter(value => typeof value === 'string' && value).join(' / ');
  } catch {
    return '';
  }
}

/**
 * Makes `createBuffer({ mappedAtCreation: true })` upload through `queue.writeBuffer` instead.
 *
 * three's WebGPU backend creates every vertex and index buffer mapped at creation. In Chromium a
 * mapped range is shared memory between the page and the GPU process, and the pool it comes from
 * keeps what it handed out: after a 217 MB model was uploaded, 590 MB stayed mapped in the page and
 * again in the GPU process at idle, for buffers that were long unmapped. `writeBuffer` streams the
 * same bytes through the bounded transfer ring, so nothing outlives the upload.
 *
 * The buffer handed back is the real `GPUBuffer`; only its `getMappedRange`/`unmap` are answered by
 * the page until the first `unmap`, which writes the ranges and puts the browser's methods back.
 * Buffers the page maps for reading or writing later are left alone.
 */
export function streamMappedBufferUploads(Device = globalThis.GPUDevice, usage = globalThis.GPUBufferUsage) {
  const proto = Device?.prototype;
  if (!proto?.createBuffer || !usage || proto.createBuffer.streamsUploads) return false;
  const original = proto.createBuffer;
  const mappable = usage.MAP_READ | usage.MAP_WRITE;
  function createBuffer(descriptor) {
    if (!descriptor?.mappedAtCreation || (descriptor.usage & mappable)) return original.call(this, descriptor);
    const buffer = original.call(this, { ...descriptor, mappedAtCreation: false, usage: descriptor.usage | usage.COPY_DST });
    const queue = this.queue;
    const ranges = [];
    buffer.getMappedRange = (offset = 0, size = buffer.size - offset) => {
      const data = new ArrayBuffer(size);
      ranges.push({ offset, data });
      return data;
    };
    buffer.unmap = () => {
      delete buffer.getMappedRange;
      delete buffer.unmap;
      for (const { offset, data } of ranges.splice(0)) queue.writeBuffer(buffer, offset, data);
    };
    return buffer;
  }
  createBuffer.streamsUploads = true;
  proto.createBuffer = createBuffer;
  return true;
}

/** The most picture data one `writeTexture` call sends; larger uploads go in strips of rows. */
export const TEXTURE_STRIP_BYTES = 1024 * 1024;

/**
 * Splits a large `queue.writeTexture` into strips of rows no bigger than `TEXTURE_STRIP_BYTES`.
 *
 * The pixels of a `writeTexture` travel inside the command stream, and Chromium grows the memory it
 * shares with the GPU process to fit the largest command and keeps it: a model's derived roughness
 * maps, 16 MB apiece, left 226 MB of it in the page and again in the GPU process at idle. In strips
 * the same pictures pass through a few megabytes. Block-compressed formats and arrays are written
 * whole: their rows come in blocks, and they are not what grew it.
 */
export function stripTextureWrites(Queue = globalThis.GPUQueue, stripBytes = TEXTURE_STRIP_BYTES) {
  const proto = Queue?.prototype;
  if (!proto?.writeTexture || proto.writeTexture.writesStrips) return false;
  const original = proto.writeTexture;
  function writeTexture(destination, data, layout, size) {
    const bytesPerRow = layout?.bytesPerRow;
    const height = size?.height ?? 1;
    const bytes = data?.byteLength ?? 0;
    const format = destination?.texture?.format || '';
    const plain = !Array.isArray(size) && !Array.isArray(destination?.origin)
      && (size?.depthOrArrayLayers ?? 1) <= 1 && !/^(bc|etc2|eac|astc)/.test(format);
    if (!plain || !(bytesPerRow > 0) || height < 2 || bytes <= stripBytes || bytesPerRow * height <= stripBytes) {
      return original.call(this, destination, data, layout, size);
    }
    const view = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new Uint8Array(data);
    const start = layout.offset || 0;
    const origin = destination.origin || {};
    const rows = Math.max(1, Math.floor(stripBytes / bytesPerRow));
    for (let y = 0; y < height; y += rows) {
      const count = Math.min(rows, height - y);
      const from = start + y * bytesPerRow;
      original.call(this,
        { ...destination, origin: { x: origin.x || 0, y: (origin.y || 0) + y, z: origin.z || 0 } },
        view.subarray(from, Math.min(view.length, from + count * bytesPerRow)),
        { offset: 0, bytesPerRow, rowsPerImage: count },
        { width: size.width, height: count, depthOrArrayLayers: 1 });
    }
  }
  writeTexture.writesStrips = true;
  proto.writeTexture = writeTexture;
  return true;
}

export async function createBrowserRenderer(WebGPURenderer, canvas, environment) {
  streamMappedBufferUploads();
  stripTextureWrites();
  const restoration = contextRestorations.get(canvas);
  if (restoration) {
    const error = await restoration;
    contextRestorations.delete(canvas);
    if (error) throw error;
  }
  let selection = selectRendererBackend(environment);
  // A browser can expose WebGPU and still hand back no adapter — no usable GPU, or every device in
  // the session is busy. Three then waits for a device that never arrives, which left the 3D view on
  // its loading state forever. One probe decides it, and WebGL 2 needs no adapter.
  const gpu = environment?.gpu ?? globalThis.navigator?.gpu;
  if (selection.backend === 'webgpu' && typeof gpu?.requestAdapter === 'function') {
    // Three still decides for itself when the browser has no `requestAdapter` at all; the probe only
    // covers the case a real browser can be in — the API is there and hands back no adapter.
    const adapter = await Promise.resolve()
      .then(() => gpu.requestAdapter({ powerPreference: 'high-performance' }))
      .catch(() => null);
    if (!adapter) {
      selection = { ...selection, backend: 'webgl2',
        fallbackReason: 'WebGPU is available but exposed no adapter, so the preview uses WebGL 2.' };
    }
  }
  const renderer = new WebGPURenderer({ canvas, antialias: false, alpha: false, forceWebGL: selection.backend === 'webgl2',
    powerPreference: 'high-performance' });
  try {
    await renderer.init();
  } catch (error) {
    renderer.dispose();
    throw new Error(`Neither WebGPU nor its WebGL 2 fallback could initialize: ${error.message}`);
  }
  const backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
  const status = {
    requested: 'webgpu', backend,
    fallbackReason: backend === 'webgl2' ? selection.fallbackReason || 'WebGPU adapter/device initialization failed; Three.js initialized its WebGL 2 fallback.' : '',
    adapter: backend === 'webgpu' ? await gpuAdapterInfo(environment?.gpu ?? globalThis.navigator?.gpu) : '',
  };
  const dispose = renderer.dispose.bind(renderer);
  let disposed = false;
  renderer.dispose = () => {
    if (disposed) return;
    disposed = true;
    // Three r180 loses WebGL contexts on dispose. Restore only after all old
    // renderer resources are released, before a new renderer reuses this canvas.
    restoreDisposedContext(renderer, canvas);
    dispose();
  };
  canvas.dataset.rendererBackend = status.backend;
  canvas.dataset.rendererFallback = status.fallbackReason;
  canvas.dataset.rendererRequested = status.requested;
  canvas.dataset.rendererAdapter = status.adapter;
  const gpuDevice = backend === 'webgpu' ? renderer.backend.device ?? null : null;
  const gpuContext = backend === 'webgpu' ? renderer.getContext?.() ?? null : null;
  return { renderer, status, gpuDevice, gpuContext };
}

/** A WebGPU renderer can draw to several canvases while retaining one set of GPU resources. */
export function createRendererLease(result) {
  const { renderer, status, gpuDevice } = result;
  const leases = [], waiters = new Set();
  function makeLease(target, gpuContext) {
    let released = false;
    const lease = {
      renderer, status, gpuDevice, gpuContext,
      isActive: () => !released && leases.at(-1) === lease,
      whenAvailable() {
        if (released || lease.isActive()) return Promise.resolve(!released);
        return new Promise(resolve => {
          const check = () => {
            if (!released && !lease.isActive()) return;
            waiters.delete(check);
            resolve(!released);
          };
          waiters.add(check);
        });
      },
      borrow(nextCanvas, CanvasTarget) {
        if (released || !lease.isActive() || status.backend !== 'webgpu') return null;
        const nextTarget = new CanvasTarget(nextCanvas);
        renderer.setCanvasTarget(nextTarget);
        try {
          const context = renderer.getContext();
          nextCanvas.dataset.rendererBackend = status.backend;
          nextCanvas.dataset.rendererFallback = status.fallbackReason;
          nextCanvas.dataset.rendererRequested = status.requested;
          nextCanvas.dataset.rendererAdapter = status.adapter;
          return makeLease(nextTarget, context);
        } catch (error) {
          renderer.setCanvasTarget(target);
          nextTarget.dispose();
          throw error;
        }
      },
      release() {
        if (released) return;
        released = true;
        const index = leases.indexOf(lease);
        const active = index === leases.length - 1;
        leases.splice(index, 1);
        if (active && leases.length) renderer.setCanvasTarget(leases.at(-1).target);
        if (status.backend === 'webgpu') {
          target.dispose();
          const context = renderer.backend.get(target)?.context;
          context?.unconfigure?.();
          renderer.backend.delete(target);
          if (target.colorTexture) renderer.backend.destroyTexture(target.colorTexture);
          if (target.depthTexture) renderer.backend.destroyTexture(target.depthTexture);
        }
        if (!leases.length) renderer.dispose();
        for (const check of waiters) check();
      },
      target,
    };
    leases.push(lease);
    return lease;
  }
  return makeLease(status.backend === 'webgpu' ? renderer.getCanvasTarget() : null, result.gpuContext);
}

/** Intern immutable surface buffers; compare bytes after hashing so collisions cannot change geometry. */
export function createSurfaceGeometryCache() {
  const entries = new Map();
  const arrays = merged => [merged.positions, merged.uvs, merged.lights, merged.normals, merged.index];
  function signature(parts) {
    let hash = 2166136261;
    for (const part of parts) {
      const bytes = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
      for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
      hash = Math.imul(hash ^ bytes.length, 16777619);
    }
    return hash >>> 0;
  }
  function equal(left, right) {
    return left.every((part, index) => {
      const other = right[index];
      if (part.constructor !== other.constructor || part.byteLength !== other.byteLength) return false;
      const a = new Uint8Array(part.buffer, part.byteOffset, part.byteLength);
      const b = new Uint8Array(other.buffer, other.byteOffset, other.byteLength);
      for (let at = 0; at < a.length; at++) if (a[at] !== b[at]) return false;
      return true;
    });
  }
  return {
    acquire(merged, create) {
      const parts = arrays(merged), key = signature(parts);
      let entry = entries.get(key)?.find(candidate => equal(candidate.parts, parts));
      if (!entry) {
        entry = { key, parts, geometry: create(), users: 0 };
        if (!entries.has(key)) entries.set(key, []);
        entries.get(key).push(entry);
      }
      entry.users++;
      return entry;
    },
    release(entry) {
      if (--entry.users) return;
      const bucket = entries.get(entry.key);
      bucket.splice(bucket.indexOf(entry), 1);
      if (!bucket.length) entries.delete(entry.key);
      entry.geometry.dispose();
    },
  };
}
