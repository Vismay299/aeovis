import { NotFound } from "@/components/app/NotFound";
import { DocumentTitle } from "@/components/app/shell/DocumentTitle";

export const metadata = {
  title: "Page not found | Perceev",
};

/**
 * Rendered inside the portal shell, both for notFound() in a portal route
 * and for any /portal address no route claims (portal/[...missing]).
 */
export default function PortalNotFound() {
  return (
    <>
      <DocumentTitle title="Page not found | Perceev" />
      <NotFound />
    </>
  );
}
