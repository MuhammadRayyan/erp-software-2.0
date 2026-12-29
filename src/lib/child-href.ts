import { isValidElement, type ReactNode } from "react";

/** Where the link inside an `asChild` button or menu entry leads, if it is one. */
export const hrefOf = (child: ReactNode) => (isValidElement<{ href?: unknown }>(child) ? child.props.href : undefined);
