"use client";

import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";
import { cn } from "@/lib/cn";
import { TabIndicator } from "./tab-indicator";

export const Tabs = TabsPrimitive.Root;

export const TabsList = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List>
>(({ className, children, ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    className={cn(
      "tab-scroll no-scrollbar group/tabs relative inline-flex max-w-full overflow-x-auto items-center gap-1 rounded-[8px] border border-border bg-surface-muted p-1 text-muted-foreground",
      className,
    )}
    {...props}
  >
    {children}
    {/* The active tab's background slides between tabs (see TabIndicator). */}
    <TabIndicator variant="pill" />
  </TabsPrimitive.List>
));
TabsList.displayName = TabsPrimitive.List.displayName;

/**
 * No focus ring: Radix moves focus to the clicked tab programmatically, which
 * browsers may paint as keyboard focus. Arrow keys activate the tab they move
 * to, so the focused tab is always the active one and the sliding pill marks it.
 */
export const TabsTrigger = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      "relative z-10 inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[6px] px-3 py-1.5 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors outline-none hover:text-foreground data-[state=active]:bg-surface-raised data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-xs group-data-[indicator=ready]/tabs:data-[state=active]:bg-transparent group-data-[indicator=ready]/tabs:data-[state=active]:shadow-none disabled:pointer-events-none disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

export const TabsContent = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn("outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}
    {...props}
  />
));
TabsContent.displayName = TabsPrimitive.Content.displayName;
