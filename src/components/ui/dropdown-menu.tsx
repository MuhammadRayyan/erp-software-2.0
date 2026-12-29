"use client";

import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { Children, Fragment, isValidElement, type ReactNode } from "react";
import { useActionPermission, useMayOpen, usePermissionChecker } from "@/components/permissions-provider";
import { hrefOf } from "@/lib/child-href";
import type { ActionKey, PermissionScope } from "@/core/permissions/module-access";

type ItemRights = { permission?: ActionKey | ActionKey[]; permissionModule?: PermissionScope | PermissionScope[] };

/** A menu entry in a component of its own says here what it asks for, so that a menu knows whether it is shown: `RowDeleteMenuItem.rights = () => …`. */
type WithRights<Props> = ((props: Props) => ReactNode) & { rights: (props: Props) => ItemRights };

/**
 * Whether anything in a menu is for this person: entries they have no right to
 * draw nothing, and a menu of only those would open as an empty strip. A
 * component this can't look into counts as an entry.
 */
export function useHasMenuEntries(): (items: ReactNode) => boolean {
  const check = usePermissionChecker();
  const mayOpen = useMayOpen();
  return function hasEntries(items: ReactNode): boolean {
    return Children.toArray(items).some((item) => {
      if (!isValidElement<ItemRights & { asChild?: boolean; children?: ReactNode }>(item)) return true;
      const { type, props } = item;
      if (type === Fragment || type === DropdownMenuContent) return hasEntries(props.children);
      if (type === DropdownMenuSeparator || type === DropdownMenuLabel) return false;
      const own = typeof type === "function" && "rights" in type ? (type as WithRights<typeof props>).rights(props) : props;
      return check(own.permission, own.permissionModule) && (!props.asChild || mayOpen(hrefOf(props.children)));
    });
  };
}

/** A menu. With nothing in it for this person there is no button either. */
export function DropdownMenu({
  modal = false,
  children,
  ...props
}: React.ComponentProps<typeof Dropdown.Root>) {
  const hasEntries = useHasMenuEntries();
  const content = Children.toArray(children).find((child) => isValidElement(child) && child.type === DropdownMenuContent);
  if (content && !hasEntries(content)) return null;
  return <Dropdown.Root modal={modal} {...props}>{children}</Dropdown.Root>;
}
export const DropdownMenuTrigger = Dropdown.Trigger;
export const DropdownMenuRadioGroup = Dropdown.RadioGroup;

export function DropdownMenuContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof Dropdown.Content>) {
  return (
    <Dropdown.Portal>
      <Dropdown.Content
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "erp-popover-animate z-[70] max-h-(--radix-dropdown-menu-content-available-height) min-w-44 overflow-x-hidden overflow-y-auto rounded-lg border border-border bg-surface-raised p-1 text-foreground shadow-[0_12px_32px_rgb(15_23_42/0.14)] dark:shadow-[0_14px_36px_rgb(0_0_0/0.45)]",
          className,
        )}
        {...props}
      />
    </Dropdown.Portal>
  );
}

export function DropdownMenuItem({
  className,
  inset,
  permission,
  permissionModule,
  ...props
}: React.ComponentProps<typeof Dropdown.Item> & {
  inset?: boolean;
  permission?: ActionKey | ActionKey[];
  permissionModule?: PermissionScope | PermissionScope[];
}) {
  const allowed = useActionPermission(permission, permissionModule);
  const mayOpen = useMayOpen();
  if (!allowed || (props.asChild && !mayOpen(hrefOf(props.children)))) return null;
  return (
    <Dropdown.Item
      className={cn(
        "relative flex h-8 cursor-default select-none items-center gap-2 rounded-[5px] px-2 text-[13px] outline-none focus:bg-surface-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
        inset && "pl-8",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof Dropdown.Label>) {
  return <Dropdown.Label className={cn("px-2 py-1.5 text-xs font-medium text-muted-foreground", className)} {...props} />;
}

export function DropdownMenuSeparator({ className, ...props }: React.ComponentProps<typeof Dropdown.Separator>) {
  return <Dropdown.Separator className={cn("-mx-1 my-1 h-px bg-border", className)} {...props} />;
}

export function DropdownMenuRadioItem({ className, children, ...props }: React.ComponentProps<typeof Dropdown.RadioItem>) {
  return (
    <Dropdown.RadioItem
      className={cn(
        "relative flex h-8 cursor-default select-none items-center rounded-[5px] py-1.5 pr-2 pl-8 text-[13px] outline-none focus:bg-surface-muted",
        className,
      )}
      {...props}
    >
      <span className="absolute left-2 flex size-4 items-center justify-center">
        <Dropdown.ItemIndicator><Check className="size-3.5" /></Dropdown.ItemIndicator>
      </span>
      {children}
    </Dropdown.RadioItem>
  );
}
