/**
 * What a level's tally counts, and the moment a thing joins it.
 *
 * Doom's intermission is a count of *everything* the level had, not of what the map file placed: a
 * monster a script spawns and an item a script drops both enter `total_monsters`/`total_items` when
 * they are created (`P_SpawnMobj` — "[RH] Count monsters whenever they are spawned"), and their death
 * or pickup counts afterwards. This module holds the rules for that and the one call every spawn path
 * makes, so the spawn sites do not have to import the intermission screen (which pulls the audio and
 * HUD in behind it).
 */

// Doom's MF_COUNTITEM set. Stimpacks, medikits, both armours and the backpack are items too:
// leaving them out made the intermission report 100% with health and armour still on the map.
const itemTypes = new Set([8, 83, 2011, 2012, 2013, 2014, 2015, 2018, 2019, 2022, 2023, 2024, 2025,
  2026, 2045]);

/** Whether a thing is one the level counts its kills against. */
export const countsKill = entity => entity.type === 'enemy' && entity.doomType !== 3006;
/** Whether a thing is one the level counts its items against. */
export const countsItem = entity => entity.type === 'pickup' && (entity.doomType === undefined || itemTypes.has(entity.doomType));

/**
 * Doom marks a secret sector with special 9, and GZDoom translates that to `SECRET_MASK` (`0x0400`,
 * `xlat/doom.txt`: "sector 9 = SECRET_MASK"). A ZDoom/UDMF map writes the bit itself, which the
 * importer keeps verbatim. The bit was tested as 128, which is neither number, so no UDMF level ever
 * counted a secret — the intermission reported 0% however much of the map was explored.
 */
export const secretSector = sector => sector.special === 9 || Boolean((Number(sector.special) || 0) & 0x0400);

/** The tally a thing joins when it is spawned mid-level. */
export function registerSpawnedEntity(state, entity) {
  const stats = state?.levelStatistics;
  if (!stats || !entity?.id) return;
  if (countsKill(entity) && (entity.health ?? 20) > 0) stats.enemies.add(entity.id);
  if (countsItem(entity)) stats.pickups.add(entity.id);
}
