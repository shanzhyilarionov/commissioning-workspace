import { useEffect, useState, type ReactNode } from "react";

// Local database reads usually finish within a frame or two. Showing a loading
// state for them only makes it flash on every navigation, so it is rendered
// only once loading has taken longer than this.
export const LOADING_INDICATOR_DELAY_MS = 300;

interface DelayedLoadingProps {
  children: ReactNode;
}

// Renders its children, a loading state, only after it has stayed mounted for
// LOADING_INDICATOR_DELAY_MS. Mount it only while loading.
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
