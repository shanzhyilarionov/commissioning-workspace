import type { ReactNode } from "react";

interface PagePlaceholderProps {
  title: string;
  message?: string | null;
  children?: ReactNode;
}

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
