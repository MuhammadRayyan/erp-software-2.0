import Link from "@/components/ui/link";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";
import { FolderKanban, Plus } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { requireModule } from "@/core/permissions/require-module";
import { listProjects } from "@/modules/projects/project-service";
import { ProjectTable } from "@/modules/projects/project-table";

export const metadata = { title: "Projects" };

export default async function ProjectsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "projects");
  const projects = listProjects(businessId, user.id);
  const columnSnapshots = decodeColumnSnapshots(listPreferences(businessId, user.id));

  return (
    <div className="page-container">
      <PageHeader
        title="Projects"
      >
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/projects/new`}>
            <Plus className="size-4" /> New project
          </Link>
        </Button>
      </PageHeader>
      
      {projects.length ? (
        <ProjectTable businessId={businessId} serverSnapshot={columnSnapshots["projects"]} currency={access.business.currency} projects={projects} />
      ) : (
        <EmptyState
          icon={<FolderKanban className="mx-auto mb-3 size-7 text-muted-foreground" />}
          title="No projects yet"
          description="Create a project to track its income and costs."
          action={
            <Button permission="create" asChild>
              <Link href={`/b/${businessId}/projects/new`}>
                <Plus className="size-4" /> New project
              </Link>
            </Button>
          }
        />
      )}
    </div>
  );
}