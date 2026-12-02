// eslint-disable-next-line no-restricted-imports -- this module is the wrapper
import { toast as sonner, type ExternalToast } from "sonner";

/**
 * App-wide toast helper. Import this instead of `sonner` directly.
 *
 * - Per-type lifetimes: errors and warnings stay long enough to read; success
 *   messages clear quickly because the result is usually already visible.
 * - Identical text of the same type replaces the toast already on screen instead
 *   of stacking a copy (e.g. clicking Save twice on an invalid form).
 */
type Kind = "success" | "info" | "warning" | "error";
type Message = Parameters<typeof sonner.success>[0];

const DURATION_MS: Record<Kind, number> = {
  success: 4000,
  info: 5000,
  warning: 8000,
  error: 10000,
};

function withDefaults(kind: Kind, message: Message, data?: ExternalToast): ExternalToast {
  const id = data?.id ?? (typeof message === "string" ? `${kind}:${message}` : undefined);
  const hasAction = Boolean(data?.action);
  return {
    ...data,
    id,
    duration: data?.duration ?? (hasAction ? Math.max(DURATION_MS[kind], 10000) : DURATION_MS[kind]),
  };
}

function base(message: Message, data?: ExternalToast) {
  return sonner(message, data);
}

export const toast = Object.assign(base, sonner, {
  success: (message: Message, data?: ExternalToast) => sonner.success(message, withDefaults("success", message, data)),
  info: (message: Message, data?: ExternalToast) => sonner.info(message, withDefaults("info", message, data)),
  warning: (message: Message, data?: ExternalToast) => sonner.warning(message, withDefaults("warning", message, data)),
  error: (message: Message, data?: ExternalToast) => sonner.error(message, withDefaults("error", message, data)),
});
