/**
 * Classic Doom linedef specials.
 *
 * A binary Doom-format map stores bare numbers whose meaning comes from Doom's
 * own table: special 19 lowers a floor to the highest neighbouring floor, while
 * Hexen's 19 stops a thing. Naming classic specials with the Hexen table (as
 * this engine used to) reported gaps that did not exist and hid the ones that
 * did, so the two formats are kept apart.
 *
 * `DOOM_SPECIAL_BEHAVIOUR` describes the specials this runtime performs. The
 * rest stay in the import report as a named gap instead of being silently
 * ignored.
 */

/** Canonical Doom linedef type names, keyed by number. */
export const DOOM_SPECIAL_NAMES = new Map([
  [1, 'DR Door Open Wait Close'], [2, 'W1 Door Open Stay'], [3, 'W1 Door Close Stay'],
  [4, 'W1 Door Open Wait Close'], [5, 'W1 Floor Raise to Lowest Ceiling'],
  [6, 'W1 Fast Ceiling Crush and Raise'], [7, 'S1 Build Stairs by 8'], [8, 'W1 Build Stairs by 8'],
  [9, 'S1 Change Donut'], [10, 'W1 Lift Down-Wait-Up-Stay'], [11, 'S1 Exit Level'],
  [12, 'W1 Light Turn On (brightest near)'], [13, 'W1 Light Turn On 255'],
  [14, 'S1 Raise Floor 32 and Change'], [15, 'S1 Raise Floor 24 and Change'],
  [16, 'W1 Close Door 30'], [17, 'W1 Start Light Strobing'], [18, 'S1 Raise Floor to Next Higher Floor'],
  [19, 'W1 Floor Lower to Highest'], [20, 'S1 Raise Platform to Next Higher Floor and Change'],
  [21, 'S1 Lift Down-Wait-Up-Stay'], [22, 'W1 Raise Floor to Nearest and Change'],
  [23, 'S1 Floor Lower to Lowest'], [24, 'G1 Raise Floor'], [25, 'W1 Ceiling Crush and Raise'],
  [26, 'DR Door Blue Key'], [27, 'DR Door Yellow Key'], [28, 'DR Door Red Key'], [29, 'S1 Raise Door'],
  [30, 'W1 Raise Floor to Shortest Texture Height'], [31, 'D1 Door Open Stay'], [32, 'D1 Door Blue Key'],
  [33, 'D1 Door Red Key'], [34, 'D1 Door Yellow Key'], [35, 'W1 Light Turn On 35'],
  [36, 'W1 Floor Lower (Turbo)'], [37, 'W1 Floor Lower and Change'], [38, 'W1 Floor Lower to Lowest'],
  [39, 'W1 Teleport'], [40, 'W1 Raise Ceiling to Highest and Lower Floor to Lowest'],
  [41, 'S1 Lower Ceiling to Floor'], [42, 'SR Close Door'], [43, 'SR Lower Ceiling to Floor'],
  [44, 'W1 Ceiling Crush'], [45, 'SR Floor Lower to Surrounding Floor'], [46, 'GR Open Door'],
  [47, 'G1 Raise Floor to Nearest and Change'], [48, 'S1 Scroll Texture Right'],
  [49, 'S1 Ceiling Crush and Raise'], [50, 'S1 Close Door'], [51, 'S1 Secret Exit'], [52, 'W1 Exit Level'],
  [53, 'W1 Perpetual Platform Raise'], [54, 'W1 Platform Stop'], [55, 'S1 Raise Floor Crush'],
  [56, 'W1 Raise Floor Crush'], [57, 'W1 Ceiling Crush Stop'], [58, 'W1 Raise Floor 24'],
  [59, 'W1 Raise Floor 24 and Change'], [60, 'SR Floor Lower to Lowest'], [61, 'SR Open Door'],
  [62, 'SR Lift Down-Wait-Up-Stay'], [63, 'SR Raise Door'], [64, 'SR Raise Floor to Ceiling'],
  [65, 'SR Raise Floor Crush'], [66, 'SR Raise Floor 24 and Change'], [67, 'SR Raise Floor 32 and Change'],
  [68, 'SR Raise Platform to Next Higher Floor and Change'], [69, 'SR Raise Floor to Next Higher Floor'],
  [70, 'SR Floor Lower (Turbo)'], [71, 'S1 Floor Lower (Turbo)'], [72, 'WR Ceiling Crush'],
  [73, 'WR Ceiling Crush and Raise'], [74, 'WR Ceiling Crush Stop'], [75, 'WR Close Door'],
  [76, 'WR Close Door 30'], [77, 'WR Fast Ceiling Crush and Raise'], [79, 'WR Light Turn On 35'],
  [80, 'WR Light Turn On (brightest near)'], [81, 'WR Light Turn On 255'],
  [82, 'WR Floor Lower to Lowest'], [83, 'WR Floor Lower'], [84, 'WR Floor Lower and Change'],
  [85, 'WR Scroll Texture Right'], [86, 'WR Open Door'], [87, 'WR Perpetual Platform Raise'],
  [88, 'WR Lift Down-Wait-Up-Stay'], [89, 'WR Platform Stop'], [90, 'WR Raise Door'],
  [91, 'WR Raise Floor'], [92, 'WR Raise Floor 24'], [93, 'WR Raise Floor 24 and Change'],
  [94, 'WR Raise Floor Crush'], [95, 'WR Raise Platform to Nearest and Change'],
  [96, 'WR Raise Floor to Shortest Texture Height'], [97, 'WR Teleport'], [98, 'WR Floor Lower (Turbo)'],
  [99, 'SR Blazing Door Blue Key'], [100, 'W1 Build Stairs by 16 (Turbo)'], [101, 'S1 Raise Floor'],
  [102, 'S1 Floor Lower to Surrounding Floor'], [103, 'S1 Open Door'], [104, 'W1 Turn Lights Off'],
  [105, 'WR Blazing Door Raise'], [106, 'WR Blazing Door Open'], [107, 'WR Blazing Door Close'],
  [108, 'W1 Blazing Door Raise'], [109, 'W1 Blazing Door Open'], [110, 'W1 Blazing Door Close'],
  [111, 'S1 Blazing Door Raise'], [112, 'S1 Blazing Door Open'], [113, 'S1 Blazing Door Close'],
  [114, 'SR Blazing Door Raise'], [115, 'SR Blazing Door Open'], [116, 'SR Blazing Door Close'],
  [117, 'DR Blazing Door Raise'], [118, 'D1 Blazing Door Open'],
  [119, 'W1 Raise Floor to Nearest Surrounding'], [120, 'WR Blazing Lift Down-Wait-Up-Stay'],
  [121, 'W1 Blazing Lift Down-Wait-Up-Stay'], [122, 'S1 Blazing Lift Down-Wait-Up-Stay'],
  [123, 'SR Blazing Lift Down-Wait-Up-Stay'], [124, 'W1 Secret Exit'],
  [125, 'S1 Teleport (monsters only)'], [126, 'WR Teleport (monsters only)'],
  [127, 'S1 Build Stairs by 16 (Turbo)'], [128, 'WR Raise Floor to Nearest Surrounding'],
  [129, 'WR Raise Floor (Turbo)'], [130, 'W1 Raise Floor (Turbo)'], [131, 'S1 Raise Floor (Turbo)'],
  [132, 'SR Raise Floor (Turbo)'], [133, 'S1 Blazing Door Blue Key'], [134, 'SR Blazing Door Red Key'],
  [135, 'S1 Blazing Door Red Key'], [136, 'SR Blazing Door Yellow Key'],
  [137, 'S1 Blazing Door Yellow Key'], [138, 'SR Light Turn On 255'], [139, 'SR Turn Lights Off'],
  [140, 'S1 Raise Floor 512'], [141, 'W1 Silent Ceiling Crush and Raise'],
]);

/** Doom's tic rate: its waits are counted in tics and the plane stepper counts seconds. */
const TIC = 35;
const blazingDoor = (key, once) => ({ mode: 'use', once, effect: { kind: 'door', key, speed: 280 } });
/**
 * Doom's `CEILWAIT`: how long a crush-and-raise piston rests at the top before it comes down
 * again. 150 tics, stored here in the seconds the plane stepper counts in.
 */
const CEIL_WAIT = 150 / TIC;
/**
 * `EV_DoCeiling`'s crush-and-raise cycle.
 *
 * The piston travels all the way down to the sector's **floor** — that is what makes it a
 * crusher, and it is why the walls of a doorway under one visibly rise and fall. It only stops
 * short when something is inside: `T_MoveCeiling` reverses the moment the descending ceiling
 * would touch a thing, which is the "does not fully close" a piston shows while you stand under
 * it. It then rises back to the ceiling it started at, waits `CEILWAIT`, and comes down again,
 * forever.
 */
// `crush: 10` is the damage the xlat passes every classic crusher (`Ceiling_CrushAndRaiseDist
// (tag, 8, C_*, 10)`); a crusher that presses on a thing hurts it every tic instead of backing off.
const crushAndRaise = (mode, once, speed) => ({ mode, once,
  effect: { kind: 'ceiling', target: 'floor', speed, wait: CEIL_WAIT, bottomWait: 0, cycle: true, crush: 10 } });

/**
 * Specials this runtime performs, as data instead of a switch. `mode` is the
 * trigger (`cross`, `use`, `shoot`), `once` whether the line switches itself off.
 */
export const DOOM_SPECIAL_BEHAVIOUR = new Map([
  // Teleports. The monster-only variants (125/126) need things crossing a line,
  // which only the player trigger path provides, so they stay reported rather
  // than pulling the player somewhere a monster was meant to go.
  [39, { mode: 'cross', once: true, effect: { kind: 'teleport' } }],
  [97, { mode: 'cross', once: false, effect: { kind: 'teleport' } }],
  [99, blazingDoor('blue', true)], [133, blazingDoor('blue', true)],
  [135, blazingDoor('red', true)], [137, blazingDoor('yellow', true)],
  [134, blazingDoor('red', false)], [136, blazingDoor('yellow', false)],
  // Ceilings.
  // Doom's ceiling speed is CEILSPEED = one unit a tic (35 a second), and only the "fast" crusher
  // of line 6 uses twice that. Every one of these was written at twice Doom's speed, so a crusher
  // in the original fell through its whole stroke in half the time.
  [6, crushAndRaise('cross', true, 70)], [25, crushAndRaise('cross', true, 35)],
  [141, crushAndRaise('cross', true, 35)], [73, crushAndRaise('cross', false, 35)],
  [49, crushAndRaise('use', true, 35)],
  // `Ceiling_LowerAndCrush (tag, C_SLOW, 0, 2)`: C_SLOW is one unit a tic, the same as every other
  // ceiling here; only line 6's crusher is fast. The xlat's crush is 0, so it presses without
  // hurting — but it does press, and without the number it backed off the first thing it met.
  [44, { mode: 'cross', once: true, effect: { kind: 'ceiling', target: 'floor', speed: 35, crush: 0 } }],
  [72, { mode: 'cross', once: false, effect: { kind: 'ceiling', target: 'floor', speed: 35, crush: 0 } }],
  // Floors that rise to a neighbouring height.
  // `Plat_RaiseAndStayTx0 (tag, P_SLOW/2)` and `Plat_UpByValueStayTx (tag, P_SLOW/2, 4)`: P_SLOW is
  // one unit a tic, so half of it is half that — 17.5 units a second, not the 35 of a plain floor.
  [20, { mode: 'use', once: true, effect: { kind: 'floor', target: 'nearest', speed: 17.5 } }],
  [22, { mode: 'cross', once: true, effect: { kind: 'floor', target: 'nearest', speed: 17.5 } }],
  [68, { mode: 'use', once: false, effect: { kind: 'floor', target: 'nearest', speed: 17.5 } }],
  [14, { mode: 'use', once: true, effect: { kind: 'floor', by: 32, speed: 17.5 } }],
  [140, { mode: 'use', once: true, effect: { kind: 'floor', by: 512 } }],
  // `Generic_Ceiling (tag, C_SLOW, 0, 1, 8)` is `ceilRaiseToHighest`: the ceiling only, up to the
  // highest neighbouring ceiling. It was translated as a ceiling-and-floor move, which raised the
  // floor to the ceiling it had just found and left the sector taller than it is.
  [40, { mode: 'cross', once: true, effect: { kind: 'ceiling', target: 'highest', speed: 35 } }],
  // Stairs are built outward from the line, one step per tagged sector.
  [7, { mode: 'use', once: true, effect: { kind: 'stairs', step: 8 } }],
  [8, { mode: 'cross', once: true, effect: { kind: 'stairs', step: 8 } }],
  [100, { mode: 'cross', once: true, effect: { kind: 'stairs', step: 16, speed: 140 } }],
  [127, { mode: 'use', once: true, effect: { kind: 'stairs', step: 16, speed: 140 } }],
]);

export function doomSpecialName(special) {
  return DOOM_SPECIAL_NAMES.get(special) || null;
}

export function doomSpecialBehaviour(special) {
  return DOOM_SPECIAL_BEHAVIOUR.get(special) || null;
}

/** Doom line types that run `EV_DoCeiling`'s crush-and-raise cycle. */
const CRUSH_AND_RAISE = new Set([6, 25, 49, 73, 77, 141]);

/**
 * Rewrites the crusher rules a campaign imported before they were right.
 *
 * A crush-and-raise piston used to be baked to the height of the lowest neighbouring ceiling
 * minus four, which for a 48-unit doorway is a four-unit twitch — effectively the static wall the
 * playtest reported. It was also given a four-second wait written in tics. The rule is fixed
 * where it is generated; this repairs the copy in an imported project, so a playtest sees the
 * piston without a re-import. Idempotent: a rule that already travels to the floor is left alone.
 */
export function upgradeCrusherRules(project) {
  const walls = new Map((project.map?.walls || []).map(wall => [wall.id, wall]));
  const sectors = new Map((project.map?.sectors || []).map(sector => [sector.id, sector]));
  let upgraded = 0;
  for (const event of project.events || []) {
    const wall = walls.get(event.condition?.type === 'wallActivated' ? event.condition.wallId : null);
    if (!wall || !CRUSH_AND_RAISE.has(wall.special)) continue;
    for (const action of event.actions || []) {
      const sector = action.type === 'moveSector' ? sectors.get(action.sectorId) : null;
      if (!sector || action.surface !== 'ceilingHeight' || action.height === sector.floorHeight) continue;
      action.height = sector.floorHeight;
      // A project imported before the speeds were corrected carries twice Doom's ceiling speed.
      action.speed = wall.special === 6 ? 70 : 35;
      action.wait = CEIL_WAIT;
      action.bottomWait = 0;
      action.returnMode = 'cycle';
      action.returnHeight ??= sector.ceilingHeight;
      upgraded++;
    }
  }
  return upgraded;
}
