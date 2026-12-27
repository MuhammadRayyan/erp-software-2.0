"use client";

import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SettingsListManager } from "@/components/settings-list-manager";
import { countLabel } from "@/core/format";
import { createDepartmentAction, deleteDepartmentAction, renameDepartmentAction, setDepartmentsActiveAction } from "../actions/payroll-actions";
import type { Department } from "../services/department-service";

export function DepartmentManager({ businessId, departments }: { businessId: string; departments: Department[] }) {
  return (
    <SettingsListManager<Department, string>
      items={departments}
      getId={(row) => row.id}
      getName={(row) => row.name}
      noun={{ one: "department", many: "departments" }}
      row={(row) => ({ title: row.name, description: row.employeeCount ? countLabel(row.employeeCount, "employee") : undefined })}
      editor={{
        empty: () => "",
        fromItem: (row) => row.name,
        render: (name, setName) => (
          <FormField label="Name" htmlFor="department-name" required>
            <Input id="department-name" autoFocus value={name} onChange={(event) => setName(() => event.target.value)} />
          </FormField>
        ),
        validate: (name) => (name.trim() ? undefined : "Enter a department name"),
        save: (name, id) => (id ? renameDepartmentAction(businessId, id, name) : createDepartmentAction(businessId, name)),
      }}
      isActive={(row) => row.isActive}
      setActive={(ids, active) => setDepartmentsActiveAction(businessId, ids, active)}
      remove={{ run: (row) => deleteDepartmentAction(businessId, row.id), description: () => "This can't be undone." }}
    />
  );
}
