interface PostboxLogoProps {
  className?: string;
}

export function PostboxLogo({ className = 'h-5 w-5' }: PostboxLogoProps) {
  return (
    <svg
      className={className}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
    >
      <line
        x1="7.5"
        y1="4.75"
        x2="24.5"
        y2="4.75"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect
        x="3.5"
        y="9"
        width="25"
        height="18.5"
        rx="3"
        stroke="currentColor"
        strokeWidth="2"
      />
      <path
        d="M4.5 10.5L16 18.25L27.5 10.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
