/** Preference key holding a business's place in one person's My businesses list. */
export const BUSINESS_POSITION_PREFERENCE = "business.position";

/**
 * Preference keys that belong to My businesses rather than to a business's
 * display settings: hidden from Display preferences and kept by its reset.
 */
export const BUSINESS_LIST_PREFERENCE_KEYS: readonly string[] = ["business.pinned", BUSINESS_POSITION_PREFERENCE];
