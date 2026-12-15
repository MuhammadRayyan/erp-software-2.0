"use client";

import { useState } from "react";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "@/lib/toast";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { type EmployeeRecord } from "@/modules/payroll/services/payroll-service";
import { toggleEmployeeActiveAction } from "@/modules/payroll/actions/payroll-actions";
import { EmployeeTable } from "@/modules/payroll/employee-table";
import { EmployeeDialog } from "./employee-dialog";

interface EmployeesClientProps {
  businessId: string;
  employees: EmployeeRecord[];
  currency?: string;
  serverSnapshot?: ColumnVisibility;
}

export function EmployeesClient({ businessId, employees, currency, serverSnapshot }: EmployeesClientProps) {
  const router = useRouter();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedEmployee, setSelectedEmployee] = useState<EmployeeRecord | null>(null);

  const handleToggleActive = async (emp: EmployeeRecord) => {
    try {
      const res = await toggleEmployeeActiveAction(businessId, emp.id, !emp.isActive);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(
          emp.isActive
            ? `${emp.name} marked as inactive`
            : `${emp.name} marked as active`
        );
        router.refresh();
      }
    } catch {
      toast.error("Failed to update status.");
    }
  };

  const newEmployeeButton = (
    <Button
      permission="create"
      onClick={() => {
        setSelectedEmployee(null);
        setDialogOpen(true);
      }}
    >
      <Plus className="size-4" /> New employee
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Employees"
      >
        {newEmployeeButton}
      </PageHeader>
      {employees.length === 0 ? (
        <EmptyState title="No employees yet" action={newEmployeeButton} />
      ) : (
        <EmployeeTable
          businessId={businessId}
          serverSnapshot={serverSnapshot}
          employees={employees}
          currency={currency}
          onEditEmployee={(emp) => {
            setSelectedEmployee(emp);
            setDialogOpen(true);
          }}
          onToggleActive={handleToggleActive}
        />
      )}

      <EmployeeDialog
        businessId={businessId}
        employee={selectedEmployee}
        currency={currency}
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={() => router.refresh()}
      />
    </>
  );
}
