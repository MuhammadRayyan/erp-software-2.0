/**
 * The words for taking a document back, each written here once, so that one
 * can be changed in a minute.
 */

/** What a message says about a posted invoice that can't be edited: the window Cancel has a tick for the copy. */
export const CORRECT_IT = "cancel it with a corrected copy";
/** The tick in that window, and what is left to do on an invoice its notes cancelled. */
export const CORRECTED_COPY = "Make a corrected copy";
/** Menu entry and button on everything that was posted. */
export const VOID = "Cancel";
/** Menu entry of a receipt or payment the bank took back: a bounced cheque, a returned transfer. */
export const CAME_BACK = "Came back from the bank";
export const cameBackTitle = (number: string) => `${number} came back from the bank`;
/** The button that leaves a window which cancels or deletes something. */
export const KEEP_IT = "Keep it";
/** The same beside "Cancel quote", where "Cancel" alone could mean either: "Keep quote". */
export const keepWord = (label: string) => (label.startsWith("Cancel ") ? label.replace("Cancel", "Keep") : KEEP_IT);
/** What a cancelled document (stored as `void`) is afterwards. */
export const NO_LONGER_COUNTS = "It stays in the list and no longer counts.";
/** The way to end an order of which something was received, delivered or invoiced. */
export const MARK_AS_COMPLETED = "Mark as completed";
