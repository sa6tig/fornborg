/// Channels of the worker's audio, and of the player's output.
export const CHANNELS = 2;

/// Share of each channel also played on the other in stereo, so a station
/// heard on headphones is not wholly on one ear.
export const CROSSFEED = 0.2;

/// Adds `share` of each channel to the other, in place: 1 is mono, both
/// channels the sum. Added, not averaged, so a station heard alone keeps its
/// level on its own side. Throws unless `share` is from 0 to 1 and the channels
/// are of one length.
export function crossfeed(left: Float32Array, right: Float32Array, share: number) {
  if (!(share >= 0 && share <= 1)) throw new Error(`crossfeed of ${share}: need 0 to 1`);
  if (left.length !== right.length)
    throw new Error(`channels of ${left.length} and ${right.length} samples`);
  for (let i = 0; i < left.length; i++) {
    const l = left[i];
    const r = right[i];
    left[i] = l + share * r;
    right[i] = r + share * l;
  }
}
