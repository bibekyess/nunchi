import qrcode from 'qrcode-generator';
import { useMemo } from 'react';

/** Light modules around the code that scanners need. */
const QUIET = 4;

/** Always dark on white, also in the dark theme: many scanners can't read inverted codes. */
export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const code = qrcode(0, 'M'); // 0: the smallest version that fits
    code.addData(text);
    code.make();
    const count = code.getModuleCount();
    let d = '';
    for (let y = 0; y < count; y++) {
      for (let x = 0; x < count; x++) {
        if (code.isDark(y, x)) d += `M${x + QUIET} ${y + QUIET}h1v1h-1z`;
      }
    }
    return { size: count + QUIET * 2, path: d };
  }, [text]);
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="h-48 w-48 rounded-2xl border border-line bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}
