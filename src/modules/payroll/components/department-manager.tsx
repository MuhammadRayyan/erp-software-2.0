"use client";

import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { createDepartmentAction, deleteDepartmentAction, renameDepartmentAction, setDepartmentsActiveAction } from "../actions/payroll-actions";
import type { Department } from "../services/department-service";
import { PayrollSetupTable } from "./payroll-setup-table";

const nameOf = (row: Department) => row.name;

export function DepartmentManager({ businessId, departments, serverSnapshot }: { businessId: string; departments: Department[]; serverSnapshot?: ColumnVisibility }) {
  return (
    <PayrollSetupTable<Department, string>
      businessId={businessId}
      title="Departments"
      storageKey="payroll-departments"
      serverSnapshot={serverSnapshot}
      noun={{ one: "department", many: "departments" }}
      rows={departments}
      columns={[{
        accessorKey: "employeeCount", header: "Employees", meta: { numeric: true },
        cell: ({ row: { original: row } }: { row: { original: Department } }) => (row.employeeCount
          ? <Link href={`/b/${businessId}/payroll/employees?departmentId=${row.id}`} className="tabular text-primary hover:underline" aria-label={`Employees in ${row.name}: ${row.employeeCount}`}>{row.employeeCount}</Link>
          : <span className="text-muted-foreground">—</span>),
      }]}
      searchText={nameOf}
      csv={[{ header: "Employees", accessorKey: "employeeCount" }]}
      minWidth="min-w-table-sm"
      editor={{
        empty: () => "",
        fromItem: nameOf,
        render: (name, setName) => (
          <FormField label="Name" htmlFor="department-name" required>
            <Input id="department-name" autoFocus value={name} onChange={(event) => setName(() => event.target.value)} />
          </FormField>
        ),
        validate: (name) => (name.trim() ? undefined : "Enter a department name"),
        save: (name, id) => (id ? renameDepartmentAction(businessId, id, name) : createDepartmentAction(businessId, name)),
      }}
      setActive={(ids, active) => setDepartmentsActiveAction(businessId, ids, active)}
      remove={(row) => deleteDepartmentAction(businessId, row.id)}
    />
  );
}
