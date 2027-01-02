/**
 * The day it is for the app, which goes by Dubai (UTC+4, no summer time);
 * `offset` days from now. A test that takes the day from UTC is a day behind
 * between midnight and 4 in the morning there.
 */
export const businessDay = (offset = 0) => new Date(Date.now() + 4 * 3_600_000 + offset * 86_400_000).toISOString().slice(0, 10);
