import type { ReactNode } from "react";

interface PagePlaceholderProps {
  title: string;
  message?: string | null;
  children?: ReactNode;
}

// Stands in for page content while it loads, when it fails to load, or when
// there is nothing to show.
export default function PagePlaceholder({
  title,
  message,
  children,
}: PagePlaceholderProps) {
  return (
    <section className="content-card placeholder">
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {children}
    </section>
  );
}
