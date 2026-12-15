import { requireSuperAdmin } from "@/core/auth/session";
import { getEngineDiagnosticsAction } from "./actions";
import { EngineHealthView } from "./engine-health-view";

export const metadata = {
  title: "System health | Platform admin",
};

export const dynamic = "force-dynamic";

export default async function AdminEngineHealthPage() {
  await requireSuperAdmin();
  const initialData = await getEngineDiagnosticsAction();

  return (
    <div className="page-container max-w-5xl">
      <EngineHealthView initialData={initialData} />
    </div>
  );
}
