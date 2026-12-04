import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

// The width inside padding and borders, the box the plot is laid out in.
function readContentWidth(element: HTMLElement): number {
  const styles = window.getComputedStyle(element);
  const horizontalInsets = [
    styles.paddingLeft,
    styles.paddingRight,
    styles.borderLeftWidth,
    styles.borderRightWidth,
  ].reduce((total, value) => total + (Number.parseFloat(value) || 0), 0);

  return Math.max(0, element.getBoundingClientRect().width - horizontalInsets);
}

export function useWeeklyActivityChartLayout(pointCount: number) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(660);
  const tickCount =
    containerWidth >= 1200
      ? 9
      : containerWidth >= 850
        ? 7
        : containerWidth >= 560
          ? 5
          : 3;
  const showDataPoints = containerWidth >= 560;
  const labelCount = Math.min(
    pointCount,
    Math.max(2, Math.floor((containerWidth - 96) / 82)),
  );
  const labelIndexes = new Set(
    Array.from({ length: labelCount }, (_, index) =>
      labelCount <= 1
        ? 0
        : Math.round(
            (index * (pointCount - 1)) /
              (labelCount - 1),
          ),
    ),
  );
  const plotPixelHeight = Math.round(
    Math.min(165, Math.max(115, containerWidth * 0.27)),
  );
  const width = 660;
  const height = 170;
  const chartLeft = 4;
  const chartRight = 38;
  const chartTop = 6;
  const chartBottom = 4;
  const chartWidth = width - chartLeft - chartRight;
  const chartHeight = height - chartTop - chartBottom;

  // Measure before the first paint: the plot height follows the width, and a
  // frame drawn at any other width makes the whole dashboard row jump. The
  // first read and every resize read the same content width, so the observer's
  // initial callback confirms the size instead of changing it.
  useLayoutEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return;
    }

    const observer = new ResizeObserver(() => {
      setContainerWidth(readContentWidth(container));
    });

    observer.observe(container);
    setContainerWidth(readContentWidth(container));

    return () => observer.disconnect();
  }, []);

  const plotStyle: CSSProperties = { height: `${plotPixelHeight}px` };
  const labelsStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${pointCount}, minmax(0, 1fr))`,
  };

  return {
    containerRef,
    tickCount,
    showDataPoints,
    labelIndexes,
    width,
    height,
    chartLeft,
    chartTop,
    chartWidth,
    chartHeight,
    pointRadius: 0.01,
    plotStyle,
    labelsStyle,
  };
}
