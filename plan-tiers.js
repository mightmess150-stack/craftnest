/**
 * The mob ladder: which name and which artwork a plan gets for its RAM.
 *
 * The thresholds are the original's, read off `getTierName`/`getTierIcon`.
 * Names resolve from the `products` namespace so they translate; the icons are
 * files. 48 GB is the Ender Dragon; anything above that is Herobrine.
 */

const LADDER = [
  { max: 0, key: 'tiers.free', icon: 'bat' },
  { max: 2, key: 'tiers.zombie', icon: 'zombie' },
  { max: 4, key: 'tiers.spider', icon: 'spider' },
  { max: 6, key: 'tiers.creeper', icon: 'creeper' },
  { max: 8, key: 'tiers.slime', icon: 'slime' },
  { max: 12, key: 'tiers.blaze', icon: 'blaze' },
  { max: 16, key: 'tiers.wither', icon: 'wither' },
  { max: 24, key: 'tiers.warden', icon: 'warden' },
  { max: 32, key: 'tiers.babyDragon', icon: 'baby-dragon' },
  { max: 48, key: 'tiers.enderDragon', icon: 'ender-dragon' },
  { max: Infinity, key: 'tiers.herobrine', icon: 'herobrine' },
];

export function tierKey(ramGb, isFree) {
  if (isFree) return 'tiers.free';
  return (LADDER.find((step) => Number(ramGb) <= step.max) || LADDER[LADDER.length - 1]).key;
}

export function tierIcon(ramGb, isFree) {
  const name = isFree
    ? 'bat'
    : (LADDER.find((step) => Number(ramGb) <= step.max) || LADDER[LADDER.length - 1]).icon;
  return `/assets/images/plans/${name}.png`;
}

/**
 * Every plan PNG is now 512² with the same solid-head-to-canvas ratio.
 * Per-icon scale used to paper over the dragon files; it would un-unify them.
 */
export function iconScaleStyle(_ramGb, _icon) {
  return '';
}
