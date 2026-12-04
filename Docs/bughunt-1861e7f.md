# Bughunt checkpoint

Baseline: `1861e7f2c3440dd687ed64cc3d7deeb0a5dba47d`.
**47 distinct root causes fixed. Paused at the user's request; the original
100-bug target has not been reached.** Discovery stopped when the pause arrived;
the remaining work was integration, regression verification and publication.

Counts describe causes, not assertions or files. Multiple affected readers,
native timing variants, and related follow-ups are folded into their shared
cause. Fixtures use accepted public project/import/command paths. Model
collision checks construct real Rapier colliders; thumbnail checks compare
rendered PNG pixels.

## Fixed roots

| ID | Reproduction / corrected behavior | Regression |
|---|---|---|
| BH001 | First route corner: initial model heading no longer depends on frame size. | [path-motion](../test/path-motion.test.js) |
| BH002 | Camera target ID wins over another entity's matching name. | [camera](../test/camera.test.js) |
| BH003 | Following an elevated target updates the camera's world-height baseline. | [camera](../test/camera.test.js) |
| BH004 | Returning a live yaw/group move to zero restores its original pose. | [scene-edit](../test/scene-edit.test.js) |
| BH005 | Sphere/capsule interactions no longer trigger in empty cylinder corners. | [areas-scenes](../test/areas-scenes.test.js) |
| BH006 | An unmapped Guide button reaches raw controller event rules. | [gamepad](../test/gamepad.test.js) |
| BH007 | Rotate/scale applies to ordinary layout multi-selections, not just the primary. | [scene-edit](../test/scene-edit.test.js) |
| BH008 | Camera-follow chains update target-first instead of retaining a stale frame. | [camera](../test/camera.test.js) |
| BH009 | Collision and thumbnails read embedded and multiple glTF buffers. | [asset imports](../test/asset-bughunt-ds.test.js), [thumbnail](../test/model-thumbnail.test.js) |
| BH010 | DDS images with partial compressed blocks retain correct output rows. | [skybox](../test/skybox.test.js) |
| BH011 | Unsupported raw DDS formats fail explicitly instead of decoding as RGB24. | [skybox](../test/skybox.test.js) |
| BH012 | Legal long glTF animation names import with bounded, unique project names. | [asset imports](../test/asset-bughunt-ds.test.js) |
| BH013 | Blockbench default-material faces survive; explicit null faces remain absent. | [bbmodel](../test/bbmodel.test.js) |
| BH014 | A disabled Blockbench group suppresses its entire exported subtree. | [bbmodel](../test/bbmodel.test.js) |
| BH015 | A frameless MODELDEF leaves no unused converted assets behind. | [models](../test/models-and-functions.test.js) |
| BH016 | Loading variable files enforces the same numeric/text bounds as projects. | [save/array regressions](../test/hunt-1861-saves-arrays.test.js) |
| BH017 | Array reference discovery includes dimension readers and timeline cues without substring false positives. | [save/array regressions](../test/hunt-1861-saves-arrays.test.js) |
| BH018 | Inherited object-property names cannot crash authored array operations. | [save/array regressions](../test/hunt-1861-saves-arrays.test.js) |
| BH019 | Forming an unsupported flat-node depth neither moves nor resizes the node. | [scene-nodes](../test/scene-nodes.test.js) |
| BH020 | Portable node files include sounds referenced by name in owned rules. | [node-file](../test/node-file.test.js) |
| BH021 | Portable rules strip unavailable project resources but preserve built-in screens. | [node-file](../test/node-file.test.js) |
| BH022 | Exported scene-instance wrappers and members use consistent local origins. | [scene-object-editor](../test/scene-object-editor.test.js) |
| BH023 | Conflicting portable sound names preserve incoming audio with unique names; component IDs and named rules remap together, including repeated imports. | [node-file](../test/node-file.test.js), [world-media](../test/world-media.test.js) |
| BH024 | Ramp node scaling changes actual run/width/height instead of unused sprite scale. | [scene-nodes](../test/scene-nodes.test.js) |
| BH025 | Advertised FLAC sounds validate and survive project JSON reload. | [audio imports](../test/audio-menu-bughunt-ds.test.js) |
| BH026 | Classic secret exit 51 requires Use; walking alone does not exit. | [use-and-fit](../test/use-and-fit.test.js) |
| BH027 | Classic lower-to-highest floors choose the highest neighbor; turbo variants apply the native offset. | [world-motion](../test/world-motion.test.js) |
| BH028 | Slow classic stairs use native quarter-unit-per-tic speed. | [world-motion](../test/world-motion.test.js) |
| BH029 | Classic door holds use 150 tics; CloseWaitOpen waits 30 seconds. | [world-motion](../test/world-motion.test.js), [door regression](../test/bughunt-round-four.test.js) |
| BH030 | Streamed music currently playing is visible through music information. | [audio/music regressions](../test/audio-music-hunt-1861.test.js) |
| BH031 | A failed sound decode is reported once, not retried every frame/play. | [audio/music regressions](../test/audio-music-hunt-1861.test.js) |
| BH032 | Completed synthesized notes disconnect their destination audio graphs. | [audio/music regressions](../test/audio-music-hunt-1861.test.js) |
| BH033 | SetMusic lump names resolve streamed music file basenames. | [audio/music regressions](../test/audio-music-hunt-1861.test.js) |
| BH034 | Projectile-owned expressions resolve their own missile and its typed properties. | [expressions](../test/hunt-1861-expressions.test.js) |
| BH035 | Later actions in a rule can read an owner removed earlier without aborting play. | [expressions](../test/hunt-1861-expressions.test.js) |
| BH036 | Normalized glTF attributes give correctly sized collision and correct thumbnail UVs. | [model collision](../test/hunt-1861-model-accessors.test.js), [thumbnail](../test/model-thumbnail.test.js) |
| BH037 | Sparse glTF attributes produce the authored collision/thumbnail geometry. | [model collision](../test/hunt-1861-model-accessors.test.js), [thumbnail](../test/model-thumbnail.test.js) |
| BH038 | Indexed/non-indexed strips and fans expand all triangles with correct winding. | [model collision](../test/hunt-1861-model-accessors.test.js), [thumbnail](../test/model-thumbnail.test.js) |
| BH039 | Model thumbnails retain authored base-color RGB, including factor-only materials. | [thumbnail](../test/model-thumbnail.test.js) |
| BH040 | The exact 2-MiB MIDI source limit is measured before base64 overhead; one extra byte is rejected. | [music](../test/music.test.js) |
| BH041 | Compiled-map tool shaders do not produce missing-artwork/reimport warnings. | [materials regressions](../test/hunt-1861-materials.test.js) |
| BH042 | Deleting a material reclaims generated previews unless another project field references them. | [materials regressions](../test/hunt-1861-materials.test.js) |
| BH043 | Default HUD ammo follows the selected weapon, is empty for melee, and pulses for non-bullet shots. | [HUD regressions](../test/hunt-1861-hud.test.js) |
| BH044 | Updating a ramp on the same path preserves authored placement offsets. | [command regressions](../test/hunt-1861-commands.test.js) |
| BH045 | Weapon translation returns its translated/skipped report to callers. | [command regressions](../test/hunt-1861-commands.test.js) |
| BH046 | The add-entity command supplies renderer-required light defaults. | [command regressions](../test/hunt-1861-commands.test.js) |
| BH047 | Updating actor sounds works when the optional sounds map was omitted. | [command regressions](../test/hunt-1861-commands.test.js) |

## Evidence and exclusions

Failing-before probes were run against the baseline before accepting fixes.
Boundary checks include exact MIDI byte counts, valid FLAC reload, actual
collision hits/misses, PNG equality and public tool output shapes. Native classic
actions/timings were checked against the local GZDoom translation/action sources.
The type-19 display-name expectation was corrected to match its native
`Floor_LowerToHighest` translation, not used as a separate finding.

These are **not additional roots**: UTF-8 save budgets/canonical names; dangling
model reference validation; portable external-target cleanup; explicit-silence
import/runtime follow-ups; strict expression-array coercion. They continue
previously established families. Integration corrections to animation-name
deduplication and colliding-sound preservation are not counted again.

Rejected candidates: historical relative-goto expectations; obsolete instant
corpse no-blocking expectations; a preview-reload VM fixture missing dependencies;
round-collider dimensions without an established contrary contract; and a proposed
Doom hurt-face remapping. Native `sbarinfo.txt` uses `KILL0` for ordinary front
pain as well as rampage, `OUCH0` for large hits and `EVL0` for the grin. The
incorrect proposed hurt-face production change and test were removed.

The project-persistence VM fixture's separately baseline-confirmed failures are
not product findings or concealed by changing its assertions. No full-suite-green
claim is made. Export-build auditing found no additional reproduced defect.

## Verification

- Integrated targeted regression/neighbor set: 489 tests, run serially.
- `npm run check` and `git diff --check`.
- Real hidden, muted Electron: existing node-transform scenario, 27 checks.
- Actual model-file and sound-file change handlers: imported a red glTF model,
  verified all 1,990 covered thumbnail pixels remained red, imported FLAC and
  observed no automation errors (3 checks).
- Automation used an isolated blank document and did not save campaign changes.

To recheck a family, run `node --test --test-concurrency=1` followed by its linked
test files; run related selectors together. Avoid the full parallel suite on the
16-GB workstation. Reproduce editor UI through the
[CDP harness](../.github/skills/opendle-automation/SKILL.md), never page snapshots.
Do not resume discovery or pursue deferred leads until the user resumes the hunt.
