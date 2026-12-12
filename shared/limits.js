/**
 * Import and project limits, in one place.
 *
 * These are budget guards, not Doom's own limits: the studio accepts maps and games
 * well past what the original engine could load (community megawads pass 20 000
 * linedefs routinely, mod archives are often several hundred megabytes), and a limit
 * here only exists so a malformed or hostile file cannot exhaust memory.
 */
const MiB = 1024 * 1024;

export const LIMITS = Object.freeze({
  // Geometry, in records. The editor and the renderer stream these, so the ceiling is
  // about memory per record rather than a format restriction.
  vertices: 200000,
  walls: 200000,
  sidedefs: 400000,
  sectors: 100000,
  entities: 100000,
  udmfBlocks: 800000,
  // Text and script lumps.
  udmfTextBytes: 64 * MiB,
  udmfProvenanceBytes: 128 * MiB,
  textBytes: 8 * MiB,
  scriptBytes: 32 * MiB,
  // A game: level count and total serialized level data.
  levels: 512,
  gameBytes: 512 * MiB,
  // Archives and single files.
  archiveBytes: 256 * MiB,
  archiveExpandedBytes: 512 * MiB,
  archiveEntries: 50000,
  // Assets: how many, how large a single image may be, and how much decoded pixel
  // data one import may hold.
  assets: 12000,
  assetPixels: 96 * 1024 * 1024,
  imageSize: 4096,
  imageBytes: 16 * MiB,
  // A float panorama is not a texture: an 8K OpenEXR nebula is tens of megabytes, and refusing it
  // because it is bigger than a PNG is refusing a format this editor advertises. The dimension
  // ceiling (`imageSize` for ordinary art) is what actually protects the renderer.
  skyImageBytes: 64 * MiB,
  skyImageSize: 8192,
  imageTotalBytes: 320 * MiB,
  // One imported asset travels to the server as its own streamed payload: a scan or a VR scene is
  // not a request body, and the document that names it is what the save request carries.
  assetPayloadBytes: 1024 * MiB,
  // Events and the tables that grow with the game.
  events: 16384,
  soundAliases: 50000,
  languageKeys: 50000,
  // One rule may not loop more than this in a frame: a runaway loop is a hung tab. Shared here so
  // the sheet refuses a literal count above it while the rule is written, and the runtime can
  // report a count computed at play time, instead of both sides clamping silently.
  loopIterations: 1000,
  // How many action lists may be waiting at once (see `wait` in the runtime).
  pendingWaits: 1024,
  // How deep functions may call each other. The interpreter gives out after about 205 nested calls
  // — fewer when the call sits inside a loop or a sub-event — and says only "Maximum call stack size
  // exceeded", which reads like a fault in the editor. This budget sits below that so a function
  // that calls itself is told which function it is, at a depth the host can always reach.
  functionDepth: 100,
});

export const MiB_BYTES = MiB;
