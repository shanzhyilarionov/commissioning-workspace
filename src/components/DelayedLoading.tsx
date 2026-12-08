import { useEffect, useState, type ReactNode } from "react";

export const LOADING_INDICATOR_DELAY_MS = 300;

interface DelayedLoadingProps {
  children: ReactNode;
}

export default function DelayedLoading({ children }: DelayedLoadingProps) {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    const timeoutId = window.setTimeout(
      () => setIsVisible(true),
      LOADING_INDICATOR_DELAY_MS,
    );

    return () => window.clearTimeout(timeoutId);
  }, []);

  return isVisible ? children : null;
}
