import { useState } from "react";
import { Img } from "remotion";

/**
 * Img wrapper that survives transient asset failures during renders.
 *
 * Remotion's Img cancels the whole render when it has no onError handler,
 * and under a busy dev server its internal fetch->blob handoff can race
 * (blob revoked before the <img> consumes it), killing renders with
 * "Failed to load image with src [object Object]". Remounting the Img
 * refetches the asset, which resolves those races; only a persistently
 * failing asset degrades to rendering nothing.
 */
export const ResilientImg: React.FC<{
  src: string;
  style?: React.CSSProperties;
  maxRetries?: number;
}> = ({ src, style, maxRetries = 5 }) => {
  const [attempt, setAttempt] = useState(0);
  if (attempt > maxRetries) {
    return null;
  }
  return (
    <Img
      key={`${src}:${attempt}`}
      src={src}
      style={style}
      onError={() => setAttempt((value) => value + 1)}
    />
  );
};
