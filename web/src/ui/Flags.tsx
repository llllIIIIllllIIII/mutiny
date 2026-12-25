/*
 * International Code of Signals numeral pennants 1 to 4, one per seat. The geometry is the code's
 * own, so a seat is recognisable by shape and colour and never by colour alone.
 */
const RED = "#c8102e";
const BLUE = "#0a4c95";
const WHITE = "#ffffff";
const SHAPE = "M0 0 L60 9 L60 27 L0 36 Z";

export function Pennant({ seat, size = 36, label = true }: { seat: 1 | 2 | 3 | 4; size?: number; label?: boolean }) {
  const clip = `pennant-${seat}`;
  return (
    <svg className="pennant" width={(size * 60) / 36} height={size} viewBox="0 0 60 36" role={label ? "img" : undefined} aria-label={label ? `Seat ${seat} pennant` : undefined} aria-hidden={label ? undefined : true}>
      <clipPath id={clip}>
        <path d={SHAPE} />
      </clipPath>
      <g clipPath={`url(#${clip})`}>
        {seat === 1 && (
          <>
            <path fill={WHITE} d="M0 0h60v36H0z" />
            <circle cx="20" cy="18" r="8.5" fill={RED} />
          </>
        )}
        {seat === 2 && (
          <>
            <path fill={BLUE} d="M0 0h60v36H0z" />
            <circle cx="20" cy="18" r="8.5" fill={WHITE} />
          </>
        )}
        {seat === 3 && (
          <>
            <path fill={RED} d="M0 0h20v36H0z" />
            <path fill={WHITE} d="M20 0h20v36H20z" />
            <path fill={BLUE} d="M40 0h20v36H40z" />
          </>
        )}
        {seat === 4 && (
          <>
            <path fill={RED} d="M0 0h60v36H0z" />
            <path fill={WHITE} d="M15 0h9v36h-9zM0 13.5h60v9H0z" />
          </>
        )}
      </g>
      <path d={SHAPE} fill="none" stroke="currentColor" strokeWidth="1" opacity="0.55" />
    </svg>
  );
}
