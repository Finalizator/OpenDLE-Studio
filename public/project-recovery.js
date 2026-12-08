import { validateProject } from '../shared/project.js';

const MAX_BROWSER_DRAFT_ASSET_CHARS = 2 * 1024 * 1024;

export function draftProject(text) {
  const parsed = JSON.parse(text);
  return parsed?.format === 'opendle-draft' ? parsed.project : parsed;
}

export function projectDraftTooLarge(project) {
  if ((project?.assets?.length || 0) > 300 || (project?.game?.levels?.length || 0) > 4) return true;
  let assetChars = 0;
  for (const asset of project?.assets || []) {
    assetChars += typeof asset?.src === 'string' ? asset.src.length : 0;
    if (assetChars > MAX_BROWSER_DRAFT_ASSET_CHARS) return true;
  }
  return false;
}

export function writeProjectDraft(storage, project, metadata) {
  storage.setItem('opendle-draft', JSON.stringify({ format: 'opendle-draft', project, ...metadata }));
}

export function recoverProject(saved, draftText, metadataText) {
  if (!draftText) return { project: saved.project, dirty: false, recovery: 'none' };
  // A project too large for a draft never wrote one, so a draft that exists belongs to an older,
  // smaller copy of it — this installation's is from before a 206 MB model was added. Restoring it
  // would silently drop what the project has gained since, and comparing the two is what stopped
  // the window from opening at all: the saved project is 289 MB of base64, and stringifying it to
  // see whether it matched the draft took the renderer down before the first frame. The draft stays
  // in storage for Restore local draft, which can still ask for it explicitly.
  if (projectDraftTooLarge(saved.project)) {
    return { project: saved.project, dirty: false, recovery: 'stale',
      warning: 'A browser draft from an earlier, smaller copy of this project was left in place; '
        + 'Restore local draft can open it explicitly.' };
  }
  let draft, metadata;
  try {
    const parsed = JSON.parse(draftText);
    const envelope = parsed?.format === 'opendle-draft';
    draft = validateProject(envelope ? parsed.project : parsed);
    metadata = envelope ? parsed : metadataText ? JSON.parse(metadataText) : null;
  } catch (error) {
    return { project: saved.project, dirty: false, recovery: 'invalid',
      warning: `Browser draft could not be restored: ${error.message}. The draft was kept; export it before replacing it.` };
  }
  if (JSON.stringify(draft) === JSON.stringify(saved.project)) return { project: saved.project, dirty: false, recovery: 'none' };
  // A draft belongs to the project it was taken from: the studio now reopens whichever
  // project was open last, so the revision alone no longer identifies it. Drafts written
  // before the project id existed are still matched by revision.
  const sameProject = !metadata || !Object.hasOwn(metadata, 'projectId') || metadata.projectId === (saved.projectId ?? null);
  if (metadata?.baseRevision === saved.revision && sameProject) return { project: draft, dirty: true, recovery: 'restored' };
  return { project: saved.project, dirty: false, recovery: 'conflict', draft };
}
