"use server";

import { z } from "zod";
import { assertActiveUser } from "@/core/auth/active-user";
import { getCurrentSession, requireUser } from "@/core/auth/session";
import { getSystemDb } from "@/core/db/system";
import { userSettings } from "@/core/db/system-schema";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { NAV_STYLES, TABLE_DENSITIES, THEME_ACCENTS, THEME_FONTS, THEME_MODES, THEME_SIZES } from "./appearance-options";
import type { UiState } from "./ui-state";
import { uiStatePatchSchema } from "./ui-state-schema";
import { rememberUiState } from "./ui-state-service";

const settingsPatchSchema = z
  .object({
    themeFont: z.enum(THEME_FONTS),
    themeSize: z.enum(THEME_SIZES),
    themeMode: z.enum(THEME_MODES),
    tableDensity: z.enum(TABLE_DENSITIES),
    themeAccent: z.enum(THEME_ACCENTS),
    navStyle: z.enum(NAV_STYLES),
  })
  .partial();

export type AppearancePatch = z.input<typeof settingsPatchSchema>;

/**
 * Saves any of the signed-in person's appearance choices to their account, so
 * a new browser or computer picks them up on the next page load.
 */
export async function saveAppearanceSettings(patch: AppearancePatch): Promise<{ error?: string }> {
  const user = await requireUser();
  const parsed = settingsPatchSchema.safeParse(patch);
  if (!parsed.success || Object.keys(parsed.data).length === 0) {
    return { error: "Invalid appearance settings." };
  }
  const values = parsed.data;

  await getSystemDb()
    .insert(userSettings)
    .values({ userId: user.id, ...values })
    .onConflictDoUpdate({ target: userSettings.userId, set: values });

  // Font and size are applied by the root layout; the cookies cover signed-out pages.
  if (values.themeFont || values.themeSize) {
    const cookieStore = await cookies();
    for (const [name, value] of [
      ["ui-font", values.themeFont],
      ["ui-size", values.themeSize],
    ] as const) {
      if (!value) continue;
      cookieStore.set(name, value, {
        maxAge: 60 * 60 * 24 * 365,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
      });
    }
    revalidatePath("/", "layout");
  }
  return {};
}

/**
 * Saves a change of the interface state to the signed-in person's login.
 * Without a valid session it only says so: a redirect to the sign-in page here
 * would throw away the form someone is filling in.
 */
export async function saveUiState(change: UiState): Promise<{ error?: string }> {
  const session = await getCurrentSession();
  if (!session) return { error: "Your session has ended." };
  const parsed = uiStatePatchSchema.safeParse(change);
  if (!parsed.success) return { error: "Invalid choice." };
  try {
    assertActiveUser(session.user.id);
    rememberUiState(session.user.id, parsed.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "This could not be remembered.") };
  }
  return {};
}
