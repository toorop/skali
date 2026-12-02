export function SkaliLogo({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="80 96 352 320"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <clipPath id="skali-roof-cut">
          <rect x="0" y="108" width="512" height="404" />
        </clipPath>
      </defs>
      <g
        clipPath="url(#skali-roof-cut)"
        fill="none"
        stroke="currentColor"
        strokeWidth="25"
        strokeLinecap="butt"
      >
        <line x1="304" y1="100" x2="102" y2="302" />
        <line x1="208" y1="100" x2="410" y2="302" />
      </g>
      <path
        d="M 146 256 L 146 388 L 366 388 L 366 256"
        fill="none"
        stroke="currentColor"
        strokeWidth="25"
        strokeLinecap="butt"
        strokeLinejoin="miter"
      />
      <path
        d="M 222 252 C 222 243 231.5 237.5 239.5 242 L 307.5 282 C 315.2 286.5 315.2 297.5 307.5 302 L 239.5 342 C 231.5 346.5 222 341 222 332 Z"
        fill="#F59E0B"
      />
    </svg>
  );
}
